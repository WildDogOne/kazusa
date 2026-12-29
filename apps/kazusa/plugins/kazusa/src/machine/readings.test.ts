import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir, totalmem } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readMachine } from "./readings.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "kazusa-machine-"));
});
afterEach(() => rm(folder, { recursive: true }));

const cgroup = (files: Record<string, string>) =>
  Promise.all(
    Object.entries(files).map(([name, text]) =>
      writeFile(path.join(folder, name), text),
    ),
  );

describe("readMachine", () => {
  it("reads a container's use against its own limits", async () => {
    await cgroup({
      "memory.current": "3000\n",
      "memory.max": "4000\n",
      "memory.stat": "anon 2000\ninactive_file 500\nactive_file 400\n",
      "cpu.max": "200000 100000\n",
      "cpu.stat": "usage_usec 7500000\nuser_usec 7000000\n",
    });
    expect(await readMachine(folder, folder)).toMatchObject({
      memory: { used: 2500, limit: 4000 },
      processor: { seconds: 7.5, cores: 2 },
    });
  });

  it("measures a container without limits against the whole machine", async () => {
    await cgroup({
      "memory.current": "3000\n",
      "memory.max": "max\n",
      "memory.stat": "inactive_file 500\n",
      "cpu.max": "max 100000\n",
      "cpu.stat": "usage_usec 7500000\n",
    });
    expect(await readMachine(folder, folder)).toMatchObject({
      memory: { used: 2500, limit: totalmem() },
      processor: { seconds: 7.5, cores: availableParallelism() },
    });
  });

  it("reads only the disk outside a container, and nothing without one", async () => {
    const { storage, ...rest } = await readMachine(
      folder,
      path.join(folder, "none"),
    );
    expect(rest).toEqual({});
    expect(storage?.limit).toBeGreaterThan(storage?.used ?? Infinity);
    const nowhere = path.join(folder, "none");
    expect(await readMachine(nowhere, nowhere)).toEqual({});
  });
});
