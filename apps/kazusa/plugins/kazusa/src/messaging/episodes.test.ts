import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { findEpisodes, RECALL_WEIGHTS, type PageLink } from "./episodes.ts";
import { openMessageDatabase, type MessageStore } from "./message-database.ts";
import type { MessageDelivery } from "./messaging.ts";
import type { SendMessageParams } from "./conversations.ts";

const MINUTE = 60_000;
const T0 = Date.parse("2026-11-20T09:00:00Z");

let sequence = 0;

/**
 * One delivered message: every copy written, read by everyone in `audience`
 * unless named in `unread`.
 */
function said(
  sender: string,
  chatId: string,
  audience: readonly string[],
  minute: number,
  text: string | Partial<SendMessageParams>,
  unread: readonly string[] = [],
): MessageDelivery {
  sequence += 1;
  const at = T0 + minute * MINUTE;
  return {
    id: `m${sequence}`,
    sequence,
    sender,
    senderName: sender.toUpperCase(),
    chatId,
    audience,
    params: {
      requestId: `r${sequence}`,
      ...(typeof text === "string" ? { text } : { text: "", ...text }),
    },
    timestamp: at,
    copies: audience.map((agentId) => ({
      agentId,
      sessionKey: chatId.startsWith("direct:")
        ? `agent:${agentId}:chat:direct:${audience.find((other) => other !== agentId)}`
        : `agent:${agentId}:chat:${chatId}`,
      role: agentId === sender ? ("assistant" as const) : ("user" as const),
      messageId: `x${sequence}:${agentId}`,
      published: true,
      notified: true,
      ...(agentId !== sender && !unread.includes(agentId)
        ? { readAt: at + 1 }
        : {}),
    })),
  };
}

async function storeOf(
  messages: readonly MessageDelivery[],
): Promise<MessageStore> {
  const store = openMessageDatabase({ path: ":memory:" });
  for (const message of messages) await store.register(message.id, message);
  return store;
}

const texts = (store: MessageStore, agentId: string, text: string) =>
  findEpisodes(store, agentId, { texts: [text] }).map((episode) =>
    episode.lines.map((line) => line.text),
  );

