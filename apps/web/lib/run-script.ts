import { spawn } from "node:child_process";
import path from "node:path";
import type { Readable } from "node:stream";
import type { PublishTrouble } from "./publish/publish.ts";

/**
 * The repository's root: the frontend runs from `apps/web`. Untraced, or
 * Turbopack would watch the whole repository, the live world's state included.
 */
export const ROOT = path.resolve(
  /* turbopackIgnore: true */ process.cwd(),
  "../..",
);

export type ScriptResult =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly error: string;
      /** What went wrong, for the page to say in the reader's language. */
      readonly about?: PublishTrouble;
    };

/** How far a long script has got, as it reports it (`{"progress": …}`). */
export interface ScriptProgress {
  readonly stage: string;
  readonly percent: number;
  readonly world?: FoundWorld;
}

/** A world being downloaded, as soon as it's known by more than an address. */
export interface FoundWorld {
  /** What it was picked by. */
  readonly id: string;
  /** What it's listed by. */
  readonly page: string;
  readonly title: string;
  readonly description: string;
  readonly cover?: string;
}

/**
 * Runs one of the repository's `scripts/`, which ends with one JSON object
 * (with `error` when it fails) and may first print `{"progress": …}` lines,
 * handed to `onProgress` as they come. `timeout` 0 waits as long as it takes.
 * One that asks for something on its way reads it from `input`.
 */
export function runScript(
  script: string,
  args: readonly string[],
  timeout: number,
  onProgress?: (progress: ScriptProgress) => void,
  signal?: AbortSignal,
  input?: Readable,
): Promise<ScriptResult> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, error: "Cancelled." });
      return;
    }
    const child = spawn(
      process.execPath,
      [path.join(ROOT, "scripts", script), ...args],
      { cwd: ROOT, stdio: "pipe" },
    );
    // Written to after it ended: nobody is listening any more.
    child.stdin.on("error", () => input?.unpipe());
    if (input) input.pipe(child.stdin);
    else child.stdin.end();
    const onAbort = () => child.kill("SIGTERM");
    signal?.addEventListener("abort", onAbort, { once: true });
    let buffered = "";
    let body: Record<string, unknown> | undefined;
    let stderr = "";
    const take = (line: string) => {
      if (!line.trim()) return;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (parsed.progress && typeof parsed.progress === "object")
        onProgress?.(parsed.progress as ScriptProgress);
      else body = parsed;
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffered += chunk;
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) take(line);
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    const timer = timeout
      ? setTimeout(() => child.kill("SIGTERM"), timeout)
      : undefined;
    child.on("error", (error) => {
      signal?.removeEventListener("abort", onAbort);
      if (timer) clearTimeout(timer);
      resolve({ ok: false, error: error.message });
    });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (timer) clearTimeout(timer);
      take(buffered);
      if (signal?.aborted) resolve({ ok: false, error: "Cancelled." });
      else if (code === 0 && body) resolve({ ok: true, value: body });
      else
        resolve({
          ok: false,
          error:
            typeof body?.error === "string"
              ? body.error
              : stderr.trim() || `${script} didn't answer.`,
          about: body?.about as PublishTrouble | undefined,
        });
    });
  });
}

/**
 * A world's download as git reports it (`scripts/world.mjs clone` or
 * `download`), kept in memory by whoever runs it, with when it started for a
 * time left.
 */
export interface WorldDownload {
  readonly stage: string;
  readonly percent: number;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly world?: FoundWorld;
}

/** Turns a script's progress reports into a download's, timed. */
export function tracking(
  set: (download: WorldDownload | undefined) => void,
): (progress: ScriptProgress) => void {
  const startedAt = Date.now();
  let found: FoundWorld | undefined;
  return ({ stage, percent, world = found }) => {
    found = world;
    set({
      stage,
      percent,
      startedAt,
      updatedAt: Date.now(),
      ...(world ? { world } : {}),
    });
  };
}
