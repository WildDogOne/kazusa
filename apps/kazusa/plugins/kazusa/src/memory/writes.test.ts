import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parsePage } from "./page.ts";
import {
  applyOperation,
  newPage,
  withField,
  withNote,
  plansOn,
  withPlan,
  linesMeant,
  planDays,
  threadsOf,
  withoutPlan,
  withoutThread,
  withThread,
} from "./writes.ts";

const note = {
  date: "2026-10-30",
  source: "told by natsu",
  certainty: "suspect",
  text: "It may\nclose.",
} as const;

describe("withNote", () => {
  it("puts the newest first, in a form the parser reads", () => {
    const once = withNote(
      "# Angel 24\n\nOpen.\n\n## Notes\n\n- 2026-10-01 (seen it, sure): Old.\n",
      note,
    );
    const page = parsePage(once, "concepts/angel.md");
    expect(page.problems).toEqual([]);
    expect(page.notes.map(({ text }) => text)).toEqual([
      "It may close.",
      "Old.",
    ]);
  });

  it("makes the section on a page without one", () => {
    const page = parsePage(
      withNote(newPage("Tea", "seen it"), note),
      "concepts/tea.md",
    );
    expect(page.name).toBe("Tea");
    expect(page.notes).toHaveLength(1);
  });
});

describe("withPlan", () => {
  it("adds to the day's section without touching the next", () => {
    const raw =
      "# Memory\n\n## Plans recorded for 2026-10-30\n\n- Lunch.\n\n## Long-Term Goals\n\n- Pass.\n";
    const next = withPlan(raw, "2026-10-30", "Meet Airi.");
    expect(next).toContain("- Lunch.\n- Meet Airi.\n\n## Long-Term Goals");
    expect(withPlan(raw, "2026-10-31", "Bake.")).toContain(
      "## Plans recorded for 2026-10-31\n\n- Bake.\n",
    );
  });
});

describe("plansOn", () => {
  it("reads one day's plans, each as one line", () => {
    const raw =
      "## Plans recorded for 2026-10-30\n\n- [HARD_BLOCK] 16:00 Meet Airi\n  at the club room.\n- Bake.\n\n## Plans recorded for 2026-10-31\n\n- Rest.\n";
    expect(plansOn(raw, "2026-10-30")).toEqual([
      "[HARD_BLOCK] 16:00 Meet Airi at the club room.",
      "Bake.",
    ]);
    expect(plansOn(raw, "2026-11-01")).toEqual([]);
  });
});

describe("applyOperation", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "kazusa-writes-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("keeps an edit made while the operation ran", () => {
    const file = path.join(root, "page.md");
    writeFileSync(file, "first");
    let raced = false;
    applyOperation(file, (current) => {
      if (!raced) {
        raced = true;
        writeFileSync(file, "human edit");
      }
      return `${current} + note`;
    });
    expect(readFileSync(file, "utf8")).toBe("human edit + note");
  });

  it("creates what is missing", () => {
    const file = path.join(root, "deep", "er", "page.md");
    applyOperation(file, (current) => current ?? "new");
    expect(readFileSync(file, "utf8")).toBe("new");
  });
});

