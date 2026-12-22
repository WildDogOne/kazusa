import { z } from "zod";

/** `plugins.entries.kazusa.config.memory`. */
export const MEMORY_CONFIG = z.strictObject({
  wikiDir: z.string().min(1).optional(),
  /** `On your mind`, the recollections each turn brings up. */
  maxTokens: z.number().int().min(0).max(32_000).default(8000),
  /** `People you know`. */
  rosterLimit: z.number().int().min(0).max(200).default(20),
  /**
   * How familiarity (`familiarity.ts`) ranks `People you know` and `Places you
   * know`: ACT-R's decay, uses kept exactly, and the episode within which
   * contact counts once (a day: what you do every day, not every hour).
   */
  familiarity: z
    .strictObject({
      decay: z.number().gt(0).lt(1).default(0.5),
      recent: z.number().int().min(1).max(32).default(4),
      episodeHours: z.number().min(0).default(24),
    })
    .prefault({}),
  /**
   * Deprecated: a page's `groups` place a character in the world now. Read and
   * ignored, so an older world's config still loads.
   */
  anchors: z
    .record(z.string(), z.enum(["heard of", "familiar", "intimate"]))
    .optional(),
  /**
   * Going over the day at bedtime (`sleep.ts`): a sleep of at least
   * `minMinutes` in one of `categories`, and no more often than every
   * `everyMinutes` of sim time, so a broken night gone back to isn't a second
   * one.
   */
  sleep: z
    .strictObject({
      enabled: z.boolean().default(true),
      categories: z.array(z.string()).default(["sleeping"]),
      minMinutes: z.number().int().min(0).default(180),
      everyMinutes: z.number().int().min(0).default(720),
      notesPerPage: z.number().int().min(1).default(30),
      /**
       * `provider/model` to go over the day with, in a turn of its own after
       * the one that goes to bed. Unset: that same run, on their own model.
       */
      model: z.string().trim().min(1).optional(),
    })
    .prefault({}),
  /**
   * Your own OpenAI-compatible endpoint, run before `models.embedding` while
   * its key works; one of `EMBEDDING_MODELS` here is only one more choice. The
   * key is that model provider's, wherever OpenClaw keeps it (auth profile,
   * environment or config). No key means keywords only.
   */
  embedding: z
    .strictObject({
      baseUrl: z.string().default("https://openrouter.ai/api/v1"),
      provider: z.string().default("openrouter"),
      model: z.string().default("openai/text-embedding-3-small"),
    })
    .prefault({}),
});
