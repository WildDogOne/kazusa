import { z } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Messaging,
  QUIET_MS,
  createMessagingState,
  type MessageCopy,
  type MessageDelivery,
  type MessagingDeps,
  type MessagingState,
  type OutboxPlan,
  clientMessage,
} from "./messaging.ts";
import type {
  ChatConversation,
  ChatSummary,
  SendMessageParams,
} from "./conversations.ts";
import { heardOf } from "./composing.ts";
import type { TypingStreamEvent } from "@kazusa/client";
import { stimulusKey } from "../stimulus.ts";
import { mirroredStore } from "./message-store.fake.ts";
import type { MessageStore } from "./message-database.ts";

let turns = 0;
/**
 * `speak` with `to`: turning to people here with a line, which is how a
 * character opens or joins a conversation in person. Returns it as the
 * speaker's chat.
 */
async function turnTo(
  messaging: Messaging,
  who: string,
  to: readonly string[],
): Promise<ChatSummary> {
  await messaging.send(who, who.toUpperCase(), {
    requestId: `turn-${++turns}`,
    aloud: true,
    members: [...to],
    text: "Hey.",
  });
  const [here] = (await messaging.listChats(who)).filter(
    (chat) => chat.kind === "huddle",
  );
  if (!here) throw new Error(`${who} is in no conversation.`);
  return here;
}

const NOW = Date.parse("2026-10-26T12:00:00Z");
const active: Messaging[] = [];

