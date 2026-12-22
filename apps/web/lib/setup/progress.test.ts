import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createSetupProgress } from "./progress";

const fileIn = () =>
  path.join(
    mkdtempSync(path.join(tmpdir(), "kazusa-progress-")),
    ".state/kazusa/setup-progress.json",
  );

describe("createSetupProgress", () => {
  it("knows of no step before the guide reaches one", async () => {
    expect(await createSetupProgress(fileIn()).read()).toEqual({
      step: null,
      steps: {},
    });
  });

  it("keeps the step the owner is on and when each was first reached", async () => {
    const file = fileIn();
    const progress = createSetupProgress(file);
    await progress.reach("world", new Date("2026-12-20T10:00:00.000Z"));
    await progress.reach("cast", new Date("2026-12-20T10:02:00.000Z"));
    // Back, then on again: the first time stays.
    await progress.reach("world", new Date("2026-12-20T10:03:00.000Z"));
    await progress.reach("cast", new Date("2026-12-20T10:04:00.000Z"));

    expect(await createSetupProgress(file).read()).toEqual({
      step: "cast",
      steps: {
        world: "2026-12-20T10:00:00.000Z",
        cast: "2026-12-20T10:02:00.000Z",
      },
    });
  });

  it("keeps steps reached at once", async () => {
    const file = fileIn();
    const progress = createSetupProgress(file);
    await Promise.all([
      progress.reach("world"),
      progress.reach("cast"),
      progress.reach("play"),
    ]);
    const kept = JSON.parse(readFileSync(file, "utf8")) as {
      steps: Record<string, string>;
    };
    expect(Object.keys(kept.steps).sort()).toEqual(["cast", "play", "world"]);
  });

  it("starts over from a file it can't read", async () => {
    const file = fileIn();
    const progress = createSetupProgress(file);
    await progress.reach("world");
    writeFileSync(file, "{ not json");
    expect(await progress.read()).toEqual({ step: null, steps: {} });
  });
});
