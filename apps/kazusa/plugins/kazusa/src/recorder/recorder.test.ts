import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { characterMemory, createRecorder, markdown } from "./recorder.ts";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import {
  purposeOf,
  recordingEnabled,
  registerRecorder,
  type RecorderDeps,
} from "./register.ts";

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "recorder-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  dirs.length = 0;
});

const lines = (file: string) =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++)
    await new Promise((resolve) => setTimeout(resolve, 20));
};

describe("recorder", () => {
  it("keeps every prompt, and each system prompt once", () => {
    const dir = temp();
    const recorder = createRecorder({
      dir,
      simTime: () => 1000,
      warn: () => {},
      now: () => Date.parse("2026-12-04T10:00:00Z"),
    });
    for (const prompt of ["one", "two"])
      recorder.prompt({
        simTime: 5,
        agentId: "kirara",
        runId: prompt,
        sessionKey: "agent:kirara:brain",
        purpose: "chat",
        provider: "venice",
        model: "gemma",
        systemPrompt: "You are Kirara.",
        prompt,
        historyMessages: [{ role: "user", content: prompt }],
      });
    const text = gunzipSync(
      readFileSync(path.join(dir, "prompts/2026-12-04.jsonl.gz")),
    ).toString("utf8");
    const records = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(records.map((record) => record.prompt)).toEqual(["one", "two"]);
    expect(records[0].system).toBe(records[1].system);
    expect(records[0].systemPrompt).toBeUndefined();
    expect(readdirSync(path.join(dir, "prompts/system"))).toEqual([
      `${records[0].system}.txt.gz`,
    ]);
    recorder.close();
  });

  it("writes calls and replies as lines", () => {
    const dir = temp();
    const recorder = createRecorder({ dir, simTime: () => 0, warn: () => {} });
    recorder.call({ kind: "embed", simTime: 7, model: "e" });
    recorder.reply({
      simTime: 8,
      agentId: "a",
      sessionKey: "agent:a:chat:huddle:x",
      messageIds: ["m2"],
      replyTo: ["m1"],
      lastRead: "m1",
    });
    expect(lines(path.join(dir, "calls.jsonl"))[0]).toMatchObject({
      kind: "embed",
      simTime: 7,
    });
    expect(lines(path.join(dir, "replies.jsonl"))[0]).toMatchObject({
      replyTo: ["m1"],
      lastRead: "m1",
    });
    recorder.close();
  });

  it("keeps the memory there is at start, then each change", async () => {
    const dir = temp();
    const world = temp();
    mkdirSync(path.join(world, "kirara/wiki/days"), { recursive: true });
    writeFileSync(path.join(world, "kirara/MEMORY.md"), "first");
    writeFileSync(path.join(world, "kirara/avatar.txt"), "not memory");
    const recorder = createRecorder({ dir, simTime: () => 42, warn: () => {} });
    recorder.watchMemory([
      { dir: world, label: "workspaces", keep: characterMemory },
    ]);
    const log = path.join(dir, "memory.jsonl");
    expect(lines(log)).toMatchObject([
      { path: "workspaces/kirara/MEMORY.md", simTime: 42, bytes: 5 },
    ]);
    // macOS starts watching a moment late and never reports what came before,
    // so write until it is seen; the same text again isn't kept twice.
    for (let i = 0; i < 5 && lines(log).length < 3; i++) {
      writeFileSync(path.join(world, "kirara/wiki/days/2026-11-22.md"), "day");
      writeFileSync(path.join(world, "kirara/MEMORY.md"), "second");
      await until(() => lines(log).length >= 3);
    }
    const kept = lines(log);
    expect(kept.map((entry) => entry.path).sort()).toEqual([
      "workspaces/kirara/MEMORY.md",
      "workspaces/kirara/MEMORY.md",
      "workspaces/kirara/wiki/days/2026-11-22.md",
    ]);
    const latest = kept.filter(
      (entry) => entry.path === "workspaces/kirara/MEMORY.md",
    )[1];
    expect(
      gunzipSync(
        readFileSync(path.join(dir, `memory/${String(latest?.hash)}.md.gz`)),
      ).toString(),
    ).toBe("second");
    recorder.close();
  }, 15_000);
});