describe("chat search", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("searches words as they were heard", async () => {
    const store = await storeOf([
      said("bob", "huddle:h", ["alice", "bob"], 0, {
        text: "waves the lantern",
        type: "action",
      }),
      said("bob", "huddle:h", ["alice", "bob"], 1, {
        text: "fine",
        face: { name: "glum", seen: "Bob scowls." },
      }),
    ]);
    expect(store.find("alice", '"lantern"', { limit: 5 })[0]?.message.id).toBe(
      "m1",
    );
    expect(store.find("alice", '"scowl"', { limit: 5 })[0]?.message.id).toBe(
      "m2",
    );
    expect(texts(store, "alice", "the lantern")).toEqual([
      ["*waves the lantern*", "Bob scowls. fine"],
    ]);
  });

  it("indexes what a database already held, once, when search is new", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "kazusa-search-"));
    const file = path.join(dir, "messages.sqlite");
    const holder = globalThis as Record<symbol, Map<string, unknown>>;
    const first = openMessageDatabase({ path: file });
    await first.register("m1", {
      ...said("bob", "group:g", ["alice", "bob"], 0, "the eclipse is tonight"),
      id: "m1",
    });
    // As a database from before search: no table, view or trigger.
    const raw = new DatabaseSync(file);
    raw.exec(
      "DROP TRIGGER message_text_insert; DROP TABLE message_text; DROP VIEW message_words;",
    );
    raw.close();
    holder[Symbol.for("kazusa.messageDatabases")]?.delete(file);
    const reopened = openMessageDatabase({ path: file });
    expect(reopened.find("alice", '"eclipse"', { limit: 5 })).toHaveLength(1);
    holder[Symbol.for("kazusa.messageDatabases")]?.delete(file);
  });

  it("never reaches past the character's own audience or what they read", async () => {
    const before = ["alice", "bob"];
    const after = ["alice", "carol"];
    const store = await storeOf([
      // Bob was in the group, then left; Carol joined after.
      said("alice", "group:g", before, 0, "the vault code is seven"),
      said("bob", "group:g", before, 1, "seven, got it, the vault"),
      said("alice", "group:g", after, 120, "the vault code changed to nine"),
      said("carol", "group:g", after, 121, "nine for the vault, noted"),
      // Alice has not read this one yet.
      said("carol", "group:g", after, 122, "the vault is open now", ["alice"]),
    ]);
    const bob = texts(store, "bob", "vault code").flat();
    expect(bob).toContain("the vault code is seven");
    expect(bob.join(" ")).not.toMatch(/nine|open/);
    const carol = texts(store, "carol", "vault code").flat();
    expect(carol).toContain("nine for the vault, noted");
    expect(carol.join(" ")).not.toMatch(/seven/);
    const alice = texts(store, "alice", "vault open").flat();
    expect(alice).not.toContain("the vault is open now");
    expect(store.find("alice", '"open"', { limit: 5 })).toEqual([]);
    expect(
      store.sentBy("alice", ["carol"], { limit: 5 }).map((m) => m.params.text),
    ).toEqual(["nine for the vault, noted"]);
  });

  it("brings up the chunk a hit is in: a silence ends it, who hears doesn't", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      said("alice", "huddle:h", pair, 0, "morning, early start"),
      // Forty minutes later: another episode.
      said("bob", "huddle:h", pair, 40, "about the picnic on saturday"),
      said("alice", "huddle:h", pair, 41, "I promise to bring sandwiches"),
      said("bob", "huddle:h", pair, 42, "great"),
      // Carol walks up: the same conversation, so the same chunk.
      said("carol", "huddle:h", ["alice", "bob", "carol"], 43, "hi both"),
    ]);
    expect(texts(store, "alice", "promise sandwiches")).toEqual([
      [
        "about the picnic on saturday",
        "I promise to bring sandwiches",
        "great",
        "hi both",
      ],
    ]);
  });

  it("never brings up what they said to an empty room", async () => {
    const store = await storeOf([
      said(
        "alice",
        "huddle:solo",
        ["alice"],
        0,
        "the sandwiches for the picnic",
      ),
      said(
        "alice",
        "huddle:solo",
        ["alice"],
        1,
        "sandwiches, sandwiches, la la",
      ),
      // Forty minutes later, someone to talk to.
      said(
        "alice",
        "huddle:h",
        ["alice", "bob"],
        40,
        "sandwiches for the picnic?",
      ),
      said("bob", "huddle:h", ["alice", "bob"], 41, "yes please"),
    ]);
    expect(texts(store, "alice", "picnic sandwiches")).toEqual([
      ["sandwiches for the picnic?", "yes please"],
    ]);
  });

  it("allows a text an hour to be answered, but not a huddle a quarter hour", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      said("bob", "huddle:h", pair, 0, "the ferry timetable changed"),
      said("alice", "huddle:h", pair, 20, "noted"),
      said("bob", "direct:ab", pair, 0, "will you feed the cat on sunday?"),
      // Read and answered after a while.
      said("alice", "direct:ab", pair, 40, "yes, I promise"),
      // Hours later, another conversation.
      said("bob", "direct:ab", pair, 40 + 3 * 60, "good morning"),
    ]);
    expect(texts(store, "alice", "ferry timetable")).toEqual([
      ["the ferry timetable changed"],
    ]);
    expect(texts(store, "alice", "feed the cat on sunday")).toEqual([
      ["will you feed the cat on sunday?", "yes, I promise"],
    ]);
  });

  it("leaves out what the turn already shows", async () => {
    const pair = ["alice", "bob"];
    const lines = [
      said("bob", "direct:ab", pair, 0, "bring the red kite on saturday?"),
      said("alice", "direct:ab", pair, 5, "the red kite, promised"),
      // Hours later: the question being answered, in the turn's tail.
      said("bob", "direct:ab", pair, 600, "what was it, the kite? which one?"),
    ];
    const question = lines[2];
    const store = await storeOf(lines);
    const episodes = findEpisodes(store, "alice", {
      texts: ["the red kite"],
      hidden: { ids: [question.id] },
    });
    expect(episodes.map((episode) => episode.lines.map((l) => l.text))).toEqual(
      [["bring the red kite on saturday?", "the red kite, promised"]],
    );
  });

  it("leaves shown lines out before its candidate limit", async () => {
    const pair = ["alice", "bob"];
    const asked = said(
      "bob",
      "direct:ab",
      pair,
      0,
      "will you mind my kite over the long weekend?",
    );
    // An hour of short lines in the tail, all better matches.
    const tail = Array.from({ length: 50 }, (_, i) =>
      said("bob", "direct:ab", pair, 900 + i, "kite!"),
    );
    const store = await storeOf([asked, ...tail]);
    const found = findEpisodes(store, "alice", {
      texts: ["kite"],
      hidden: { ids: tail.map((message) => message.id) },
    });
    expect(
      found.flatMap((episode) => episode.lines.map((l) => l.text)),
    ).toEqual(["will you mind my kite over the long weekend?"]);
  });

  it("returns episodes until about its budget, however many", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf(
      Array.from({ length: 12 }, (_, i) =>
        said("bob", `group:g${i}`, pair, i, `the harbour lantern, part ${i}`),
      ),
    );
    const episodes = findEpisodes(store, "alice", {
      texts: ["harbour lantern"],
    });
    // Short episodes: more than three fit.
    expect(episodes.length).toBe(12);
    const tight = findEpisodes(
      store,
      "alice",
      { texts: ["harbour lantern"] },
      40,
    );
    expect(tight.length).toBeGreaterThan(0);
    expect(tight.length).toBeLessThan(12);
  });

  it("keeps an episode to the chunks holding the hit", async () => {
    const pair = ["alice", "bob"];
    const filler = "word ".repeat(60).trim();
    const store = await storeOf([
      ...Array.from({ length: 6 }, (_, i) =>
        said("bob", "direct:ab", pair, i, `${filler} ${i}`),
      ),
      said("alice", "direct:ab", pair, 6, "the umbrella is in the hall"),
      ...Array.from({ length: 6 }, (_, i) =>
        said("bob", "direct:ab", pair, 7 + i, `${filler} ${7 + i}`),
      ),
    ]);
    const found = findEpisodes(store, "alice", { texts: ["umbrella"] });
    // The closed chunks that matched (the cap cut them apart, sharing the
    // line), as one episode, and nothing around them.
    const holding = store
      .findChunks("alice", '"umbrella"', { limit: 10 })
      .flatMap(({ chunk }) => chunk.ids);
    expect(found).toHaveLength(1);
    expect(found[0].lines.map((line) => line.id)).toEqual(
      [...new Set(holding)].sort(
        (a, b) => Number(a.slice(1)) - Number(b.slice(1)),
      ),
    );
    expect(found[0].lines.length).toBeLessThan(13);
    expect(
      found[0].lines.every(
        (line) => line.sessionKey === "agent:alice:chat:direct:bob",
      ),
    ).toBe(true);
  });

  it("shows each line once and ranks the better match first", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      said("bob", "direct:ab", pair, 0, "my room flickers"),
      said(
        "alice",
        "direct:ab",
        pair,
        1,
        "and the old lamp out by the lighthouse door broke",
      ),
      said("bob", "group:g", pair, 300, "the lighthouse lamp"),
      said("alice", "group:g", pair, 301, "lighthouse lamp again"),
      said("bob", "group:g", pair, 302, "a lighthouse lamp keeper"),
    ]);
    const episodes = findEpisodes(store, "alice", {
      texts: ["lighthouse lamp"],
    });
    expect(episodes.map((episode) => episode.chatId)).toEqual([
      "group:g",
      "direct:ab",
    ]);
    // Three hits in one chunk: one episode.
    expect(episodes[0].lines).toHaveLength(3);
    expect(episodes[0].score).toBeGreaterThan(episodes[1].score);
  });

  it("brings up what the people it names said, with words to match", async () => {
    const trio = ["alice", "bob", "carol"];
    const store = await storeOf([
      said("carol", "group:a", trio, 0, "I will water the plants"),
      said("bob", "group:b", trio, 300, "the plants need water"),
      said("alice", "group:c", trio, 600, "ask Bobby about the plants"),
      // The last thing Bob said, about something else.
      said("bob", "group:d", trio, 900, "see you at the station"),
    ]);
    const episodes = findEpisodes(store, "alice", {
      texts: ["what did bob say about the plants"],
      speakers: ["bob"],
    });
    expect(episodes[0].chatId).toBe("group:b");
    // Only the words asked about: what Bob said of other things stays out.
    expect(episodes.map((episode) => episode.chatId)).not.toContain("group:d");
  });
});

