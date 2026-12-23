import { describe, expect, it } from "vitest";
import {
  replyTiming,
  replyTimingBase,
  sharedReplyTiming,
} from "./reply-timing.ts";
import { PERCEPTION_CONFIG } from "./types.ts";

const config = PERCEPTION_CONFIG.parse({});

describe("reply timing", () => {
  it("is the config's in seconds and factors", () => {
    expect(replyTimingBase(config)).toEqual({
      withPlayerMinSeconds: 4,
      withPlayerMaxSeconds: 12,
      charactersOnlyMinSeconds: 10,
      charactersOnlyMaxSeconds: 30,
      textingMinSeconds: 15,
      textingMaxSeconds: 45,
      groupDelayPerCharacter: 0.5,
      groupDelayMax: 3,
      fatigueWithPlayerPerReply: 1.2,
      fatigueWithPlayerMax: 2,
    });
  });

  it("is the config's when the world chose nothing", () => {
    const timing = replyTiming(config, {});
    expect(timing.reactionDelayMs).toEqual(config.reactionDelayMs);
    expect(timing.groupReactionScale).toEqual(config.groupReactionScale);
    expect(timing.conversationFatigue).toEqual(config.conversationFatigue);
  });

  it("takes each choice over the config, leaving the rest", () => {
    const timing = replyTiming(config, {
      withPlayerMinSeconds: 8,
      withPlayerMaxSeconds: 20,
      textingMaxSeconds: 60,
      groupDelayPerCharacter: 1,
      fatigueWithPlayerMax: 3,
    });
    expect(timing.reactionDelayMs.inPerson).toEqual({
      minMs: 8_000,
      maxMs: 20_000,
    });
    expect(timing.reactionDelayMs.remote).toEqual({
      minMs: 15_000,
      maxMs: 60_000,
    });
    expect(timing.reactionDelayMs.unattended).toEqual(
      config.reactionDelayMs.unattended,
    );
    expect(timing.groupReactionScale).toEqual({ perExtraCharacter: 1, max: 3 });
    expect(timing.conversationFatigue.attended).toEqual({
      perReply: 1.2,
      max: 3,
    });
    // Among characters only, fatigue stays the config's.
    expect(timing.conversationFatigue.perReply).toBe(1.5);
  });

  it("reads a min above its max the other way round", () => {
    // Only the max chosen, below the config's min of 4 s.
    expect(
      replyTiming(config, { withPlayerMaxSeconds: 2 }).reactionDelayMs.inPerson,
    ).toEqual({ minMs: 2_000, maxMs: 4_000 });
  });

  it("keeps only the timing from the world's overrides", () => {
    const cell = sharedReplyTiming();
    cell.choose({ maxConcurrentBrains: 4, withPlayerMinSeconds: 6 });
    expect(cell.current()).toEqual({ withPlayerMinSeconds: 6 });
    cell.choose(undefined);
    expect(cell.current()).toEqual({});
  });
});