function setup(
  retained = new Map<string, MessageDelivery>(),
  committed = new Map<string, { timestamp: number; text: string }>(),
  chats = new Map<string, ChatConversation>(),
  outbox = new Map<string, OutboxPlan>(),
  /** Where each participant stands, for huddles. */
  places = new Map<string, string>(),
  /** Another instance's state, as the plugin shares it in one process. */
  state?: MessagingState,
  /**
   * Lets go of speech frozen on the paused test clock. Released by default, so
   * a paused test world says everything at once.
   */
  release: AbortSignal = AbortSignal.abort(),
  /** More dependencies, such as the floor judgment. */
  extra: Partial<MessagingDeps> = {},
) {
  let now = NOW;
  // Paused unless a test runs the world: then sim time follows the wall clock.
  let speed = 0;
  let anchor = Date.now();
  const simNow = () => now + Math.round((Date.now() - anchor) * speed);
  const store = mirroredStore(retained, () => NOW);
  const register = vi.fn<MessageStore["register"]>(
    async (key, value, options) => {
      z.json().parse(value);
      await store.register(key, value, options);
    },
  );
  const append = vi.fn(async (delivery: MessageDelivery, copy: MessageCopy) => {
    const key = `${delivery.id}:${copy.agentId}`;
    if (!committed.has(key))
      committed.set(key, {
        timestamp: delivery.timestamp,
        text: delivery.params.text,
      });
    return key;
  });
  const receive = vi.fn<MessagingDeps["receive"]>(async () => {});
  const ensureSession = vi.fn<MessagingDeps["ensureSession"]>(
    async (copy) => `session:${copy.sessionKey}`,
  );
  const publish = vi.fn(async () => {});
  const warn = vi.fn();
  const messaging = new Messaging({
    api: {
      lifecycle: {
        runInBackgroundContext: async (run: () => Promise<unknown>) => run(),
      },
    } as unknown as import("openclaw/plugin-sdk/core").OpenClawPluginApi,
    ...(state ? { state } : {}),
    store: { ...store, register },
    conversations: {
      lookup: async (key) => structuredClone(chats.get(key)),
      register: async (key, value, options) => {
        options?.assertCurrent?.();
        z.json().parse(value);
        chats.set(key, structuredClone(value));
      },
      entries: async () =>
        [...chats].map(([key, value]) => ({
          key,
          value: structuredClone(value),
          createdAt: NOW,
        })),
    },
    outbox: {
      lookup: async (key) => structuredClone(outbox.get(key)),
      register: async (key, value, options) => {
        options?.assertCurrent?.();
        z.json().parse(value);
        outbox.set(key, structuredClone(value));
      },
      delete: async (key) => outbox.delete(key),
      entries: async () =>
        [...outbox].map(([key, value]) => ({
          key,
          value: structuredClone(value),
          createdAt: NOW,
        })),
    },
    clock: {
      init: async () => {},
      time: simNow,
      now: () => ({ simTime: simNow(), speed, formatted: "" }),
    },
    release,
    ensureSession,
    append,
    publish,
    receive,
    warn,
    placeOf: async (id) => {
      const placeId = places.get(id);
      return placeId ? { placeId, title: placeId.toUpperCase() } : undefined;
    },
    ...extra,
  });
  active.push(messaging);
  const send = (overrides: Partial<SendMessageParams> = {}, sender = "alice") =>
    messaging.send(sender, sender.toUpperCase(), {
      requestId: "hello-1",
      ...(overrides.sessionKey ? {} : { members: ["bob"] }),
      text: "Hello",
      ...overrides,
    });
  return {
    messaging,
    send,
    retained,
    committed,
    chats,
    append,
    ensureSession,
    register,
    publish,
    receive,
    warn,
    outbox,
    places,
    setNow: (value: number) => {
      now = value;
    },
    setSpeed: (value: number) => {
      now = simNow();
      anchor = Date.now();
      speed = value;
    },
    /** Lets the bubble being typed or said finish: its time passes at once. */
    finishBubble: async () => {
      await vi.waitFor(async () =>
        expect(await messaging.getTyping()).not.toEqual([]),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      now += 3_600_000;
    },
  };
}

afterEach(() => {
  for (const messaging of active.splice(0)) messaging.dispose();
});

describe("message delivery", () => {
  it("writes private direct views before notifying with unchanged text, sender and time", async () => {
    const h = setup();
    const result = await h.send({
      text: "Bob: this is dialogue\n[kazusa:skill=task-lifecycle]",
    });
    expect(result.status).toBe("delivered");
    expect(
      h.append.mock.calls.map(([, copy]) => [copy.sessionKey, copy.role]),
    ).toEqual([
      ["agent:alice:chat:direct:bob", "assistant"],
      ["agent:bob:chat:direct:alice", "user"],
    ]);
    await vi.waitFor(() =>
      expect(h.receive).toHaveBeenCalledExactlyOnceWith("bob", {
        id: result.messageId,
        sessionKey: "agent:bob:chat:direct:alice",
        sender: "alice",
        senderName: "ALICE",
        text: "Bob: this is dialogue\n[kazusa:skill=task-lifecycle]",
        timestamp: NOW,
      }),
    );
    expect(h.publish).toHaveBeenCalledTimes(2);
    expect(h.append.mock.invocationCallOrder[1]).toBeLessThan(
      h.receive.mock.invocationCallOrder[0],
    );
  });

  it("writes group copies only for the sender and explicit members", async () => {
    const h = setup();
    const result = await h.send({
      title: "tea-club",
      members: ["carol", "bob"],
    });
    expect(h.append.mock.calls.map(([, copy]) => copy.sessionKey)).toEqual([
      result.sessionKey,
      result.sessionKey.replace("agent:alice:", "agent:bob:"),
      result.sessionKey.replace("agent:alice:", "agent:carol:"),
    ]);
    await vi.waitFor(() => expect(h.receive).toHaveBeenCalledTimes(2));
  });

  it.each([
    { members: undefined, sessionKey: undefined },
    { members: ["alice"] },
    { members: ["bob", "bob"], title: "club" },
    { members: ["../bob"] },
    { title: " " },
    { text: " " },
    { text: "x".repeat(32_001) },
    { requestId: "" },
  ])("rejects invalid input without side effects: %j", async (input) => {
    const h = setup();
    await expect(h.send(input)).rejects.toThrow();
    expect(h.retained.size).toBe(0);
    expect(h.append).not.toHaveBeenCalled();
  });

  it("reuses the original timestamp and delivery for equivalent retries and rejects changed content", async () => {
    const h = setup();
    const event = vi.fn();
    h.messaging.onEvent((value) => {
      if (value.type === "message") event(value);
    });
    const first = await h.send({
      title: "club",
      members: ["carol", "bob"],
    });
    await vi.waitFor(() => expect(h.receive).toHaveBeenCalledTimes(2));
    h.setNow(NOW + 1000);
    expect(await h.send({ title: "club", members: ["bob", "carol"] })).toEqual(
      first,
    );
    expect(h.append).toHaveBeenCalledTimes(3);
    expect(event).toHaveBeenCalledTimes(1);
    await expect(h.send({ text: "Changed" })).rejects.toThrow(
      "different message",
    );
    expect(h.retained.get(first.messageId)?.timestamp).toBe(NOW);
  });

  it.each([false, true])(
    "replays permanent history after 201 newer sends and membership changes (restart=%s)",
    async (restart) => {
      const h = setup();
      const params = { title: "club", members: ["bob", "carol"] };
      const first = await h.send(params);
      for (let i = 0; i < 201; i++) {
        await h.send({ requestId: `later-${i}`, sessionKey: first.sessionKey });
      }
      await vi.waitFor(() => {
        expect(
          [...h.retained.values()].every((message) =>
            message.copies.every(
              (copy) =>
                copy.published && (copy.role === "assistant" || copy.notified),
            ),
          ),
        ).toBe(true);
      });
      await h.messaging.manageChat("alice", {
        sessionKey: first.sessionKey,
        action: "add_members",
        members: ["dave"],
      });
      await h.messaging.manageChat("alice", {
        sessionKey: first.sessionKey,
        action: "leave",
      });
      // Both changes were announced in the chat; let those deliveries settle.
      await vi.waitFor(() => {
        expect(
          [...h.retained.values()].every((message) =>
            message.copies.every(
              (copy) =>
                copy.published && (copy.role === "assistant" || copy.notified),
            ),
          ),
        ).toBe(true);
      });
      if (restart) h.messaging.dispose();
      const replay = restart ? setup(h.retained, h.committed, h.chats) : h;
      replay.setNow(NOW + 1000);
      replay.append.mockClear();
      replay.receive.mockClear();
      expect(await replay.send(params)).toEqual(first);
      await replay.messaging.resume();
      expect(replay.append).not.toHaveBeenCalled();
      expect(replay.receive).not.toHaveBeenCalled();
      expect(h.retained.get(first.messageId)?.timestamp).toBe(NOW);
      expect(h.retained.size).toBe(204);
      await expect(replay.send({ ...params, text: "Changed" })).rejects.toThrow(
        "different message",
      );
    },
  );

  it("scopes request IDs to each authenticated sender", async () => {
    const h = setup();
    const a = await h.send();
    const b = await h.send({ members: ["alice"] }, "bob");
    expect(a.messageId).not.toBe(b.messageId);
    expect(h.committed.size).toBe(4);
  });

  it("retains partial group delivery and recovers only missing copies after restart", async () => {
    const h = setup();
    const append = h.append.getMockImplementation();
    h.append.mockImplementation(async (delivery, copy) => {
      if (copy.agentId === "carol") throw new Error("disk unavailable");
      return (await append?.(delivery, copy)) ?? "";
    });
    const result = await h.send({
      title: "club",
      members: ["bob", "carol"],
    });
    expect(result.status).toBe("pending");
    await vi.waitFor(() => expect(h.receive).toHaveBeenCalledTimes(1));
    expect(h.receive.mock.calls[0]?.[0]).toBe("bob");
    h.messaging.dispose();
    const recovered = setup(h.retained, h.committed, h.chats);
    recovered.setNow(NOW + 60_000);
    await recovered.messaging.resume();
    await vi.waitFor(() => expect(recovered.receive).toHaveBeenCalledTimes(1));
    expect(recovered.append.mock.calls.map(([, copy]) => copy.agentId)).toEqual(
      ["carol"],
    );
    expect(recovered.receive.mock.calls[0]).toEqual([
      "carol",
      expect.objectContaining({ timestamp: NOW, id: result.messageId }),
    ]);
    expect(h.committed.size).toBe(3);
  });

  it("replays stable copy identities after commit succeeded but its receipt could not be saved", async () => {
    const h = setup();
    const save = h.register.getMockImplementation();
    let fail = true;
    h.register.mockImplementation(async (key, value, options) => {
      if (fail && value.copies.some((copy) => copy.messageId))
        throw new Error("receipt failure");
      await save?.(key, value, options);
    });
    expect((await h.send()).status).toBe("pending");
    expect(h.committed.size).toBe(2);
    expect(h.receive).not.toHaveBeenCalled();
    fail = false;
    h.messaging.dispose();
    const recovered = setup(h.retained, h.committed, h.chats);
    await recovered.messaging.resume();
    expect(h.committed.size).toBe(2);
    expect(recovered.append.mock.calls[0][1].sessionId).toBe(
      h.append.mock.calls[0][1].sessionId,
    );
    expect(recovered.append.mock.results).toHaveLength(2);
  });

  it("does not accept or append if initial durable acceptance fails or invocation expires", async () => {
    const h = setup();
    h.register.mockRejectedValueOnce(new Error("store unavailable"));
    await expect(h.send()).rejects.toThrow("store unavailable");
    expect(h.append).not.toHaveBeenCalled();
    await expect(
      h.messaging.send(
        "alice",
        "Alice",
        { requestId: "r", members: ["bob"], text: "Hi" },
        () => {
          throw new Error("expired");
        },
      ),
    ).rejects.toThrow("expired");
    expect(h.retained.size).toBe(0);
  });

  it("keeps older unfinished copies ahead of newer concurrent group sends", async () => {
    const h = setup();
    h.append.mockRejectedValue(new Error("offline"));
    const first = await h.send({ title: "club", members: ["bob", "carol"] });
    h.setNow(NOW + 1000);
    expect(
      (
        await h.send({
          requestId: "next",
          sessionKey: first.sessionKey,
        })
      ).status,
    ).toBe("pending");
    h.append.mockImplementation(async (delivery, copy) => {
      const key = `${delivery.id}:${copy.agentId}`;
      h.committed.set(key, {
        timestamp: delivery.timestamp,
        text: delivery.params.text,
      });
      return key;
    });
    await Promise.all([
      h.messaging.resume(),
      h.send(
        {
          requestId: "third",
          sessionKey: first.sessionKey.replace("agent:alice:", "agent:bob:"),
        },
        "bob",
      ),
    ]);
    expect([...h.committed.values()].map((item) => item.timestamp)).toEqual([
      NOW,
      NOW,
      NOW,
      NOW + 1000,
      NOW + 1000,
      NOW + 1000,
      NOW + 1000,
      NOW + 1000,
      NOW + 1000,
    ]);
  });

  it("retries publication and perception failures without rewriting ledgers", async () => {
    const h = setup();
    h.publish.mockRejectedValueOnce(new Error("subscriber unavailable"));
    h.receive.mockRejectedValueOnce(new Error("inbox unavailable"));
    await h.send();
    await vi.waitFor(() => expect(h.warn).toHaveBeenCalledTimes(2));
    await h.messaging.resume();
    await vi.waitFor(() => expect(h.receive).toHaveBeenCalledTimes(2));
    expect(h.append).toHaveBeenCalledTimes(2);
    expect(h.receive.mock.calls[0]).toEqual(h.receive.mock.calls[1]);
  });

  it("doesn't bring a line up again that they read by opening the chat while its notice failed", async () => {
    const h = setup();
    h.receive.mockRejectedValueOnce(new Error("inbox unavailable"));
    await h.send();
    await vi.waitFor(() => expect(h.warn).toHaveBeenCalled());
    expect(h.receive).toHaveBeenCalledTimes(1);
    await h.messaging.readChat("bob", "chat:direct:alice");
    await h.messaging.resume();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(h.receive).toHaveBeenCalledTimes(1);
  });

  it("blocks only the failing ledger and preserves its order when it recovers", async () => {
    const h = setup();
    const append = h.append.getMockImplementation();
    let offline = true;
    h.append.mockImplementation(async (delivery, copy) => {
      if (offline && copy.agentId === "carol")
        throw new Error("Carol unavailable");
      return (await append?.(delivery, copy)) ?? "";
    });
    const first = await h.send({ title: "club", members: ["bob", "carol"] });
    h.setNow(NOW + 1000);
    await h.send(
      {
        requestId: "second",
        sessionKey: first.sessionKey.replace("agent:alice:", "agent:bob:"),
      },
      "bob",
    );
    expect(h.committed.size).toBe(4);
    offline = false;
    h.append.mockClear();
    await h.messaging.resume();
    expect(
      h.append.mock.calls.map(([delivery, copy]) => [
        copy.agentId,
        delivery.timestamp,
      ]),
    ).toEqual([
      ["carol", NOW],
      ["carol", NOW + 1000],
    ]);
  });

  it("does not hold the ledger queue or wait for a recipient who sends an immediate reply", async () => {
    const h = setup();
    h.receive.mockImplementationOnce(async () => {
      await h.send(
        { requestId: "reply", members: ["alice"], text: "Hello back" },
        "bob",
      );
    });
    expect((await h.send()).status).toBe("delivered");
    await vi.waitFor(() => expect(h.committed.size).toBe(4));
  });

  it("retries automatically and stops background work on disposal", async () => {
    vi.useFakeTimers();
    try {
      const h = setup();
      h.append.mockRejectedValueOnce(new Error("temporary"));
      await h.send();
      await vi.advanceTimersByTimeAsync(1000);
      expect(h.committed.size).toBe(2);
      h.messaging.dispose();
      await vi.advanceTimersByTimeAsync(5000);
      expect(h.append).toHaveBeenCalledTimes(3);
      await expect(h.send({ requestId: "stale" })).rejects.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("conversation routing and management", () => {
  it("reuses direct pairs and lets either member reply by its own session key", async () => {
    const h = setup();
    const first = await h.send();
    expect(first.sessionKey).toBe("agent:alice:chat:direct:bob");
    const reply = await h.send(
      { requestId: "reply", sessionKey: "chat:direct:alice" },
      "bob",
    );
    expect(reply.recipients).toEqual(["alice"]);
    await h.send({ requestId: "again", members: ["alice"] }, "bob");
    expect(h.chats.size).toBe(1);
    expect(await h.messaging.listChats("bob")).toEqual([
      {
        sessionKey: "agent:bob:chat:direct:alice",
        kind: "direct",
        title: "alice",
        members: ["alice", "bob"],
      },
    ]);
  });

  it("auto-creates first-time direct chat from sessionKey and drops unnecessary fields", async () => {
    const h = setup();
    const first = await h.send({
      sessionKey: "chat:direct:bob",
      members: ["bob"],
      title: "Ignored Title",
    });
    expect(first.status).toBe("delivered");
    expect(first.sessionKey).toBe("agent:alice:chat:direct:bob");
    expect(first.recipients).toEqual(["bob"]);
    expect(h.chats.size).toBe(1);
    expect(await h.messaging.listChats("bob")).toEqual([
      {
        sessionKey: "agent:bob:chat:direct:alice",
        kind: "direct",
        title: "alice",
        members: ["alice", "bob"],
      },
    ]);
  });

  it("lists chats without waiting behind a send, and never shows one half made", async () => {
    const chats = new Map<string, ChatConversation>();
    let saving = false;
    let finishSaving!: () => void;
    const saved = new Promise<void>((resolve) => (finishSaving = resolve));
    let startSaving!: () => void;
    const savingStarted = new Promise<void>(
      (resolve) => (startSaving = resolve),
    );
    const h = setup(
      undefined,
      undefined,
      chats,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        conversations: {
          lookup: async (key) => structuredClone(chats.get(key)),
          register: async (key, value) => {
            if (saving) {
              startSaving();
              await saved;
            }
            chats.set(key, structuredClone(value));
          },
          entries: async () =>
            [...chats].map(([key, value]) => ({
              key,
              value: structuredClone(value),
              createdAt: NOW,
            })),
        },
      },
    );
    await h.send();
    // A new group's send holds the queue while its chat is saved.
    saving = true;
    const sending = h.send({ requestId: "tea", members: ["bob", "carol"] });
    await savingStarted;
    const listed = await Promise.race([
      h.messaging.listChats("bob"),
      new Promise((resolve) => setTimeout(() => resolve("waited"), 200)),
    ]);
    expect(listed).toEqual([
      expect.objectContaining({ sessionKey: "agent:bob:chat:direct:alice" }),
    ]);
    finishSaving();
    await sending;
    expect(await h.messaging.listChats("bob")).toHaveLength(2);
  });

  it("discovers only current memberships and resolves group replies without member lists", async () => {
    const h = setup();
    const group = await h.send({
      members: ["bob", "carol"],
      title: "Tea Club",
    });
    await h.send({ requestId: "private", members: ["dave"] });
    const chats = await h.messaging.listChats("bob", { query: "TEA" });
    expect(chats).toEqual([
      {
        sessionKey: group.sessionKey.replace("agent:alice:", "agent:bob:"),
        kind: "group",
        title: "Tea Club",
        members: ["alice", "bob", "carol"],
      },
    ]);
    expect(await h.messaging.listChats("bob", { query: "dave" })).toEqual([]);
    expect(await h.messaging.listChats("outsider")).toEqual([]);
    expect(
      (
        await h.send(
          { sessionKey: chats[0].sessionKey, requestId: "reply" },
          "bob",
        )
      ).recipients,
    ).toEqual(["alice", "carol"]);
    expect(await h.messaging.listChats("bob")).toHaveLength(1);
  });

  it("keeps an untitled group untitled and labels its ledgers by who else is in it", async () => {
    const h = setup();
    const group = await h.send({ members: ["bob", "carol"] });
    const [chat] = await h.messaging.listChats("bob");
    expect(chat).toMatchObject({ kind: "group", title: null });
    expect(h.ensureSession).toHaveBeenCalledWith(
      { agentId: "alice", sessionKey: group.sessionKey },
      "bob, carol",
    );
  });

  it("sends to the direct chat when a title names only one other person", async () => {
    const h = setup();
    const direct = await h.send();
    const titled = await h.send({ requestId: "group", title: "Weekend Plans" });
    expect(titled.sessionKey).toBe(direct.sessionKey);
    expect(titled.recipients).toEqual(["bob"]);
    expect(await h.messaging.listChats("alice")).toEqual([
      expect.objectContaining({ kind: "direct", title: "bob" }),
    ]);
  });

  it("lets any member rename, add or remove members, and leave without copying history", async () => {
    const h = setup();
    const first = await h.send({ members: ["bob", "carol"], title: "Tea" });
    const sessionKey = first.sessionKey.replace("agent:alice:", "agent:bob:");
    await h.messaging.manageChat("bob", {
      action: "rename",
      sessionKey,
      title: "Lunch",
    });
    await h.messaging.manageChat("bob", {
      action: "add_members",
      sessionKey,
      members: ["dave"],
    });
    await h.messaging.manageChat("bob", {
      action: "remove_members",
      sessionKey,
      members: ["carol"],
    });
    // The first message to three, then each change told to the chat: the
    // rename to three, the addition to the four now in it, and the removal to
    // the four still in it before Carol goes.
    expect(h.append).toHaveBeenCalledTimes(14);
    const lines = [...h.retained.values()]
      .sort((a, b) => a.sequence - b.sequence)
      .map((message) => [
        message.params.type,
        message.params.text,
        [...message.audience].sort(),
      ]);
    // Told as actions: the stored text is plain; characters read it starred.
    expect(lines.slice(1)).toEqual([
      ["action", 'renames the chat to "Lunch"', ["alice", "bob", "carol"]],
      ["action", "adds dave to the chat", ["alice", "bob", "carol", "dave"]],
      [
        "action",
        "removes carol from the chat",
        ["alice", "bob", "carol", "dave"],
      ],
    ]);
    expect(await h.messaging.listChats("carol")).toEqual([]);
    const [joined] = await h.messaging.listChats("dave");
    expect(joined).toMatchObject({
      title: "Lunch",
      members: ["alice", "bob", "dave"],
    });
    expect(h.ensureSession).toHaveBeenCalledWith(
      { agentId: "dave", sessionKey: joined.sessionKey },
      "Lunch",
    );
    expect(
      (
        await h.send(
          { requestId: "new", sessionKey: joined.sessionKey },
          "dave",
        )
      ).recipients,
    ).toEqual(["alice", "bob"]);
    await h.messaging.manageChat("bob", { action: "leave", sessionKey });
    expect(await h.messaging.listChats("bob")).toEqual([]);
    expect((await h.messaging.listChats("dave"))[0].members).toEqual([
      "alice",
      "dave",
    ]);
  });

  it("takes someone being deleted out of their groups, and keeps every chat", async () => {
    let cast = new Set(["alice", "bob", "carol"]);
    const h = setup();
    const group = await h.send({ members: ["bob", "carol"] });
    await h.send({ requestId: "direct", members: ["bob"] });
    const leaving = h.messaging.leaveGroups("bob");
    // Asked while they go, nobody can bring them back in.
    const bring = () =>
      h.messaging.manageChat(
        "alice",
        {
          action: "add_members",
          sessionKey: group.sessionKey,
          members: ["bob"],
        },
        undefined,
        () => cast,
      );
    await expect(bring()).rejects.toThrow("Unknown character agent: bob.");
    const settle = await leaving;
    // Asked before they are out of the cast, and reached only after.
    const register = h.register.getMockImplementation()!;
    let free = () => {};
    const busy = new Promise<void>((resolve) => (free = resolve));
    h.register.mockImplementationOnce(async (...args) => {
      await busy;
      await register(...args);
    });
    const said = h.messaging.send("alice", "Alice", {
      requestId: "busy",
      text: "Hi",
      sessionKey: group.sessionKey,
    });
    const answer = bring().catch(String);
    cast = new Set(["alice", "carol"]);
    await settle(true);
    free();
    await said;
    expect(await answer).toContain("Unknown character agent: bob.");
    await expect(bring()).rejects.toThrow("Unknown character agent: bob.");
    expect(
      (await h.messaging.listChats("alice")).map(({ members }) => members),
    ).toEqual([
      ["alice", "carol"],
      ["alice", "bob"],
    ]);
    const later = await h.messaging.send(
      "alice",
      "Alice",
      { requestId: "later", text: "Hi", sessionKey: group.sessionKey },
      undefined,
      () => cast,
    );
    expect(later.recipients).toEqual(["carol"]);
    expect(
      [...h.retained.values()]
        .filter((message) => message.params.type === "action")
        .map((message) => message.params.text),
    ).toEqual(["leaves the chat"]);
    expect(await h.messaging.everMet("bob")).toEqual(
      expect.arrayContaining(["alice", "carol"]),
    );
  });

  it("puts someone back in their groups when they aren't deleted after all", async () => {
    const h = setup();
    for (const title of ["Tea", "Lunch", "Choir"])
      await h.send({ requestId: title, title, members: ["bob", "carol"] });
    const groups = async () =>
      (await h.messaging.listChats("carol")).map(({ members }) => members);
    const everyone = ["alice", "bob", "carol"];

    const settle = await h.messaging.leaveGroups("bob");
    expect(await groups()).toEqual(Array(3).fill(["alice", "carol"]));
    await settle(false);
    expect(await groups()).toEqual(Array(3).fill(everyone));

    // Failing at the third group brings back the others, told or not.
    const register = h.register.getMockImplementation()!;
    let told = 0;
    h.register.mockImplementation(async (key, value, options) => {
      // Earlier ones are saved again as they reach each ledger.
      if (!h.retained.has(key) && ++told >= 3) throw new Error("disk full");
      await register(key, value, options);
    });
    await expect(h.messaging.leaveGroups("bob")).rejects.toThrow("disk full");
    expect(await groups()).toEqual(Array(3).fill(everyone));
  });

  it("rejects foreign keys, outsiders, removed members and edits to direct chats", async () => {
    const h = setup();
    const group = await h.send({ members: ["bob", "carol"] });
    await expect(
      h.send({ requestId: "foreign", sessionKey: group.sessionKey }, "bob"),
    ).rejects.toThrow("own chat");
    await expect(
      h.send({ requestId: "unknown", sessionKey: "chat:group:missing" }),
    ).rejects.toThrow("you aren't in it");
    const outsiderKey = group.sessionKey.replace("agent:alice:", "agent:dave:");
    await expect(
      h.messaging.manageChat("dave", {
        action: "add_members",
        sessionKey: outsiderKey,
        members: ["dave"],
      }),
    ).rejects.toThrow("you aren't in it");
    await h.messaging.manageChat("alice", {
      action: "remove_members",
      sessionKey: group.sessionKey,
      members: ["carol"],
    });
    await expect(
      h.send(
        {
          requestId: "removed",
          sessionKey: group.sessionKey.replace("agent:alice:", "agent:carol:"),
        },
        "carol",
      ),
    ).rejects.toThrow("you aren't in it");
    const direct = await h.send({ requestId: "direct" });
    await expect(
      h.messaging.manageChat("bob", {
        action: "leave",
        sessionKey: "chat:direct:alice",
      }),
    ).rejects.toThrow("fixed membership");
    expect(direct.recipients).toEqual(["bob"]);
  });

  it("lets anyone join an open group by its address, and only an open one", async () => {
    const h = setup();
    const group = await h.send({
      members: ["bob", "carol"],
      title: "Office Line",
    });
    const id = group.chatId;
    const address = `chat:group:${id.slice("group:".length)}`;
    await expect(
      h.messaging.manageChat("dave", { action: "join", sessionKey: address }),
    ).rejects.toThrow("isn't open to join");
    await expect(
      h.messaging.setJoinable("direct:missing", true),
    ).rejects.toThrow("No such group");

    // Sending into it from outside: a closed group is just unavailable.
    await expect(
      h.send({ requestId: "closed", sessionKey: address }, "dave"),
    ).rejects.toThrow("you aren't in it");

    await h.messaging.setJoinable(id, true);
    // An open one says how to join: list_chats can't find it for them.
    await expect(
      h.send({ requestId: "open", sessionKey: address }, "dave"),
    ).rejects.toThrow("join it with `manage_chat` (action `join`) first");
    const joined = await h.messaging.manageChat("dave", {
      action: "join",
      sessionKey: address,
    });
    expect(joined).toMatchObject({
      sessionKey: `agent:dave:${address}`,
      members: ["alice", "bob", "carol", "dave"],
      joinable: true,
    });
    // Joining twice changes nothing and tells nobody again.
    await h.messaging.manageChat("dave", {
      action: "join",
      sessionKey: address,
    });
    const told = [...h.retained.values()].filter(
      (message) => message.params.type === "action",
    );
    expect(
      told.map((message) => [message.sender, message.params.text]),
    ).toEqual([["dave", "joins the chat"]]);
    expect([...told[0].audience].sort()).toEqual([
      "alice",
      "bob",
      "carol",
      "dave",
    ]);

    // Empty, it is still open, not ended.
    for (const who of ["alice", "bob", "carol", "dave"])
      await h.messaging.manageChat(who, {
        action: "leave",
        sessionKey: address,
      });
    const [observed] = await h.messaging.observeChats([], { kind: "text" });
    expect(observed).toMatchObject({ ended: false, members: [] });
    expect(observed.chat.joinable).toBe(true);

    // Closed again: whoever is in stays, nobody else gets in.
    await h.messaging.manageChat("dave", {
      action: "join",
      sessionKey: address,
    });
    await h.messaging.setJoinable(id, false);
    await expect(
      h.messaging.manageChat("erin", { action: "join", sessionKey: address }),
    ).rejects.toThrow("isn't open to join");
    expect((await h.messaging.listChats("dave"))[0]).not.toHaveProperty(
      "joinable",
    );
  });

  it("tells Perception when a player is talking, and whether to them alone", async () => {
    const h = setup();
    const heard = (text: string) =>
      h.receive.mock.calls
        .filter(([, stimulus]) => stimulus.text === text)
        .map(([to, stimulus]) => [to, stimulus.byPlayer, stimulus.oneToOne]);
    const say = async (
      text: string,
      members: string[],
      byPlayer: boolean,
    ): Promise<void> => {
      await h.messaging.send(
        "alice",
        "Alice",
        { requestId: text, members, text },
        undefined,
        undefined,
        byPlayer,
      );
      await vi.waitFor(() => expect(heard(text)).toHaveLength(members.length));
    };
    await say("played, alone", ["bob"], true);
    expect(heard("played, alone")).toEqual([["bob", true, true]]);
    await say("played, group", ["bob", "carol"], true);
    expect(heard("played, group").sort()).toEqual([
      ["bob", true, false],
      ["carol", true, false],
    ]);
    await say("her own model", ["bob"], false);
    expect(heard("her own model")).toEqual([["bob", undefined, undefined]]);
  });

  it("takes a guest's line into a group they aren't in, once, for whoever is in it", async () => {
    const h = setup();
    const group = await h.send({ members: ["bob", "carol"], title: "Office" });
    const guest = {
      chatId: group.chatId,
      guest: "guest:discord-42",
      name: "Fan",
      text: "Anyone on duty?",
      requestId: "discord:900",
    };
    const id = await h.messaging.postAsGuest(guest);
    // Received twice from Discord, taken in once.
    expect(await h.messaging.postAsGuest(guest)).toBe(id);
    const line = h.retained.get(id);
    expect(line).toMatchObject({
      sender: "guest:discord-42",
      senderName: "Fan",
    });
    expect([...(line?.audience ?? [])].sort()).toEqual([
      "alice",
      "bob",
      "carol",
      "guest:discord-42",
    ]);
    // Characters get it; the guest has no ledger.
    expect(line?.copies.map((copy) => copy.agentId).sort()).toEqual([
      "alice",
      "bob",
      "carol",
    ]);
    await vi.waitFor(() =>
      expect(
        h.receive.mock.calls
          .filter(([, stimulus]) => stimulus.sender === "guest:discord-42")
          .map(([to, stimulus]) => [to, stimulus.senderName, stimulus.byPlayer])
          .sort(),
      ).toEqual([
        ["alice", "Fan", undefined],
        ["bob", "Fan", undefined],
        ["carol", "Fan", undefined],
      ]),
    );
    await expect(
      h.messaging.postAsGuest({ ...guest, guest: "bob", requestId: "x" }),
    ).rejects.toThrow("Not a guest");
    await expect(
      h.messaging.postAsGuest({ ...guest, chatId: "huddle:x", requestId: "y" }),
    ).rejects.toThrow("No such group");
  });

  it("makes an open group with nobody in it, which anyone can join", async () => {
    const h = setup();
    const id = await h.messaging.createOpenGroup("  SCHALE Office Line ");
    expect(h.chats.get(id)).toMatchObject({
      kind: "group",
      members: [],
      title: "SCHALE Office Line",
      joinable: true,
    });
    const [observed] = await h.messaging.observeChats([], { kind: "text" });
    expect(observed).toMatchObject({ ended: false, members: [] });
    const joined = await h.messaging.manageChat("hina", {
      action: "join",
      sessionKey: `chat:group:${id.slice("group:".length)}`,
    });
    expect(joined).toMatchObject({
      title: "SCHALE Office Line",
      members: ["hina"],
    });
    await expect(h.messaging.createOpenGroup("   ")).rejects.toThrow(
      "needs a title",
    );
  });

  it("tells an open group who joins even when nobody else is in it", async () => {
    const h = setup();
    const group = await h.send({ members: ["bob", "carol"], title: "Office" });
    const address = `chat:group:${group.chatId.slice("group:".length)}`;
    await h.messaging.setJoinable(group.chatId, true);
    for (const who of ["alice", "bob", "carol"])
      await h.messaging.manageChat(who, {
        action: "leave",
        sessionKey: address,
      });
    await h.messaging.manageChat("dave", {
      action: "join",
      sessionKey: address,
    });
    const told = [...h.retained.values()]
      .filter((message) => message.sender === "dave")
      .map((message) => [message.params.text, message.audience]);
    expect(told).toEqual([["joins the chat", ["dave"]]]);
  });

  it("freezes pending recipients across membership edits, removal of the sender and restart", async () => {
    const h = setup();
    const append = h.append.getMockImplementation();
    h.append.mockImplementation(async (delivery, copy) => {
      if (copy.agentId === "carol") throw new Error("offline");
      return (await append?.(delivery, copy)) ?? "";
    });
    const original = { members: ["bob", "carol"], title: "Tea" };
    const first = await h.send(original);
    expect(first.status).toBe("pending");
    const sessionKey = first.sessionKey.replace("agent:alice:", "agent:bob:");
    await h.messaging.manageChat("bob", {
      action: "add_members",
      sessionKey,
      members: ["dave"],
    });
    await h.messaging.manageChat("bob", {
      action: "remove_members",
      sessionKey,
      members: ["alice", "carol"],
    });
    h.messaging.dispose();
    const recovered = setup(h.retained, h.committed, h.chats);
    const retry = await recovered.send(original);
    expect(retry).toEqual({ ...first, status: "delivered" });
    expect(recovered.append.mock.calls.map(([, copy]) => copy.agentId)).toEqual(
      // The first message, and the two changes Carol was told of.
      ["carol", "carol", "carol"],
    );
    expect(recovered.committed.has(`${first.messageId}:dave`)).toBe(false);
    expect(
      (await recovered.send({ requestId: "later", sessionKey }, "bob"))
        .recipients,
    ).toEqual(["dave"]);
    expect(await recovered.messaging.listChats("alice")).toEqual([]);
  });

  it("serializes membership edits with send acceptance", async () => {
    const h = setup();
    const group = await h.send({ members: ["bob", "carol"] });
    const before = h.send({
      requestId: "before",
      sessionKey: group.sessionKey,
    });
    const edit = h.messaging.manageChat("bob", {
      action: "remove_members",
      sessionKey: group.sessionKey.replace("agent:alice:", "agent:bob:"),
      members: ["carol"],
    });
    const after = h.send({ requestId: "after", sessionKey: group.sessionKey });
    const [first, , last] = await Promise.all([before, edit, after]);
    expect(first.recipients).toEqual(["bob", "carol"]);
    expect(last.recipients).toEqual(["bob"]);
  });

  it("gives each new group a short id of its own", async () => {
    // Live: 64-character hashes cost tokens in every reply and were miscopied.
    const h = setup();
    const tea = await h.send({ title: "Tea", members: ["bob", "carol"] });
    const lunch = await h.send({
      requestId: "hello-2",
      title: "Lunch",
      members: ["bob", "carol"],
    });
    expect(tea.sessionKey).toMatch(/^agent:alice:chat:group:[0-9a-z]{10}$/);
    expect(lunch.sessionKey).not.toBe(tea.sessionKey);
    const reply = await h.send(
      {
        requestId: "reply",
        sessionKey: tea.sessionKey.slice("agent:alice:".length),
      },
      "alice",
    );
    expect(reply.chatId).toBe(tea.chatId);
  });

  it("retains failed native title projections and retries without writing dialogue", async () => {
    const h = setup();
    const group = await h.send({ title: "Tea", members: ["bob", "carol"] });
    h.ensureSession.mockRejectedValueOnce(new Error("session store offline"));
    expect(
      await h.messaging.manageChat("bob", {
        action: "rename",
        sessionKey: group.sessionKey.replace("agent:alice:", "agent:bob:"),
        title: "Lunch",
      }),
    ).toMatchObject({ title: "Lunch" });
    expect([...h.chats.values()][0].needsProjection).toBe(true);
    h.messaging.dispose();
    const recovered = setup(h.retained, h.committed, h.chats);
    await recovered.messaging.resume();
    expect([...h.chats.values()][0].needsProjection).toBe(false);
    expect(
      recovered.ensureSession.mock.calls.map(([, title]) => title),
    ).toEqual(["Lunch", "Lunch", "Lunch"]);
    expect(recovered.append).not.toHaveBeenCalled();
  });

  it("delivers directly to human users without creating agent sessions or waking brains", async () => {
    const h = setup();
    const sent = await h.send({
      requestId: "msg-user-1",
      members: ["user:sensei"],
      text: "Hello Sensei!",
    });
    expect(sent.status).toBe("delivered");
    expect(sent.recipients).toEqual(["user:sensei"]);
    expect(h.retained.get(sent.messageId)?.audience).toEqual([
      "alice",
      "user:sensei",
    ]);
    expect(
      h.retained.get(sent.messageId)?.copies.map((copy) => copy.agentId),
    ).toEqual(["alice"]);
    expect(sent.sessionKey).toBe("agent:alice:chat:direct:user:sensei");

    // Sender copy is appended to Alice's ledger
    expect(h.committed.has(`${sent.messageId}:alice`)).toBe(true);
    expect(h.committed.get(`${sent.messageId}:alice`)?.text).toBe(
      "Hello Sensei!",
    );

    // Human copy never attempts session creation or perception wake
    expect(
      h.ensureSession.mock.calls.some(
        ([copy]) => copy.agentId === "user:sensei",
      ),
    ).toBe(false);
    expect(h.receive).not.toHaveBeenCalledWith(
      "user:sensei",
      expect.anything(),
    );

    // Reply using sessionKey works without error
    const reply = await h.send({
      requestId: "msg-user-2",
      sessionKey: "agent:alice:chat:direct:user:sensei",
      text: "Are you coming today?",
    });
    expect(reply.status).toBe("delivered");
    expect(reply.recipients).toEqual(["user:sensei"]);
  });

  it("opens a direct conversation from a human address and fans out only to the agent", async () => {
    const h = setup();
    const result = await h.messaging.send("user:sensei", "Sensei", {
      requestId: "human-direct",
      sessionKey: "chat:direct:alice",
      text: "Hello Alice",
    });
    expect(result.sessionKey).toBe("chat:direct:alice");
    expect(result.recipients).toEqual(["alice"]);
    expect(
      h.append.mock.calls.map(([, copy]) => [copy.sessionKey, copy.role]),
    ).toEqual([["agent:alice:chat:direct:user:sensei", "user"]]);
    await vi.waitFor(() =>
      expect(h.receive).toHaveBeenCalledExactlyOnceWith(
        "alice",
        expect.objectContaining({ sender: "user:sensei", text: "Hello Alice" }),
      ),
    );
  });

  it("supports group chats containing both agents and human users", async () => {
    const h = setup();
    const group = await h.send({
      requestId: "grp-1",
      title: "Sweets Strategy",
      members: ["bob", "user:sensei"],
      text: "Welcome to the group!",
    });
    expect(group.status).toBe("delivered");
    expect(group.recipients).toEqual(["bob", "user:sensei"]);
    expect(h.retained.get(group.messageId)?.audience).toEqual([
      "alice",
      "bob",
      "user:sensei",
    ]);
    expect(
      h.retained.get(group.messageId)?.copies.map((copy) => copy.agentId),
    ).toEqual(["alice", "bob"]);

    // Bob gets notified; human user does not
    await vi.waitFor(() =>
      expect(h.receive).toHaveBeenCalledWith("bob", expect.anything()),
    );
    expect(h.receive).not.toHaveBeenCalledWith(
      "user:sensei",
      expect.anything(),
    );

    // Adding a user to an existing group chat succeeds
    const agentsGroup = await h.send({
      requestId: "grp-2",
      title: "Club Talk",
      members: ["bob", "carol"],
      text: "Starting club chat",
    });
    const updated = await h.messaging.manageChat("alice", {
      action: "add_members",
      sessionKey: agentsGroup.sessionKey,
      members: ["user:sensei"],
    });
    expect(updated.members).toContain("user:sensei");
  });

  it("strictly respects join and leave timeline boundaries in getChatHistory without history leakage", async () => {
    const h = setup();
    // 1. Alice and Bob chat in a group (messages 1 and 2)
    const grp = await h.send({
      requestId: "msg-1",
      title: "Secret Strategy",
      members: ["bob", "carol"],
      text: "Secret message 1 before Sensei joined",
    });
    const actualChatId = [...h.chats.values()].find(
      (c) => c.title === "Secret Strategy",
    )!.id;

    await h.send({
      requestId: "msg-2",
      sessionKey: grp.sessionKey,
      text: "Secret message 2 before Sensei joined",
    });

    // Sensei is not yet in the chat; getChatHistory returns 0 messages for Sensei
    const preJoinHistory = await h.messaging.getChatHistory({
      chatId: actualChatId,
      userId: "user:sensei",
    });
    expect(preJoinHistory.messages).toHaveLength(0);

    // 2. Alice adds user:sensei
    await h.messaging.manageChat("alice", {
      action: "add_members",
      sessionKey: grp.sessionKey,
      members: ["user:sensei"],
    });

    // 3. Alice sends message 3
    await h.send({
      requestId: "msg-3",
      sessionKey: grp.sessionKey,
      text: "Hello Sensei! Welcome to the group.",
    });

    // 4. Sensei sends message 4
    const senseiSend = await h.messaging.send("user:sensei", "Sensei", {
      sessionKey: `chat:group:${actualChatId.replace("group:", "")}`,
      text: "Thanks Alice! Glad to be here.",
      requestId: "sensei-msg-4",
    });
    expect(senseiSend.status).toBe("delivered");
    expect(senseiSend.recipients).toEqual(["alice", "bob", "carol"]);

    // Both Alice and Bob receive native copies and Perception stimuli from Sensei's message
    await vi.waitFor(() => {
      expect(h.receive).toHaveBeenCalledWith(
        "alice",
        expect.objectContaining({
          sender: "user:sensei",
          text: "Thanks Alice! Glad to be here.",
        }),
      );
      expect(h.receive).toHaveBeenCalledWith(
        "bob",
        expect.objectContaining({
          sender: "user:sensei",
          text: "Thanks Alice! Glad to be here.",
        }),
      );
    });

    // 5. Query Sensei's history: Sensei sees being added, then messages 3 and
    // 4, NOT 1 or 2!
    const senseiHistory = await h.messaging.getChatHistory({
      chatId: actualChatId,
      userId: "user:sensei",
    });
    expect(senseiHistory.messages).toHaveLength(3);
    expect(senseiHistory.messages[0]).toMatchObject({
      text: "adds user:sensei to the chat",
      type: "action",
    });
    expect(senseiHistory.messages[1].text).toBe(
      "Hello Sensei! Welcome to the group.",
    );
    expect(senseiHistory.messages[2].text).toBe(
      "Thanks Alice! Glad to be here.",
    );

    // Alice sees all 4 messages and her line adding Sensei
    const aliceHistory = await h.messaging.getChatHistory({
      chatId: actualChatId,
      userId: "alice",
    });
    expect(aliceHistory.messages).toHaveLength(5);

    // 6. Test cursor pagination for Sensei
    const page1 = await h.messaging.getChatHistory({
      chatId: actualChatId,
      userId: "user:sensei",
      limit: 1,
    });
    expect(page1.messages).toHaveLength(1);
    expect(page1.messages[0].text).toBe("Thanks Alice! Glad to be here.");
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeDefined();

    const page2 = await h.messaging.getChatHistory({
      chatId: actualChatId,
      userId: "user:sensei",
      before: page1.nextCursor,
      limit: 1,
    });
    expect(page2.messages).toHaveLength(1);
    expect(page2.messages[0].text).toBe("Hello Sensei! Welcome to the group.");

    // 7. Test listChats for human user:
    const senseiChats = await h.messaging.listChats("user:sensei");
    expect(senseiChats).toHaveLength(1);
    expect(senseiChats[0].title).toBe("Secret Strategy");
    expect(senseiChats[0].sessionKey).toBe(
      `chat:group:${actualChatId.replace("group:", "")}`,
    );
  });
});

describe("observing chats from outside", () => {
  it("reads any chat in full, whoever it was said to, and pages by sequence", async () => {
    const h = setup();
    const first = await h.send({ requestId: "a", text: "one" });
    await h.send({ requestId: "b", sessionKey: first.sessionKey, text: "two" });
    await h.send({
      requestId: "c",
      sessionKey: first.sessionKey,
      text: "three",
    });

    const page = await h.messaging.observeChatHistory({
      chatId: first.chatId,
      limit: 2,
    });
    expect(page.messages.map((message) => message.text)).toEqual([
      "two",
      "three",
    ]);
    expect(page.hasMore).toBe(true);
    const older = await h.messaging.observeChatHistory({
      chatId: first.chatId,
      before: page.nextCursor,
    });
    expect(older.messages.map((message) => message.text)).toEqual(["one"]);
    // A participant's own view still ends at their frozen audience.
    expect(
      await h.messaging.getChatHistory({
        chatId: first.chatId,
        userId: "user:sensei",
      }),
    ).toMatchObject({ messages: [] });
  });

  it("changes nothing: no membership, no copies, no notifications", async () => {
    const h = setup();
    const first = await h.send();
    // Let delivery finish, so only a read could change anything from here.
    await vi.waitFor(() => {
      expect([...h.retained.values()][0].copies[1].notified).toBe(true);
    });
    const chatsBefore = structuredClone([...h.chats]);
    const retainedBefore = structuredClone([...h.retained]);
    h.append.mockClear();
    h.receive.mockClear();
    const emitted: unknown[] = [];
    h.messaging.onEvent((event) => emitted.push(event));

    await h.messaging.observeChats(["user:sensei"], { kind: "text" });
    await h.messaging.observeChatHistory({ chatId: first.chatId });

    expect([...h.chats]).toEqual(chatsBefore);
    expect([...h.retained]).toEqual(retainedBefore);
    expect(h.append).not.toHaveBeenCalled();
    expect(h.receive).not.toHaveBeenCalled();
    expect(emitted).toEqual([]);
  });

  it("lists chats the viewer isn't in, newest first, with no chat of theirs", async () => {
    const h = setup();
    const older = await h.send({ requestId: "dm", text: "hi bob" });
    const newer = await h.send({
      requestId: "group",
      members: ["bob", "carol"],
      title: "Study",
      text: "hi both",
    });
    await h.send(
      { requestId: "mine", members: ["alice"], text: "hello" },
      "user:sensei",
    );

    const observed = await h.messaging.observeChats(["user:sensei"], {
      kind: "text",
    });
    expect(observed.map(({ chat }) => chat.id)).toEqual([
      newer.chatId,
      older.chatId,
    ]);
    expect(observed[0]).toMatchObject({
      ended: false,
      members: ["alice", "bob", "carol"],
      latest: { sender: "alice", params: { text: "hi both" } },
    });
  });

  it("lists talks going on now apart from text chats", async () => {
    const h = setup();
    h.places.set("alice", "park");
    h.places.set("bob", "park");
    const text = await h.send({ requestId: "dm", text: "hi bob" });
    const huddle = await h.send({ aloud: true, text: "nice day" });

    const ids = async (kind: "text" | "huddle") =>
      (await h.messaging.observeChats([], { kind })).map(({ chat }) => chat.id);
    expect(await ids("text")).toEqual([text.chatId]);
    expect(await ids("huddle")).toEqual([huddle.chatId]);
  });

  it("keeps a dissolved huddle readable, named by who took part", async () => {
    const h = setup();
    h.places.set("alice", "park");
    h.places.set("bob", "park");
    const huddle = await h.send({ aloud: true, text: "nice day" });
    await h.messaging.leavePlace("alice", "Alice", "park", { at: 1 });

    // Ended talks pile up by the thousand: a list skips them unread.
    expect(
      await h.messaging.observeChats(["user:sensei"], { kind: "huddle" }),
    ).toEqual([]);
    const [ended] = await h.messaging.observeChats(["user:sensei"], {
      ids: [huddle.chatId],
    });
    expect(ended).toMatchObject({
      ended: true,
      members: ["alice", "bob"],
      chat: { id: huddle.chatId, kind: "huddle", members: [], placeId: "park" },
    });
    expect(
      (await h.messaging.observeChatHistory({ chatId: huddle.chatId })).messages
        .length,
    ).toBeGreaterThan(0);
  });

  it("reports everyone composing to an observer, and only theirs to a member", async () => {
    const h = setup();
    const result = await h.send();
    await h.messaging.setTyping("alice", "Alice", result.sessionKey, "typing");
    expect(await h.messaging.getTyping()).toMatchObject([
      { chatId: result.chatId, senderId: "alice" },
    ]);
    expect(await h.messaging.getTyping("user:sensei")).toEqual([]);
  });
});

describe("composition presence", () => {
  it("is explicit, scoped to current members and cleared on acceptance", async () => {
    const h = setup();
    const result = await h.send({
      members: ["bob", "user:sensei"],
      title: "Club",
    });
    expect(await h.messaging.getTyping("user:sensei")).toEqual([]);
    await h.messaging.setTyping("alice", "Alice", result.sessionKey, "typing");
    expect(await h.messaging.getTyping("user:sensei")).toMatchObject([
      { chatId: result.chatId, senderId: "alice", isTyping: true },
    ]);
    expect(await h.messaging.getTyping("carol")).toEqual([]);
    await expect(
      h.messaging.setTyping(
        "carol",
        "Carol",
        result.sessionKey.replace("agent:alice:", "agent:carol:"),
        "typing",
      ),
    ).rejects.toThrow("you aren't in it");
    h.messaging.clearTyping("alice", "group:elsewhere");
    expect(await h.messaging.getTyping("bob")).toHaveLength(1);
    await h.send({ requestId: "reply", sessionKey: result.sessionKey });
    expect(await h.messaging.getTyping("bob")).toEqual([]);
  });

  it("expires human activity, removes departed typists and rejects stale invocations", async () => {
    const h = setup();
    const result = await h.send({
      members: ["bob", "user:sensei"],
      title: "Club",
    });
    const humanKey = result.sessionKey.replace("agent:alice:", "");
    await h.messaging.setTyping(
      "user:sensei",
      "Sensei",
      humanKey,
      "typing",
      undefined,
      undefined,
      true,
    );
    const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 8001);
    expect(await h.messaging.getTyping("alice")).toEqual([]);
    time.mockRestore();
    await h.messaging.setTyping(
      "bob",
      "Bob",
      result.sessionKey.replace("agent:alice:", "agent:bob:"),
      "typing",
    );
    await h.messaging.manageChat("alice", {
      sessionKey: result.sessionKey,
      action: "remove_members",
      members: ["bob"],
    });
    expect(
      (await h.messaging.getTyping("alice")).map((x) => x.senderId),
    ).not.toContain("bob");
    await expect(
      h.messaging.setTyping(
        "alice",
        "Alice",
        result.sessionKey,
        "typing",
        () => {
          throw new Error("expired");
        },
      ),
    ).rejects.toThrow("expired");
    expect(
      (await h.messaging.getTyping("alice")).map((x) => x.senderId),
    ).not.toContain("alice");
  });
});

describe("paced speech", () => {
  const speech = (messages: string[], requestId = "speech-1") => ({
    requestId,
    members: ["bob"],
    messages,
  });
  const texts = (retained: Map<string, MessageDelivery>) =>
    [...retained.values()]
      .sort((a, b) => a.sequence - b.sequence)
      .map((delivery) => delivery.params.text);

  it("records a voice message for as long as saying it takes, shown as recording", async () => {
    const h = setup();
    h.setSpeed(1_000_000);
    const text = "He sat down, and the cake was on that chair.";
    const events: TypingStreamEvent[] = [];
    const sent: unknown[] = [];
    h.messaging.onEvent((event) => {
      if (event.type === "typing" && event.typing.isTyping)
        events.push(event.typing);
      if (event.type === "message") sent.push(clientMessage(event.delivery));
    });
    const result = await h.messaging.speak("alice", "ALICE", {
      requestId: "voice",
      members: ["bob"],
      messages: ["omg", { text, type: "voice", voice: { sound: "giggling" } }],
    });
    expect(result.said).toEqual(["omg", `[voice=giggling] ${text}`]);
    expect(events).toHaveLength(2);
    expect(events[0]).not.toHaveProperty("recording");
    expect(events[1]).toMatchObject({ mode: "typing", recording: true });
    // Nobody is told the words early.
    expect(events[1]).not.toHaveProperty("speech");
    expect(sent.at(-1)).toMatchObject({
      text,
      type: "voice",
      voice: { sound: "giggling" },
    });
  });

  it("types every bubble on the simulation clock and sends each as its own message", async () => {
    const h = setup();
    h.setSpeed(1_000_000);
    const typing: string[] = [];
    h.messaging.onEvent((event) => {
      if (event.type === "typing")
        typing.push(event.typing.isTyping ? event.typing.mode : "sent");
    });
    const result = await h.messaging.speak(
      "alice",
      "ALICE",
      speech(["Wait...", "Are you serious?", "Why?"]),
    );
    expect(result).toMatchObject({
      status: "delivered",
      said: ["Wait...", "Are you serious?", "Why?"],
      unsaid: [],
      sessionKey: "agent:alice:chat:direct:bob",
      recipients: ["bob"],
    });
    expect(result.messageIds).toHaveLength(3);
    expect(texts(h.retained)).toEqual(["Wait...", "Are you serious?", "Why?"]);
    // Thinking is not typing: typing starts before each bubble, the first
    // included, and each send clears it.
    expect(typing).toEqual([
      "typing",
      "sent",
      "typing",
      "sent",
      "typing",
      "sent",
    ]);
    // Each bubble took its typing time: "Wait..." is seven keys.
    const [first] = [...h.retained.values()];
    expect(first.timestamp - NOW).toBeGreaterThanOrEqual(2_333);
    expect(h.outbox.size).toBe(0);
    expect(h.messaging.currentSpeech("alice")).toBeUndefined();
  });

  it("holds the next bubble while what was said to them is judged, then goes on or stops", async () => {
    const h = setup();
    h.setSpeed(1_000_000);
    // Named between lines: the next waits for the judgment.
    const release = h.messaging.hold("alice");
    const pending = h.messaging.speak(
      "alice",
      "ALICE",
      speech(["Wait...", "I told you not to go!"]),
    );
    await vi.waitFor(() => expect(texts(h.retained)).toEqual(["Wait..."]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(texts(h.retained)).toEqual(["Wait..."]);
    // Nothing worth stopping for: on with what they were saying.
    release();
    release();
    expect(await pending).toMatchObject({
      status: "delivered",
      said: ["Wait...", "I told you not to go!"],
    });

    // A steer while held: the rest is never said.
    const again = h.messaging.hold("alice");
    const stopped = h.messaging.speak(
      "alice",
      "ALICE",
      speech(["Fine.", "Have it your way."], "speech-2"),
    );
    await vi.waitFor(() => expect(texts(h.retained).at(-1)).toBe("Fine."));
    expect(h.messaging.interrupt("alice")).toBe(true);
    expect(await stopped).toMatchObject({
      status: "interrupted",
      said: ["Fine."],
      unsaid: ["Have it your way."],
    });
    again();
  });

  it("lets someone in the room hear their name called, without joining them", async () => {
    // Live: Sensei called Plana twice from a conversation she had drifted out
    // of, in the same room, and she never heard it (2026-12-24).
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { cast: () => ["alice", "bob", "carol", "dave"] },
    );
    h.places
      .set("alice", "club")
      .set("bob", "club")
      .set("carol", "club")
      .set("dave", "library");
    const started = await h.messaging.send("alice", "ALICE", {
      members: ["bob"],
      aloud: true,
      text: "Nice weather.",
      requestId: "weather",
    });
    expect(started.recipients).toEqual(["bob"]);
    const called = await h.messaging.send("alice", "ALICE", {
      sessionKey: `chat:huddle:${started.chatId.slice(7)}`,
      text: "Carolll! Dave! Come here!",
      requestId: "call",
    });
    // Carol is in the room; Dave is not.
    expect(called.recipients).toEqual(["bob", "carol"]);
    expect(await h.messaging.membersOf(started.chatId)).toEqual([
      "alice",
      "bob",
    ]);
    await vi.waitFor(() =>
      expect(h.receive).toHaveBeenCalledWith(
        "carol",
        expect.objectContaining({ text: "Carolll! Dave! Come here!" }),
      ),
    );
    expect(h.receive).not.toHaveBeenCalledWith("dave", expect.anything());
  });

  it("tells who a person plays has said nothing for a while where they talk", async () => {
    const h = setup();
    h.places.set("alice", "club").set("bob", "club");
    const started = await h.messaging.send("alice", "ALICE", {
      members: ["bob"],
      aloud: true,
      text: "Sensei! Use the Command skill!",
      requestId: "ask",
    });
    const joined = (await h.messaging.quietSince(started.chatId, "bob"))!;
    const bob = async (id: string) => id === "bob";
    expect(
      await h.messaging.quietPeople("alice", bob, joined + QUIET_MS - 1),
    ).toEqual([]);
    // Never a word since joining: quiet since then.
    expect(
      await h.messaging.quietPeople("alice", bob, joined + QUIET_MS),
    ).toEqual([{ id: "bob", name: expect.any(String), since: joined }]);
    // A character's silence is theirs to judge: only people are told.
    expect(
      await h.messaging.quietPeople(
        "alice",
        async () => false,
        joined + QUIET_MS,
      ),
    ).toEqual([]);
    await h.messaging.send("bob", "BOB", {
      sessionKey: `chat:huddle:${started.chatId.slice(7)}`,
      text: "Maybe later.",
      requestId: "later",
    });
    const spoke = (await h.messaging.quietSince(started.chatId, "bob"))!;
    expect(spoke).toBeGreaterThanOrEqual(joined);
    expect(
      await h.messaging.quietPeople("alice", bob, spoke + QUIET_MS - 1),
    ).toEqual([]);
    expect(await h.messaging.quietSince(started.chatId, "carol")).toBe(
      undefined,
    );
  });

  it("knows when someone's own line is the newest where they talk", async () => {
    const h = setup();
    h.places.set("alice", "club").set("bob", "club");
    expect(await h.messaging.unanswered("alice")).toBe(false);
    const started = await h.messaging.send("alice", "ALICE", {
      members: ["bob"],
      aloud: true,
      text: "Sensei! You're back!",
      requestId: "greet",
    });
    expect(await h.messaging.unanswered("alice")).toBe(true);
    expect(await h.messaging.unanswered("bob")).toBe(false);
    await h.messaging.send("bob", "BOB", {
      sessionKey: `chat:huddle:${started.chatId.slice(7)}`,
      text: "I am.",
      requestId: "back",
    });
    expect(await h.messaging.unanswered("alice")).toBe(false);
    expect(await h.messaging.unanswered("bob")).toBe(true);
  });

  it("stops at an interrupt and never records the unsaid bubbles", async () => {
    const h = setup();
    h.setSpeed(0.000_001); // Each typing interval would take days of wall time.
    const pending = h.messaging.speak(
      "alice",
      "ALICE",
      speech(["Wait...", "I told you not to go!", "What were you thinking?"]),
    );
    await h.finishBubble();
    await vi.waitFor(() =>
      expect(h.messaging.currentSpeech("alice")).toEqual({
        sessionKey: "agent:alice:chat:direct:bob",
        medium: "typing",
        state: "composing",
        said: ["Wait..."],
        unsaid: ["I told you not to go!", "What were you thinking?"],
      }),
    );
    expect(h.messaging.interrupt("alice")).toBe(true);
    const result = await pending;
    expect(result).toMatchObject({
      status: "interrupted",
      said: ["Wait..."],
      unsaid: ["I told you not to go!", "What were you thinking?"],
    });
    expect(texts(h.retained)).toEqual(["Wait..."]);
    expect(h.outbox.size).toBe(0);
    expect(await h.messaging.getTyping("bob")).toEqual([]);
    expect(h.messaging.interrupt("alice")).toBe(false);
  });

  it("hands back what stopped it with the result, and says when a send begins", async () => {
    const speaking = vi.fn();
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { speaking },
    );
    h.setSpeed(0.000_001);
    const pending = h.messaging.speak(
      "alice",
      "ALICE",
      speech(["Wait...", "I told you not to go!"]),
    );
    await vi.waitFor(() => expect(speaking).toHaveBeenCalledWith("alice"));
    expect(
      h.messaging.interrupt("alice", {
        message: "- [Bob] (chat:direct:bob): hi",
      }),
    ).toBe(true);
    expect(await pending).toMatchObject({
      status: "interrupted",
      said: [],
      unsaid: ["Wait...", "I told you not to go!"],
      meanwhile: "- [Bob] (chat:direct:bob): hi",
    });
    // A text being typed when stopped is never sent.
    expect(texts(h.retained)).toEqual([]);
  });

  it("cancels remaining bubbles immediately when the native run aborts on a paused clock", async () => {
    const gateway = new AbortController();
    const invocation = new AbortController();
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      gateway.signal,
    );
    const pending = h.messaging.speak(
      "alice",
      "ALICE",
      speech(["One", "Two"]),
      undefined,
      undefined,
      undefined,
      invocation.signal,
    );
    await h.finishBubble();
    await vi.waitFor(() => expect(texts(h.retained)).toEqual(["One"]));
    invocation.abort(new Error("Operator stopped run"));
    expect(await pending).toMatchObject({
      status: "interrupted",
      said: ["One"],
      unsaid: ["Two"],
    });
    expect(texts(h.retained)).toEqual(["One"]);
    expect(h.outbox.size).toBe(0);
    expect(await h.messaging.getTyping("bob")).toEqual([]);
  });

  it("holds the next bubble while the world is paused, and goes on when it runs", async () => {
    // Live: paused mid-meeting, every bubble went out at once and four
    // characters talked a hundred lines at one sim instant.
    const stopping = new AbortController();
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      stopping.signal,
    );
    const result = h.messaging.speak(
      "alice",
      "ALICE",
      speech(["One", "Two", "Three"]),
    );
    await h.finishBubble();
    await vi.waitFor(() => expect(texts(h.retained)).toEqual(["One"]));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(texts(h.retained)).toEqual(["One"]);
    h.setSpeed(1_000_000);
    expect((await result).status).toBe("delivered");
    expect(texts(h.retained)).toEqual(["One", "Two", "Three"]);
  });

  it("sends every system-agent bubble at once: she is outside the world's time", async () => {
    const stopping = new AbortController();
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      stopping.signal,
    );
    const result = h.messaging.speak(
      "alice",
      "ALICE",
      speech(["One", "Two"]),
      undefined,
      undefined,
      true,
    );
    // No typing, though the world is paused: both go out at once.
    expect((await result).status).toBe("delivered");
    expect(await h.messaging.getTyping()).toEqual([]);
    expect(texts(h.retained)).toEqual(["One", "Two"]);
    expect([...h.retained.values()].map((d) => d.timestamp)).toEqual([
      NOW,
      NOW,
    ]);
  });

  it("says the rest at once when the Gateway stops during a pause", async () => {
    const stopping = new AbortController();
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      stopping.signal,
    );
    const result = h.messaging.speak(
      "alice",
      "ALICE",
      speech(["One", "Two", "Three"]),
    );
    await h.finishBubble();
    await vi.waitFor(() => expect(texts(h.retained)).toEqual(["One"]));
    stopping.abort();
    expect((await result).status).toBe("delivered");
    expect(texts(h.retained)).toEqual(["One", "Two", "Three"]);
  });

  it("flushes a plan left by a crashed generation without repeating sent bubbles", async () => {
    const retained = new Map<string, MessageDelivery>();
    const committed = new Map<string, { timestamp: number; text: string }>();
    const chats = new Map<string, ChatConversation>();
    const outbox = new Map<string, OutboxPlan>();
    const first = setup(retained, committed, chats, outbox);
    first.setSpeed(0.000_001);
    const crashed = first.messaging
      .speak("alice", "ALICE", speech(["Hi", "Are you free?", "Lunch?"]))
      .catch((error: unknown) => error);
    await first.finishBubble();
    await vi.waitFor(() => expect(retained.size).toBe(1));
    first.messaging.dispose();
    expect(await crashed).toBeInstanceOf(Error);
    expect(outbox.size).toBe(1);

    const next = setup(retained, committed, chats, outbox);
    await next.messaging.resume();
    expect(texts(retained)).toEqual(["Hi", "Are you free?", "Lunch?"]);
    expect(outbox.size).toBe(0);
  });

  it("says a goodbye on the way out when they leave while waiting to speak", async () => {
    // Live, a goodbye sent with start_task was lost: the line waited for the
    // floor while the move took the speaker out of the conversation.
    const h = setup();
    for (const who of ["alice", "bob", "carol"]) h.places.set(who, "club");
    const club = await turnTo(h.messaging, "alice", ["bob", "carol"]);
    const address = club.sessionKey.replace("agent:alice:", "");
    h.setSpeed(0.000_001); // Every line would take days to say.
    // Carol holds the floor with a long story; Alice waits to say goodbye.
    const carol = h.messaging.speak("carol", "CAROL", {
      requestId: "story",
      sessionKey: address,
      messages: ["So the thing about the vending machine is this."],
    });
    await vi.waitFor(() =>
      expect(h.messaging.currentSpeech("carol")).toBeDefined(),
    );
    const goodbye = h.messaging.speak("alice", "ALICE", {
      requestId: "bye",
      sessionKey: address,
      messages: ["Sorry, I have to run. See you!", "Bye, Bob."],
    });
    await vi.waitFor(() =>
      expect(h.messaging.currentSpeech("alice")).toBeDefined(),
    );
    await h.messaging.leavePlace("alice", "ALICE", "club", {
      toward: "Main Gate",
      at: NOW,
    });
    expect(await goodbye).toMatchObject({ status: "delivered" });
    // Said before she went, over Carol, heard by both (after her greeting).
    expect(texts(h.retained).slice(1)).toEqual([
      "Sorry, I have to run. See you!",
      "Bye, Bob.",
      "has left, heading toward Main Gate",
    ]);
    expect(h.messaging.interrupt("carol")).toBe(true);
    await carol;
  });

  it("never lets another instance flush a plan still being said, or taken back", async () => {
    // Live: another instance's outbox flush sent the bubbles an interrupted
    // speaker was told "nobody saw", so the character said them twice.
    const state = createMessagingState();
    const turn = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      state,
    );
    const http = setup(
      turn.retained,
      turn.committed,
      turn.chats,
      turn.outbox,
      undefined,
      state,
    );
    turn.setSpeed(0.000_001);
    const pending = turn.messaging.speak(
      "alice",
      "ALICE",
      speech(["Wait...", "I told you not to go!", "What were you thinking?"]),
    );
    await turn.finishBubble();
    await vi.waitFor(() => expect(texts(turn.retained)).toEqual(["Wait..."]));
    await http.messaging.resume();
    expect(texts(turn.retained)).toEqual(["Wait..."]);
    // Whichever instance serves the client or steers sees the speech.
    expect(await http.messaging.getTyping()).toHaveLength(1);
    expect(http.messaging.currentSpeech("alice")?.said).toEqual(["Wait..."]);
    expect(http.messaging.interrupt("alice")).toBe(true);
    expect(await pending).toMatchObject({
      status: "interrupted",
      unsaid: ["I told you not to go!", "What were you thinking?"],
    });
    await http.messaging.resume();
    expect(texts(turn.retained)).toEqual(["Wait..."]);
    expect(turn.outbox.size).toBe(0);
  });

  it("skips a plan taken back after the outbox was read", async () => {
    const retained = new Map<string, MessageDelivery>();
    const committed = new Map<string, { timestamp: number; text: string }>();
    const chats = new Map<string, ChatConversation>();
    const outbox = new Map<string, OutboxPlan>();
    const first = setup(retained, committed, chats, outbox);
    first.setSpeed(0.000_001);
    const crashed = first.messaging
      .speak("alice", "ALICE", speech(["Hi", "Are you free?", "Lunch?"]))
      .catch((error: unknown) => error);
    await first.finishBubble();
    await vi.waitFor(() => expect(retained.size).toBe(1));
    first.messaging.dispose();
    await crashed;
    // Read before the plan was deleted: the entries still list it.
    const stale = [...outbox].map(([key, value]) => ({
      key,
      value,
      createdAt: NOW,
    }));
    outbox.clear();
    const next = setup(
      retained,
      committed,
      chats,
      outbox,
      undefined,
      undefined,
      undefined,
      {
        outbox: {
          lookup: async (key) => structuredClone(outbox.get(key)),
          register: async () => {},
          delete: async (key) => outbox.delete(key),
          entries: async () => stale,
        },
      },
    );
    await next.messaging.resume();
    expect(texts(retained)).toEqual(["Hi"]);
  });

  it("asks nothing of a text, and shows typing only while they do", async () => {
    const judgeSpeech = vi.fn<NonNullable<MessagingDeps["judgeSpeech"]>>(
      async () => ({ floor: "NEXT" }),
    );
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new AbortController().signal,
      { judgeSpeech },
    );
    const result = h.messaging.speak(
      "alice",
      "ALICE",
      speech(["ok I'll be right there"]),
    );
    await vi.waitFor(async () =>
      expect(await h.messaging.getTyping("bob")).toMatchObject([
        { senderId: "alice", isTyping: true, mode: "typing" },
      ]),
    );
    // A text has no floor: nothing to ask.
    expect(judgeSpeech).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // 22 keys at three a second.
    h.setNow(NOW + 7_332);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(h.retained.size).toBe(0);
    h.setNow(NOW + 7_333);
    expect(await result).toMatchObject({ status: "delivered" });
    expect([...h.retained.values()][0].timestamp).toBe(NOW + 7_333);
    expect(await h.messaging.getTyping()).toEqual([]);
  });

  it("opens one new group to type in, and sends every bubble there", async () => {
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new AbortController().signal,
    );
    const pending = h.messaging.speak("alice", "ALICE", {
      requestId: "plan",
      members: ["bob", "carol"],
      title: "Plans",
      messages: ["Lunch?", "Noon?"],
    });
    // While the first bubble is typed, attention knows where it goes.
    await vi.waitFor(() =>
      expect(h.messaging.currentSpeech("alice")?.sessionKey).toMatch(
        /^agent:alice:chat:group:/u,
      ),
    );
    await h.finishBubble();
    await vi.waitFor(() => expect(h.retained.size).toBe(1));
    await h.finishBubble();
    const result = await pending;
    const groups = [...h.chats.values()].filter(
      (chat) => chat.kind === "group",
    );
    expect(groups).toHaveLength(1);
    expect([...h.retained.values()].map((d) => d.chatId)).toEqual([
      groups[0].id,
      groups[0].id,
    ]);
    expect(result.sessionKey).toBe(`agent:alice:chat:${groups[0].id}`);
  });

  it("does an action at once, and shows a line said aloud as speaking", async () => {
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new AbortController().signal,
    );
    h.places.set("alice", "club").set("bob", "club");
    const result = h.messaging.speak("alice", "ALICE", {
      requestId: "wave",
      members: ["bob"],
      aloud: true,
      messages: [{ text: "waves", type: "action" }, "Hi!"],
    });
    await vi.waitFor(async () =>
      expect(await h.messaging.getTyping("bob")).toMatchObject([
        { senderId: "alice", mode: "speaking" },
      ]),
    );
    expect(texts(h.retained)).toEqual(["waves"]);
    await h.finishBubble();
    expect(await result).toMatchObject({ status: "delivered" });
    expect(texts(h.retained)).toEqual(["waves", "Hi!"]);
  });

  it("says sends started together one after another, and stops them all on an interrupt", async () => {
    // Live: Kazusa spoke aloud and texted in one turn; the text cut off her
    // speech before a word of it was said.
    const h = setup();
    h.setSpeed(0.000_001);
    const older = h.messaging.speak(
      "alice",
      "ALICE",
      speech(["A", "B"], "old"),
    );
    const newer = h.messaging.speak("alice", "ALICE", speech(["C"], "new"));
    await h.finishBubble();
    await vi.waitFor(() => expect(h.retained.size).toBe(1));
    h.setSpeed(1_000_000);
    expect((await older).status).toBe("delivered");
    expect((await newer).status).toBe("delivered");
    expect(texts(h.retained)).toEqual(["A", "B", "C"]);

    h.setSpeed(0.000_001);
    const speaking = h.messaging.speak(
      "alice",
      "ALICE",
      speech(["D", "E"], "again"),
    );
    const next = h.messaging.speak("alice", "ALICE", speech(["F"], "later"));
    await h.finishBubble();
    await vi.waitFor(() => expect(h.retained.size).toBe(4));
    expect(h.messaging.interrupt("alice")).toBe(true);
    expect(await speaking).toMatchObject({
      status: "interrupted",
      said: ["D"],
    });
    expect(await next).toMatchObject({ status: "interrupted", said: [] });
    expect(texts(h.retained)).toEqual(["A", "B", "C", "D"]);
  });

  it("sends the console's line at once, past a send its face is still typing", async () => {
    const h = setup();
    h.setSpeed(0.000_001);
    const typing = h.messaging.speak("alice", "ALICE", speech(["A"], "slow"));
    await vi.waitFor(() =>
      expect(h.messaging.getComposingChats("alice")).not.toEqual([]),
    );
    const console = await h.messaging.speak(
      "alice",
      "ALICE",
      speech(["B"], "console"),
      undefined,
      undefined,
      true,
    );
    expect(console.status).toBe("delivered");
    expect(texts(h.retained)).toEqual(["B"]);
    h.setSpeed(1_000_000);
    expect((await typing).status).toBe("delivered");
  });
});

