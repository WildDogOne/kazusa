import type { ContextOverrides, ContextSettings } from "@kazusa/client";
import type { z } from "zod";
import type { PERCEPTION_CONFIG } from "./types.ts";

type PerceptionConfig = z.infer<typeof PERCEPTION_CONFIG>;

/** The reply-timing settings Settings → Context can choose for the world. */
export const REPLY_TIMING_KEYS = [
  "withPlayerMinSeconds",
  "withPlayerMaxSeconds",
  "charactersOnlyMinSeconds",
  "charactersOnlyMaxSeconds",
  "textingMinSeconds",
  "textingMaxSeconds",
  "groupDelayPerCharacter",
  "groupDelayMax",
  "fatigueWithPlayerPerReply",
  "fatigueWithPlayerMax",
] as const;

type ReplyTimingKey = (typeof REPLY_TIMING_KEYS)[number];
export type ReplyTimingChoice = Partial<Pick<ContextSettings, ReplyTimingKey>>;

interface Range {
  readonly minMs: number;
  readonly maxMs: number;
}

/** What a reaction's delay is made of, as the world chose it. */
export interface ReplyTiming {
  readonly reactionDelayMs: {
    readonly inPerson: Range;
    readonly unattended: Range;
    readonly remote: Range;
  };
  readonly groupReactionScale: {
    readonly perExtraCharacter: number;
    readonly max: number;
  };
  readonly conversationFatigue: PerceptionConfig["conversationFatigue"];
}

const seconds = (range: Range) => ({
  min: range.minMs / 1000,
  max: range.maxMs / 1000,
});

/** The plugin config's timing, in Settings' terms (seconds, factors). */
export function replyTimingBase(
  config: PerceptionConfig,
): Pick<ContextSettings, ReplyTimingKey> {
  const { inPerson, unattended, remote } = config.reactionDelayMs;
  return {
    withPlayerMinSeconds: seconds(inPerson).min,
    withPlayerMaxSeconds: seconds(inPerson).max,
    charactersOnlyMinSeconds: seconds(unattended).min,
    charactersOnlyMaxSeconds: seconds(unattended).max,
    textingMinSeconds: seconds(remote).min,
    textingMaxSeconds: seconds(remote).max,
    groupDelayPerCharacter: config.groupReactionScale.perExtraCharacter,
    groupDelayMax: config.groupReactionScale.max,
    fatigueWithPlayerPerReply: config.conversationFatigue.attended.perReply,
    fatigueWithPlayerMax: config.conversationFatigue.attended.max,
  };
}

/** A range with the world's choice of either end; a min above its max swaps. */
function range(configured: Range, min?: number, max?: number): Range {
  const a = min === undefined ? configured.minMs : Math.round(min * 1000);
  const b = max === undefined ? configured.maxMs : Math.round(max * 1000);
  return { minMs: Math.min(a, b), maxMs: Math.max(a, b) };
}

/** The config's timing with the world's choices on top. */
export function replyTiming(
  config: PerceptionConfig,
  chosen: ReplyTimingChoice,
): ReplyTiming {
  const delays = config.reactionDelayMs;
  const fatigue = config.conversationFatigue;
  return {
    reactionDelayMs: {
      inPerson: range(
        delays.inPerson,
        chosen.withPlayerMinSeconds,
        chosen.withPlayerMaxSeconds,
      ),
      unattended: range(
        delays.unattended,
        chosen.charactersOnlyMinSeconds,
        chosen.charactersOnlyMaxSeconds,
      ),
      remote: range(
        delays.remote,
        chosen.textingMinSeconds,
        chosen.textingMaxSeconds,
      ),
    },
    groupReactionScale: {
      perExtraCharacter:
        chosen.groupDelayPerCharacter ??
        config.groupReactionScale.perExtraCharacter,
      max: chosen.groupDelayMax ?? config.groupReactionScale.max,
    },
    conversationFatigue: {
      ...fatigue,
      attended: {
        perReply: chosen.fatigueWithPlayerPerReply ?? fatigue.attended.perReply,
        max: chosen.fatigueWithPlayerMax ?? fatigue.attended.max,
      },
    },
  };
}

/** The world's reply-timing choice, live: Settings changes it without a reload. */
class ReplyTimingCell {
  private chosen: ReplyTimingChoice = {};

  /** The world's overrides; absent fields follow the plugin config. */
  choose(overrides: ContextOverrides | undefined): void {
    const next: Record<string, number> = {};
    for (const key of REPLY_TIMING_KEYS) {
      const value = overrides?.[key];
      if (typeof value === "number") next[key] = value;
    }
    this.chosen = next as ReplyTimingChoice;
  }

  current(): ReplyTimingChoice {
    return this.chosen;
  }
}

const CELL = Symbol.for("kazusa.perception.replyTiming");

/** One choice for the whole process, whichever registration reads it. */
export function sharedReplyTiming(): ReplyTimingCell {
  const scope = globalThis as { [CELL]?: ReplyTimingCell };
  return (scope[CELL] ??= new ReplyTimingCell());
}