const HOUR = 60 * MINUTE;
const MODEL = "test/one";
/** Gives every closed chunk the vector `vectorOf` reads from its text. */
const embedBy = (
  store: MessageStore,
  vectorOf: (text: string) => readonly number[],
): void => {
  const { texts, through } = store.pendingChunks(MODEL, 1000);
  store.addChunkVectors(
    MODEL,
    texts.map(({ hash, text }) => ({
      hash,
      vector: Float32Array.from(vectorOf(text)),
    })),
    through,
  );
};
const lineTexts = (episodes: ReturnType<typeof findEpisodes>) =>
  episodes.flatMap((episode) => episode.lines.map((line) => line.text));
/** Chats of filler, each its own chunk, so the reader has a curve. */
const filler = (audience: readonly string[], count: number, from = 0) =>
  Array.from({ length: count }, (_, i) =>
    said(
      audience[0],
      `huddle:filler-${from + i}`,
      audience,
      -10 * HOUR + (from + i) * 20,
      `the vending machine ate coin number ${from + i}`,
    ),
  );
/** Passive recall at `now`: the last three days. */
const recent = (now: number) => ({ now, since: now - 72 * HOUR });

describe("passive recall", () => {
  const lines = (episodes: ReturnType<typeof findEpisodes>) =>
    episodes.map((episode) => episode.lines.map((line) => line.text));

  it("gives each huddle member only the lines they took in", async () => {
    const four = ["alice", "bob", "carol", "dave"];
    const store = await storeOf([
      // Before Dave arrived, and silences apart, so each is its own episode.
      said(
        "bob",
        "huddle:h",
        ["alice", "bob", "carol"],
        0,
        "the bakery owes us a cake",
      ),
      said(
        "carol",
        "huddle:h",
        four,
        30,
        "the bakery cake is for dave's birthday",
      ),
      // Carol stepped away; Dave missed this one.
      said(
        "alice",
        "huddle:h",
        ["alice", "bob", "dave"],
        60,
        "bakery cake, keep it quiet",
        ["dave"],
      ),
      // Only Bob and Carol, in a text.
      said(
        "bob",
        "direct:bc",
        ["bob", "carol"],
        90,
        "I'll pick up the bakery cake",
      ),
    ]);
    const now = T0 + 120 * MINUTE;
    const recalled = (agentId: string) =>
      lines(
        findEpisodes(store, agentId, {
          texts: ["is the bakery cake ready?"],
          recency: recent(now),
        }),
      )
        .flat()
        .sort();
    expect(recalled("alice")).toEqual(
      [
        "the bakery owes us a cake",
        "the bakery cake is for dave's birthday",
        "bakery cake, keep it quiet",
      ].sort(),
    );
    expect(recalled("bob")).toEqual(
      [
        "the bakery owes us a cake",
        "the bakery cake is for dave's birthday",
        "bakery cake, keep it quiet",
        "I'll pick up the bakery cake",
      ].sort(),
    );
    expect(recalled("carol")).toEqual(
      [
        "the bakery owes us a cake",
        "the bakery cake is for dave's birthday",
        "I'll pick up the bakery cake",
      ].sort(),
    );
    expect(recalled("dave")).toEqual([
      "the bakery cake is for dave's birthday",
    ]);
  });

  it("reads only the last three days, an older chunk fainter than a newer one", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      said("bob", "direct:ab", pair, 0, "the ferry timetable changed"),
      said("bob", "group:g1", pair, 30 * 60, "ferry timetable, page two"),
      said("bob", "group:g2", pair, 60 * 60, "ferry timetable, page two"),
    ]);
    store.closeQuiet(T0 + 62 * HOUR);
    const now = T0 + 80 * HOUR;
    const found = findEpisodes(store, "alice", {
      texts: ["ferry timetable"],
      recency: recent(now),
    });
    // Eighty hours back is out; of two equal matches, the newer leads, by
    // its age alone: 20 hours against 50.
    expect(found.map((episode) => episode.chatId)).toEqual([
      "group:g2",
      "group:g1",
    ]);
    expect(found[0].score - found[1].score).toBeCloseTo(
      -RECALL_WEIGHTS.age * (Math.log1p(50) - Math.log1p(20)),
      5,
    );
  });

  it("counts what the person speaking said lately, only with words to match", async () => {
    const trio = ["alice", "bob", "carol"];
    const store = await storeOf([
      said("carol", "group:g", trio, 0, "the boat needs paint"),
      said("bob", "group:h", trio, 5, "the boat needs paint too"),
      said("bob", "group:k", trio, 10, "lovely weather"),
    ]);
    store.closeQuiet(T0 + 3 * HOUR);
    const now = T0 + 3 * HOUR;
    const found = (text: string) =>
      findEpisodes(store, "alice", {
        texts: [text],
        speakers: ["bob"],
        recency: recent(now),
      }).map((episode) => episode.chatId);
    // Bob's line about the boat leads; his small talk never comes up.
    expect(found("paint the boat")).toEqual(["group:h", "group:g"]);
    expect(found("hello")).toEqual([]);
  });

  it("brings what they are in the middle of in another chat, words or not", async () => {
    const trio = ["alice", "bob", "carol"];
    const store = await storeOf([
      ...filler(trio, 6),
      // Still going: Carol is waiting on Alice in their text.
      said("carol", "direct:ac", ["alice", "carol"], 100, "so, tonight?"),
      // Here, with Bob.
      said("bob", "huddle:h", ["alice", "bob"], 110, "nice weather"),
    ]);
    const now = T0 + 111 * MINUTE;
    const here = {
      texts: ["nice weather"],
      chatId: "huddle:h",
      hidden: { ids: [`m${sequence}`] },
    };
    expect(
      lineTexts(
        findEpisodes(store, "alice", { ...here, recency: recent(now) }),
      ),
    ).toEqual(["so, tonight?"]);
    // Looked for on purpose, only what matches.
    expect(findEpisodes(store, "alice", here)).toEqual([]);
  });

  it("shows nothing that shares nothing with the moment", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf(filler(pair, 6));
    store.closeQuiet(T0);
    embedBy(store, () => [0, 1]);
    expect(
      findEpisodes(store, "alice", {
        texts: ["the lighthouse at dawn"],
        vectors: { model: MODEL, byText: [Float32Array.from([1, 0])] },
        recency: recent(T0),
      }),
    ).toEqual([]);
  });

  it("searches each concern on its own, so one long text can't drown another", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      said("bob", "group:g1", pair, 0, "the lighthouse lamp is broken"),
      said("bob", "group:g2", pair, 60, "meet at the market for apples"),
    ]);
    const found = findEpisodes(store, "alice", {
      texts: ["the lighthouse lamp flickers, the lighthouse", "buy apples"],
      recency: recent(T0 + 2 * HOUR),
    });
    expect(found.map((episode) => episode.chatId).sort()).toEqual([
      "group:g1",
      "group:g2",
    ]);
  });
});

