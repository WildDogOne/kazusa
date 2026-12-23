import { describe, expect, it } from "vitest";
import { missingVectors, runBench, table } from "./bench.ts";
import { HELD_OUT } from "./heldout.ts";
import { SCENARIOS } from "./scenarios.ts";

const held = new Set(HELD_OUT);
const ENGINEERED = SCENARIOS.filter((scenario) => !held.has(scenario));

/**
 * The engineered recall benchmark at the shipped settings, wiki and chats as
 * the prompt gets them. It fails on a leak (a line the reader never heard, or a
 * page they don't know, coming back), below what the shipped settings find
 * (memory.md §7.2), and if On your mind grows past what bears on the moment.
 */
describe("recall benchmark", { timeout: 20_000 }, () => {
  it("never brings back a line the reader didn't hear", async () => {
    const scores = await runBench({}, ENGINEERED);
    console.log(table(scores));
    expect(scores.all.leaks).toBe(0);
    // Every chunk and query has its vector: a stale vectors.json would
    // quietly test keywords instead (run `bench.ts embed`).
    expect(missingVectors()).toEqual([]);
    expect(scores.all.needed).toBeGreaterThan(30);
    // Passive recall is precision-first (2 episodes; of the wiki, notes and
    // threads a cue reached, the day's own page, and who is in front of
    // them): what doesn't come to mind by itself, `recall` on a topic finds.
    // Here that costs 8 of 93 chat needs and 2 of 10 wiki needs against
    // §7's settings, for under half of On your mind's tokens; on labelled
    // live turns (2026-12-01) it raised the share of useful tokens from 58%
    // to 73%, and with `recall` on the topic met 52 of 62 needs (53 before).
    expect(scores["wiki-link"].found).toBeGreaterThanOrEqual(5);
    expect(scores.all.wikiFound).toBeGreaterThanOrEqual(7);
    expect(scores.all.found + scores.all.wikiFound).toBeGreaterThanOrEqual(87);
    expect(scores.all.mindTokens / scores.all.scenarios).toBeLessThan(80);
  });

  it("finds what the held-out set needs, written after the weights", async () => {
    // Ten of each way a past line links to the moment, over a busy week
    // (`heldout.ts`): 90 of 92 found at §7's settings, 78 with two episodes
    // (precision-first; `recall` on a topic finds the rest).
    const scores = await runBench({}, HELD_OUT);
    console.log(table(scores));
    expect(scores.all.leaks).toBe(0);
    expect(missingVectors()).toEqual([]);
    expect(scores.all.found).toBeGreaterThanOrEqual(78);
    // The busy week names everyone; only what a cue reached of their pages
    // comes to mind.
    expect(scores.all.mindTokens / scores.all.scenarios).toBeLessThan(60);
  });
});
