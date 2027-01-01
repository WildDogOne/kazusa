import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryIndex } from "./index.ts";

const page = (name: string, summary: string, body: string): string =>
  `---\nknown:\n  everyone: heard of\nsummary: ${summary}\n---\n\n# ${name}\n\n${body}\n`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function world() {
  const root = mkdtempSync(path.join(tmpdir(), "kazusa-index-cache-"));
  roots.push(root);
  const write = (relative: string, content: string): void => {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    // A rewrite inside one mtime tick must still read as a change.
    const later = new Date(
      Date.now() + roots.length * 1000 + Math.random() * 1000,
    );
    utimesSync(file, later, later);
  };
  write(
    "world/concepts/harbor.md",
    page(
      "Harbor",
      "The old harbor.",
      "Fishing boats and lanterns line the harbor wall.",
    ),
  );
  write(
    "agents/ann/wiki/concepts/boat.md",
    page("Boat", "Ann's boat.", "My little boat is moored by the harbor wall."),
  );
  const index = new MemoryIndex({
    worldDir: path.join(root, "world"),
    workspaceDir: (agentId) => path.join(root, "agents", agentId),
    worldRefreshMs: 0,
  });
  index.world();
  index.personal("ann");
  return { index, write };
}

const vector = (...values: number[]): Float32Array => Float32Array.from(values);

describe("the wiki index's kept answers", () => {
  it("search and word matches see a page written since they were kept", () => {
    const { index, write } = world();
    const before = index.search("ann", "lantern festival");
    expect(before.map((hit) => hit.pageId)).toEqual(["harbor"]);
    expect(index.search("ann", "lantern festival")).toBe(before);

    write(
      "agents/ann/wiki/concepts/festival.md",
      page(
        "Festival",
        "The lantern festival.",
        "The lantern festival lights up the harbor.",
      ),
    );
    index.personal("ann");
    const after = index.search("ann", "lantern festival");
    expect(after.map((hit) => hit.pageId)).toContain("festival");
    expect(
      index.wordsMatched("ann", "lantern festival", ["festival", "harbor"]),
    ).toEqual(
      new Map([
        ["festival", 2],
        ["harbor", 1],
      ]),
    );
  });

  it("a change in someone else's wiki is a new search too: BM25 reads the whole table", () => {
    const { index, write } = world();
    const before = index.search("ann", "harbor wall");
    write(
      "agents/bo/wiki/concepts/wall.md",
      page(
        "Wall",
        "A wall.",
        "The harbor wall, the harbor wall, the harbor wall.",
      ),
    );
    index.personal("bo");
    const after = index.search("ann", "harbor wall");
    expect(after).not.toBe(before);
    expect(after.map((hit) => hit.pageId)).toEqual(
      before.map((hit) => hit.pageId),
    );
  });

  it("nearest merges the kept world half with the character's own, as one sort would", () => {
    const { index } = world();
    const chunks = [
      ...index.passages("ann", "harbor"),
      ...index.passages("ann", "boat"),
    ];
    index.addVectors(
      chunks.map((chunk, i): [string, number[]] => [
        chunk.text,
        i % 2 ? [1, 0] : [0.6, 0.8],
      ]),
    );
    const hits = index.nearest("ann", vector(1, 0));
    expect(hits.map((hit) => hit.score)).toEqual(
      [...hits.map((hit) => hit.score)].sort((a, b) => b - a),
    );
    expect(new Set(hits.map((hit) => hit.scope))).toEqual(
      new Set(["world", "agent:ann"]),
    );
    // New vectors are seen at once, kept world half included.
    index.addVectors(
      chunks.map((chunk): [string, number[]] => [chunk.text, [0, 1]]),
    );
    expect(
      index.nearest("ann", vector(1, 0)).every((hit) => hit.score === 0),
    ).toBe(true);
  });

  it("nearest scores by cosine, whatever length a provider's vectors have", () => {
    const { index } = world();
    const [first, second] = index.passages("ann", "harbor");
    index.addVectors([
      [first.text, [3, 4]],
      [second.text, [-8, 6]],
    ]);
    const query = vector(6, 8);
    const hits = index.nearest("ann", query);
    expect(hits.map((hit) => hit.text)).toEqual([first.text, second.text]);
    expect(hits[0].score).toBeCloseTo(1, 6);
    expect(hits[1].score).toBeCloseTo(0, 6);
    // The query asked with is left as it was.
    expect([...query]).toEqual([6, 8]);
  });

  it("searches stories apart, so that neither crowds the other out", () => {
    const { index, write } = world();
    for (let n = 0; n < 9; n += 1)
      write(
        `agents/ann/wiki/stories/2026-03-08-harbor-${n}.md`,
        `---\nname: Ann at the harbor\ndate: 2026-03-08\n---\n\nHarbor wall, harbor boats, harbor ${n}.\n`,
      );
    // One in the world's wiki is nobody's own.
    write(
      "world/stories/2026-03-08-wall.md",
      page("Wall", "The harbor wall.", "Harbor wall, harbor wall."),
    );
    index.world();
    index.personal("ann");
    index.addVectors(
      index
        .unembedded(["world", "agent:ann"], 1_000)
        .map((text) => [text, /Harbor wall,/.test(text) ? [1, 0] : [1, 1]]),
    );
    const pages = (hits: { pageId: string }[]) => [
      ...new Set(hits.map(({ pageId }) => pageId)),
    ];
    for (const find of [
      (stories: boolean) =>
        index.search("ann", "harbor wall", { limit: 4, stories }),
      (stories: boolean) =>
        index.nearest("ann", vector(1, 0), { limit: 4, stories }),
    ]) {
      expect(pages(find(false)).sort()).toEqual(["boat", "harbor"]);
      expect(find(true)).toHaveLength(4);
      expect(pages(find(true)).every((id) => id.includes("-harbor-"))).toBe(
        true,
      );
    }
  });

  it("nearest's world half is shared by everyone and dropped when a world page changes", () => {
    const { index, write } = world();
    const harbor = index.passages("ann", "harbor");
    index.addVectors(
      harbor.map((chunk): [string, number[]] => [chunk.text, [1, 0]]),
    );
    expect(index.nearest("bo", vector(1, 0)).map((hit) => hit.pageId)).toEqual(
      harbor.map(() => "harbor"),
    );
    write(
      "world/concepts/market.md",
      page("Market", "The fish market.", "Fresh fish every dawn."),
    );
    index.world();
    const market = index.passages("ann", "market");
    index.addVectors(
      market.map((chunk): [string, number[]] => [chunk.text, [1, 0]]),
    );
    expect(
      index.nearest("bo", vector(1, 0)).map((hit) => hit.pageId),
    ).toContain("market");
  });
});
