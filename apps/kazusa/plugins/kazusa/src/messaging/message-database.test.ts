import { describe, expect, it } from "vitest";
import { withJournalSeq } from "../realtime.ts";
import { replayConversation } from "./message-store.fake.ts";
import { isDeliverySettled, openMessageDatabase } from "./message-database.ts";
import { messageJournal, type MessageDelivery } from "./messaging.ts";

const PEOPLE = ["alice", "bob", "carol", "user:sensei"];
const CHATS = ["direct:a", "group:b", "huddle:c"];

/** A small deterministic generator, so a failure replays. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

function message(
  sequence: number,
  sender: string,
  chatId: string,
  audience: readonly string[],
  timestamp = 1_000 * sequence,
): MessageDelivery {
  return {
    id: `m${sequence}`,
    sequence,
    sender,
    senderName: sender.toUpperCase(),
    chatId,
    audience,
    params: { text: `line ${sequence}`, requestId: `r${sequence}` },
    timestamp,
    copies: audience
      .filter((id) => !id.startsWith("user:"))
      .map((agentId) => ({
        agentId,
        sessionKey: `agent:${agentId}:chat:${chatId}`,
        role: agentId === sender ? "assistant" : "user",
      })),
  };
}

/**
 * Messages in random chats from random members, some heard by only a few, at
 * random points of delivery: some copies unwritten, some unread.
 */
function history(seed: number, count: number): MessageDelivery[] {
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T =>
    items[Math.floor(next() * items.length)];
  return Array.from({ length: count }, (_, index) => {
    const audience = PEOPLE.filter(() => next() < 0.75);
    const sender = next() < 0.9 && audience.length ? pick(audience) : "dave";
    // Out-of-order times happen (a clock set back); order is the sequence's.
    const timestamp = 1_000 * index + Math.floor(next() * 5_000);
    const delivery = message(
      index + 1,
      sender,
      pick(CHATS),
      audience,
      timestamp,
    );
    return {
      ...delivery,
      copies: delivery.copies.map((copy) => {
        const done = next() < 0.9;
        return {
          ...copy,
          ...(done ? { messageId: `${delivery.id}:${copy.agentId}` } : {}),
          ...(done ? { published: true, notified: true } : {}),
          ...(copy.role === "user" && next() < 0.6
            ? { readAt: timestamp + 1 }
            : {}),
        };
      }),
    };
  });
}

/**
 * What readers use of a message. A delivered one reads back slim: its copies
 * keep who, which side, their address and when they read it, and it says it is
 * settled; one still in delivery reads back exactly as saved.
 */
const view = (delivery: MessageDelivery | undefined) => {
  if (!delivery || !isDeliverySettled(delivery)) return delivery;
  const { settled: _settled, copies, ...rest } = delivery;
  return {
    ...rest,
    settled: true,
    copies: copies.map(({ agentId, role, sessionKey, readAt }) => ({
      agentId,
      role,
      sessionKey,
      ...(readAt === undefined ? {} : { readAt }),
    })),
  };
};
const views = (deliveries: readonly MessageDelivery[]) => deliveries.map(view);

/** The newest `limit` journal rows, as the timeline orders them. */
const newestRows = (deliveries: readonly MessageDelivery[], limit: number) =>
  deliveries
    .map((delivery) => withJournalSeq(messageJournal(delivery)))
    .sort((a, b) => b.seq - a.seq)
    .slice(0, limit)
    .map((row) => row.payload.messageId);