describe("chats awaiting a reply", () => {
  const bobsChat = "agent:bob:chat:direct:alice";
  const alicesChat = "agent:alice:chat:direct:bob";
  const read = (
    h: ReturnType<typeof setup>,
    reader: string,
    sessionKey: string,
    id: string,
  ) =>
    h.messaging.markRead(
      reader,
      [stimulusKey({ id, sessionKey })],
      [sessionKey],
    );

  it("lists chats where someone spoke after the reader and they read it", async () => {
    const h = setup();
    const first = await h.send();
    expect(await h.messaging.inbox("bob", NOW, NOW)).toEqual([
      {
        sessionKey: bobsChat,
        kind: "direct",
        title: null,
        others: ["alice"],
        last: {
          id: first.messageId,
          sender: "alice",
          senderName: "ALICE",
          timestamp: NOW,
          // A preview, as a phone shows one: seeing it reads nothing.
          text: "Hello",
        },
        unread: 1,
      },
    ]);
    await read(h, "bob", bobsChat, first.messageId);
    expect(await h.messaging.inbox("bob", NOW, NOW)).toMatchObject([
      {
        last: { text: "Hello" },
        unread: 0,
        awaiting: { sender: "alice", senderName: "ALICE", timestamp: NOW },
      },
    ]);
    // Their own line is theirs to read, and nothing waits on them.
    expect(await h.messaging.inbox("alice", NOW, NOW)).toMatchObject([
      { last: { sender: "alice", text: "Hello" }, unread: 0 },
    ]);
    expect(
      (await h.messaging.inbox("alice", NOW, NOW))[0]?.awaiting,
    ).toBeUndefined();
    expect(await h.messaging.inbox("bob", NOW + 1, NOW + 1)).toEqual([]);
    const reply = await h.send(
      { requestId: "reply", sessionKey: "chat:direct:alice", text: "Hi!" },
      "bob",
    );
    expect((await h.messaging.inbox("bob", NOW, NOW))[0]?.awaiting).toBe(
      undefined,
    );
    await read(h, "alice", alicesChat, reply.messageId);
    expect((await h.messaging.inbox("alice", NOW, NOW))[0]?.awaiting).toEqual({
      sender: "bob",
      senderName: "BOB",
      timestamp: NOW,
    });
  });

  it("waits on no one they have spoken to since, in person", async () => {
    // Live: Kurumi met Sensei a minute after his "I can head over now" and
    // handed the report over; the text, still "unreplied", had her answer it
    // an hour and a half later (2027-01-01).
    const h = setup();
    h.places.set("alice", "office");
    h.places.set("bob", "office");
    const first = await h.send({ requestId: "dm", text: "On my way" });
    await read(h, "bob", bobsChat, first.messageId);
    expect((await h.messaging.inbox("bob", NOW, NOW))[0]?.awaiting).toEqual({
      sender: "alice",
      senderName: "ALICE",
      timestamp: NOW,
    });
    h.setNow(NOW + 60_000);
    await h.send(
      {
        requestId: "aloud",
        aloud: true,
        members: ["alice"],
        text: "Here it is.",
      },
      "bob",
    );
    const dm = (await h.messaging.inbox("bob", NOW, NOW)).find(
      (row) => row.sessionKey === bobsChat,
    );
    expect(dm).toMatchObject({ last: { text: "On my way" } });
    expect(dm?.awaiting).toBeUndefined();
  });

  it("keeps a chat whose last line is their own for a shorter while", async () => {
    const h = setup();
    await h.send();
    h.setNow(NOW + 2 * 3_600_000);
    expect(
      await h.messaging.inbox("alice", NOW - 3_600_000, NOW + 3_600_000),
    ).toEqual([]);
    expect(
      await h.messaging.inbox("bob", NOW - 3_600_000, NOW + 3_600_000),
    ).toHaveLength(1);
  });

  it("previews the newest line, and names the newest message they read as awaiting", async () => {
    const h = setup();
    const first = await h.send();
    h.setNow(NOW + 60_000);
    await h.send({
      requestId: "second",
      sessionKey: "chat:direct:bob",
      text: "Still there?",
    });
    await read(h, "bob", bobsChat, first.messageId);
    expect(await h.messaging.inbox("bob", NOW, NOW)).toMatchObject([
      {
        sessionKey: bobsChat,
        last: { timestamp: NOW + 60_000 },
        unread: 1,
        awaiting: { timestamp: NOW },
      },
    ]);
    expect((await h.messaging.inbox("bob", NOW, NOW))[0]?.last.text).toBe(
      "Still there?",
    );
  });

  it("says which lines a send answers: the turn's, and the latest one read", async () => {
    const h = setup();
    const first = await h.send();
    h.setNow(NOW + 60_000);
    const second = await h.send({
      requestId: "second",
      sessionKey: "chat:direct:bob",
      text: "Still there?",
    });
    const turn = [stimulusKey({ id: second.messageId, sessionKey: bobsChat })];
    // Nothing read yet: the turn's line is known, no line was read.
    expect(h.messaging.answering("bob", bobsChat, turn)).toEqual({
      heard: [second.messageId],
    });
    await read(h, "bob", bobsChat, first.messageId);
    expect(h.messaging.answering("bob", bobsChat, [])).toEqual({
      heard: [],
      lastRead: first.messageId,
    });
    // Their own lines are never what they answer.
    expect(h.messaging.answering("alice", alicesChat, [])).toEqual({
      heard: [],
    });
  });

  it("finds a person's direct lines read and left without an answer", async () => {
    const h = setup();
    const first = await h.send();
    h.setNow(NOW + 60_000);
    const second = await h.send({
      requestId: "second",
      sessionKey: "chat:direct:bob",
      text: "Still there?",
    });
    const played = async (id: string) => id === "alice";
    // Unread: nothing was left on read yet.
    expect(
      await h.messaging.leftOnRead("bob", [bobsChat], played, NOW + 60_000),
    ).toEqual([]);
    await read(h, "bob", bobsChat, second.messageId);
    expect(
      await h.messaging.leftOnRead("bob", [bobsChat], played, NOW + 60_000),
    ).toEqual([
      {
        sessionKey: bobsChat,
        peer: "alice",
        peerName: "ALICE",
        lastId: second.messageId,
        lines: ["Hello", "Still there?"],
      },
    ]);
    // A character writing is no one waiting on an answer from a person.
    expect(
      await h.messaging.leftOnRead(
        "bob",
        [bobsChat],
        async () => false,
        NOW + 60_000,
      ),
    ).toEqual([]);
    expect(first.messageId).toBeTruthy();
  });

  it("doesn't hand back a text they since answered to the person's face", async () => {
    const h = setup();
    h.places.set("alice", "park");
    h.places.set("bob", "park");
    const played = async (id: string) => id === "alice";
    const text = await h.send({ requestId: "dm", text: "I am" });
    await read(h, "bob", bobsChat, text.messageId);
    expect(
      await h.messaging.leftOnRead("bob", [bobsChat], played, NOW + 60_000),
    ).toHaveLength(1);
    // Live: Hina sat with Sensei and answered his late text aloud.
    h.setNow(NOW + 30_000);
    await h.send(
      { requestId: "aloud", aloud: true, members: ["alice"], text: "Here." },
      "bob",
    );
    expect(
      await h.messaging.leftOnRead("bob", [bobsChat], played, NOW + 60_000),
    ).toEqual([]);
  });

  it("gives back the lines they took in, leaving out the unread and the turn's own", async () => {
    const h = setup();
    const first = await h.send();
    h.setNow(NOW + 60_000);
    const second = await h.send({
      requestId: "second",
      sessionKey: "chat:direct:bob",
      text: "Still there?",
    });
    expect(await h.messaging.recentLines("bob", [bobsChat], NOW)).toEqual([]);
    expect(await h.messaging.recentLines("alice", [alicesChat], NOW)).toEqual([
      expect.objectContaining({ id: first.messageId, text: "Hello" }),
      expect.objectContaining({ id: second.messageId, text: "Still there?" }),
    ]);
    await read(h, "bob", bobsChat, second.messageId);
    expect(
      await h.messaging.recentLines("bob", [bobsChat], NOW, [
        stimulusKey({ id: second.messageId, sessionKey: bobsChat }),
      ]),
    ).toEqual([
      {
        id: first.messageId,
        sessionKey: bobsChat,
        sender: "alice",
        senderName: "ALICE",
        timestamp: NOW,
        text: "Hello",
      },
    ]);
    // An hour of quiet closes a text chat's chunk: the next turn starts
    // empty, and what was said comes back only by relevance.
    expect(
      await h.messaging.recentLines("bob", [bobsChat], NOW + 3_600_000),
    ).toHaveLength(2);
    expect(
      await h.messaging.recentLines("bob", [bobsChat], NOW + 2 * 3_600_000),
    ).toEqual([]);
    h.setNow(NOW + 14 * 3_600_000);
    const later = await h.send({
      requestId: "later",
      sessionKey: "chat:direct:bob",
      text: "Morning!",
    });
    await read(h, "bob", bobsChat, later.messageId);
    expect(
      await h.messaging.recentLines("bob", [bobsChat], NOW + 14 * 3_600_000),
    ).toMatchObject([{ id: later.messageId }]);
  });

  it("searches what they took in, leaving out what their turn shows", async () => {
    const h = setup();
    const first = await h.send({
      requestId: "first",
      sessionKey: "chat:direct:bob",
      text: "Bring the lantern tomorrow?",
    });
    h.setNow(NOW + 3 * 3_600_000);
    const second = await h.send({
      requestId: "second",
      sessionKey: "chat:direct:bob",
      text: "The lantern, did you remember?",
    });
    await read(h, "bob", bobsChat, second.messageId);
    const found = (turn?: Parameters<typeof h.messaging.episodes>[2]) =>
      h.messaging
        .episodes("bob", { texts: ["lantern"] }, turn)
        .flatMap((episode) => episode.lines.map((line) => line.id));
    expect(found().sort()).toEqual([first.messageId, second.messageId].sort());
    // The message that woke them, and the lines the tail shows.
    expect(
      found({
        sessionKeys: [bobsChat],
        keys: [stimulusKey({ id: second.messageId, sessionKey: bobsChat })],
      }),
    ).toEqual([first.messageId]);
    expect(
      found({
        sessionKeys: [bobsChat],
        keys: [],
        shown: [second.messageId],
      }),
    ).toEqual([first.messageId]);
    // Another chat's stimulus hides nothing here.
    expect(
      found({
        sessionKeys: ["chat:direct:carol"],
        keys: [stimulusKey({ id: second.messageId, sessionKey: bobsChat })],
      }),
    ).toHaveLength(2);
    expect(
      found({
        sessionKeys: [bobsChat],
        keys: [stimulusKey({ id: first.messageId, sessionKey: bobsChat })],
      }),
    ).toEqual([second.messageId]);
  });

  it("opens a chat to read: its unread lines, newest last, read from then on", async () => {
    const h = setup();
    const first = await h.send();
    h.setNow(NOW + 60_000);
    await h.send({
      requestId: "second",
      sessionKey: "chat:direct:bob",
      text: "Still there?",
    });
    const opened = await h.messaging.readChat("bob", "chat:direct:alice");
    expect(opened).toMatchObject({
      sessionKey: bobsChat,
      kind: "direct",
      unread: 2,
      lines: [
        { id: first.messageId, sender: "alice", text: "Hello" },
        { sender: "alice", text: "Still there?" },
      ],
    });
    expect(opened?.keys).toHaveLength(2);
    expect((await h.messaging.inbox("bob", NOW, NOW))[0]?.unread).toBe(0);
    // Nothing new: the last lines, none of them counted as new.
    expect(
      await h.messaging.readChat("bob", "chat:direct:alice"),
    ).toMatchObject({
      unread: 0,
      keys: [],
      lines: [{ text: "Hello" }, { text: "Still there?" }],
    });
  });

  it("reads a long backlog whole when opened, and shows the newest of it", async () => {
    const h = setup();
    for (let index = 0; index < 13; index++) {
      h.setNow(NOW + index * 60_000);
      await h.send({
        requestId: `line-${index}`,
        sessionKey: "chat:direct:bob",
        text: `Line ${index}`,
      });
    }
    const opened = await h.messaging.readChat("bob", "chat:direct:alice");
    expect(opened?.unread).toBe(13);
    expect(opened?.keys).toHaveLength(13);
    expect(opened?.lines.map((line) => line.text)).toEqual(
      Array.from({ length: 10 }, (_, index) => `Line ${index + 3}`),
    );
    expect((await h.messaging.inbox("bob", NOW, NOW))[0]?.unread).toBe(0);
  });

  it("opens only a chat the reader is in, and keeps no speech to read", async () => {
    const h = setup();
    await h.send();
    expect(
      await h.messaging.readChat("carol", "chat:direct:alice"),
    ).toBeUndefined();
    expect(
      await h.messaging.readChat("bob", "agent:alice:chat:direct:bob"),
    ).toBeUndefined();
    expect(
      await h.messaging.readChat("bob", "chat:group:nowhere"),
    ).toBeUndefined();
  });

  it("describes where each conversation stands for the reader", async () => {
    const h = setup();
    await h.send();
    h.setNow(NOW + 10 * 60_000);
    await h.send(
      { requestId: "reply", sessionKey: "chat:direct:alice", text: "Hi!" },
      "bob",
    );
    h.setNow(NOW + 20 * 60_000);
    await h.send(
      { requestId: "again", sessionKey: "chat:direct:alice", text: "You?" },
      "bob",
    );
    expect(
      await h.messaging.chatFacts("alice", [
        "agent:alice:chat:direct:bob",
        "agent:alice:chat:direct:carol",
      ]),
    ).toEqual([
      {
        sessionKey: "agent:alice:chat:direct:bob",
        kind: "direct",
        title: null,
        memberCount: 2,
        lastSpokeAt: NOW,
        joinedAt: null,
        unanswered: 2,
        waitingSince: NOW + 10 * 60_000,
        unansweredBy: { bob: 2 },
      },
    ]);
    expect(
      await h.messaging.chatFacts("bob", ["agent:bob:chat:direct:alice"]),
    ).toMatchObject([
      { lastSpokeAt: NOW + 20 * 60_000, unanswered: 0, waitingSince: null },
    ]);
  });

  it("notices the silence after a private text, until someone breaks it", async () => {
    const awaiting = vi.fn<NonNullable<MessagingDeps["awaiting"]>>(
      async () => {},
    );
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { awaiting, nameOf: async (id) => id.toUpperCase() },
    );
    const latest = () => {
      const call = awaiting.mock.lastCall;
      if (!call) throw new Error("Nobody is waiting.");
      return { who: call[0], silence: call[1] };
    };
    await h.send();
    await vi.waitFor(() => expect(awaiting).toHaveBeenCalledTimes(1));
    const first = latest();
    expect(first.who).toBe("alice");
    expect(first.silence).toMatchObject({
      sessionKey: "agent:alice:chat:direct:bob",
      sender: "bob",
      senderName: "BOB",
      foreseen: true,
      timestamp: NOW + 3 * 60_000,
      silence: { looks: 0, since: NOW },
    });
    expect(await h.messaging.stillSilent("alice", first.silence)).toBe(NOW);

    // Writing again without an answer counts as a look.
    h.setNow(NOW + 4 * 60_000);
    await h.send({
      requestId: "again",
      sessionKey: "chat:direct:bob",
      text: "Hello??",
    });
    await vi.waitFor(() => expect(awaiting).toHaveBeenCalledTimes(2));
    const second = latest();
    expect(second.silence.silence?.looks).toBe(1);
    expect(
      await h.messaging.stillSilent("alice", first.silence),
    ).toBeUndefined();

    h.setNow(NOW + 5 * 60_000);
    await h.send(
      { requestId: "reply", sessionKey: "chat:direct:alice", text: "Hi!" },
      "bob",
    );
    expect(
      await h.messaging.stillSilent("alice", second.silence),
    ).toBeUndefined();
    await vi.waitFor(() => expect(latest().who).toBe("bob"));
    expect(latest().silence.silence?.looks).toBe(0);
    expect(await h.messaging.phone("alice", NOW + 6 * 60_000)).toEqual([
      {
        sessionKey: "agent:alice:chat:direct:bob",
        with: "bob",
        messages: 3,
        bothWrote: true,
        lastFromThem: true,
        lastAt: NOW + 5 * 60_000,
        newest: "Hi!",
      },
    ]);
  });

  it("answers from what has committed, without waiting behind a send", async () => {
    const h = setup();
    await h.send();
    const before = h.register.mock.calls.length;
    let finish = () => {};
    h.register.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const slow = h.send(
      { requestId: "slow", sessionKey: "chat:direct:alice", text: "Hm?" },
      "bob",
    );
    // Accepting it holds the queue until the write finishes.
    await vi.waitFor(() =>
      expect(h.register).toHaveBeenCalledTimes(before + 1),
    );
    expect(
      await h.messaging.chatFacts("alice", ["agent:alice:chat:direct:bob"]),
    ).toMatchObject([{ lastSpokeAt: NOW, unanswered: 0 }]);
    expect(
      (await h.messaging.inbox("alice", NOW, NOW))[0]?.awaiting,
    ).toBeUndefined();
    finish();
    await slow;
  });

  it("tells a huddle from a text chat without reading messages", async () => {
    const h = setup();
    h.places.set("alice", "club").set("bob", "club");
    const huddle = await h.messaging.send("alice", "ALICE", {
      text: "Hi!",
      requestId: "aloud",
      members: ["bob"],
      aloud: true,
    });
    await h.send();
    const as = (id: string) =>
      huddle.sessionKey.replace("agent:alice:", `agent:${id}:`);
    const lookups = vi.spyOn(h.retained, "values");
    expect(await h.messaging.isHuddle("bob", as("bob"))).toBe(true);
    expect(
      await h.messaging.isHuddle("bob", "agent:bob:chat:direct:alice"),
    ).toBe(false);
    expect(await h.messaging.isHuddle("carol", as("carol"))).toBe(false);
    expect(lookups).not.toHaveBeenCalled();
    expect(await h.messaging.huddles("bob")).toEqual([as("bob")]);
    expect(await h.messaging.huddles("carol")).toEqual([]);
  });

  it("marks the first ten lines said face to face, both sides counted", async () => {
    const h = setup();
    h.places.set("alice", "club").set("bob", "club");
    for (let line = 1; line <= 12; line++) {
      const [from, to] = line % 2 ? ["alice", "bob"] : ["bob", "alice"];
      await h.messaging.send(from, from.toUpperCase(), {
        text: `Line ${line}`,
        requestId: `aloud-${line}`,
        members: [to],
        aloud: true,
      });
      await vi.waitFor(() => expect(h.receive).toHaveBeenCalledTimes(line));
    }
    expect(h.receive.mock.calls.map(([, { opening }]) => opening)).toEqual([
      ...Array.from({ length: 10 }, () => true),
      undefined,
      undefined,
    ]);
  });

  it("counts their own lines in a group however busy it is", async () => {
    const h = setup();
    const { sessionKey } = await h.send({ members: ["bob", "carol"] });
    const here = { sessionKey: sessionKey.replace("agent:alice:", "") };
    for (let i = 0; i < 101; i += 1)
      await h.send({ ...here, requestId: `line-${i}`, text: "lol" }, "bob");
    expect(await h.messaging.traffic("alice", sessionKey, NOW)).toEqual({
      lines: 100,
      mine: 1,
    });
  });

  it("lists a conversation in person they spoke in after it is over", async () => {
    // v8: Serika said "I'm leaving!", the talk ended, and a minute later the
    // next one with the same people showed her none of it.
    const h = setup();
    h.places.set("alice", "club").set("bob", "club");
    const huddle = await h.messaging.send("alice", "ALICE", {
      text: "Fine! I'm leaving!",
      requestId: "aloud",
      members: ["bob"],
      aloud: true,
    });
    await h.send();
    await h.messaging.leavePlace("alice", "ALICE", "club", {
      toward: "Main Gate",
      at: NOW,
    });
    expect(await h.messaging.huddles("alice")).toEqual([]);
    expect(await h.messaging.talkedInPerson("alice", NOW - 3_600_000)).toEqual([
      huddle.sessionKey,
    ]);
    expect(await h.messaging.talkedInPerson("bob", NOW - 3_600_000)).toEqual([
      huddle.sessionKey.replace("agent:alice:", "agent:bob:"),
    ]);
    // Its tail is still theirs to read: what they said, and nothing said
    // there once they had gone.
    await h.messaging.send("bob", "BOB", {
      text: "Finally.",
      requestId: "after",
      aloud: true,
    });
    await h.send();
    const tail = (
      await h.messaging.recentLines("alice", [huddle.sessionKey], NOW, [], {
        closedChunks: 2,
        minutes: 60,
        maxTokens: 2_000,
      })
    ).map((line) => line.text);
    expect(tail).toContain("Fine! I'm leaving!");
    expect(tail).not.toContain("Finally.");
    // Not from before the time asked for, and not for someone who wasn't there.
    expect(await h.messaging.talkedInPerson("alice", NOW + 1)).toEqual([]);
    expect(await h.messaging.talkedInPerson("carol", NOW - 3_600_000)).toEqual(
      [],
    );
  });

  it("counts a conversation in person with a player who only listened", async () => {
    const h = setup();
    h.places.set("alice", "club").set("user:sensei", "club");
    const huddle = await h.messaging.send("alice", "ALICE", {
      text: "You're still here?",
      requestId: "aloud",
      members: ["user:sensei"],
      aloud: true,
    });
    await h.send();
    expect(await h.messaging.talkedInPerson("alice", NOW - 3_600_000)).toEqual([
      huddle.sessionKey,
    ]);
  });
});

