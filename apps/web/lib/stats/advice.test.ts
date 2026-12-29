import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import { StatDefinitionSchema, type StatDefinition } from "@kazusa/client";
import { andList } from "@/lib/format";
import en from "@/messages/en.json";
import {
  catalogAdvice,
  statAdvice,
  type CatalogAdviceFormatter,
  type StatAdviceMessages,
} from "./advice";
import { STAT_EXAMPLES } from "./draft";

const tAdvice = createTranslator({
  locale: "en",
  messages: en,
  namespace: "settingsPages.states.advice",
});

const adviceMessages: StatAdviceMessages = {
  choiceReviewedText: tAdvice("choiceReviewedText"),
  choiceReviewedBrief: tAdvice("choiceReviewedBrief"),
  missingBandsText: tAdvice("missingBandsText"),
  missingBandsBrief: tAdvice("missingBandsBrief"),
  narrowBandsText: (stride, advised) =>
    tAdvice("narrowBandsText", { stride, advised }),
  narrowBandsBrief: (stride, advised) =>
    tAdvice("narrowBandsBrief", { stride, advised }),
  steadyBandsText: (stride) => tAdvice("steadyBandsText", { stride }),
  meterNoteText: tAdvice("meterNoteText"),
};

const catalogFormatter: CatalogAdviceFormatter = {
  reviewedTogether: (names) =>
    tAdvice("reviewedTogether", {
      count: names.length,
      names: andList(names, "en"),
    }),
};

const trust = (mins: readonly number[], extra: object = {}): StatDefinition =>
  StatDefinitionSchema.parse({
    name: "trust",
    description: "How far you would rely on them.",
    on: "pair",
    kind: "number",
    min: 0,
    max: 40,
    initial: mins[1] ?? 0,
    bands: mins.map((min, index) => ({ name: `band${index}`, min })),
    changedBy: "reviewed",
    shown: "self",
    ...extra,
  });

describe("state advice", () => {
  it("warns when the words of a slow state are close together", () => {
    const [bands] = statAdvice(trust([0, 3, 6, 9]), adviceMessages);
    expect(bands).toMatchObject({ field: "bands", tone: "warn" });
    expect(bands?.text).toContain("3 steps apart");
    expect(statAdvice(trust([0, 1, 2]), adviceMessages)[0]?.text).toContain(
      "1 step apart",
    );
  });

  it("says how many things it takes when they are far enough apart", () => {
    expect(statAdvice(trust([0, 8, 16, 24]), adviceMessages)[0]).toEqual({
      field: "bands",
      tone: "note",
      text: "About 8 things that mattered move it from one word to the next.",
    });
    // A bigger step makes the same bands closer.
    expect(
      statAdvice(trust([0, 8, 16, 24], { step: 4 }), adviceMessages)[0]?.tone,
    ).toBe("warn");
  });

  it("steers a slow state away from a list and from a bare number", () => {
    const regard = StatDefinitionSchema.parse({
      name: "regard",
      description: "How you stand toward them.",
      on: "pair",
      kind: "choice",
      values: [{ name: "wary" }, { name: "warm" }],
      initial: "wary",
      changedBy: "reviewed",
      shown: "self",
    });
    expect(
      statAdvice(regard, adviceMessages).map(({ field }) => field),
    ).toEqual(["kind", "shown"]);
    const bare = StatDefinitionSchema.parse({
      name: "fame",
      description: "How well known you are.",
      on: "character",
      kind: "number",
      min: 0,
      max: 100,
      initial: 0,
      changedBy: "reviewed",
      shown: "nobody",
    });
    expect(statAdvice(bare, adviceMessages)).toMatchObject([
      { field: "bands", tone: "warn" },
    ]);
  });

  it("says a feeling is a meter, and nothing about a fact", () => {
    expect(statAdvice(trust([0, 8, 16]), adviceMessages).at(-1)?.field).toBe(
      "shown",
    );
    expect(
      statAdvice(trust([0, 8, 16], { shown: "nobody" }), adviceMessages),
    ).toHaveLength(1);
    const money = STAT_EXAMPLES.find(({ stat }) => stat.name === "money");
    const chapter = STAT_EXAMPLES.find(({ stat }) => stat.name === "chapter");
    expect(statAdvice(money!.stat, adviceMessages)).toEqual([]);
    expect(statAdvice(chapter!.stat, adviceMessages)).toEqual([]);
  });

  it("has nothing to warn about in the examples", () => {
    for (const { stat } of STAT_EXAMPLES)
      expect(
        statAdvice(stat, adviceMessages).filter(({ tone }) => tone === "warn"),
      ).toEqual([]);
  });

  it("points out states toward someone that will move together", () => {
    const regard = { ...trust([0, 8, 16]), name: "regard" };
    expect(catalogAdvice([trust([0, 8, 16])], catalogFormatter)).toEqual([]);
    expect(
      catalogAdvice([trust([0, 8, 16]), regard], catalogFormatter)[0],
    ).toContain("trust and regard are both reviewed toward someone");
    expect(
      catalogAdvice(
        [trust([0, 8, 16]), regard, { ...regard, name: "respect" }],
        catalogFormatter,
      )[0],
    ).toContain("trust, regard, and respect are all reviewed");
  });
});