describe("chunk recall", () => {
  it("finds a closed chunk by words spread over its lines", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      said("bob", "direct:ab", pair, 0, "could I borrow your ladder"),
      said("alice", "direct:ab", pair, 1, "of course"),
      said("alice", "direct:ab", pair, 2, "bring it back friday"),
    ]);
    const query = { texts: ["ladder friday"] };
    // Still going: its lines' own words find it.
    expect(lineTexts(findEpisodes(store, "alice", query))).toHaveLength(3);
    store.closeQuiet(T0 + 13 * HOUR);
    expect(lineTexts(findEpisodes(store, "alice", query))).toEqual([
      "could I borrow your ladder",
      "of course",
      "bring it back friday",
    ]);
    // Shown lines stay out of a chunk's episode too.
    const [, , last] = store.lastClosed("direct:ab")!.ids;
    expect(
      lineTexts(
        findEpisodes(store, "alice", { ...query, hidden: { ids: [last] } }),
      ),
    ).not.toContain("bring it back friday");
  });

  it("finds a chunk by vector with no word in common, and words without one", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      ...filler(pair, 5),
      said("bob", "huddle:h", pair, 0, "風船を三つ買ってきて"),
      said("alice", "huddle:h", pair, 1, "わかった"),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    embedBy(store, (text) => (text.includes("風船") ? [1, 0] : [0, 1]));
    const query = {
      texts: ["balloons for the party"],
      vectors: { model: MODEL, byText: [Float32Array.from([1, 0.1])] },
    };
    expect(lineTexts(findEpisodes(store, "alice", query))).toEqual([
      "風船を三つ買ってきて",
      "わかった",
    ]);
    // No vector for the text, or none in this model: words only.
    expect(
      findEpisodes(store, "alice", {
        ...query,
        vectors: { model: MODEL, byText: [undefined] },
      }),
    ).toEqual([]);
    expect(
      findEpisodes(store, "alice", {
        ...query,
        vectors: { ...query.vectors, model: "test/two" },
      }),
    ).toEqual([]);
  });

  it("ranks a chunk for a huddle member only if they took in half of it", async () => {
    const pair = ["alice", "bob"];
    const all = ["alice", "bob", "carol"];
    const store = await storeOf([
      ...filler(all, 5),
      said("bob", "huddle:h", pair, 0, "風船を三つ買ってきて"),
      said("alice", "huddle:h", pair, 1, "わかった"),
      said("bob", "huddle:h", pair, 2, "赤いのがいい"),
      said("alice", "huddle:h", all, 3, "カロルも来た, bring balloons"),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    embedBy(store, (text) => (text.includes("風船") ? [1, 0] : [0, 1]));
    const query = {
      texts: ["party"],
      vectors: { model: MODEL, byText: [Float32Array.from([1, 0])] },
    };
    expect(lineTexts(findEpisodes(store, "alice", query))).toHaveLength(4);
    expect(findEpisodes(store, "carol", query)).toEqual([]);
    // Nor by its words: a sliver of a chunk is not worth its room (§4).
    expect(findEpisodes(store, "carol", { texts: ["balloons"] })).toEqual([]);
  });

  it("ranks a closed chunk for its lines, and lines no closed chunk holds", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      said("bob", "direct:ab", pair, 0, "the ladder is in the shed"),
      said("alice", "direct:ab", pair, 1, "thanks"),
      // Another chat, still going: no closed chunk holds it.
      said("bob", "group:g", pair, 13 * 60, "who has the ladder now?"),
    ]);
    store.closeQuiet(T0 + 13 * 60 * MINUTE);
    expect(store.lastClosed("group:g")).toBeUndefined();
    // The shed line comes back through its chunk, the open chat's line
    // through its own words.
    const found = findEpisodes(store, "alice", { texts: ["ladder"] });
    expect(found.map((episode) => episode.chatId).sort()).toEqual([
      "direct:ab",
      "group:g",
    ]);
    expect(
      found.find((episode) => episode.chatId === "direct:ab")!.lines,
    ).toHaveLength(2);
  });

  it("counts a chunk's vector and its words together", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      ...filler(pair, 6),
      said("bob", "huddle:h", pair, 0, "the ferry leaves at nine"),
      said("bob", "huddle:j", pair, 30, "the ferry is the blue one"),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    embedBy(store, (text) =>
      text.includes("nine")
        ? [1, 0]
        : text.includes("blue")
          ? [0.8, 0.6]
          : [0, 1],
    );
    const found = (byText: Float32Array | undefined) =>
      findEpisodes(store, "alice", {
        texts: ["when does the ferry go"],
        vectors: { model: MODEL, byText: [byText] },
      }).map((episode) => episode.lines[0].text);
    // Words alike: the vector decides between them.
    expect(found(Float32Array.from([1, 0]))).toEqual([
      "the ferry leaves at nine",
      "the ferry is the blue one",
    ]);
    expect(found(undefined)).toHaveLength(2);
  });

  it("never shows, or measures by, a chunk the turn shows most of", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      ...filler(pair, 6),
      said("bob", "huddle:h", pair, 0, "the ferry leaves at nine"),
      said("alice", "huddle:h", pair, 1, "noted"),
      said("bob", "huddle:j", pair, 30, "the ferry tickets are sold out"),
      said("alice", "huddle:j", pair, 31, "oh no"),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    embedBy(store, (text) =>
      text.includes("tickets")
        ? [1, 0]
        : text.includes("nine")
          ? [0.9, 0.44]
          : [0, 1],
    );
    const shown = store.lastClosed("huddle:j")!.ids;
    expect(
      lineTexts(
        findEpisodes(store, "alice", {
          texts: ["ferry"],
          hidden: { ids: shown },
          vectors: { model: MODEL, byText: [Float32Array.from([1, 0])] },
        }),
      ),
    ).toEqual(["the ferry leaves at nine", "noted"]);
  });

  it("searches by the moment in its context as well as the stimulus alone", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      ...filler(pair, 4),
      said("bob", "huddle:h", pair, 0, "the ferry leaves at nine"),
      said("alice", "huddle:h", pair, 1, "noted"),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    embedBy(store, (text) => (text.includes("nine") ? [1, 0] : [0, 1]));
    // The stimulus alone points nowhere in particular; the moment does.
    const level = Float32Array.from([Math.SQRT1_2, Math.SQRT1_2]);
    const query = {
      texts: ["is it still on?"],
      vectors: { model: MODEL, byText: [level] },
    };
    expect(findEpisodes(store, "alice", query)).toEqual([]);
    expect(
      lineTexts(
        findEpisodes(store, "alice", {
          ...query,
          vectors: { ...query.vectors, extra: [Float32Array.from([1, 0])] },
        }),
      ),
    ).toContain("the ferry leaves at nine");
    // And by its words: what the lines before it named.
    expect(
      lineTexts(
        findEpisodes(store, "alice", {
          ...query,
          context: "BOB: the ferry, is it still on?",
        }),
      ),
    ).toContain("the ferry leaves at nine");
  });

  it("still finds by words a closed chunk not embedded yet", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      said("bob", "huddle:h", pair, 0, "the ferry leaves at nine"),
      said("alice", "huddle:h", pair, 1, "noted"),
    ]);
    store.closeQuiet(T0 + HOUR);
    embedBy(store, (text) => (text.includes("nine") ? [1, 0] : [0, 1]));
    // Said later; the index hasn't embedded it yet.
    const late = said(
      "bob",
      "huddle:k",
      pair,
      200,
      "the kite festival is on sunday",
    );
    await store.register(late.id, late);
    store.closeQuiet(T0 + 5 * HOUR);
    expect(
      lineTexts(
        findEpisodes(store, "alice", {
          texts: ["kite festival"],
          vectors: { model: MODEL, byText: [Float32Array.from([1, 0])] },
        }),
      ),
    ).toContain("the kite festival is on sunday");
  });

  it("judges a chunk shown by the lines the reader took in", async () => {
    const pair = ["alice", "bob"];
    const all = ["alice", "bob", "carol"];
    // Carol heard half of it; the turn shows her half.
    const heard = [
      said("bob", "huddle:h", all, 0, "tickets for the ferry at nine"),
      said("alice", "huddle:h", all, 1, "nine it is"),
    ];
    const store = await storeOf([
      ...heard,
      said("bob", "huddle:h", pair, 2, "and the return at five"),
      said("alice", "huddle:h", pair, 3, "five, fine"),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    const query = { texts: ["the ferry"] };
    expect(lineTexts(findEpisodes(store, "carol", query))).toEqual([
      "tickets for the ferry at nine",
      "nine it is",
    ]);
    // It shows her nothing new.
    expect(
      findEpisodes(store, "carol", {
        ...query,
        hidden: { ids: heard.map((line) => line.id) },
      }),
    ).toEqual([]);
  });

  it("keeps keyword search for each concern that has no vector", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      ...filler(pair, 4),
      said("bob", "huddle:l", pair, 0, "the lamp needs repair"),
      said("bob", "huddle:a", pair, 30, "we should buy apples"),
    ]);
    store.closeQuiet(T0 + HOUR);
    embedBy(store, (text) => (text.includes("lamp") ? [1, 0] : [0, 1]));
    const found = lineTexts(
      findEpisodes(store, "alice", {
        texts: ["repair lamp", "buy apples"],
        vectors: {
          model: MODEL,
          byText: [Float32Array.from([1, 0]), undefined],
        },
      }),
    );
    expect(found).toContain("the lamp needs repair");
    expect(found).toContain("we should buy apples");
  });
});