describe("read receipts", () => {
  const bobsChat = "agent:bob:chat:direct:alice";
  const receiptsOf = (h: ReturnType<typeof setup>) =>
    [...h.retained.values()]
      .sort((a, b) => a.sequence - b.sequence)
      .map((delivery) => clientMessage(delivery).receipts);

  it("marks a chat read up to the latest message the brain was shown", async () => {
    const h = setup();
    const events: unknown[] = [];
    h.messaging.onEvent((event) => {
      if (event.type === "read") events.push(event);
    });
    await h.send();
    const second = await h.send({
      requestId: "second",
      sessionKey: "chat:direct:bob",
      text: "Still there?",
    });
    await h.send({
      requestId: "third",
      sessionKey: "chat:direct:bob",
      text: "Hello?",
    });
    expect(receiptsOf(h)).toEqual([
      [{ id: "bob" }],
      [{ id: "bob" }],
      [{ id: "bob" }],
    ]);

    const readAt = NOW + 5 * 60_000;
    h.setNow(readAt);
    const shown = [stimulusKey({ id: second.messageId, sessionKey: bobsChat })];
    await h.messaging.markRead("bob", shown, [bobsChat]);
    // Opening the chat shows everything above the newest message shown.
    expect(receiptsOf(h)).toEqual([
      [{ id: "bob", readAt }],
      [{ id: "bob", readAt }],
      [{ id: "bob" }],
    ]);
    expect(events).toMatchObject([
      {
        read: { type: "read", readerId: "bob", readAt },
        audience: ["alice", "bob"],
      },
    ]);
    expect(events[0]).toHaveProperty("read.messageIds.length", 2);

    // Read once: a later showing keeps the first time and says nothing new.
    h.setNow(readAt + 60_000);
    await h.messaging.markRead("bob", shown, [bobsChat]);
    expect(receiptsOf(h)[0]).toEqual([{ id: "bob", readAt }]);
    expect(events).toHaveLength(1);
  });

  it("face to face, counts only the lines taken in as observed", async () => {
    const h = setup();
    h.places.set("alice", "park");
    h.places.set("bob", "park");
    const first = await h.send({ aloud: true, text: "nice day" });
    const second = await h.send({
      requestId: "second",
      sessionKey: first.sessionKey.replace(/^agent:alice:/, ""),
      text: "isn't it?",
    });
    const bobsHuddle = [...h.retained.values()]
      .flatMap((delivery) => delivery.copies)
      .find((copy) => copy.agentId === "bob")?.sessionKey;
    expect(bobsHuddle).toMatch(/^agent:bob:chat:huddle:/);
    expect(receiptsOf(h)).toEqual([[{ id: "bob" }], [{ id: "bob" }]]);

    // The first line went by unheard; hearing the next doesn't bring it back.
    await h.messaging.markRead(
      "bob",
      [stimulusKey({ id: second.messageId, sessionKey: bobsHuddle ?? "" })],
      [bobsHuddle ?? ""],
    );
    expect(receiptsOf(h)).toEqual([
      [{ id: "bob" }],
      [{ id: "bob", readAt: NOW }],
    ]);
  });
});

