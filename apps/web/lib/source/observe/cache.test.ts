import type {
  ChatMessage,
  ObservedChat,
  ObservedChatsResponse,
} from "@kazusa/client";
import { unstable_serialize, type Cache, type ScopedMutator } from "swr";
import { unstable_serialize as infiniteKey } from "swr/infinite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyObservedChange, applyObservedMessage } from "./cache";
import {
  fetchObservedChat,
  observedHuddlesKey,
  observedTextsKeyGetter,
  textsFilterKey,
} from "./http";

vi.mock("./http", async (original) => ({
  ...(await original<typeof import("./http")>()),
  fetchObservedChat: vi.fn(),
}));

const chat = (
  id: string,
  sequence: number,
  members = ["alice", "bob"],
): ObservedChat => ({
  id,
  type: id.startsWith("huddle:") ? "huddle" : "direct",
  name: "",
  members,
  lastMessage: { text: `line ${sequence}`, timestamp: sequence, sequence },
});

const line = (sequence: number): ChatMessage => ({
  id: `m${sequence}`,
  requestId: `r${sequence}`,
  sequence,
  senderId: "alice",
  senderName: "Alice",
  text: `line ${sequence}`,
  timestamp: sequence,
});

/** A cache SWR's global mutate would write through, without SWR. */
function harness() {
  const store = new Map<string, { data?: unknown }>();
  const cache = store as unknown as Cache<unknown>;
  const mutate = (async (key: string, update: unknown) => {
    const current = store.get(key)?.data;
    const data =
      typeof update === "function"
        ? (update as (value: unknown) => unknown)(current)
        : update;
    store.set(key, { data });
    return data;
  }) as unknown as ScopedMutator;
  const texts = (filter = "") => infiniteKey(observedTextsKeyGetter(filter));
  const ids = (key: string) =>
    (store.get(key)?.data as ObservedChatsResponse[]).map((page) =>
      page.chats.map((c) => c.id),
    );
  return { store, cache, mutate, texts, ids };
}

describe("observed chat lists, kept by the stream", () => {
  beforeEach(() => vi.mocked(fetchObservedChat).mockReset());

  it("moves a chat with a new line from a later page to the top, keeping the cursors", async () => {
    const h = harness();
    h.store.set(h.texts(), {
      data: [
        {
          chats: [chat("direct:a", 9), chat("direct:b", 8)],
          hasMore: true,
          nextCursor: "8:direct:b",
        },
        { chats: [chat("direct:c", 5)], hasMore: false },
      ],
    });
    await applyObservedMessage(h.cache, h.mutate, "direct:c", line(10));
    expect(h.ids(h.texts())).toEqual([
      ["direct:c", "direct:a", "direct:b"],
      [],
    ]);
    const [first] = h.store.get(h.texts())?.data as ObservedChatsResponse[];
    expect(first.nextCursor).toBe("8:direct:b");
    expect(first.chats[0].lastMessage?.text).toBe("line 10");
    expect(fetchObservedChat).not.toHaveBeenCalled();
  });

  it("reads a chat no list holds once, and adds it only where it belongs", async () => {
    const h = harness();
    const bobs = h.texts(textsFilterKey({ member: "bob" }));
    const carols = h.texts(textsFilterKey({ member: "carol" }));
    for (const key of [h.texts(), bobs, carols])
      h.store.set(key, { data: [{ chats: [], hasMore: false }] });
    vi.mocked(fetchObservedChat).mockResolvedValue(chat("direct:new", 1));
    await applyObservedMessage(h.cache, h.mutate, "direct:new", line(2));
    expect(fetchObservedChat).toHaveBeenCalledTimes(1);
    expect(h.ids(h.texts())).toEqual([["direct:new"]]);
    expect(h.ids(bobs)).toEqual([["direct:new"]]);
    expect(h.ids(carols)).toEqual([[]]);
  });

  it("keeps live DMs and groups in separate lists even with the same members", async () => {
    const h = harness();
    const direct = h.texts(textsFilterKey({ kind: "direct" }));
    const group = h.texts(textsFilterKey({ kind: "group" }));
    for (const key of [h.texts(), direct, group])
      h.store.set(key, { data: [{ chats: [], hasMore: false }] });
    vi.mocked(fetchObservedChat)
      .mockResolvedValueOnce(chat("direct:a", 1))
      .mockResolvedValueOnce({ ...chat("group:b", 2), type: "group" });
    await applyObservedMessage(h.cache, h.mutate, "direct:a", line(3));
    await applyObservedMessage(h.cache, h.mutate, "group:b", line(4));
    expect(h.ids(h.texts())).toEqual([["group:b", "direct:a"]]);
    expect(h.ids(direct)).toEqual([["direct:a"]]);
    expect(h.ids(group)).toEqual([["group:b"]]);
  });

  it("reads nothing when no list of that kind is kept", async () => {
    const h = harness();
    await applyObservedMessage(h.cache, h.mutate, "direct:x", line(1));
    await applyObservedMessage(h.cache, h.mutate, "huddle:x", line(2));
    expect(fetchObservedChat).not.toHaveBeenCalled();
  });

  it("drops a talk that ended from the talks going on, and adds one that began", async () => {
    const h = harness();
    const huddles = unstable_serialize(observedHuddlesKey());
    h.store.set(huddles, {
      data: { chats: [chat("huddle:old", 3), chat("huddle:on", 4)] },
    });
    vi.mocked(fetchObservedChat).mockResolvedValue({
      ...chat("huddle:old", 3),
      ended: true,
    });
    await applyObservedChange(h.cache, h.mutate, "huddle:old");
    vi.mocked(fetchObservedChat).mockResolvedValue(chat("huddle:new", 0));
    await applyObservedChange(h.cache, h.mutate, "huddle:new");
    expect(
      (h.store.get(huddles)?.data as ObservedChatsResponse).chats.map(
        (c) => c.id,
      ),
    ).toEqual(["huddle:on", "huddle:new"]);
  });

  it("keeps a line the stream brought while a read of the chat was out", async () => {
    const h = harness();
    h.store.set(h.texts(), {
      data: [{ chats: [chat("group:a", 1)], hasMore: false }],
    });
    let land: (read: ObservedChat) => void = () => {};
    vi.mocked(fetchObservedChat).mockReturnValue(
      new Promise((resolve) => (land = resolve)),
    );
    const change = applyObservedChange(h.cache, h.mutate, "group:a");
    await applyObservedMessage(h.cache, h.mutate, "group:a", line(2));
    // Read before line 2, renamed since.
    land({ ...chat("group:a", 1), name: "Renamed" });
    await change;
    const [first] = h.store.get(h.texts())?.data as ObservedChatsResponse[];
    expect(first.chats[0]).toMatchObject({
      name: "Renamed",
      lastMessage: { sequence: 2 },
    });
  });

  it("takes a chat the player joined out of every list", async () => {
    const h = harness();
    h.store.set(h.texts(), {
      data: [{ chats: [chat("direct:a", 2)], hasMore: false }],
    });
    vi.mocked(fetchObservedChat).mockResolvedValue(null);
    await applyObservedChange(h.cache, h.mutate, "direct:a");
    expect(h.ids(h.texts())).toEqual([[]]);
  });
});