describe("episode links (§5)", () => {
  /** Links alone: what the query's own words and vector find left out. */
  const linksOnly = {
    weights: { text: 0, context: 0, words: 0, contextWords: 0 },
  };
  const lighthouse = {
    id: "cape_ise",
    names: ["Cape Ise Lighthouse", "the old lighthouse", "Cape Ise"],
  };
  const asked = (pages: readonly PageLink[] = [lighthouse]) => ({
    texts: ["the old lighthouse door won't open"],
    pages,
  });

  it("follows a page the moment names to the chunks that call it otherwise", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      ...filler(pair, 4),
      said(
        "bob",
        "direct:ab",
        pair,
        0,
        "at Cape Ise the latch sticks in winter",
      ),
      said("alice", "direct:ab", pair, 1, "lift it while you push, got it"),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    expect(findEpisodes(store, "alice", { ...asked(), pages: [] })).toEqual([]);
    expect(lineTexts(findEpisodes(store, "alice", asked()))).toEqual([
      "at Cape Ise the latch sticks in winter",
      "lift it while you push, got it",
    ]);
    // The page's own reading of a name decides: the index only finds it.
    expect(
      findEpisodes(
        store,
        "alice",
        asked([{ ...lighthouse, mentions: () => false }]),
      ),
    ).toEqual([]);
  });

  it("links by vector a chunk that stands out for the page among all they heard", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      ...filler(pair, 5),
      said("bob", "direct:ab", pair, 0, "grandad counted two hundred steps"),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    embedBy(store, (text) => (text.includes("steps") ? [1, 0] : [0, 1]));
    const page = { ...lighthouse, vectors: [Float32Array.from([1, 0.1])] };
    // The stimulus has no vector of its own here: only the page's.
    const query = {
      ...asked([page]),
      vectors: { model: MODEL, byText: [undefined] },
    };
    expect(lineTexts(findEpisodes(store, "alice", query))).toEqual([
      "grandad counted two hundred steps",
    ]);
    expect(findEpisodes(store, "alice", { ...query, pages: [] })).toEqual([]);
  });

  it("ranks the chunks that name a page before those near it by vector", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      ...filler(pair, 8),
      said("bob", "direct:ab", pair, -300, "the Cape Ise keeper retired"),
      said("bob", "huddle:a", pair, -200, "two hundred steps up the tower"),
      said("bob", "huddle:b", pair, -100, "the lamp turns every ten seconds"),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    // The two tower chunks stand out for the page and for the query; the one
    // that names it, for neither.
    embedBy(store, (text) =>
      /steps|lamp/.test(text)
        ? [1, 0]
        : text.includes("keeper")
          ? [0.3, 1]
          : [0, 1],
    );
    const query = {
      texts: ["the old lighthouse door"],
      pages: [{ ...lighthouse, vectors: [Float32Array.from([1, 0])] }],
      vectors: { model: MODEL, byText: [Float32Array.from([1, 0])] },
      limits: { ...linksOnly, linksPerPage: 1 },
    };
    const found = (limits: object = {}) =>
      lineTexts(
        findEpisodes(store, "alice", {
          ...query,
          limits: { ...query.limits, ...limits },
        }),
      );
    expect(found()).toEqual(["the Cape Ise keeper retired"]);
    expect(found({ namesFirst: false })).not.toContain(
      "the Cape Ise keeper retired",
    );
  });

  it("ranks a chunk by name only for a name in the lines they read", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      ...filler(pair, 8),
      said("bob", "direct:ab", pair, -300, "the Cape Ise keeper retired"),
      // Near the page by vector, and named, but in a line Alice hasn't read.
      said("bob", "huddle:b", pair, -100, "two hundred steps up"),
      said("bob", "huddle:b", pair, -99, "at Cape Ise, that is", ["alice"]),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    embedBy(store, (text) =>
      text.includes("steps")
        ? [1, 0]
        : text.includes("keeper")
          ? [0.3, 1]
          : [0, 1],
    );
    const found = lineTexts(
      findEpisodes(store, "alice", {
        texts: ["the old lighthouse door"],
        pages: [
          {
            ...lighthouse,
            mentions: (text: string) => text.includes("Cape Ise"),
            vectors: [Float32Array.from([1, 0])],
          },
        ],
        vectors: { model: MODEL, byText: [Float32Array.from([1, 0])] },
        limits: { ...linksOnly, linksPerPage: 1 },
      }),
    );
    expect(found).toEqual(["the Cape Ise keeper retired"]);
  });

  it("brings what was said that a page comes from, as far as they heard it", async () => {
    const trio = ["alice", "bob", "carol"];
    const store = await storeOf([
      ...filler(trio, 6),
      said("bob", "direct:ab", ["alice", "bob"], -30 * 60, "the code is 7391"),
      said(
        "bob",
        "direct:ab",
        ["alice", "bob"],
        -3 * 60,
        "hide it in the cake",
      ),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    const at = (text: string) => {
      const line = store
        .since(0, 99)
        .find(({ params }) => JSON.stringify(params).includes(text))!;
      return {
        chatId: line.chatId,
        from: line.sequence,
        to: line.sequence,
      };
    };
    const query = {
      texts: ["how did the heist go"],
      pages: [{ id: "heist", names: [], said: [at("7391"), at("cake")] }],
      limits: linksOnly,
    };
    expect(lineTexts(findEpisodes(store, "alice", query)).sort()).toEqual([
      "hide it in the cake",
      "the code is 7391",
    ]);
    expect(findEpisodes(store, "carol", query)).toEqual([]);
    // What lies between the ends of a long stretch is part of it.
    const [first, last] = [at("7391"), at("cake")];
    expect(
      store
        .chunksOver({ ...first, from: first.from - 1, to: last.to + 9 })
        .map(({ firstSequence }) => firstSequence),
    ).toEqual([first.from, last.from]);
    expect(store.chunksOver({ ...first, to: last.from - 1 })).toHaveLength(1);
    expect(store.chunksOver(last)).toHaveLength(1);
    // A chat deleted since brings nothing.
    const gone = { chatId: "huddle:gone", from: 1, to: 2 };
    expect(
      findEpisodes(store, "alice", {
        ...query,
        pages: [{ id: "heist", names: [], said: [gone] }],
      }),
    ).toEqual([]);
  });

  it("finds the conversation a note came from: that day, with who told it", async () => {
    const trio = ["alice", "bob", "carol"];
    const store = await storeOf([
      ...filler(trio, 6),
      // The day before: Bob on another subject.
      said("bob", "direct:ab", ["alice", "bob"], -30 * 60, "my bike needs oil"),
      // That day: Bob lends it; Carol, nearer the note by vector, says
      // something else.
      said(
        "bob",
        "direct:ab",
        ["alice", "bob"],
        -3 * 60,
        "take my bike, the code is 7391",
      ),
      said(
        "carol",
        "direct:ac",
        ["alice", "carol"],
        -2 * 60,
        "lent and borrowed, the usual",
      ),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    embedBy(store, (text) =>
      text.includes("lent")
        ? [1, 0]
        : text.includes("bike")
          ? [0.8, 0.6]
          : [0, 1],
    );
    const day = Date.parse("2026-11-20T00:00:00Z");
    const note = (speakers?: string[]) => ({
      id: "bob#0",
      names: [],
      words: "Bob lent me his bike.",
      vectors: [Float32Array.from([1, 0])],
      source: {
        from: day,
        to: day + 24 * HOUR,
        ...(speakers ? { speakers } : {}),
      },
    });
    const query = (speakers?: string[]) => ({
      texts: ["can you move the thing he lent you"],
      pages: [note(speakers)],
      vectors: { model: MODEL, byText: [undefined] },
      limits: linksOnly,
    });
    expect(lineTexts(findEpisodes(store, "alice", query(["bob"])))).toEqual([
      "take my bike, the code is 7391",
    ]);
    // Without who told it, the nearest that day.
    expect(lineTexts(findEpisodes(store, "alice", query()))).toEqual([
      "lent and borrowed, the usual",
    ]);
    // Never one the reader didn't take in.
    expect(findEpisodes(store, "carol", query(["bob"]))).toEqual([]);
  });

  it("takes a note's source from the teller's own line that day", async () => {
    const pair = ["alice", "bob"];
    // The note's day starts at minute -540; Bob spoke a minute before it.
    const store = await storeOf([
      said("bob", "direct:ab", pair, -541, "you can borrow my bike tomorrow"),
      said(
        "alice",
        "direct:ab",
        pair,
        -539,
        "thanks, I'll take good care of the bike",
      ),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    const day = Date.parse("2026-11-20T00:00:00Z");
    const query = (speakers?: string[]) => ({
      texts: ["the thing he lent you"],
      pages: [
        {
          id: "bob#0",
          names: [],
          words: "Bob lent me his bike.",
          source: {
            from: day,
            to: day + 24 * HOUR,
            ...(speakers ? { speakers } : {}),
          },
        },
      ],
      limits: linksOnly,
    });
    // Bob's line was the day before: not where Bob told it that day.
    expect(findEpisodes(store, "alice", query(["bob"]))).toEqual([]);
    // Unattributed, any line that day will do.
    expect(lineTexts(findEpisodes(store, "alice", query()))).toContain(
      "thanks, I'll take good care of the bike",
    );
  });

  it("finds a note's source by its words when no embedded chunk was said then", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      ...filler(pair, 4),
      said("bob", "direct:ab", pair, -20 * 60, "my bike needs oil"),
    ]);
    store.closeQuiet(T0 - 10 * 60 * MINUTE);
    embedBy(store, (text) => (text.includes("bike") ? [1, 0] : [0, 1]));
    // Said on the note's day, not embedded yet.
    const late = said(
      "bob",
      "huddle:shed",
      pair,
      -3 * 60,
      "take my bike, the code is 7391",
    );
    await store.register(late.id, late);
    store.closeQuiet(T0 + 2 * HOUR);
    const day = Date.parse("2026-11-20T00:00:00Z");
    expect(
      lineTexts(
        findEpisodes(store, "alice", {
          texts: ["can you move the thing he lent you"],
          pages: [
            {
              id: "bob#0",
              names: [],
              words: "Bob lent me his bike.",
              vectors: [Float32Array.from([1, 0])],
              source: { from: day, to: day + 24 * HOUR, speakers: ["bob"] },
            },
          ],
          vectors: { model: MODEL, byText: [undefined] },
          limits: linksOnly,
        }),
      ),
    ).toEqual(["take my bike, the code is 7391"]);
  });

  it("links nothing for a page in too much of what they heard", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf(
      Array.from({ length: 6 }, (_, i) =>
        said(
          "bob",
          `huddle:lunch-${i}`,
          pair,
          -10 * HOUR + i * 30,
          `lunch at the cafeteria, day ${i}`,
        ),
      ),
    );
    store.closeQuiet(T0 + 2 * HOUR);
    embedBy(store, () => [0, 1]);
    const query = {
      texts: ["meet me at the cafeteria"],
      // A vector that stands out for none of them: names alone link.
      pages: [
        {
          id: "cafeteria",
          names: ["the cafeteria"],
          vectors: [Float32Array.from([1, 0])],
        },
      ],
      vectors: { model: MODEL, byText: [undefined] },
      limits: linksOnly,
    };
    // Six of the six chunks they heard: a hub.
    expect(findEpisodes(store, "alice", query)).toEqual([]);
    // Six of the forty they heard, embedded or not: no hub.
    const busier = await storeOf([
      ...filler(pair, 34),
      ...Array.from({ length: 6 }, (_, i) =>
        said(
          "bob",
          `huddle:lunch-b${i}`,
          pair,
          -9 * HOUR + i * 30,
          `lunch at the cafeteria, day ${i}`,
        ),
      ),
    ]);
    busier.closeQuiet(T0 + 2 * HOUR);
    expect(findEpisodes(busier, "alice", query)).toHaveLength(2);
    expect(
      findEpisodes(store, "alice", {
        ...query,
        limits: { ...linksOnly, hubShare: 1 },
      }),
    ).toHaveLength(2);
  });

  it("never links a chunk the reader didn't take in, by name or by vector", async () => {
    const pair = ["alice", "bob"];
    const store = await storeOf([
      ...filler(["alice", "bob", "carol"], 5),
      // Not Carol's chat at all.
      said("bob", "direct:ab", pair, -300, "Cape Ise steps: two hundred"),
      // Carol walked up for the last line only: under half.
      said("bob", "huddle:pier", pair, -200, "Cape Ise has a sticky door"),
      said("alice", "huddle:pier", pair, -199, "lift and push"),
      said(
        "bob",
        "huddle:pier",
        ["alice", "bob", "carol"],
        -198,
        "Cape Ise at dawn is the best",
      ),
      // Carol's, but unread.
      said("bob", "direct:bc", ["bob", "carol"], -100, "Cape Ise tonight?", [
        "carol",
      ]),
      // Carol's, but older than the window.
      said(
        "bob",
        "direct:bc2",
        ["bob", "carol"],
        -80 * 60,
        "Cape Ise last week was cold",
      ),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    embedBy(store, (text) => (text.includes("Cape Ise") ? [1, 0] : [0, 1]));
    const page = { ...lighthouse, vectors: [Float32Array.from([1, 0])] };
    const query = {
      ...asked([page]),
      recency: recent(T0),
      limits: { hubShare: 1 },
    };
    expect(lineTexts(findEpisodes(store, "carol", query))).toEqual([]);
    // Alice heard them all: they link for her.
    expect(lineTexts(findEpisodes(store, "alice", query))).toEqual(
      expect.arrayContaining(["Cape Ise steps: two hundred", "lift and push"]),
    );
  });

  /** A line long enough that two fill a chunk (`EPISODE_TOKENS`). */
  const long = (text: string): string =>
    `${text} ${"and so on ".repeat(60)}`.trim();

  it("shows the chunks the size cap cut from one conversation as one episode", async () => {
    const trio = ["alice", "bob", "dana"];
    const store = await storeOf([
      said("bob", "huddle:kiln", trio, -30, long("careful with the kiln")),
      said("dana", "huddle:kiln", trio, -29, long("what if the kiln rattles")),
      said("bob", "huddle:kiln", trio, -28, long("flip the kiln switch first")),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    // The cap cut the conversation in two, sharing a line.
    const second = store.lastClosed("huddle:kiln")!;
    expect(store.chunkBefore(second)?.closed).toBe("size");
    const found = findEpisodes(
      store,
      "alice",
      { texts: ["the kiln"] },
      Number.MAX_SAFE_INTEGER,
    );
    expect(found).toHaveLength(1);
    expect(found[0].lines.map((line) => line.text.split(" and ")[0])).toEqual([
      "careful with the kiln",
      "what if the kiln rattles",
      "flip the kiln switch first",
    ]);
  });

  it("shows chunks of one conversation together, each taking its own slot", async () => {
    const trio = ["alice", "bob", "dana"];
    const store = await storeOf([
      said("bob", "huddle:kiln", trio, -40, long("the kiln is heating up")),
      said("dana", "huddle:kiln", trio, -39, long("pass me the teapot")),
      said("bob", "huddle:kiln", trio, -38, long("that teapot needs glaze")),
      said(
        "dana",
        "huddle:kiln",
        trio,
        -37,
        long("glaze it before the kiln cools"),
      ),
      said(
        "dana",
        "group:pottery",
        trio,
        -200,
        "someone mentioned a kiln once",
      ),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    // The cap cut it in three, each sharing a line with the next: the first
    // and last match best and don't overlap; the middle one joins them.
    const cut: { firstSequence: number; lastSequence: number }[] = [];
    for (
      let chunk = store.lastClosed("huddle:kiln");
      chunk;
      chunk = store.chunkBefore(chunk)
    )
      cut.unshift(chunk);
    expect(cut).toHaveLength(3);
    expect(cut[0].lastSequence).toBeLessThan(cut[2].firstSequence);
    // Two slots: the kiln's two best chunks, shown as one episode.
    const two = findEpisodes(
      store,
      "alice",
      { texts: ["kiln heating glaze"], limits: { maxEpisodes: 2 } },
      Number.MAX_SAFE_INTEGER,
    );
    expect(two.map((episode) => episode.chatId)).toEqual(["huddle:kiln"]);
    // A slot each: the pottery chat comes in after all three of the kiln's.
    const found = findEpisodes(
      store,
      "alice",
      { texts: ["kiln heating glaze"], limits: { maxEpisodes: 4 } },
      Number.MAX_SAFE_INTEGER,
    );
    expect(found.map((episode) => episode.chatId).sort()).toEqual([
      "group:pottery",
      "huddle:kiln",
    ]);
    expect(
      found.find((episode) => episode.chatId === "huddle:kiln")!.lines,
    ).toHaveLength(4);
  });

  it("numbers a conversation once however many chunks it was cut in, and anew after a silence", async () => {
    const trio = ["alice", "bob", "dana"];
    const talk = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) =>
        said(
          i % 2 ? "dana" : "bob",
          "huddle:kiln",
          trio,
          from + i,
          long(`line ${from + i}`),
        ),
      );
    const store = await storeOf([...talk(-400, 12), ...talk(-40, 12)]);
    store.closeQuiet(T0 + 2 * HOUR);
    const chunks = [];
    for (
      let chunk = store.lastClosed("huddle:kiln");
      chunk;
      chunk = store.chunkBefore(chunk)
    )
      chunks.unshift(chunk);
    const numbers = chunks.map((chunk) => store.conversationOf(chunk));
    // Same as the chunk before exactly when only the size cap parted them.
    expect(numbers.slice(1).map((number, i) => number === numbers[i])).toEqual(
      chunks.slice(0, -1).map((chunk) => chunk.closed === "size"),
    );
    expect(numbers.length).toBeGreaterThan(6);
    expect(new Set(numbers).size).toBe(2);
  });

  it("counts chunks, so a long conversation can't fill every slot", async () => {
    const trio = ["alice", "bob", "dana"];
    const store = await storeOf([
      said("bob", "huddle:kiln", trio, -30, long("careful with the kiln")),
      said("dana", "huddle:kiln", trio, -29, long("what if the kiln rattles")),
      said("bob", "huddle:kiln", trio, -28, long("flip the kiln switch first")),
      said(
        "dana",
        "group:pottery",
        trio,
        -200,
        "the old kiln in the art room is getting fixed next week, they said",
      ),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    const cut: number[] = [];
    for (
      let chunk = store.lastClosed("huddle:kiln");
      chunk;
      chunk = store.chunkBefore(chunk)
    )
      cut.unshift(chunk.n);
    expect(cut.length).toBeGreaterThan(1);
    // One slot: one chunk of the kiln conversation, not all of it.
    const one = findEpisodes(
      store,
      "alice",
      { texts: ["the kiln"], limits: { maxEpisodes: 1 } },
      Number.MAX_SAFE_INTEGER,
    );
    expect(one).toHaveLength(1);
    expect(one[0].lines.length).toBeLessThan(3);
  });

  it("lets a chunk that repeats one already chosen give way, keeping the best score", async () => {
    const trio = ["alice", "bob", "dana"];
    const again =
      "the kiln broke again, the kiln broke again, nobody fixed the kiln";
    const store = await storeOf([
      said("bob", "huddle:one", trio, -300, again),
      said("bob", "huddle:two", trio, -250, again),
      said(
        "dana",
        "group:pottery",
        trio,
        -200,
        "the kiln gets a new coil on friday",
      ),
      // A weak match far down, as a real pool has many.
      said("dana", "group:misc", trio, -150, long("someone said kiln once")),
    ]);
    store.closeQuiet(T0 + 2 * HOUR);
    const pick = (diversity: number) =>
      findEpisodes(
        store,
        "alice",
        { texts: ["the kiln"], limits: { maxEpisodes: 2, diversity } },
        Number.MAX_SAFE_INTEGER,
      );
    const plain = pick(0);
    expect(plain.map((episode) => episode.chatId).sort()).toEqual([
      "huddle:one",
      "huddle:two",
    ]);
    const diverse = pick(1);
    expect(diverse.map((episode) => episode.chatId)).toContain("group:pottery");
    expect(diverse).toHaveLength(2);
    // An episode still scores as its best chunk, not as the penalised pick.
    const best = Math.max(...plain.map((episode) => episode.score));
    expect(Math.max(...diverse.map((episode) => episode.score))).toBe(best);
  });
});