describe("memory written by Kazusa", () => {
  it("keeps each write, however close together, and a change pending at close", async () => {
    const dir = temp();
    const world = temp();
    mkdirSync(path.join(world, "kirara"), { recursive: true });
    const file = path.join(world, "kirara/MEMORY.md");
    writeFileSync(file, "a");
    const recorder = createRecorder({ dir, simTime: () => 1, warn: () => {} });
    recorder.watchMemory([
      { dir: world, label: "workspaces", keep: characterMemory },
    ]);
    for (const text of ["b", "c"]) {
      writeFileSync(file, text);
      recorder.written(file, text);
    }
    // Written by someone else, and closed before it settled.
    writeFileSync(file, "d");
    recorder.written(path.join(world, "kirara/avatar.txt"), "not memory");
    // The watcher has heard of it; its 300 ms wait has not run out.
    await new Promise((resolve) => setTimeout(resolve, 100));
    recorder.close();
    const log = lines(path.join(dir, "memory.jsonl"));
    expect(log.map((entry) => entry.bytes)).toEqual([1, 1, 1, 1]);
    expect(
      log.map((entry) =>
        gunzipSync(
          readFileSync(path.join(dir, `memory/${String(entry.hash)}.md.gz`)),
        ).toString(),
      ),
    ).toEqual(["a", "b", "c", "d"]);
  });
});

describe("what counts", () => {
  it("is a character's MEMORY.md and wiki, and world markdown", () => {
    expect(characterMemory("kirara/MEMORY.md")).toBe(true);
    expect(characterMemory("kirara/wiki/people/erika.md")).toBe(true);
    expect(characterMemory("kirara/stickers/stickers.json")).toBe(false);
    expect(characterMemory("kirara/skills/x.md")).toBe(false);
    expect(markdown("characters/kirara.md")).toBe(true);
    expect(markdown(".git/x.md")).toBe(false);
  });

  it("names a run's purpose by what started it", () => {
    expect(purposeOf(["agent:a:chat:huddle:x"], true)).toBe("night");
    expect(purposeOf(["agent:a:tasks", "agent:a:chat:direct:b"], false)).toBe(
      "chat",
    );
    expect(purposeOf(["agent:a:tasks"], false)).toBe("task");
    expect(purposeOf([], false)).toBe("idle");
  });

  it("is off unless asked for", () => {
    expect(recordingEnabled({})).toBe(false);
    expect(recordingEnabled({ KAZUSA_RECORD: "1" })).toBe(true);
    expect(recordingEnabled({ KAZUSA_RECORD: "0" })).toBe(false);
  });
});

describe("registering", () => {
  it("keeps the memory baseline at the clock's saved time, once the Gateway starts", async () => {
    const dir = temp();
    const wiki = path.join(dir, "wiki");
    mkdirSync(wiki);
    writeFileSync(path.join(wiki, "place.md"), "# A place\n");
    // A class, like the plugin's: it needs its `this`. Its saved time loads
    // only once the state database is open.
    class Clock {
      private readonly cell = { simTime: 1 };
      time(): number {
        return this.cell.simTime;
      }
      async init(): Promise<void> {
        this.cell.simTime = 42;
      }
    }
    vi.stubEnv("KAZUSA_RECORD", "1");
    vi.stubEnv("KAZUSA_RECORD_DIR", path.join(dir, "recorder"));
    const warnings: string[] = [];
    const api = {
      logger: {
        warn: (message: string) => warnings.push(message),
        info: () => {},
      },
      on: (hook: string, handler: () => Promise<void>) => {
        if (hook === "gateway_start") starts.push(handler);
      },
    } as unknown as OpenClawPluginApi;
    const starts: (() => Promise<void>)[] = [];
    const deps = {
      clock: new Clock(),
      worldWiki: wiki,
      runInput: async () => ({ keys: [], sessionKeys: [] }),
      night: () => undefined,
      answering: () => undefined,
    } as unknown as RecorderDeps;
    try {
      const recorder = registerRecorder(api, deps);
      expect(recorder).toBeDefined();
      expect(existsSync(path.join(dir, "recorder", "memory.jsonl"))).toBe(
        false,
      );
      // Every registration asks; the baseline is taken once.
      registerRecorder(api, deps);
      for (const start of starts) await start();
      expect(warnings).toEqual([]);
      recorder?.close();
      expect(lines(path.join(dir, "recorder", "memory.jsonl"))).toMatchObject([
        { path: "world-wiki/place.md", simTime: 42 },
      ]);
    } finally {
      delete (globalThis as { [key: symbol]: unknown })[
        Symbol.for("kazusa.recorder")
      ];
      vi.unstubAllEnvs();
    }
  });
});
