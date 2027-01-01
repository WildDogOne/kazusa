import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { setup } from "./setup";

/**
 * The setup guide's steps, then `starting` once the guide's answers are saved
 * and the Gateway is on its way.
 */
export const SETUP_STEPS = [
  "world",
  "cast",
  "play",
  "time",
  "keys",
  "starting",
] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

const ProgressSchema = z.object({
  /** The step the owner is on now. */
  step: z.enum(SETUP_STEPS).nullable(),
  /** When each step was first reached, as ISO times. */
  steps: z.partialRecord(z.enum(SETUP_STEPS), z.iso.datetime()),
});
export type SetupProgress = z.infer<typeof ProgressSchema>;

const NONE: SetupProgress = { step: null, steps: {} };

/**
 * How far the owner has got through setup, kept beside the world's state
 * (`.state/kazusa/setup-progress.json`): setup's steps are the guide's own
 * until it saves them, and whoever hosts a world wants to know where a new
 * owner is waiting (`/status`). A new world (`startOver`) begins without one.
 */
export function createSetupProgress(file: string) {
  // One write at a time: two steps reached together must both be kept.
  let queue: Promise<unknown> = Promise.resolve();

  async function read(): Promise<SetupProgress> {
    try {
      const parsed = ProgressSchema.safeParse(
        JSON.parse(await readFile(file, "utf8")),
      );
      return parsed.success ? parsed.data : NONE;
    } catch {
      return NONE;
    }
  }

  async function reach(step: SetupStep, now = new Date()): Promise<void> {
    const turn = queue.then(async () => {
      const progress = await read();
      const next: SetupProgress = {
        step,
        steps: {
          ...progress.steps,
          [step]: progress.steps[step] ?? now.toISOString(),
        },
      };
      await mkdir(path.dirname(file), { recursive: true });
      // Whole or not at all: a reader never sees half a file.
      const partial = `${file}.${process.pid}.tmp`;
      await writeFile(partial, JSON.stringify(next));
      await rename(partial, file);
    });
    queue = turn.catch(() => {});
    return turn;
  }

  return { read, reach };
}

// One per process: Next loads this module apart for each route, and the
// routes that write it (`/setup/step`, `/setup`) must share one queue.
const PROGRESS = Symbol.for("kazusa.setupProgress");

/** This world's setup progress, opened on first use. */
export function setupProgress(): ReturnType<typeof createSetupProgress> {
  const shared = globalThis as {
    [PROGRESS]?: ReturnType<typeof createSetupProgress>;
  };
  return (shared[PROGRESS] ??= createSetupProgress(
    path.join(path.dirname(setup.files.env), "kazusa/setup-progress.json"),
  ));
}
