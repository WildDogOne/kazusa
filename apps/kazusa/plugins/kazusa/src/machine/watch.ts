import type { MachineResource } from "@kazusa/client";
import type { MachineReading } from "./readings.ts";

/**
 * Memory and processor are judged by their average over this long: a world uses
 * the most of both for a moment as it starts, and nobody needs to hear of
 * that.
 */
export const WINDOW_MS = 30 * 60_000;

/** How much of its memory or processor a world averages when it's short of it. */
const LOW = 0.9;
/** Below this it no longer is, so a warning doesn't come and go. */
const ENOUGH = 0.85;

/** A disk is running out at this share, unless it still has `ROOMY` free. */
const DISK_FILLING = 0.8;
const ROOMY = 10 * 2 ** 30;

/** What the machine uses, from one reading after another. */
export interface MachineWatch {
  add(at: number, reading: MachineReading): void;
  /** The worst to run out of first. */
  current(): MachineResource[];
}

type Use = Omit<MachineResource, "isLow">;

export function createMachineWatch(): MachineWatch {
  let readings: { readonly at: number; readonly reading: MachineReading }[] =
    [];
  let resources: MachineResource[] = [];

  const memoryUse = (): Use | undefined => {
    const memory = readings.flatMap(({ reading }) => reading.memory ?? []);
    const limit = memory.at(-1)?.limit;
    if (limit === undefined) return undefined;
    const used = memory.reduce((sum, one) => sum + one.used, 0) / memory.length;
    return { resource: "memory", used, limit };
  };
  const processorUse = (): Use | undefined => {
    const [first, last] = [readings[0], readings[readings.length - 1]];
    const [from, to] = [first.reading.processor, last.reading.processor];
    if (!from || !to || last.at === first.at) return undefined;
    const used = (to.seconds - from.seconds) / ((last.at - first.at) / 1000);
    return { resource: "processor", used, limit: to.cores };
  };
  const storageUse = (): Use | undefined => {
    const storage = readings.at(-1)?.reading.storage;
    return storage && { resource: "storage", ...storage };
  };
  const isLow = (
    { resource, used, limit }: Use,
    isMeasured: boolean,
  ): boolean => {
    if (resource === "storage")
      return used / limit >= DISK_FILLING && limit - used < ROOMY;
    const wasLow = resources.some(
      (one) => one.resource === resource && one.isLow,
    );
    return isMeasured && used / limit >= (wasLow ? ENOUGH : LOW);
  };

  return {
    add(at, reading) {
      // From the last one before the window, so that they span it.
      const start = readings.findLastIndex((one) => at - one.at >= WINDOW_MS);
      readings = [...readings.slice(Math.max(start, 0)), { at, reading }];
      resources = [memoryUse(), storageUse(), processorUse()]
        .filter((use) => use !== undefined)
        .map((use) => ({ ...use, isLow: isLow(use, start >= 0) }));
    },
    current: () => resources,
  };
}