describe("withField", () => {
  it("replaces a multi-line wrapped field cleanly without leaving trailing lines", () => {
    const raw = [
      "---",
      'name: "Neru Mikamo"',
      'aliases: ["Neru", "President"]',
      "summary:",
      '  "Our president is a dear, so long as someone keeps her game controller out of',
      '  reach."',
      'relation: "club president"',
      "learned: always known",
      "---",
      "",
      "# Neru Mikamo",
      "",
      "Body.",
      "",
    ].join("\n");
    const next = withField(raw, "summary", JSON.stringify("Updated summary."));
    const page = parsePage(next, "characters/neru-mikamo.md");
    expect(page.problems).toEqual([]);
    expect(page.summary).toBe("Updated summary.");
    expect(page.relation).toBe("club president");
    expect(next).not.toContain("game controller");
    expect(next).toContain("# Neru Mikamo\n\nBody.\n");
  });

  it("replaces a block scalar containing blank lines while keeping blank lines between keys", () => {
    const raw = [
      "---",
      "name: Tea",
      "summary: |",
      "  First paragraph.",
      "",
      "  Second paragraph.",
      "",
      "relation: staple",
      "---",
      "",
      "# Tea",
      "",
    ].join("\n");
    const next = withField(raw, "summary", JSON.stringify("Simple tea."));
    const page = parsePage(next, "concepts/tea.md");
    expect(page.problems).toEqual([]);
    expect(page.summary).toBe("Simple tea.");
    expect(page.relation).toBe("staple");
    expect(next).toContain('summary: "Simple tea."\n\nrelation: staple');
  });

  it("preserves literal dollar signs in values", () => {
    const raw = "---\nname: Shop\nsummary: Old.\n---\n\n# Shop\n";
    const next = withField(
      raw,
      "summary",
      JSON.stringify("Costs $100 or $$2."),
    );
    const page = parsePage(next, "concepts/shop.md");
    expect(page.problems).toEqual([]);
    expect(page.summary).toBe("Costs $100 or $$2.");
  });

  it("heals front matter that already has orphaned continuation lines", () => {
    const broken = [
      "---",
      'name: "Neru Mikamo"',
      'summary: "Broken earlier."',
      '  "Old line 1',
      '  old line 2."',
      'relation: "club president"',
      "---",
      "",
      "# Neru Mikamo",
      "",
    ].join("\n");
    const next = withField(broken, "summary", JSON.stringify("Healed."));
    const page = parsePage(next, "characters/neru-mikamo.md");
    expect(page.problems).toEqual([]);
    expect(page.summary).toBe("Healed.");
    expect(page.relation).toBe("club president");
  });

  it("handles empty front matter and missing front matter", () => {
    const empty = "---\n---\n\n# Empty\n";
    expect(withField(empty, "seen", "2026-11-27")).toBe(
      "---\nseen: 2026-11-27\n---\n\n# Empty\n",
    );
    expect(withField("# Bare\n", "seen", "2026-11-27")).toBe(
      "---\nseen: 2026-11-27\n---\n\n# Bare\n",
    );
  });
});

describe("crossing off what is done", () => {
  const PARFAIT =
    "[HARD_BLOCK] Sensei's birthday is January 1st — promised an extra-tall parfait at Desert Rose.";
  const SHOP = "Sweets shop with Sensei on Saturday.";

  it("finds the line meant by a few of its words, or none", () => {
    const lines = [SHOP, PARFAIT];
    expect(linesMeant(lines, "the birthday parfait")).toEqual([PARFAIT]);
    expect(linesMeant(lines, "Sensei")).toEqual(lines);
    expect(linesMeant(lines, "the ramen debt")).toEqual([]);
    expect(linesMeant(lines, "it is done")).toEqual([]);
  });

  it("takes one thread off a page, and leaves the rest", () => {
    let raw = withThread(newPage("Sensei", "seen it"), PARFAIT);
    raw = withNote(withThread(raw, SHOP), note);
    const next = withoutThread(raw, PARFAIT);
    const page = parsePage(next, "characters/sensei.md");
    expect(page.openThreads).toEqual([SHOP]);
    expect(page.notes).toHaveLength(1);
    expect(threadsOf(withoutThread(next, SHOP))).toEqual([]);
    expect(withoutThread(raw, "Something else.")).toBe(raw);
  });

  it("takes one plan off its day, and the heading with the last", () => {
    const raw =
      "# Memory\n\n## Plans recorded for 2027-01-01\n\n- Parfait.\n- Ramen\n  at three.\n\n## Goals\n\n- Pass.\n";
    const next = withoutPlan(raw, "2027-01-01", "Parfait.");
    expect(plansOn(next, "2027-01-01")).toEqual(["Ramen at three."]);
    expect(next).toContain("## Goals\n\n- Pass.\n");
    expect(withoutPlan(next, "2027-01-01", "Ramen at three.")).toBe(
      "# Memory\n\n## Goals\n\n- Pass.\n",
    );
    expect(planDays(raw)).toEqual(["2027-01-01"]);
  });
});

describe("withThread", () => {
  it("adds a thread, says one already open once, and keeps the newest", () => {
    let raw = newPage("Tobin", "seen it");
    raw = withThread(raw, "He owes me ten coppers.");
    raw = withThread(raw, "He  owes me ten coppers. ");
    raw = withThread(raw, "The net still needs mending.", 2);
    expect(parsePage(raw, "characters/tobin.md").openThreads).toEqual([
      "He owes me ten coppers.",
      "The net still needs mending.",
    ]);
    raw = withThread(raw, "He asked about the boat.", 2);
    expect(parsePage(raw, "characters/tobin.md").openThreads).toEqual([
      "The net still needs mending.",
      "He asked about the boat.",
    ]);
  });
});
