import { describe, expect, it } from "vitest";
import type { Chunk } from "./message-database.ts";
import { endedConversation } from "./register.ts";

const chunk = (
  n: number,
  first: number,
  last: number,
  closed: Chunk["closed"],
): Chunk => ({
  n,
  chatId: "huddle:a",
  firstSequence: first,
  lastSequence: last,
  firstAt: first * 60_000,
  lastAt: last * 60_000,
  lines: last - first + 1,
  medium: "speech" as Chunk["medium"],
  ...(closed ? { closed } : {}),
  ids: [],
  audience: ["arona"],
});

describe("endedConversation", () => {
  const chunks = [
    chunk(1, 1, 3, "silence"),
    chunk(2, 4, 9, "size"),
    chunk(3, 9, 12, "silence"),
  ];
  const store = {
    chunkBefore: ({ firstSequence }: Pick<Chunk, "firstSequence">) =>
      chunks.filter((c) => c.firstSequence < firstSequence).at(-1),
    page: (_chat: string, { before }: { before?: number; limit: number }) => ({
      hasMore: false,
      messages: Array.from({ length: (before ?? 1) - 1 }, (_, i) => ({
        createdAt: 0,
        value: {
          id: `m${i + 1}`,
          sequence: i + 1,
          sender: i % 2 ? "plana" : "arona",
          senderName: i % 2 ? "Plana" : "Arona",
          chatId: "huddle:a",
          audience: ["arona", "plana"],
          params: { text: `line ${i + 1}` },
          timestamp: (i + 1) * 60_000,
          copies: [],
        },
      })),
    }),
  };

  it("reads from the silence before, through chunks the size cap closed", () => {
    const ended = endedConversation(store as never, 5, chunks[2]);
    expect(ended.lines.map((line) => line.text)).toEqual(
      [4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => `line ${n}`),
    );
    expect(ended.audience).toEqual(["arona", "plana"]);
    expect(ended.seq).toBe(5);
  });

  it("ends nothing when the size cap closed it", () => {
    expect(endedConversation(store as never, 4, chunks[1]).lines).toEqual([]);
  });
});