describe("message database", () => {
  it("reads on from a sequence, whoever heard it", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    for (const said of [
      message(3, "bob", "group:b", ["bob"]),
      message(1, "alice", "direct:a", ["alice", "bob"]),
      message(2, "carol", "group:b", ["carol"]),
    ])
      await store.register(said.id, said);
    expect(store.since(0, 2).map(({ id }) => id)).toEqual(["m1", "m2"]);
    expect(store.since(2, 2).map(({ id }) => id)).toEqual(["m3"]);
    expect(store.since(3, 2)).toEqual([]);
  });

  it("takes typos against words as spelled, not stemmed", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    const said = message(1, "alice", "direct:a", ["alice", "bob"]);
    await store.register(said.id, {
      ...said,
      params: { text: "we were dancing all night", requestId: "r1" },
    });
    // The stem is "danc", two letters from "dancng".
    expect(store.spell("dancng").words).toEqual([
      { word: "dancng", alternatives: [{ match: '"dancing"', typos: 1 }] },
    ]);
  });

  it.each([1, 2, 3, 4, 5])(
    "answers each side of a chat as replaying every message does (seed %i)",
    async (seed) => {
      const store = openMessageDatabase({ path: ":memory:" });
      const messages = history(seed, 300);
      for (const delivery of messages)
        await store.register(delivery.id, delivery);
      for (const participant of [...PEOPLE, "dave"])
        for (const chatId of [...CHATS, "group:none"])
          for (const from of [undefined, 0, 150_000, 290_000])
            expect(
              store.conversation(participant, chatId, from),
              `${participant} in ${chatId} from ${from}`,
            ).toEqual(replayConversation(messages, participant, chatId, from));
    },
  );

  it.each([1, 2, 3])(
    "pages, lists and finds messages as a pass over all of them does (seed %i)",
    async (seed) => {
      const store = openMessageDatabase({ path: ":memory:" });
      const messages = history(seed, 300);
      for (const delivery of messages)
        await store.register(delivery.id, delivery);
      const bySequence = [...messages].sort((a, b) => a.sequence - b.sequence);
      expect(store.lastSequence()).toBe(300);
      expect(store.unsettled()).toEqual(
        bySequence.filter((delivery) => !isDeliverySettled(delivery)),
      );
      for (const chatId of [...CHATS, "group:none"]) {
        const inChat = bySequence.filter((m) => m.chatId === chatId);
        expect(store.audienceOf(chatId)).toEqual(
          [...new Set(inChat.flatMap((m) => m.audience))].sort(),
        );
        for (const participant of [undefined, ...PEOPLE, "dave"]) {
          const seen = inChat.filter(
            (m) =>
              participant === undefined || m.audience.includes(participant),
          );
          // Paging back through the whole chat, as the client does.
          let before: number | undefined;
          const paged: MessageDelivery[] = [];
          for (;;) {
            const page = store.page(chatId, {
              limit: 7,
              ...(before === undefined ? {} : { before }),
              ...(participant === undefined ? {} : { participant }),
            });
            paged.unshift(...page.messages.map(({ value }) => value));
            if (!page.hasMore) break;
            before = page.messages[0].value.sequence;
          }
          expect(views(paged), `${participant} in ${chatId}`).toEqual(
            views(seen),
          );
          expect(view(store.latest(chatId, participant)?.value)).toEqual(
            view(seen.at(-1)),
          );
        }
        for (const agentId of ["alice", "bob", "carol"]) {
          const theirs = inChat.filter((m) => m.audience.includes(agentId));
          const oldest = theirs.find((m) =>
            m.copies.some(
              (c) =>
                c.agentId === agentId &&
                c.role === "user" &&
                c.readAt === undefined,
            ),
          );
          expect(
            views(store.unreadFrom(agentId, chatId)),
            `${agentId} ${chatId}`,
          ).toEqual(
            views(
              oldest ? theirs.filter((m) => m.sequence >= oldest.sequence) : [],
            ),
          );
        }
      }
    },
  );

  it.each([1, 2, 3])(
    "gives the timeline every message that could make its page (seed %i)",
    async (seed) => {
      const store = openMessageDatabase({ path: ":memory:" });
      const messages = history(seed, 300);
      for (const delivery of messages)
        await store.register(delivery.id, delivery);
      for (const actors of [
        undefined,
        ["bob"],
        ["dave"],
        ["alice", "carol"],
        [],
      ])
        for (const [after, before] of [
          [undefined, undefined],
          [undefined, 150_000],
          [100_000, 250_000],
          [290_000, undefined],
        ] as const)
          for (const limit of [1, 5, 50, 500]) {
            // Every other window also leaves one participant's messages out.
            const without = limit === 5 || limit === 500 ? ["bob"] : undefined;
            // Following one person also asks for one way of saying it.
            const said =
              actors?.length === 1
                ? limit % 2
                  ? ("spoken" as const)
                  : ("texted" as const)
                : undefined;
            const all = messages.filter(
              (m) =>
                (!said ||
                  m.chatId.startsWith("huddle:") === (said === "spoken")) &&
                (before === undefined || m.timestamp < before) &&
                (after === undefined || m.timestamp > after) &&
                (!actors ||
                  [m.sender, ...m.audience].some((id) =>
                    actors.includes(id),
                  )) &&
                (!without ||
                  ![m.sender, ...m.audience].some((id) =>
                    without.includes(id),
                  )),
            );
            const window = {
              limit,
              ...(before === undefined ? {} : { before }),
              ...(after === undefined ? {} : { after }),
              ...(actors ? { actors } : {}),
              ...(without ? { without } : {}),
              ...(said ? { said } : {}),
            };
            const log = store.log(window);
            expect(new Set(log.map((m) => m.id)).size).toBe(log.length);
            // Nothing outside the window or the actors, and nobody left out.
            const ids = new Set(all.map((m) => m.id));
            expect(log.every((m) => ids.has(m.id))).toBe(true);
            // And not everything: about `limit`, plus any sharing its last time.
            expect(all.length <= limit + 10 || log.length < all.length).toBe(
              true,
            );
            expect(newestRows(log, limit), `${JSON.stringify(window)}`).toEqual(
              newestRows(all, limit),
            );
          }
    },
  );

  it("slims a delivered message, keeping what readers use", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    const sent = message(1, "alice", "direct:ab", ["alice", "bob"]);
    // At an address other than the usual one, which must survive slimming.
    const odd = message(2, "alice", "group:b", ["alice", "bob", "carol"]);
    const delivered = (m: MessageDelivery): MessageDelivery => ({
      ...m,
      copies: m.copies.map((copy, index) => ({
        ...copy,
        sessionKey:
          m === odd && index === 1
            ? "agent:bob:chat:group:old"
            : copy.sessionKey,
        sessionId: `session-${index}`,
        messageId: `ledger-${index}`,
        published: true,
        notified: true,
        ...(copy.role === "user" ? { readAt: 5 } : {}),
      })),
    });
    const inFlight = message(3, "alice", "group:b", ["alice", "bob"]);
    for (const m of [delivered(sent), delivered(odd), inFlight])
      await store.register(m.id, m);
    const read = await store.lookup(sent.id);
    expect(read).toMatchObject({
      settled: true,
      sequence: 1,
      chatId: "direct:ab",
    });
    expect(read && isDeliverySettled(read)).toBe(true);
    // The ledger ids are gone; the rest is as it was, addresses included.
    expect(read?.copies).toEqual([
      {
        agentId: "alice",
        sessionKey: "agent:alice:chat:direct:ab",
        role: "assistant",
        published: true,
      },
      {
        agentId: "bob",
        sessionKey: "agent:bob:chat:direct:ab",
        role: "user",
        published: true,
        notified: true,
        readAt: 5,
      },
    ]);
    expect(view(await store.lookup(odd.id))).toEqual(view(delivered(odd)));
    expect((await store.lookup(odd.id))?.copies[1].sessionKey).toBe(
      "agent:bob:chat:group:old",
    );
    // Still in delivery: exactly as saved, ledger ids and all.
    expect(await store.lookup(inFlight.id)).toEqual(inFlight);
    expect(store.unsettled()).toEqual([inFlight]);
  });

  it("knows when someone sent their voice", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    const voice = (sequence: number, sender: string): MessageDelivery => {
      const typed = message(sequence, sender, "direct:a", ["alice", "bob"]);
      return {
        ...typed,
        params: { ...typed.params, type: "voice", voice: { sound: "soft" } },
      };
    };
    await store.register("m1", voice(1, "alice"));
    await store.register("m2", message(2, "alice", "direct:a", ["alice"]));
    await store.register("m3", voice(3, "bob"));
    await store.register("m4", voice(4, "alice"));
    expect(store.voicedAt("alice", 0)).toEqual([1_000, 4_000]);
    expect(store.voicedAt("alice", 2_000)).toEqual([4_000]);
    expect(store.sentSince("alice", "direct:a", 2_000)).toBe(2);
    expect(store.sentSince("alice", "direct:b", 0)).toBe(0);
  });

  it("keeps a message once as its delivery progresses", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    const first = message(1, "alice", "group:b", ["alice", "bob"]);
    await store.register(first.id, first);
    const created = store.latest("group:b");
    const progressed = {
      ...first,
      copies: first.copies.map((copy) => ({ ...copy, notified: true })),
    };
    await store.register(first.id, progressed);
    expect(await store.lookup(first.id)).toEqual(progressed);
    expect(store.page("group:b", { limit: 10 })).toEqual({
      messages: [{ value: progressed, createdAt: created?.createdAt }],
      hasMore: false,
    });
    expect(store.unsettled()).toEqual([progressed]);
    expect(store.conversation("bob", "group:b").unanswered).toBe(1);
  });

  it("measures a chat back to its last silence", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    const minute = 60_000;
    const lines: [string, string, number][] = [
      ["bob", "direct:a", 0],
      // 21 minutes of quiet, then a new exchange.
      ["alice", "direct:a", 21],
      ["bob", "direct:a", 24],
      // Exactly 20 is still the same one.
      ["bob", "direct:a", 44],
      ["bob", "group:b", 45],
      ["bob", "huddle:c", 46],
    ];
    for (const [index, [sender, chat, at]] of lines.entries()) {
      const said = message(
        index + 1,
        sender,
        chat,
        ["alice", "bob"],
        at * minute,
      );
      await store.register(said.id, said);
    }
    const gap = 20 * minute;
    expect(store.exchange("bob", "direct:a", gap)).toEqual({
      messages: 3,
      minutes: 23,
      answered: true,
      heard: true,
    });
    // One of them has only listened there.
    expect(store.exchange("alice", "group:b", gap)).toEqual({
      messages: 1,
      minutes: 0,
      answered: false,
      heard: true,
    });
    expect(store.exchange("alice", "direct:nobody", gap)).toBeUndefined();
  });

  it("knows who heard the same words, not just who was in the same chat", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    const lines: [string, string[], number][] = [
      ["alice", ["alice", "carol"], 1],
      ["carol", ["bob", "carol"], 2],
      ["bob", ["alice", "bob"], 3],
    ];
    const chat = "huddle:c";
    for (const [index, [sender, audience, at]] of lines.slice(0, 2).entries()) {
      const said = message(index + 1, sender, chat, audience, at);
      await store.register(said.id, said);
    }
    expect(store.linesUpTo(chat, 1)).toBe(1);
    expect(store.linesUpTo(chat, 9)).toBe(2);
    expect(store.linesUpTo("huddle:nobody", 9)).toBe(0);
    expect(store.sharedSince("alice", 0, "huddle:")).toEqual([chat]);
    expect(store.sharedSince("bob", 0, "huddle:")).toEqual([chat]);
    expect(store.together(["alice", "bob"], chat, 0)).toBe(false);
    const [sender, audience, at] = lines[2];
    const met = message(3, sender, chat, audience, at);
    await store.register(met.id, met);
    expect(store.together(["alice", "bob"], chat, 0)).toBe(true);
    expect(store.together(["alice", "bob"], chat, 4)).toBe(false);
    expect(store.companyOf("alice").sort()).toEqual(["bob", "carol"]);
    expect(store.companyOf("nobody")).toEqual([]);
    expect(store.lastName("alice")).toBe("ALICE");
    expect(store.lastName("nobody")).toBeUndefined();
  });

  it("finds the visitor someone means, by the name they go by now", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    const lines: [string, string, string[]][] = [
      ["guest:1", "Ann", ["alice"]],
      ["guest:2", "Ann", ["bob"]],
      ["guest:4", "Dee", ["alice"]],
      ["guest:5", "Dee", ["alice", "bob"]],
      ["guest:4", "Dee", ["bob"]],
      ["guest:7", "Eve", ["alice"]],
      ["guest:8", "Eve", ["alice"]],
      ["guest:3", "Old Name", ["alice"]],
      ["guest:3", "New Name", ["alice"]],
      ["carol", "Carol", ["alice"]],
      // Calls themself what another's id is.
      ["guest:6", "guest:1", ["alice"]],
    ];
    for (const [index, [sender, senderName, heard]] of lines.entries()) {
      const said = message(index + 1, sender, "group:a", heard, index + 1);
      const timestamp = senderName === "Eve" ? 6 : said.timestamp;
      await store.register(said.id, { ...said, senderName, timestamp });
    }
    // Two go by one name: whoever wrote to them.
    expect(store.visitorNamed("alice", "ann")).toEqual({
      id: "guest:1",
      name: "Ann",
    });
    expect(store.visitorNamed("bob", "Ann")?.id).toBe("guest:2");
    // And to them last, whoever else they write to since.
    expect(store.visitorNamed("alice", "Dee")?.id).toBe("guest:5");
    expect(store.visitorNamed("bob", "Dee")?.id).toBe("guest:4");
    expect(store.visitorNamed("alice", "Eve")?.id).toBe("guest:8");
    expect(store.visitorNamed("alice", "New Name")?.id).toBe("guest:3");
    expect(store.visitorNamed("alice", "guest:3")?.name).toBe("New Name");
    expect(store.visitorNamed("alice", "guest:1")?.id).toBe("guest:1");
    expect(store.visitorNamed("alice", "Old Name")).toBeUndefined();
    expect(store.visitorNamed("bob", "New Name")).toBeUndefined();
    expect(store.visitorNamed("alice", "Carol")).toBeUndefined();
  });

  it("refuses a write once its owner is no longer current", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    const first = message(1, "alice", "group:b", ["alice", "bob"]);
    await expect(
      store.register(first.id, first, {
        assertCurrent: () => {
          throw new Error("retired");
        },
      }),
    ).rejects.toThrow("retired");
    expect(await store.lookup(first.id)).toBeUndefined();
  });
});