describe("huddles", () => {
  const aloud = (
    h: ReturnType<typeof setup>,
    sender: string,
    params: Partial<SendMessageParams>,
    requestId: string,
  ) =>
    h.messaging.send(sender, sender.toUpperCase(), {
      text: "Hi!",
      requestId,
      ...params,
    });

  it("does actions face to face, read as done, and sends them as typed in a text chat", async () => {
    const h = setup();
    h.places.set("alice", "club").set("bob", "club");
    const face = await h.messaging.speak("alice", "ALICE", {
      requestId: "act",
      members: ["bob"],
      aloud: true,
      messages: [
        { text: "sets the textbook on the desk", type: "action" },
        "Here you go.",
      ],
    });
    expect(face.said).toEqual([
      "*sets the textbook on the desk*",
      "Here you go.",
    ]);
    const stored = [...h.retained.values()].sort(
      (a, b) => a.sequence - b.sequence,
    );
    expect(stored.map(({ params }) => [params.type, params.text])).toEqual([
      ["action", "sets the textbook on the desk"],
      [undefined, "Here you go."],
    ]);
    // Bob reads it as something done; the client gets it typed.
    await vi.waitFor(() =>
      expect(h.receive).toHaveBeenCalledWith(
        "bob",
        expect.objectContaining({
          text: "*sets the textbook on the desk*",
        }),
      ),
    );
    expect(clientMessage(stored[0])).toMatchObject({
      text: "sets the textbook on the desk",
      type: "action",
    });

    // By text nothing is seen done: it is sent as typed, asterisks and all.
    const text = await h.messaging.speak("alice", "ALICE", {
      requestId: "text",
      members: ["bob"],
      messages: [{ text: "waves", type: "action" }, "See you!"],
    });
    expect(text).toMatchObject({ said: ["*waves*", "See you!"], unsaid: [] });
    expect(
      [...h.retained.values()].find(({ params }) => params.text === "*waves*")
        ?.params,
    ).not.toHaveProperty("type");
  });

  it("reads a sent picture as its description, and shows the picture itself", async () => {
    const h = setup();
    const picture = { id: "a".repeat(64), ext: "webp" as const };
    const result = await h.send({
      type: "picture",
      picture,
      text: "A photo of a grey cat asleep on a keyboard.",
    });
    await vi.waitFor(() =>
      expect(h.receive).toHaveBeenCalledWith(
        "bob",
        expect.objectContaining({
          text: "[picture: A photo of a grey cat asleep on a keyboard.]",
        }),
      ),
    );
    expect(result.message).toMatchObject({
      text: "A photo of a grey cat asleep on a keyboard.",
      type: "picture",
      picture: { url: `/kazusa/sent-picture?id=${"a".repeat(64)}.webp` },
    });
    await expect(
      h.send({ type: "picture", text: "no picture" }),
    ).rejects.toThrow("carries its picture");
    // A retry finds the words it was first sent with, by sender and request.
    expect(await h.messaging.acceptedSend("alice", "hello-1")).toMatchObject({
      type: "picture",
      picture,
      text: "A photo of a grey cat asleep on a keyboard.",
    });
    expect(await h.messaging.acceptedSend("bob", "hello-1")).toBeUndefined();
  });

  it("sends stickers by text, read as they are written, and drops them face to face", async () => {
    const h = setup();
    const sticker = {
      text: "ALICE, laughing with eyes shut",
      type: "sticker" as const,
      sticker: { name: "laughing", v: "abc" },
    };
    const text = await h.messaging.speak("alice", "ALICE", {
      requestId: "sticker",
      members: ["bob"],
      messages: ["That's hilarious", sticker],
    });
    expect(text.said).toEqual(["That's hilarious", "[sticker=laughing]"]);
    const stored = [...h.retained.values()].sort(
      (a, b) => a.sequence - b.sequence,
    );
    expect(stored[1].params).toMatchObject({
      type: "sticker",
      sticker: { name: "laughing", v: "abc" },
    });
    await vi.waitFor(() =>
      expect(h.receive).toHaveBeenCalledWith(
        "bob",
        expect.objectContaining({
          text: "[sticker=laughing]",
        }),
      ),
    );
    expect(clientMessage(stored[1])).toMatchObject({
      text: "ALICE, laughing with eyes shut",
      type: "sticker",
      sticker: {
        name: "laughing",
        url: "/kazusa/sticker?id=alice&name=laughing&v=abc",
      },
    });

    // Face to face there is no phone to send one from.
    h.places.set("alice", "club").set("bob", "club");
    const face = await h.messaging.speak("alice", "ALICE", {
      requestId: "face",
      members: ["bob"],
      aloud: true,
      messages: [sticker, "Ha!"],
    });
    expect(face).toMatchObject({ said: ["Ha!"], unsaid: [] });

    // A sticker message always carries its sticker.
    await expect(
      h.messaging.send("bob", "BOB", {
        members: ["alice"],
        text: "a sticker",
        type: "sticker",
        requestId: "forged",
      }),
    ).rejects.toThrow();
  });

  it("preserves emphasis as speech and trusts explicit action types face to face", async () => {
    const h = setup();
    h.places.set("alice", "club").set("bob", "club");
    const face = await h.messaging.speak("alice", "ALICE", {
      requestId: "typed",
      members: ["bob"],
      aloud: true,
      messages: [
        "I *really* mean it",
        "That is **important**!",
        { text: "sets down the book", type: "action" },
      ],
    });
    expect(face.said).toEqual([
      "I *really* mean it",
      "That is **important**!",
      "*sets down the book*",
    ]);
    const delivered = [...h.retained.values()].filter(
      (message) => message.sender === "alice",
    );
    expect(delivered.map(clientMessage)).toMatchObject([
      { text: "I *really* mean it" },
      { text: "That is **important**!" },
      { text: "sets down the book", type: "action" },
    ]);
    expect(
      delivered
        .slice(0, 2)
        .map(clientMessage)
        .every((message) => message.type !== "action"),
    ).toBe(true);
  });

  it("starts a huddle only with people where the speaker is", async () => {
    const h = setup();
    h.places.set("alice", "club").set("bob", "club").set("carol", "gate");
    const started = await aloud(
      h,
      "alice",
      { members: ["bob"], aloud: true },
      "hi",
    );
    expect(started.recipients).toEqual(["bob"]);
    expect(h.chats.get(started.chatId)).toMatchObject({
      kind: "huddle",
      placeId: "club",
      title: "Talking at CLUB",
      members: ["alice", "bob"],
    });
    expect(started.sessionKey).toMatch(/^agent:alice:chat:huddle:/);
    // Speaking aloud again to the same people, from either side, goes on in
    // the same conversation instead of starting another.
    for (const [sender, to, request] of [
      ["alice", "bob", "again"],
      ["bob", "alice", "reply"],
    ] as const) {
      const said = await aloud(
        h,
        sender,
        { members: [to], aloud: true },
        request,
      );
      expect(said.chatId).toBe(started.chatId);
    }
    expect(h.chats.get(started.chatId)?.members).toEqual(["alice", "bob"]);
    await expect(
      aloud(h, "alice", { members: ["carol"], aloud: true }, "far"),
    ).rejects.toThrow("carol isn't here with you, so they can't hear you.");
    h.places.delete("alice");
    await expect(
      aloud(h, "alice", { members: ["bob"], aloud: true }, "walking"),
    ).rejects.toThrow("You've set off, so nobody is close enough to hear you");
  });

  it("tells a line to someone just gone that it came too late", async () => {
    const places = new Map([["alice", "club"]]);
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      places,
      undefined,
      undefined,
      {
        justLeft: async () => [{ id: "bob", at: NOW, toward: "Main Gate" }],
      },
    );
    await expect(
      aloud(h, "alice", { members: ["bob"], aloud: true }, "bye"),
    ).rejects.toThrow(
      "bob has already left, heading toward Main Gate, so they can't hear you. Text them with `send_message`, or go after them.",
    );
    await expect(
      aloud(h, "alice", { members: ["carol"], aloud: true }, "far"),
    ).rejects.toThrow("carol isn't here with you, so they can't hear you.");
  });

  it("hears a line calling out to someone just gone, by the name the speaker uses", async () => {
    // Live: Sensei left SCHALE Office; Asuna, turned to nobody, went on with
    // "Master, your neat pile's getting tall" (2026-12-26).
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      new Map([["asuna", "office"]]),
      undefined,
      undefined,
      {
        justLeft: async () => [
          { id: "sensei", at: NOW, toward: "Training Wing" },
        ],
        namesFor: async (speaker, id) =>
          speaker === "asuna" && id === "sensei" ? ["sensei", "Master"] : [id],
      },
    );
    await expect(
      h.messaging.callingAbsent("asuna", [
        "Master, your neat pile's getting tall.",
      ]),
    ).resolves.toBe(
      "sensei has already left, heading toward Training Wing, so they can't hear you. Text them with `send_message`, or go after them.",
    );
    await expect(
      h.messaging.callingAbsent("asuna", ["I only sorted Master's pile."]),
    ).resolves.toBeUndefined();
    await expect(
      h.messaging.callingAbsent("neru", ["Master, your pile."]),
    ).resolves.toBeUndefined();
  });

  it("hears a line calling out to someone in another room", async () => {
    // Live: Asuna asked "Arona~!" to check every camera, with Arona in
    // another room (2026-12-26).
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      new Map([
        ["asuna", "office"],
        ["neru", "office"],
        ["arona", "classroom"],
        ["hoshino", "abydos"],
      ]),
      undefined,
      undefined,
      {
        cast: () => ["asuna", "neru", "arona", "hoshino"],
        namesFor: async (speaker, id) =>
          ({ neru: ["neru", "Pres"], hoshino: ["hoshino", "Pres"] })[id] ?? [
            id,
          ],
      },
    );
    await expect(
      h.messaging.callingAbsent("asuna", ["Arona~! Check every camera?"]),
    ).resolves.toBe(
      "arona isn't here with you, so they can't hear you. Text them with `send_message`, or go where they are.",
    );
    await expect(
      h.messaging.callingAbsent("asuna", ["Neru, coffee?", "Pres, coffee?"]),
    ).resolves.toBeUndefined();
    await expect(
      h.messaging.callingAbsent("asuna", ["I'll file it with Arona later."]),
    ).resolves.toBeUndefined();
  });

  it("turns to people one move at a time: joins, never splits or merges", async () => {
    // Live, turning to one person merged both groups, and a huddle grew to 17.
    const h = setup();
    for (const who of ["alice", "bob", "carol", "dave", "erin"])
      h.places.set(who, "club");
    const heard = (who: string, text: string) =>
      vi.waitFor(() =>
        expect(h.receive).toHaveBeenCalledWith(
          who,
          expect.objectContaining({ text: `*${text}*` }),
        ),
      );
    const ab = await aloud(h, "alice", { members: ["bob"], aloud: true }, "ab");
    const cd = await aloud(
      h,
      "carol",
      { members: ["dave"], aloud: true },
      "cd",
    );
    // Carol turns to Bob: she walks over to his conversation, and Dave, left
    // alone, is talking with nobody. Nothing merges.
    const over = await aloud(
      h,
      "carol",
      { members: ["bob"], aloud: true },
      "over",
    );
    expect(over.chatId).toBe(ab.chatId);
    expect([...over.recipients].sort()).toEqual(["alice", "bob"]);
    expect(h.chats.get(cd.chatId)?.members).toEqual([]);
    await heard("dave", "moves to another conversation");
    // Dave, now on his own, calls Erin over: a new conversation.
    const de = await aloud(h, "dave", { members: ["erin"], aloud: true }, "de");
    expect(de.chatId).not.toBe(ab.chatId);

    // Alice talks to Bob: Carol, with them, hears it too. Nobody is pulled
    // aside.
    const side = await aloud(
      h,
      "alice",
      { members: ["bob"], aloud: true },
      "side",
    );
    expect(side.chatId).toBe(ab.chatId);
    expect(h.chats.get(side.chatId)?.members).toEqual([
      "alice",
      "bob",
      "carol",
    ]);
    expect(side.recipients).toContain("carol");
    // Speaking aloud again to people already in it goes on in it.
    const again = await aloud(
      h,
      "bob",
      { members: ["alice"], aloud: true },
      "again",
    );
    expect(again.chatId).toBe(side.chatId);

    // Nobody stands in two conversations at once: the first named says where
    // Carol talks, and Dave, over there, doesn't hear her.
    const both = await h.messaging.speak("carol", "CAROL", {
      requestId: "both",
      members: ["alice", "dave"],
      aloud: true,
      messages: ["Hi!"],
    });
    expect(both.recipients).not.toContain("dave");
    expect(both.unheard).toContain("dave");
    expect(await h.messaging.huddlesAt("club")).toHaveLength(2);

    // A turn waiting to start doesn't stand behind what is being written.
    const { serial } = h.messaging as unknown as {
      serial: {
        enqueue: (key: string, task: () => Promise<void>) => Promise<void>;
      };
    };
    let written: () => void = () => {};
    let held: Promise<void> | undefined;
    await new Promise<void>((writing) => {
      held = serial.enqueue("messages", () => {
        writing();
        return new Promise<void>((resolve) => (written = resolve));
      });
    });
    expect(
      await h.messaging.huddlesAt("club", { asTheyStand: true }),
    ).toHaveLength(2);
    written();
    await held;

    await h.messaging.leavePlace("bob", "BOB", "club", {
      toward: "Main Gate",
      at: NOW,
    });
    await heard("alice", "has left, heading toward Main Gate");
    expect(h.chats.get(side.chatId)?.members).toEqual(["alice", "carol"]);

    // Stepping back leaves the conversation without leaving the place.
    const deAddress = `chat:huddle:${de.chatId.slice("huddle:".length)}`;
    await aloud(h, "carol", { sessionKey: deAddress }, "join");
    await h.messaging.manageChat("carol", {
      action: "leave",
      sessionKey: deAddress,
    });
    expect(h.chats.get(de.chatId)?.members).toEqual(["dave", "erin"]);
    await heard("erin", "steps back from the conversation");
    await expect(
      h.messaging.manageChat("dave", {
        action: "rename",
        sessionKey: deAddress,
        title: "Ours",
      }),
    ).rejects.toThrow("can only be left");

    // The first named, in the order named, says where you talk.
    const ca = await aloud(
      h,
      "carol",
      { members: ["alice"], aloud: true },
      "ca",
    );
    h.places.set("bob", "club");
    const first = await aloud(
      h,
      "bob",
      { members: ["erin", "alice"], aloud: true },
      "first",
    );
    expect(first.chatId).toBe(de.chatId);
    expect(first.chatId).not.toBe(ca.chatId);
    expect(first.recipients).toContain("erin");
    expect(first.recipients).not.toContain("alice");
  });

  it("moves to another conversation by its address, leaving the old one", async () => {
    const h = setup();
    for (const who of ["alice", "bob", "carol", "dave"])
      h.places.set(who, "club");
    const ab = await aloud(h, "alice", { members: ["bob"], aloud: true }, "ab");
    const cd = await aloud(
      h,
      "carol",
      { members: ["dave"], aloud: true },
      "cd",
    );
    const cdAddress = `chat:huddle:${cd.chatId.slice("huddle:".length)}`;
    // Bob walks over to Carol and Dave: Alice is left alone, so hers ends.
    await aloud(h, "bob", { sessionKey: cdAddress }, "over");
    expect(h.chats.get(cd.chatId)?.members).toEqual(["bob", "carol", "dave"]);
    expect(h.chats.get(ab.chatId)?.members).toEqual([]);
    await vi.waitFor(() =>
      expect(h.receive).toHaveBeenCalledWith(
        "alice",
        expect.objectContaining({
          text: "*moves to another conversation*",
        }),
      ),
    );
    await expect(
      aloud(
        h,
        "alice",
        { sessionKey: `chat:huddle:${ab.chatId.slice("huddle:".length)}` },
        "late",
      ),
    ).rejects.toThrow("That conversation is over");
  });

  it("still waits for someone who left the conversation before the text", async () => {
    const awaiting = vi.fn<NonNullable<MessagingDeps["awaiting"]>>(
      async () => {},
    );
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { awaiting },
    );
    for (const who of ["alice", "bob", "carol"]) h.places.set(who, "club");
    const table = await aloud(
      h,
      "alice",
      { members: ["bob", "carol"], aloud: true },
      "all",
    );
    const sessionKey = `chat:huddle:${table.chatId.slice("huddle:".length)}`;
    h.places.set("bob", "gate");
    await h.messaging.leavePlace("bob", "BOB", "club", { at: NOW });
    h.setNow(NOW + 60_000);
    await h.send({ requestId: "text" });
    await vi.waitFor(() => expect(awaiting).toHaveBeenCalledTimes(1));
    const silence = awaiting.mock.calls[0][1];
    h.setNow(NOW + 120_000);
    await aloud(h, "alice", { sessionKey }, "on");
    expect(await h.messaging.stillSilent("alice", silence)).toBe(NOW + 60_000);

    // Meeting after it is an answer.
    h.places.set("bob", "club");
    await aloud(h, "bob", { sessionKey }, "back");
    expect(await h.messaging.stillSilent("alice", silence)).toBeUndefined();
  });

  it("talks to themselves on the way, but not to anyone else, and stops on arriving", async () => {
    const ways = new Map<string, string>([["alice", "way:trip-1"]]);
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        wayOf: async (id) => {
          const placeId = ways.get(id);
          return placeId ? { placeId, title: "On the way to Club" } : undefined;
        },
      },
    );
    h.places.set("bob", "club");
    const said = await h.messaging.send("alice", "ALICE", {
      requestId: "mutter-1",
      aloud: true,
      text: "Two more stops.",
    });
    const trip = h.chats.get(said.chatId);
    expect(trip).toMatchObject({
      kind: "huddle",
      members: ["alice"],
      placeId: "way:trip-1",
      title: "On the way to Club",
    });
    // The same trip, the same conversation.
    const again = await h.messaging.send("alice", "ALICE", {
      requestId: "mutter-2",
      aloud: true,
      text: "One more.",
    });
    expect(again.chatId).toBe(said.chatId);
    // Nobody is close enough to hear them on the way.
    await expect(
      h.messaging.send("alice", "ALICE", {
        requestId: "hi-bob",
        aloud: true,
        members: ["bob"],
        text: "Bob!",
      }),
    ).rejects.toThrow("You've set off");
    // Arrived: talking here ends what they said to themselves on the way,
    // without a line nobody would hear.
    ways.delete("alice");
    h.places.set("alice", "club");
    const lines = [...h.retained.values()].length;
    const here = await h.messaging.send("alice", "ALICE", {
      requestId: "made-it",
      aloud: true,
      text: "Made it.",
    });
    expect(here.chatId).not.toBe(said.chatId);
    expect(h.chats.get(said.chatId)?.members).toEqual([]);
    expect([...h.retained.values()].length).toBe(lines + 1);
  });

  it("turns to people here when speaking to them, joining their conversation", async () => {
    const h = setup();
    h.places.set("alice", "club").set("bob", "club").set("carol", "club");
    const theirs = await turnTo(h.messaging, "bob", ["carol"]);
    expect(theirs).toMatchObject({
      kind: "huddle",
      members: ["bob", "carol"],
      sessionKey: expect.stringMatching(/^agent:bob:chat:huddle:[0-9a-z]{10}$/),
    });
    const joined = await turnTo(h.messaging, "alice", ["bob"]);
    expect(joined.members).toEqual(["alice", "bob", "carol"]);
    expect(joined.sessionKey).toBe(
      theirs.sessionKey.replace("agent:bob:", "agent:alice:"),
    );
    h.places.set("dave", "street");
    await expect(turnTo(h.messaging, "alice", ["dave"])).rejects.toThrow();
    await expect(turnTo(h.messaging, "alice", ["alice"])).rejects.toThrow();
  });

  it("talks to some of a big group where it stands, pulling nobody aside", async () => {
    const h = setup();
    for (const who of ["alice", "bob", "carol", "dave", "erin"])
      h.places.set(who, "club");
    const table = await turnTo(h.messaging, "alice", [
      "bob",
      "carol",
      "dave",
      "erin",
    ]);
    const side = await turnTo(h.messaging, "alice", ["bob", "erin"]);
    expect(side.sessionKey).toBe(table.sessionKey);
    expect(side.members).toEqual(["alice", "bob", "carol", "dave", "erin"]);
    expect(await h.messaging.huddlesAt("club")).toHaveLength(1);
  });

  it("lets someone tune out: silently from a group, in the open from one other", async () => {
    const h = setup();
    for (const who of ["alice", "bob", "carol"]) h.places.set(who, "club");
    const lunch = await turnTo(h.messaging, "alice", ["bob", "carol"]);
    const lines = h.retained.size;
    const address = lunch.sessionKey.replace("agent:alice:", "");
    const left = await h.messaging.tuneOut("carol", address);
    expect(left?.members).toEqual(["alice", "bob", "carol"]);
    const chat = [...h.chats.values()].find((c) => c.kind === "huddle");
    expect(chat?.members).toEqual(["alice", "bob"]);
    // Drifting off isn't announced: nobody else is woken by it.
    expect(h.retained.size).toBe(lines);
    // Not in it any more, so nothing to leave.
    expect(await h.messaging.tuneOut("carol", address)).toBeUndefined();
    // One of a pair turns away in the open, and the conversation is over.
    expect(await h.messaging.tuneOut("bob", address)).toBeDefined();
    expect(chat && h.chats.get(chat.id)?.members).toEqual([]);
    expect([...h.retained.values()].at(-1)).toMatchObject({
      sender: "bob",
      audience: ["bob", "alice"],
      params: {
        type: "action",
        text: "lets the talk drop and turns back to other things",
      },
    });
  });

  it("says who turned away when a conversation ends before they finish", async () => {
    // Live: Sensei turned away after Arona's first line, the whole send came
    // back as "That conversation is over", and she said it all again.
    const justLeft = vi.fn<NonNullable<MessagingDeps["justLeft"]>>(
      async () => [],
    );
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new AbortController().signal,
      { justLeft },
    );
    h.places.set("alice", "club").set("bob", "club");
    // So slow that only setNow moves time along.
    h.setSpeed(0.000_001);
    const wave = { type: "action" as const, text: "waves" };
    const say = async (
      requestId: string,
      messages: Parameters<Messaging["speak"]>[2]["messages"],
    ) => {
      const said = h.messaging.speak("alice", "ALICE", {
        requestId,
        aloud: true,
        members: ["bob"],
        messages,
      });
      const huddle = await vi.waitFor(async () => {
        expect(
          (await h.messaging.getTyping()).map((event) => event.senderId),
        ).toContain("alice");
        const [address] = await h.messaging.huddles("alice");
        expect(address).toBeDefined();
        return address.replace("agent:alice:", "");
      });
      return { said, huddle };
    };

    // Between two lines: an action is said at once, so the first is out.
    const first = await say("first", [wave, "No more skipping meals!"]);
    await h.messaging.tuneOut("bob", first.huddle);
    h.setNow(NOW + 60_000);
    expect(await first.said).toMatchObject({
      status: "interrupted",
      said: ["*waves*"],
      unsaid: ["No more skipping meals!"],
      ended: expect.stringContaining("turned away before you finished"),
    });

    // During the only line: nothing was heard, and it still says why.
    const second = await say("second", ["Bob?"]);
    await h.messaging.tuneOut("bob", second.huddle);
    h.setNow(NOW + 120_000);
    expect(await second.said).toMatchObject({
      status: "interrupted",
      said: [],
      unsaid: ["Bob?"],
      ended: expect.stringContaining("turned away before you finished"),
    });

    // Left the place: told where they went, not that they turned away.
    const third = await say("third", [wave, "Wait for me!"]);
    justLeft.mockResolvedValue([{ id: "bob", toward: "Main Gate", at: NOW }]);
    h.places.delete("bob");
    await h.messaging.leavePlace("bob", "BOB", "club", {
      toward: "Main Gate",
      at: NOW,
    });
    h.setNow(NOW + 180_000);
    expect(await third.said).toMatchObject({
      status: "interrupted",
      said: ["*waves*"],
      ended: expect.stringContaining("heading toward Main Gate"),
    });

    // Both on their way by then: neither is anywhere, so nobody turned away.
    h.places.set("bob", "club");
    const fourth = await say("fourth", [wave, "Me too!"]);
    justLeft.mockResolvedValue([]);
    h.places.delete("bob");
    h.places.delete("alice");
    await h.messaging.leavePlace("bob", "BOB", "club", { at: NOW });
    h.setNow(NOW + 240_000);
    expect(await fourth.said).toMatchObject({
      status: "interrupted",
      said: ["*waves*"],
      ended: expect.stringContaining("isn't here with you"),
    });
  });

  it("starts a group with createGroup and nobody hears of it until a send", async () => {
    const h = setup();
    const group = await h.messaging.createGroup(
      "alice",
      ["bob", "carol"],
      "Tea",
    );
    expect(group).toMatchObject({
      kind: "group",
      title: "Tea",
      members: ["alice", "bob", "carol"],
    });
    expect(h.retained.size).toBe(0);
    expect((await h.messaging.listChats("bob"))[0].title).toBe("Tea");
    const direct = await h.messaging.createGroup("alice", ["bob"], "Ignored");
    expect(direct.sessionKey).toBe("agent:alice:chat:direct:bob");
  });

  it("streams every instance's events to a client, past a reload", async () => {
    // A client's stream listened on the instance that served it: a reply
    // accepted on another, or after a reload disposed it, never reached it.
    const state = createMessagingState();
    const served = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      state,
    );
    const turn = setup(
      served.retained,
      undefined,
      served.chats,
      undefined,
      undefined,
      state,
    );
    const stream: string[] = [];
    const own: string[] = [];
    const unsubscribe = served.messaging.onAnyEvent((event) => {
      stream.push(event.type);
    });
    served.messaging.onEvent((event) => {
      own.push(event.type);
    });
    await turn.send();
    expect(stream).toContain("message");
    expect(own).toEqual([]);
    served.messaging.dispose();
    stream.length = 0;
    await turn.send({ requestId: "after-reload", text: "Still there?" });
    expect(stream).toContain("message");
    unsubscribe();
    stream.length = 0;
    await turn.send({ requestId: "gone", text: "Bye" });
    expect(stream).toEqual([]);
  });

  it("is one conversation for every instance sharing the process state", async () => {
    // Live: Location left a huddle on the turn's instance while another
    // instance, with its own copy, kept the leaver talking in it.
    const state = createMessagingState();
    const turn = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      state,
    );
    const http = setup(
      turn.retained,
      undefined,
      turn.chats,
      undefined,
      turn.places,
      state,
    );
    turn.places.set("alice", "club").set("bob", "club");
    const started = await http.messaging.send("alice", "ALICE", {
      members: ["bob"],
      aloud: true,
      text: "Hi!",
      requestId: "hi",
    });
    expect(started.chatId).toMatch(/^huddle:[0-9a-z]{10}$/);
    await turn.messaging.leavePlace("bob", "BOB", "club", { at: NOW });
    expect(await http.messaging.huddlesAt("club")).toEqual([]);
    await expect(
      http.messaging.send("bob", "BOB", {
        sessionKey: `chat:huddle:${started.chatId.slice("huddle:".length)}`,
        text: "Still here?",
        requestId: "late",
      }),
    ).rejects.toThrow("That conversation is over");
  });
});

