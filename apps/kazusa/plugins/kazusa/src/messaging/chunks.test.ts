import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { indexChunks, type ChunkEmbedderLike } from "./chunk-index.ts";
import {
  CHUNK_OVERLAP,
  EPISODE_TOKENS,
  lineCost,
  tailOf,
  tailStart,
} from "./chunks.ts";
import { openMessageDatabase, type MessageStore } from "./message-database.ts";
import type { MessageDelivery } from "./messaging.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = Date.parse("2026-11-20T09:00:00Z");

let sequence = 0;

/** One delivered message, read by everyone in `audience` but `unread`. */
function said(
  sender: string,
  chatId: string,
  audience: readonly string[],
  minute: number,
  text: string,
  unread: readonly string[] = [],
): MessageDelivery {
  sequence += 1;
  const at = T0 + minute * MINUTE;
  return {
    id: `c${sequence}`,
    sequence,
    sender,
    senderName: sender.toUpperCase(),
    chatId,
    audience,
    params: { requestId: `r${sequence}`, text },
    timestamp: at,
    copies: audience.map((agentId) => ({
      agentId,
      sessionKey: `agent:${agentId}:chat:${chatId}`,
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

async function save(
  store: MessageStore,
  messages: readonly MessageDelivery[],
  placeId?: string,
): Promise<void> {
  for (const message of messages)
    await store.register(message.id, message, placeId ? { placeId } : {});
}

/** A line of about `tokens` as a chunk counts it. */
const words = (tokens: number, word = "lantern"): string =>
  Array.from(
    { length: Math.ceil((tokens * 4) / (word.length + 1)) },
    () => word,
  )
    .join(" ")
    .slice(0, tokens * 4 - 12);

const pair = ["alice", "bob"];

describe("episode chunks", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("closes a chunk at a silence, by medium, and keeps what it covers", async () => {
    const store = openMessageDatabase({ path: ":memory:", now: () => 7 });
    const lines = [
      said("bob", "huddle:h", pair, 0, "the kite is torn"),
      said("alice", "huddle:h", pair, 10, "I can mend it"),
      // Sixteen minutes on: another conversation.
      said("bob", "huddle:h", pair, 26, "thanks again"),
    ];
    await save(store, lines, "harbour");
    const closed = store.lastClosed("huddle:h");
    expect(closed).toEqual({
      n: expect.any(Number),
      chatId: "huddle:h",
      firstSequence: lines[0].sequence,
      lastSequence: lines[1].sequence,
      firstAt: lines[0].timestamp,
      lastAt: lines[1].timestamp,
      lines: 2,
      medium: "in person",
      place: "harbour",
      closed: "silence",
      ids: [lines[0].id, lines[1].id],
      audience: ["alice", "bob"],
    });
    // A text may wait for its reply: an hour of quiet ends one.
    const texts = [
      said("bob", "direct:ab", pair, 0, "kite on saturday?"),
      said("alice", "direct:ab", pair, 50, "yes, the red one"),
    ];
    await save(store, texts);
    expect(store.lastClosed("direct:ab")).toBeUndefined();
    expect(store.closeQuiet(T0 + 24 * HOUR)).toBe(2);
    expect(store.lastClosed("direct:ab")).toMatchObject({
      medium: "text",
      closed: "silence",
      ids: texts.map((line) => line.id),
    });
    // The huddle's open chunk closed in the same pass: quiet past 15 minutes.
    expect(store.lastClosed("huddle:h")?.ids).toEqual([lines[2].id]);
    expect(store.closeQuiet(T0 + 30 * HOUR)).toBe(0);
  });

  it("closes at the size cap, sharing its last lines with the next", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    const lines = Array.from({ length: 12 }, (_, i) =>
      said(i % 2 ? "alice" : "bob", "group:g", pair, i, words(60)),
    );
    await save(store, lines);
    const first = store.lastClosed("group:g")!;
    expect(first.closed).toBe("size");
    // Under the cap, the shared lines included.
    const cost = (chunk: { ids: readonly string[] }) =>
      chunk.ids.reduce(
        (sum, id) => sum + lineCost(lines.find((line) => line.id === id)!),
        0,
      );
    expect(cost(first)).toBeLessThanOrEqual(EPISODE_TOKENS);
    expect(store.closeQuiet(T0 + 13 * HOUR)).toBe(1);
    const second = store.lastClosed("group:g")!;
    expect(second.ids.slice(0, CHUNK_OVERLAP)).toEqual(
      first.ids.slice(-CHUNK_OVERLAP),
    );
    expect(second.firstSequence).toBe(
      lines.find((line) => line.id === first.ids.at(-CHUNK_OVERLAP))!.sequence,
    );
    // A line they share is in each of them, and none is missed.
    const over = (from: number, to: number) =>
      store.chunksOver({ chatId: "group:g", from, to });
    const all = over(0, 99);
    expect(all.length).toBeGreaterThan(2);
    for (const { sequence } of lines)
      expect(over(sequence, sequence)).toEqual(
        all.filter(
          ({ firstSequence, lastSequence }) =>
            firstSequence <= sequence && lastSequence >= sequence,
        ),
      );
  });

  it("finds closed chunks by words spread over their lines, and only those", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    await save(store, [
      said("bob", "direct:ab", pair, 0, "can you lend me the ladder"),
      said("alice", "direct:ab", pair, 1, "sure, by friday"),
    ]);
    // Still open: its lines are searched one by one, not as a chunk.
    expect(
      store.findChunks("alice", '"ladder" AND "friday"', { limit: 5 }),
    ).toEqual([]);
    store.closeQuiet(T0 + 13 * HOUR);
    const [hit] = store.findChunks("alice", '"ladder" AND "friday"', {
      limit: 5,
    });
    expect(hit?.chunk.lines).toBe(2);
    expect(hit.score).toBeGreaterThan(0);
    // Not a reader's, not found; and not before `since`.
    expect(store.findChunks("carol", '"ladder"', { limit: 5 })).toEqual([]);
    expect(
      store.findChunks("alice", '"ladder"', { limit: 5, since: T0 + HOUR }),
    ).toEqual([]);
  });

  it("gives a huddle member a chunk only when they took in half its lines", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    const all = ["alice", "bob", "carol"];
    const lines = [
      said("bob", "huddle:h", pair, 0, "the festival lantern budget"),
      said("alice", "huddle:h", pair, 1, "we can afford twelve"),
      said("bob", "huddle:h", pair, 2, "and the paper ones"),
      // Carol walks up for the last line, and hasn't read one of hers.
      said("alice", "huddle:h", all, 3, "festival starts at dusk"),
      said("bob", "huddle:h", all, 4, "lantern duty is yours", ["carol"]),
    ];
    await save(store, lines);
    store.closeQuiet(T0 + HOUR);
    const find = (who: string) =>
      store.findChunks(who, '"festival"', { limit: 5 }).length;
    expect(find("alice")).toBe(1);
    expect(find("carol")).toBe(0);
    const [chunk] = store.findChunks("alice", '"festival"', { limit: 5 });
    expect(store.chunkLines("carol", chunk.chunk).map((l) => l.id)).toEqual([
      lines[3].id,
    ]);
  });

  it("embeds closed chunks from a checkpoint, retrying a failed batch", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    for (let i = 0; i < 5; i += 1)
      await save(store, [
        said("bob", `direct:${i}`, pair, i, `topic number ${i}`),
      ]);
    store.closeQuiet(T0 + 13 * HOUR);
    let fail = true;
    const embed = vi.fn(async (texts: readonly string[]) => {
      if (fail) throw new Error("HTTP 500");
      return texts.map((_, i) => [1, i, 0]);
    });
    const embedder: ChunkEmbedderLike = { vectors: "test/one", embed };
    const deps = {
      store,
      embedder: async () => embedder,
      now: () => T0 + 13 * HOUR,
      warn: () => {},
      batch: 2,
    };
    await expect(indexChunks(deps)).rejects.toThrow("HTTP 500");
    expect(store.chunkIndexState("test/one")).toMatchObject({
      closed: 5,
      embeddedThrough: 0,
      oldestPendingAt: expect.any(Number),
    });
    fail = false;
    expect(await indexChunks(deps)).toBe(5);
    expect(store.chunkIndexState("test/one")).toEqual({
      closed: 5,
      embeddedThrough: 5,
    });
    // Nothing new: no call.
    embed.mockClear();
    expect(await indexChunks(deps)).toBe(0);
    expect(embed).not.toHaveBeenCalled();
    // Without a model, words only: nothing embeds, nothing fails.
    expect(
      await indexChunks({ ...deps, embedder: async () => undefined }),
    ).toBe(0);
    const near = store.nearestChunks(
      "alice",
      "test/one",
      [Float32Array.from([1, 0, 0])],
      { limit: 2 },
    );
    expect(near).toHaveLength(1);
    expect(near[0]).toHaveLength(2);
    expect(near[0][0].score).toBeGreaterThanOrEqual(near[0][1].score);
    expect(
      store.nearestChunks(
        "alice",
        "test/other",
        [Float32Array.from([1, 0, 0])],
        { limit: 2 },
      ),
    ).toEqual([[]]);
  });

  it("rebuilds lost chunks from the messages, reusing their vectors", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "kazusa-chunks-"));
    const file = path.join(dir, "messages.sqlite");
    const store = openMessageDatabase({ path: file });
    const lines = [
      said("bob", "huddle:r", pair, 0, "first conversation"),
      said("alice", "huddle:r", pair, 1, "indeed it is"),
      said("bob", "huddle:r", pair, 40, "second conversation"),
    ];
    await save(store, lines);
    store.closeQuiet(T0 + 2 * HOUR);
    const embed = vi.fn(async (texts: readonly string[]) =>
      texts.map(() => [1, 0]),
    );
    const deps = {
      store,
      embedder: async () => ({ vectors: "test/one", embed }),
      now: () => T0 + 2 * HOUR,
      warn: () => {},
    };
    expect(await indexChunks(deps)).toBe(2);
    const before = store.lastClosed("huddle:r");
    // Lose the chunk tables, as an old or damaged file would.
    const raw = new DatabaseSync(file);
    raw.exec(
      "DROP TABLE chunk_text; DROP TABLE chunk_audience; DROP TABLE chunks; DROP TABLE chunk_progress;",
    );
    raw.close();
    delete (globalThis as Record<symbol, unknown>)[
      Symbol.for("kazusa.messageDatabases")
    ];
    const reopened = openMessageDatabase({ path: file });
    expect(reopened.lastClosed("huddle:r")).toMatchObject({
      ids: [lines[0].id, lines[1].id],
    });
    reopened.closeQuiet(T0 + 2 * HOUR);
    expect(reopened.lastClosed("huddle:r")?.ids).toEqual(before?.ids);
    embed.mockClear();
    // Same texts, same hashes: the checkpoint moves without a call.
    expect(await indexChunks({ ...deps, store: reopened })).toBe(0);
    expect(embed).not.toHaveBeenCalled();
    expect(reopened.chunkIndexState("test/one").embeddedThrough).toBe(2);
  });

  it("starts the tail after the last closed chunk, or up to `keep` before it in one conversation", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    // An earlier conversation, then a long one the cap cuts several times.
    const earlier = said("bob", "huddle:t", pair, 0, words(60));
    const lines = Array.from({ length: 14 }, (_, i) =>
      said(i % 2 ? "alice" : "bob", "huddle:t", pair, 30 + i, words(60)),
    );
    await save(store, [earlier, ...lines]);
    const last = store.lastClosed("huddle:t")!;
    expect(last.closed).toBe("size");
    expect(tailStart(store, "huddle:t")).toBe(last.lastSequence);
    expect(tailStart(store, "huddle:t", 1)).toBe(last.firstSequence - 1);
    const before = store.chunkHolding({
      chatId: "huddle:t",
      sequence: last.firstSequence - 1,
    })!;
    expect(tailStart(store, "huddle:t", 2)).toBe(before.firstSequence - 1);
    // Never past the silence that began this conversation.
    expect(tailStart(store, "huddle:t", 99)).toBe(earlier.sequence);
  });

  it("keeps in the tail what follows the kept chunks and the last minutes, newest first within its cap", () => {
    const lines = Array.from({ length: 10 }, (_, i) =>
      said("bob", "huddle:z", pair, i * 5, `line ${i}`),
    );
    const now = T0 + 50 * MINUTE;
    const texts = (kept: readonly MessageDelivery[]) =>
      kept.map((line) => line.params.text);
    // After the kept chunks: lines 7 on.
    expect(
      texts(
        tailOf(lines, lines[6].sequence, now, { minutes: 0, maxTokens: 1e9 }),
      ),
    ).toEqual(["line 7", "line 8", "line 9"]);
    // And the last 22 minutes: lines 6 on (minute 30 and later).
    expect(
      texts(
        tailOf(lines, lines[8].sequence, now, { minutes: 22, maxTokens: 1e9 }),
      ),
    ).toEqual(["line 6", "line 7", "line 8", "line 9"]);
    // Within the cap, the newest kept whole.
    const two = lineCost(lines[9]) + lineCost(lines[8]);
    expect(
      texts(tailOf(lines, -Infinity, now, { minutes: 0, maxTokens: two })),
    ).toEqual(["line 8", "line 9"]);
  });

  it("walks a text chat's tail back across a silence, as a phone shows it", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    // Asked in the morning, answered hours later, and on from there.
    const asked = said(
      "bob",
      "direct:ab",
      pair,
      0,
      "can you lend me the ladder?",
    );
    const answer = said(
      "alice",
      "direct:ab",
      pair,
      5 * 60,
      "sure, it's in the shed",
    );
    await save(store, [asked, answer]);
    store.closeQuiet(T0 + 7 * HOUR);
    expect(store.lastClosed("direct:ab")?.ids).toEqual([answer.id]);
    // The tail keeps the morning's question too: both closed chunks.
    expect(tailStart(store, "direct:ab", 2)).toBe(asked.sequence - 1);
  });

  it("keeps a chunk under the cap with its shared lines, however long the lines", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    const lines = Array.from({ length: 5 }, (_, i) =>
      said("bob", "group:big", pair, i, words(200)),
    );
    await save(store, lines);
    store.closeQuiet(T0 + 13 * HOUR);
    const raw = (
      store as unknown as { lastClosed: typeof store.lastClosed }
    ).lastClosed("group:big")!;
    const cost = (ids: readonly string[]) =>
      ids.reduce(
        (sum, id) => sum + lineCost(lines.find((line) => line.id === id)!),
        0,
      );
    expect(cost(raw.ids)).toBeLessThanOrEqual(EPISODE_TOKENS);
    // Each 200-token line is a chunk of its own: no room to share.
    expect(raw.ids).toHaveLength(1);
  });

  it("indexes every line of a message, not just after its speaker", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    await save(store, [
      said("bob", "direct:ab", pair, 0, "remember this\nladder"),
    ]);
    store.closeQuiet(T0 + 13 * HOUR);
    expect(store.findChunks("alice", '"ladder"', { limit: 5 })).toHaveLength(1);
  });

  it("cuts its chunks again when the cut never finished or the chunks are gone", async () => {
    dir = mkdtempSync(path.join(tmpdir(), "kazusa-chunks-"));
    const file = path.join(dir, "messages.sqlite");
    const lines = [
      said("bob", "huddle:m", pair, 0, "the lantern festival"),
      said("alice", "huddle:m", pair, 40, "paper boats on the river"),
    ];
    await save(openMessageDatabase({ path: file }), lines);
    const reopen = () => {
      delete (globalThis as Record<symbol, unknown>)[
        Symbol.for("kazusa.messageDatabases")
      ];
      return openMessageDatabase({ path: file });
    };
    // Stopped mid-cut: no marker, half-written rows.
    let raw = new DatabaseSync(file);
    raw.exec("DELETE FROM chunk_progress; DELETE FROM chunks WHERE n > 1");
    raw.close();
    let store = reopen();
    store.closeQuiet(T0 + 2 * HOUR);
    expect(store.findChunks("alice", '"boats"', { limit: 5 })).toHaveLength(1);
    // The chunks table lost, its search index kept: nothing stale matches.
    raw = new DatabaseSync(file);
    raw.exec("DROP TABLE chunks");
    raw.close();
    store = reopen();
    store.closeQuiet(T0 + 2 * HOUR);
    const hits = store.findChunks("alice", '"lantern" OR "boats"', {
      limit: 5,
    });
    expect(hits.map((hit) => hit.chunk.ids)).toEqual(
      expect.arrayContaining([[lines[0].id], [lines[1].id]]),
    );
    expect(hits).toHaveLength(2);
  });

  it("moves no checkpoint for unusable vectors, and writes nothing once released", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    await save(store, [said("bob", "direct:v", pair, 0, "hello there")]);
    store.closeQuiet(T0 + 13 * HOUR);
    const deps = (embed: ChunkEmbedderLike["embed"]) => ({
      store,
      embedder: async () => ({ vectors: "test/one", embed }),
      now: () => T0 + 13 * HOUR,
      warn: () => {},
    });
    await expect(indexChunks(deps(async () => [[]]))).rejects.toThrow(
      "unusable vector",
    );
    await expect(
      indexChunks(deps(async () => [[1, Number.NaN]])),
    ).rejects.toThrow("unusable vector");
    expect(store.chunkIndexState("test/one").embeddedThrough).toBe(0);
    const released = new AbortController();
    const embed = vi.fn(async () => {
      released.abort();
      return [[1, 0]];
    });
    expect(await indexChunks(deps(embed), released.signal)).toBe(0);
    expect(store.chunkIndexState("test/one").embeddedThrough).toBe(0);
    expect(await indexChunks(deps(embed), released.signal)).toBe(0);
    expect(embed).toHaveBeenCalledTimes(1);
  });

  it("reads only lines no closed chunk holds, and chunks without vectors, when asked", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    const closed = said("bob", "huddle:o", pair, 0, "the ladder story");
    await save(store, [closed]);
    store.closeQuiet(T0 + HOUR);
    const open = said("bob", "group:o", pair, 61, "ladder again");
    await save(store, [open]);
    expect(
      store
        .find("alice", '"ladder"', { limit: 5, unchunked: true })
        .map((hit) => hit.message.id),
    ).toEqual([open.id]);
    expect(store.find("alice", '"ladder"', { limit: 5 })).toHaveLength(2);
    const { texts, through } = store.pendingChunks("test/one", 10);
    expect(
      store.findChunks("alice", '"ladder"', {
        limit: 5,
        withoutVector: "test/one",
      }),
    ).toHaveLength(1);
    store.addChunkVectors(
      "test/one",
      texts.map(({ hash }) => ({ hash, vector: Float32Array.from([1, 0]) })),
      through,
    );
    expect(
      store.findChunks("alice", '"ladder"', {
        limit: 5,
        withoutVector: "test/one",
      }),
    ).toEqual([]);
    // A chunk the turn shows whole is left out before the limit.
    expect(
      store.findChunks("alice", '"ladder"', {
        limit: 5,
        hidden: { ids: [closed.id] },
      }),
    ).toEqual([]);
  });

  it("walks back to the previous chunk of the same chat, whatever other chats said between", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    // Sequences are global: another chat speaks between question and answer.
    const asked = said(
      "bob",
      "direct:ab",
      pair,
      0,
      "can you lend me the ladder?",
    );
    const elsewhere = said("bob", "group:x", pair, 1, "unrelated");
    const answer = said(
      "alice",
      "direct:ab",
      pair,
      5 * 60,
      "sure, it's in the shed",
    );
    await save(store, [asked, elsewhere, answer]);
    store.closeQuiet(T0 + 7 * HOUR);
    expect(tailStart(store, "direct:ab", 2)).toBe(asked.sequence - 1);
  });

  it("leaves out a chunk whose only unshown line the reader hasn't read", async () => {
    const store = openMessageDatabase({ path: ":memory:" });
    const shown = said("bob", "huddle:u", pair, 0, "the ladder is here");
    const unread = said("bob", "huddle:u", pair, 1, "the ladder again", [
      "alice",
    ]);
    await save(store, [shown, unread]);
    store.closeQuiet(T0 + HOUR);
    // Half read, so the chunk counts; but nothing in it is both read and new.
    expect(
      store.findChunks("alice", '"ladder"', {
        limit: 5,
        hidden: { ids: [shown.id] },
      }),
    ).toEqual([]);
    expect(store.findChunks("alice", '"ladder"', { limit: 5 })).toHaveLength(1);
  });
});
