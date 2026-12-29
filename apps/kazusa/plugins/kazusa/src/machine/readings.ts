import { readFile, statfs } from "node:fs/promises";
import { availableParallelism, totalmem } from "node:os";

/** One look at the machine. What can't be read is left out. */
export interface MachineReading {
  readonly memory?: { readonly used: number; readonly limit: number };
  /** Processor time used since the container started, in seconds. */
  readonly processor?: { readonly seconds: number; readonly cores: number };
  readonly storage?: { readonly used: number; readonly limit: number };
}

/** Linux keeps a container's own limits and use here (cgroup v2). */
const CGROUP = "/sys/fs/cgroup";

/** `key value` lines, as `memory.stat` and `cpu.stat` have them. */
function numberIn(text: string, key: string): number | undefined {
  const value = new RegExp(`^${key} (\\d+)$`, "m").exec(text)?.[1];
  return value === undefined ? undefined : Number(value);
}

/**
 * Reads what this process's container uses against its limits, or against the
 * whole machine where it has none, and how full the disk under `folder` is.
 * Outside a container only the disk: the rest isn't Kazusa's use alone.
 */
export async function readMachine(
  folder: string,
  cgroup: string = CGROUP,
): Promise<MachineReading> {
  const read = (name: string) =>
    readFile(`${cgroup}/${name}`, "utf8").catch(() => "");
  const [current, max, memoryStat, cpuMax, cpuStat, disk] = await Promise.all([
    read("memory.current"),
    read("memory.max"),
    read("memory.stat"),
    read("cpu.max"),
    read("cpu.stat"),
    statfs(folder).catch(() => undefined),
  ]);
  // Files read lately count as used until something needs the room.
  const memoryUsed =
    Number.parseInt(current, 10) - (numberIn(memoryStat, "inactive_file") ?? 0);
  const memoryLimit =
    max.trim() === "max" ? totalmem() : Number.parseInt(max, 10);
  const [quota, period] = cpuMax.trim().split(" ");
  const cores =
    quota === "max" ? availableParallelism() : Number(quota) / Number(period);
  const usec = numberIn(cpuStat, "usage_usec");
  return {
    ...(memoryUsed >= 0 && memoryLimit > 0
      ? { memory: { used: memoryUsed, limit: memoryLimit } }
      : {}),
    ...(usec !== undefined && cores > 0
      ? { processor: { seconds: usec / 1e6, cores } }
      : {}),
    // What only root may still write doesn't help: count it as gone.
    ...(disk && disk.blocks > 0
      ? {
          storage: {
            used: (disk.blocks - disk.bfree) * disk.bsize,
            limit: (disk.blocks - disk.bfree + disk.bavail) * disk.bsize,
          },
        }
      : {}),
  };
}
