import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Friends, type Friendship, type StartingFriends } from "./friends.ts";
import { Messaging, type MessageDelivery } from "./messaging.ts";
import type { MessagingDeps, OutboxPlan } from "./messaging.ts";
import type { ChatConversation } from "./conversations.ts";
import { mirroredStore } from "./message-store.fake.ts";

function store<T>() {
  const map = new Map<string, T>();
  return {
    map,
    lookup: async (key: string) => map.get(key),
    register: async (
      key: string,
      value: T,
      options?: { assertCurrent?: () => void },
    ) => {
      options?.assertCurrent?.();
      map.set(key, value);
    },
    delete: async (key: string) => map.delete(key),
    entries: async () =>
      [...map].map(([key, value]) => ({ key, value, createdAt: 0 })),
  };
}

/** Airi and Natsu have always known each other; Yoshimi only knows of Airi. */
const KNOWN = new Set(["airi>natsu", "natsu>airi", "yoshimi>airi"]);
const pages = new Map<string, boolean>();
const starting: StartingFriends = {
  are: (a, b) =>
    pages.get([a, b].sort().join()) ??
    (KNOWN.has(`${a}>${b}`) && KNOWN.has(`${b}>${a}`)),
  set: (a, b, friends) => pages.set([a, b].sort().join(), friends),
};

const active: Messaging[] = [];

beforeEach(() => {
  pages.clear();
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for("kazusa.state-caches")
  ];
});
afterEach(() => {
  for (const one of active.splice(0)) one.dispose();
});

describe("Friends", () => {
  it("starts those who have always known each other as friends, and nobody else", async () => {
    const friends = new Friends(store<Friendship>(), starting);
    expect(await friends.canText("natsu", "airi")).toBe(true);
    // Known on one side only.
    expect(await friends.canText("yoshimi", "airi")).toBe(false);
    expect(await friends.canText("natsu", "yoshimi")).toBe(false);
    // Outside the world, nobody is asked.
    expect(await friends.canText("user:me", "airi")).toBe(true);
    expect(await friends.canText("guest:discord-abc", "airi")).toBe(true);
  });

  it("takes a request and a yes", async () => {
    const friends = new Friends(store<Friendship>(), starting);
    expect(await friends.add("yoshimi", "natsu")).toBe("asked");
    expect(await friends.canText("yoshimi", "natsu")).toBe(false);
    expect(await friends.listOf("natsu", ["airi", "yoshimi"])).toEqual({
      starting: ["airi"],
      settled: ["yoshimi"],
      ended: [],
      friends: ["airi"],
      incoming: ["yoshimi"],
      outgoing: [],
    });
    expect(await friends.add("natsu", "yoshimi")).toBe("accepted");
    expect(await friends.canText("yoshimi", "natsu")).toBe(true);
    expect(await friends.add("natsu", "yoshimi")).toBe("already-friends");
  });

  it("never tells who asked that they were turned down, and lets them take it back and ask again", async () => {
    const friends = new Friends(store<Friendship>(), starting);
    await friends.add("yoshimi", "natsu");
    expect(await friends.remove("natsu", "yoshimi")).toBe("declined");
    expect((await friends.listOf("yoshimi", ["natsu"])).outgoing).toEqual([
      "natsu",
    ]);
    expect((await friends.listOf("natsu", ["yoshimi"])).incoming).toEqual([]);
    expect(await friends.add("yoshimi", "natsu")).toBe("already-asked");
    expect(await friends.remove("yoshimi", "natsu")).toBe("withdrawn");
    expect(await friends.add("yoshimi", "natsu")).toBe("asked");
    expect((await friends.listOf("natsu", ["yoshimi"])).incoming).toEqual([
      "yoshimi",
    ]);
  });

  it("lets a request turned down be taken back like any other", async () => {
    const friends = new Friends(store<Friendship>(), starting);
    await friends.add("yoshimi", "natsu");
    await friends.remove("natsu", "yoshimi");
    expect(await friends.remove("natsu", "yoshimi")).toBe("not-friends");
    expect(await friends.remove("yoshimi", "natsu")).toBe("withdrawn");
  });

  it("keeps nothing it couldn't tell, so trying again works", async () => {
    const friends = new Friends(store<Friendship>(), starting);
    const tell = vi
      .fn(async () => {})
      .mockRejectedValueOnce(new Error("The store is busy."));
    await expect(friends.add("yoshimi", "natsu", tell)).rejects.toThrow(/busy/);
    expect(await friends.add("yoshimi", "natsu", tell)).toBe("asked");
    expect(tell).toHaveBeenCalledTimes(2);
  });

  it("ends a friendship they started with", async () => {
    const friends = new Friends(store<Friendship>(), starting);
    expect(await friends.remove("airi", "natsu")).toBe("deleted");
    expect(await friends.canText("natsu", "airi")).toBe(false);
    expect(await friends.remove("airi", "natsu")).toBe("not-friends");
    expect(await friends.add("airi", "natsu")).toBe("asked");
    expect(await friends.remove("airi", "natsu")).toBe("withdrawn");
  });

  it("starts as the world's owner says, and keeps what came of it in play", async () => {
    const kept = store<Friendship>();
    const friends = new Friends(kept, starting);
    friends.setStart("airi", "natsu", false);
    expect(await friends.canText("natsu", "airi")).toBe(false);
    friends.setStart("natsu", "airi", true);
    expect(await friends.canText("natsu", "airi")).toBe(true);
    expect(kept.map.size).toBe(0);

    await friends.remove("airi", "natsu");
    friends.setStart("airi", "natsu", true);
    expect(await friends.canText("airi", "natsu")).toBe(false);
    expect(await friends.listOf("airi", ["natsu"])).toMatchObject({
      friends: [],
      starting: ["natsu"],
      settled: ["natsu"],
      ended: ["natsu"],
    });

    // Strangers who became friends.
    await friends.add("yoshimi", "natsu");
    await friends.add("natsu", "yoshimi");
    friends.setStart("yoshimi", "natsu", false);
    expect(await friends.listOf("yoshimi", ["natsu"])).toMatchObject({
      friends: ["natsu"],
      starting: [],
    });
  });
});

