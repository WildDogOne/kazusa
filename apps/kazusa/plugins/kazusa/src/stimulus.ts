import { createHash } from "node:crypto";
import { z } from "zod";

export const STIMULUS = z.object({
  id: z.string().min(1).max(256),
  sessionKey: z
    .string()
    .regex(
      /^agent:[a-z0-9][a-z0-9_-]*:(tasks|chat:(direct|group|huddle):(?:user:)?[a-z0-9][a-z0-9_-]*)$/,
    ),
  sender: z.string().min(1).max(256),
  /** The sender's name as the producer knows it, shown beside their id. */
  senderName: z.string().min(1).max(256).optional(),
  text: z.string().min(1).max(32_000),
  /** Any time a `Date` holds: before 1970 it is negative. */
  timestamp: z
    .number()
    .int()
    .min(-8_640_000_000_000_000)
    .max(8_640_000_000_000_000),
  deadline: z
    .object({ taskId: z.string(), endAt: z.iso.datetime() })
    .optional(),
  idle: z.boolean().optional(),
  /** An `idle` stimulus that still stands during an activity: a job's next run. */
  resume: z.boolean().optional(),
  /**
   * A reminder of the clock, "wrap up" or "pick something to do", that only
   * asks them to choose what's next. A turn woken by these alone has nothing
   * new to answer (`Perception.runInput`).
   */
  nudge: z.boolean().optional(),
  /**
   * Submitted ahead of its `timestamp` (a crossing foreseen when a trip was
   * planned). Held until then, and kept only if its producer confirms it still
   * happens.
   */
  foreseen: z.boolean().optional(),
  /**
   * Their own last text here, which got no answer: a moment to look at the
   * phone again. `foreseen` when they send it, and it happens only if nothing
   * was written there since.
   */
  silence: z
    .object({
      messageId: z.string().min(1),
      /** Looks at the phone since that text, before this one. */
      looks: z.number().int().min(0),
      /** Sim time they last wrote there, or last looked. */
      since: z.number().int(),
    })
    .optional(),
  /** Said by a person playing the sender, not by the sender's own model. */
  byPlayer: z.boolean().optional(),
  /** With `byPlayer`: said to this character alone, with nobody else there. */
  oneToOne: z.boolean().optional(),
  /** Among the first lines of a conversation in person. */
  opening: z.boolean().optional(),
});

/** Producer-owned identity and original simulation occurrence time. */
export type Stimulus = z.infer<typeof STIMULUS>;

export function stimulusKey(item: Pick<Stimulus, "sessionKey" | "id">): string {
  return createHash("sha256")
    .update(JSON.stringify([item.sessionKey, item.id]))
    .digest("hex");
}
