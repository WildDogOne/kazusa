import { z } from "zod";

const allowance = (value: number) =>
  z.number().int().min(0).max(32_000).default(value);

export const CONTEXT_ENGINE_CONFIG = z.strictObject({
  /**
   * How far back records reach, in sim hours. deprecated: a turn shows its
   * chat's last hour and the last day's activities; read and ignored, since
   * every world made before has it.
   */
  shortTermHours: z.number().min(1).optional(),
  /**
   * The most one brain call may send, everything included, below the model's
   * own window: OpenClaw allows a model all of it (a million for some).
   */
  maxContextTokens: z
    .union([z.number().int().min(16_000), z.literal("unlimited")])
    .default(64_000),
  /**
   * The most one attention decision may send. Each part below has its own cap
   * and a share of this; it is a ceiling, not what a decision costs.
   */
  decisionMaxTokens: z.number().int().min(2_000).max(32_000).default(24_000),
  decisionShortTermHours: z.number().positive().default(4),
  /**
   * A character's page: its opening as `identity`, its sections as `soul`.
   * Enough for a whole page (Kivotos: openings under 250 tokens, sections at
   * most about 2,000), so personality and inner voice, at the end, aren't cut.
   */
  decisionIdentityMaxTokens: allowance(1_000),
  decisionSoulMaxTokens: allowance(4_000),
  decisionMemoryMaxTokens: allowance(1_000),
  decisionBrainMaxTokens: allowance(800),
  decisionHistoryMaxTokens: allowance(1_600),
  decisionWikiMaxTokens: allowance(800),
  decisionStimulusMaxTokens: z.number().int().min(32).max(8_000).default(512),
  decisionHistoryItems: z.number().int().min(1).max(200).default(60),
  decisionWikiMaxArticles: z.number().int().min(0).max(20).default(4),
  /**
   * Sim minutes someone can say nothing in a conversation in person before the
   * attention decision asks whether they still follow it. deprecated: the
   * question is asked on every decision about a conversation in person, and the
   * rubric judges how long is enough; read and ignored, since worlds made
   * before have it.
   */
  decisionQuietMinutes: z.number().positive().optional(),
  skills: z
    .object({
      roleplay: z.string().default("roleplay-conventions"),
    })
    .default({ roleplay: "roleplay-conventions" }),
});

export type ContextEngineConfig = z.infer<typeof CONTEXT_ENGINE_CONFIG>;

/**
 * What a turn shows of the last while (context_engine.md). Fixed, not settings:
 * the shape of a turn, measured as a whole.
 */
export const DIALOGUE = {
  /**
   * Their activities from this many sim hours back, the start floored to a grid
   * of `activityGridHours` so it moves once per step (16 to 20 hours).
   */
  activityHours: 16,
  activityGridHours: 4,
  /**
   * Of those, the rows from this many hours back, floored to the same grid (0:
   * since this step began, 0 to 4 hours), show their words too; older ones what
   * happened only. Read back whole for 16 hours, their own words were 30% of a
   * turn and set its voice; on recorded v6 turns this halves the log.
   */
  activityWordsHours: 0,
  /** When activities outgrow their room, they are cut back to this share. */
  activityTrimTo: 0.75,
  /**
   * The chats a turn shows (the ones it is about, and any other with a line
   * from the last `tailOtherChatsMinutes`): each its open chunk, up to
   * `tailClosedChunks` closed chunks of the same conversation before it, and
   * its lines from the last `tailMinutes`, newest first within `tailChatTokens`
   * a chat and `tailTokens` in all, the stimulus counted in it.
   */
  tailClosedChunks: 2,
  /**
   * Lines of a chat carry their time only where a chat app shows one: the
   * chat's first line, a new day, or after this many minutes of quiet.
   */
  recordGapMinutes: 15,
  tailMinutes: 60,
  /** One chat's tail, at most (`TailShape.maxTokens`). */
  tailChatTokens: 2_000,
  /** All the chats a turn shows, together. */
  tailTokens: 6_000,
  /**
   * Besides the chats a turn is about, every other chat of theirs with a line
   * this recent shows its tail too, and so does a conversation in person they
   * said or heard a line in that has ended: a person sees what was said lately
   * in all their chats, not only the one that pinged them, and knows what they
   * said a minute ago.
   */
  tailOtherChatsMinutes: 60,
  /**
   * The current activity's turn notes shown under it: the first and the newest
   * that fit.
   */
  notesTokens: 250,
  /** Other chats: one row each, newest first, at most this many. */
  inboxRows: 8,
  /** A chat stays listed this long after its last message. */
  inboxHours: 16,
  /** Or this long, when the character sent that message. */
  inboxOwnHours: 1,
  /** The last line of a listed chat, cut to about this many tokens. */
  inboxLineTokens: 50,
  /**
   * Earlier episodes that come to mind (passive recall, memory.md §7.2): from
   * the last `episodeHours`, older ones fainter, at most `episodeCount` chunks
   * within `episodeTokens` (chunks of one conversation show together). Never a
   * line the tail shows. On labelled live turns (2026-12-01) the first chunk
   * was of use 92% of the time and the third and later about half; `recall` on
   * a topic finds the rest.
   */
  episodeHours: 72,
  episodeCount: 4,
  episodeTokens: 1_200,
  /**
   * The lines before the stimulus the moment in its context carries: searched
   * by vector and by words, alongside the stimulus alone.
   */
  episodeContextLines: 4,
} as const;