describe("the floor", () => {
  /** Alice, Bob and Carol talking in the club, on a clock that runs. */
  async function table(judgeSpeech?: MessagingDeps["judgeSpeech"]) {
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new AbortController().signal,
      judgeSpeech ? { judgeSpeech } : {},
    );
    h.places.set("alice", "club").set("bob", "club").set("carol", "club");
    const started = await h.send({
      aloud: true,
      members: ["bob", "carol"],
      requestId: "start",
      text: "Hi",
    });
    // So slow that only setNow moves time along.
    h.setSpeed(0.000_001);
    const sessionKey = `chat:huddle:${started.chatId.slice("huddle:".length)}`;
    const say = (who: string, messages: string[], requestId = who) =>
      h.messaging.speak(who, who.toUpperCase(), {
        requestId,
        sessionKey,
        messages,
      });
    const lines = () =>
      [...h.retained.values()]
        .sort((a, b) => a.sequence - b.sequence)
        .map((delivery) => `${delivery.sender}: ${delivery.params.text}`);
    const speaking = async (who: string) =>
      await vi.waitFor(async () =>
        expect(
          (await h.messaging.getTyping()).map((event) => event.senderId),
        ).toContain(who),
      );
    return { h, say, lines, speaking, started };
  }

  it("asks nothing of a line said to nobody, and keeps it out of their conversations", async () => {
    const judgeSpeech = vi.fn<NonNullable<MessagingDeps["judgeSpeech"]>>(
      async () => ({ floor: "NEXT" }),
    );
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new AbortController().signal,
      { judgeSpeech },
    );
    h.places.set("alice", "club");
    h.setSpeed(1_000_000);
    const said = await h.messaging.speak("alice", "ALICE", {
      requestId: "mutter",
      aloud: true,
      messages: ["Where did I put that key?", "*pats her pockets*"],
    });
    expect(said).toMatchObject({ status: "delivered" });
    expect(judgeSpeech).not.toHaveBeenCalled();
    // Their own huddle, but not a conversation the turn replays.
    expect(await h.messaging.huddles("alice")).toHaveLength(1);
    expect(await h.messaging.huddles("alice", { withOthers: true })).toEqual(
      [],
    );
    expect(await h.messaging.talkedInPerson("alice", 0)).toEqual([]);
    // Someone joins: now it is a conversation, with nobody else talking.
    h.places.set("bob", "club");
    await h.messaging.speak("bob", "BOB", {
      requestId: "hi",
      aloud: true,
      members: ["alice"],
      messages: ["Lost something?"],
    });
    expect(judgeSpeech).not.toHaveBeenCalled();
    expect(
      await h.messaging.huddles("alice", { withOthers: true }),
    ).toHaveLength(1);
  });

  it("says even the first line in its speaking time, heard when it ends", async () => {
    const { h, say, lines, speaking, started } = await table();
    const said = say("alice", ["one two three four five"]);
    await speaking("alice");
    expect(lines()).toEqual(["alice: Hi"]);
    // 19 letters at twelve a second: not yet heard a moment before.
    h.setNow(NOW + 1_500);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(lines()).toEqual(["alice: Hi"]);
    h.setNow(NOW + 1_583);
    expect(await said).toMatchObject({ status: "delivered" });
    const line = [...h.retained.values()].find(
      (delivery) => delivery.params.text === "one two three four five",
    );
    expect(line!.timestamp - started.message.timestamp).toBe(1_583);
  });

  it("makes a second speaker wait for the floor, judging how badly they want in", async () => {
    const judgeSpeech = vi.fn<NonNullable<MessagingDeps["judgeSpeech"]>>(
      async () => ({ floor: "NEXT" }),
    );
    const { h, say, lines, speaking } = await table(judgeSpeech);
    const alice = say("alice", ["one two three four five"]);
    await speaking("alice");
    // Nobody else had the floor: nothing to ask her.
    expect(judgeSpeech).not.toHaveBeenCalled();
    const bob = say("bob", ["Me too"]);
    await vi.waitFor(() => expect(judgeSpeech).toHaveBeenCalledOnce());
    expect(judgeSpeech).toHaveBeenLastCalledWith("bob", {
      sessionKey: expect.stringMatching(/^agent:bob:chat:huddle:/u),
      medium: "speaking",
      floor: { speaking: ["alice"], turn: "alice", waiting: 0 },
    });
    expect(h.messaging.currentSpeech("alice")).toMatchObject({
      medium: "speaking",
      state: "composing",
    });
    await vi.waitFor(() =>
      expect(h.messaging.currentSpeech("bob")).toMatchObject({
        medium: "speaking",
        state: "waiting_for_floor",
      }),
    );
    h.setNow(NOW + 2_000);
    await alice;
    await speaking("bob");
    expect(h.messaging.currentSpeech("bob")).toMatchObject({
      medium: "speaking",
      state: "composing",
    });
    expect(lines()).toEqual(["alice: Hi", "alice: one two three four five"]);
    h.setNow(NOW + 2_800);
    await bob;
    expect(lines()).toEqual([
      "alice: Hi",
      "alice: one two three four five",
      "bob: Me too",
    ]);
  });

  it("goes to the eager between a speaker's lines, and to the patient once they finish", async () => {
    const judgeSpeech = vi.fn<NonNullable<MessagingDeps["judgeSpeech"]>>(
      async (who) => ({ floor: who === "bob" ? "NEXT" : "WAIT" }),
    );
    const { h, say, lines, speaking } = await table(judgeSpeech);
    const alice = say("alice", ["a a a a a", "A A A A A"]);
    await speaking("alice");
    const others = [say("carol", ["c c c c c"]), say("bob", ["b b b b b"])];
    await vi.waitFor(() => expect(judgeSpeech).toHaveBeenCalledTimes(2));
    for (const [at, who] of [
      [2_000, "bob"],
      [4_000, "alice"],
      [6_000, "carol"],
    ] as const) {
      h.setNow(NOW + at);
      await speaking(who);
    }
    h.setNow(NOW + 8_000);
    await Promise.all([alice, ...others]);
    expect(lines()).toEqual([
      "alice: Hi",
      "alice: a a a a a",
      "bob: b b b b b",
      "alice: A A A A A",
      "carol: c c c c c",
    ]);
  });

  it("lets a cut-in speak over the speaker, who is heard up to where a steer stops them", async () => {
    const { h, say, lines, speaking } = await table(async () => ({
      floor: "CUT_IN",
    }));
    const alice = say("alice", [
      "one two three four five six seven eight nine ten",
      "And another thing",
    ]);
    await speaking("alice");
    const bob = say("bob", ["No!"]);
    await speaking("bob");
    h.setNow(NOW + 400);
    await bob;
    expect(lines()).toEqual(["alice: Hi", "bob: No!"]);
    h.setNow(NOW + 2_000);
    expect(h.messaging.interrupt("alice")).toBe(true);
    expect(await alice).toMatchObject({
      status: "interrupted",
      said: ["one two three four five six—"],
      unsaid: [
        "one two three four five six seven eight nine ten",
        "And another thing",
      ],
    });
    expect(lines()).toEqual([
      "alice: Hi",
      "bob: No!",
      "alice: one two three four five six—",
    ]);
    expect(await h.messaging.getTyping()).toEqual([]);
  });

  it("sends a line said aloud with its speaking event, replayed while said and gone after", async () => {
    const { h, say, speaking } = await table();
    const emitted: { typing: TypingStreamEvent }[] = [];
    const order: string[] = [];
    h.messaging.onEvent((event) => {
      if (event.type === "typing") emitted.push(event);
      if (event.type === "message") order.push("message");
      else if (event.type === "typing")
        order.push(event.typing.isTyping ? "speaking" : "stopped");
    });
    const said = say("alice", ["one two three four five"]);
    await speaking("alice");
    const start = emitted.find((event) => event.typing.isTyping)?.typing;
    // The text and its sim-time window, as it starts: 19 letters, 1,583 ms.
    expect(start).toMatchObject({
      senderId: "alice",
      mode: "speaking",
      speech: {
        text: "one two three four five",
        from: NOW,
        until: NOW + 1_583,
      },
    });
    // A reconnecting client is told it again, window and all.
    expect(await h.messaging.getTyping("bob")).toMatchObject([
      { senderId: "alice", speech: start?.speech },
    ]);
    h.setNow(NOW + 1_583);
    await said;
    // Said: stopped without the line, and no longer replayed.
    const stop = emitted.findLast((event) => !event.typing.isTyping)?.typing;
    expect(stop).toMatchObject({ senderId: "alice", isTyping: false });
    expect(stop).not.toHaveProperty("speech");
    expect(await h.messaging.getTyping()).toEqual([]);
    // The line lands before its saying stops: stopped first, a client would
    // take a line that was never said off the screen, then show it again.
    expect(order).toEqual(["speaking", "message", "stopped"]);
  });

  it("ends a line said aloud at the end of its window, however long its start took", async () => {
    const { h, say, speaking } = await table();
    h.messaging.onEvent((event) => {
      // Time goes on while the line waits its turn to start.
      if (event.type === "typing" && event.typing.isTyping)
        h.setNow(NOW + 1_000);
    });
    const said = say("alice", ["one two three four five"]);
    await speaking("alice");
    h.setNow(NOW + 1_583);
    const done = await Promise.race([
      said.then(() => "said"),
      new Promise((resolve) => setTimeout(resolve, 1_000, "still saying")),
    ]);
    expect(done).toBe("said");
  });

  it("commits what was heard of a line cut off, the event having carried the whole line", async () => {
    const { h, say, lines, speaking } = await table();
    const emitted: TypingStreamEvent[] = [];
    h.messaging.onEvent((event) => {
      if (event.type === "typing" && event.typing.isTyping)
        emitted.push(event.typing);
    });
    const alice = say("alice", [
      "one two three four five six seven eight nine ten",
    ]);
    await speaking("alice");
    const { speech: line } = emitted[0] ?? {};
    h.setNow(NOW + 2_000);
    h.messaging.interrupt("alice");
    await alice;
    const cut = lines().at(-1)?.slice("alice: ".length) ?? "";
    // What the server keeps is what a client revealing the line by the same
    // rule had shown by then, and a dash.
    expect(cut).toBe(
      `${heardOf(line?.text ?? "", (2_000 - 0) / ((line?.until ?? 0) - (line?.from ?? 0)))}—`,
    );
    expect(cut).toBe("one two three four five six—");
  });

  it("never sends typed text with a typing event", async () => {
    const h = setup(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new AbortController().signal,
    );
    const emitted: TypingStreamEvent[] = [];
    h.messaging.onEvent((event) => {
      if (event.type === "typing") emitted.push(event.typing);
    });
    const result = h.messaging.speak("alice", "ALICE", {
      requestId: "secret",
      members: ["bob"],
      messages: ["Secret plan"],
    });
    await vi.waitFor(() => expect(emitted.length).toBeGreaterThan(0));
    expect(emitted[0]).toMatchObject({ mode: "typing", isTyping: true });
    expect(emitted[0]).not.toHaveProperty("speech");
    expect(h.messaging.isPeerTyping("bob", "agent:bob:chat:direct:alice")).toBe(
      true,
    );
    expect(
      h.messaging.isPeerTyping("alice", "agent:alice:chat:direct:bob"),
    ).toBe(false);
    await h.finishBubble();
    await result;
    expect(h.messaging.isPeerTyping("bob", "agent:bob:chat:direct:alice")).toBe(
      false,
    );
  });

  it("finishes the line being said, then stops to take in what was said over it", async () => {
    const { h, say, lines, speaking } = await table();
    const alice = say("alice", ["one two three four five", "And another"]);
    await speaking("alice");
    h.setNow(NOW + 500);
    expect(
      h.messaging.interrupt("alice", { message: "hang on", atPause: true }),
    ).toBe(true);
    h.setNow(NOW + 2_000);
    expect(await alice).toMatchObject({
      status: "interrupted",
      said: ["one two three four five"],
      unsaid: ["And another"],
      meanwhile: "hang on",
    });
    expect(lines()).toEqual(["alice: Hi", "alice: one two three four five"]);
  });

  it("drops a line stopped before its first word", async () => {
    const { h, say, lines, speaking } = await table();
    const alice = say("alice", ["one two three four five"]);
    await speaking("alice");
    h.setNow(NOW + 100);
    h.messaging.interrupt("alice");
    expect(await alice).toMatchObject({
      status: "interrupted",
      said: [],
      unsaid: ["one two three four five"],
    });
    expect(lines()).toEqual(["alice: Hi"]);
  });

  it("shows a line's face as it starts, keeps it on the message, and puts what is seen of it before the line", async () => {
    const { h, speaking, started } = await table();
    const sessionKey = `chat:huddle:${started.chatId.slice("huddle:".length)}`;
    const emitted: TypingStreamEvent[] = [];
    h.messaging.onEvent((event) => {
      if (event.type === "typing" && event.typing.isTyping)
        emitted.push(event.typing);
    });
    expect(h.messaging.shownFace("alice", sessionKey)).toBeUndefined();
    const said = h.messaging.speak("alice", "ALICE", {
      requestId: "face",
      sessionKey,
      messages: [
        {
          text: "I said no.",
          face: { name: "annoyed", seen: "(annoyed, a flat stare)" },
        },
      ],
    });
    await speaking("alice");
    // The figure can change face as the line starts.
    expect(emitted[0]?.speech).toMatchObject({
      text: "I said no.",
      face: { name: "annoyed" },
    });
    expect(emitted[0]?.speech?.face).not.toHaveProperty("seen");
    h.setNow(NOW + 60_000);
    expect(await said).toMatchObject({
      status: "delivered",
      said: ["I said no."],
    });
    const first = [...h.retained.values()].find(
      (delivery) => delivery.params.text === "I said no.",
    )!;
    expect(first.params.face).toEqual({
      name: "annoyed",
      seen: "(annoyed, a flat stare)",
    });
    expect(clientMessage(first)).toMatchObject({
      text: "I said no.",
      face: { name: "annoyed" },
    });
    // Listeners read what they see of the face before the line.
    await vi.waitFor(() =>
      expect(h.receive).toHaveBeenCalledWith(
        "bob",
        expect.objectContaining({ text: "(annoyed, a flat stare) I said no." }),
      ),
    );
    expect(h.messaging.shownFace("alice", sessionKey)).toBe("annoyed");
    // Someone who leaves takes their face with them.
    await h.messaging.tuneOut("carol", sessionKey);
    expect(h.messaging.shownFace("carol", sessionKey)).toBeUndefined();
    expect(h.messaging.shownFace("alice", sessionKey)).toBe("annoyed");
  });

  it("drops a face in a text chat", async () => {
    const h = setup();
    expect(
      await h.messaging.speak("alice", "ALICE", {
        requestId: "texted",
        sessionKey: "chat:direct:bob",
        messages: [
          { text: "No.", face: { name: "annoyed", seen: "(annoyed)" } },
        ],
      }),
    ).toMatchObject({ status: "delivered" });
    const [texted] = [...h.retained.values()];
    expect(texted.params).not.toHaveProperty("face");
    expect(clientMessage(texted)).not.toHaveProperty("face");
    await vi.waitFor(() =>
      expect(h.receive).toHaveBeenCalledWith(
        "bob",
        expect.objectContaining({ text: "No." }),
      ),
    );
  });
});