describe("texting friends", () => {
  function world() {
    const retained = new Map<string, MessageDelivery>();
    const receive = vi.fn<MessagingDeps["receive"]>(async () => {});
    const friendsChanged = vi.fn();
    const awaiting = vi.fn<NonNullable<MessagingDeps["awaiting"]>>(
      async () => {},
    );
    const messaging = new Messaging({
      api: {
        lifecycle: {
          runInBackgroundContext: async (run: () => Promise<unknown>) => run(),
        },
      } as unknown as MessagingDeps["api"],
      store: mirroredStore(retained),
      conversations: store<ChatConversation>(),
      outbox: store<OutboxPlan>(),
      release: AbortSignal.abort(),
      clock: {
        init: async () => {},
        time: () => 1000,
        now: () => ({ simTime: 1000, speed: 0, formatted: "" }),
      },
      ensureSession: async (copy) => `session:${copy.sessionKey}`,
      append: async (delivery, copy) => `${delivery.id}:${copy.agentId}`,
      publish: async () => {},
      receive,
      warn: vi.fn(),
      placeOf: async () => ({ placeId: "park", title: "Park" }),
      friends: new Friends(store<Friendship>(), starting),
      friendsChanged,
      awaiting,
    });
    active.push(messaging);
    let sent = 0;
    const text = (from: string, to: string, words = "hi") =>
      messaging.send(from, from, {
        sessionKey: `chat:direct:${to}`,
        text: words,
        requestId: `text-${++sent}`,
      });
    /** What `reader` was handed, as text. */
    const heard = (reader: string) =>
      receive.mock.calls
        .filter(([id]) => id === reader)
        .map(([, stimulus]) => stimulus.text);
    return { messaging, text, heard, friendsChanged, awaiting };
  }

  it("gives a deletion away to nobody they have never texted", async () => {
    const { messaging, text } = world();
    expect(
      await messaging.manageFriend("airi", { action: "delete", who: "natsu" }),
    ).toBe("deleted");
    expect(await messaging.listChats("natsu")).toEqual([]);
    await expect(text("natsu", "airi")).rejects.toThrow(/friends list/);
  });

  it("delivers a request sent again with other words while time stands still", async () => {
    const { messaging, heard } = world();
    const ask = (message: string) =>
      messaging.manageFriend("yoshimi", {
        action: "add",
        who: "natsu",
        message,
      });
    await ask("hi");
    await messaging.manageFriend("yoshimi", { action: "delete", who: "natsu" });
    await ask("it's me, from the bakery");
    await vi.waitFor(() =>
      expect(heard("natsu").join()).toContain("from the bakery"),
    );
  });

  it("tells a request it kept, even when the turn that sent it ends", async () => {
    const { messaging, heard } = world();
    let checks = 0;
    await messaging
      .manageFriend("yoshimi", { action: "add", who: "natsu" }, () => {
        if (++checks > 1) throw new Error("The turn is over.");
      })
      .catch(() => undefined);
    await vi.waitFor(() =>
      expect(heard("natsu")).toEqual(["*sends a friend request*"]),
    );
  });

  it("refuses a text to someone who isn't a friend, but not a word in person", async () => {
    const { messaging, text } = world();
    await text("airi", "natsu");
    await expect(text("natsu", "yoshimi")).rejects.toThrow(/aren't friends/);
    expect(await messaging.listChats("natsu")).toHaveLength(1);
    await messaging.send("natsu", "natsu", {
      aloud: true,
      members: ["yoshimi"],
      text: "Hey.",
      requestId: "aloud",
    });
  });

  it("carries a request and its words, then lets them text", async () => {
    const { messaging, text, heard, friendsChanged } = world();
    await messaging.manageFriend("yoshimi", {
      action: "add",
      who: "natsu",
      message: 'the "cake" girl',
    });
    await vi.waitFor(() =>
      expect(heard("natsu")).toEqual([
        "*sends a friend request: \"the 'cake' girl\"*",
      ]),
    );
    await expect(text("yoshimi", "natsu")).rejects.toThrow(/hasn't accepted/);
    await expect(text("natsu", "yoshimi")).rejects.toThrow(
      /You haven't accepted/,
    );
    await messaging.manageFriend("natsu", {
      action: "add",
      who: "yoshimi",
      message: "fine",
    });
    await vi.waitFor(() =>
      expect(heard("yoshimi")).toEqual([
        '*accepts the friend request: "fine"*',
      ]),
    );
    await text("yoshimi", "natsu", "yay");
    await vi.waitFor(() => expect(heard("natsu")).toContain("yay"));
    expect(friendsChanged).toHaveBeenCalledTimes(2);
  });

  it("doesn't count an ending as something they wrote", async () => {
    const { messaging, text } = world();
    await text("airi", "natsu", "morning");
    await messaging.manageFriend("natsu", { action: "delete", who: "airi" });
    expect(await messaging.phone("airi", 2000)).toMatchObject([
      { with: "natsu", messages: 1, bothWrote: false },
    ]);
  });

  it("keeps an ending from the other, who learns of it when a text doesn't go", async () => {
    const { messaging, text, heard, awaiting } = world();
    await text("airi", "natsu", "morning");
    await vi.waitFor(() => expect(awaiting).toHaveBeenCalledTimes(1));
    await messaging.manageFriend("airi", { action: "delete", who: "natsu" });
    // Nor does she wait for an answer to it.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(awaiting).toHaveBeenCalledTimes(1);
    const [chat] = await messaging.listChats("natsu");
    const chatId = (await messaging.observeChats([], { kind: "text" }))[0].chat
      .id;
    expect(chat).toBeDefined();
    const seenBy = async (userId: string) =>
      (await messaging.getChatHistory({ chatId, userId })).messages.map(
        ({ text }) => text,
      );
    expect(await seenBy("natsu")).toEqual(["morning"]);
    expect(await seenBy("airi")).toEqual([
      "morning",
      "deletes natsu as a friend",
    ]);
    expect(
      (await messaging.observeChatHistory({ chatId })).messages,
    ).toHaveLength(2);
    expect(heard("natsu")).not.toContain("*deletes natsu as a friend*");
    await expect(text("natsu", "airi")).rejects.toThrow(
      /not on airi's friends list any more/,
    );
    await expect(text("airi", "natsu")).rejects.toThrow(/aren't friends/);
  });

  it("lets someone bring only their own friends into a group", async () => {
    const { messaging } = world();
    await expect(
      messaging.createGroup("airi", ["natsu", "yoshimi"], null),
    ).rejects.toThrow(/aren't friends/);
    await messaging.manageFriend("yoshimi", { action: "add", who: "airi" });
    await messaging.manageFriend("airi", { action: "add", who: "yoshimi" });
    // Natsu and Yoshimi aren't friends, and meet in Airi's group.
    const group = await messaging.createGroup(
      "airi",
      ["natsu", "yoshimi"],
      null,
    );
    await messaging.send("natsu", "natsu", {
      sessionKey: group.sessionKey.replace("agent:airi:", ""),
      text: "who's this",
      requestId: "group",
    });
    await expect(
      messaging.manageChat("natsu", {
        action: "add_members",
        sessionKey: group.sessionKey.replace("agent:airi:", ""),
        members: ["kazusa"],
      }),
    ).rejects.toThrow(/aren't friends/);
  });
});
