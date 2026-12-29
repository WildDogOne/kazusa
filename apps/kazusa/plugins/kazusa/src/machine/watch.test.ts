import { describe, expect, it } from "vitest";
import type { MachineReading } from "./readings.ts";
import { createMachineWatch, type MachineWatch, WINDOW_MS } from "./watch.ts";

const GB = 2 ** 30;
const MINUTE = 60_000;

/** A reading a minute, each made from its minute. */
function watch(
  minutes: number,
  read: (minute: number) => MachineReading,
  machine = createMachineWatch(),
  from = 0,
) {
  for (let minute = from; minute <= from + minutes; minute++)
    machine.add(minute * MINUTE, read(minute));
  return machine;
}
const memory = (used: number) => ({
  memory: { used: used * GB, limit: 4 * GB },
});
const storage = (used: number, limit: number) => ({
  storage: { used: used * GB, limit: limit * GB },
});
const window = WINDOW_MS / MINUTE;
const low = (machine: MachineWatch) =>
  machine
    .current()
    .filter(({ isLow }) => isLow)
    .map(({ resource, used, limit }) => ({ resource, used, limit }));

describe("createMachineWatch", () => {
  it("warns of memory once it stays low for half an hour", () => {
    const machine = watch(window - 1, () => memory(3.8));
    expect(low(machine)).toEqual([]);

    watch(1, () => memory(3.8), machine, window);
    expect(low(machine)).toEqual([
      { resource: "memory", used: expect.closeTo(3.8 * GB, -3), limit: 4 * GB },
    ]);
  });

  it("says nothing of a start that used it all for a moment", () => {
    const machine = watch(window * 2, (minute) => memory(minute < 5 ? 4 : 2.5));
    expect(low(machine)).toEqual([]);
  });

  it("keeps a warning until there's clearly enough again", () => {
    const machine = watch(window, () => memory(3.8));
    watch(window * 2, () => memory(3.5), machine, window + 1);
    expect(low(machine)).toHaveLength(1);
    watch(window * 2, () => memory(3.2), machine, window * 3 + 2);
    expect(low(machine)).toEqual([]);
    // As much as kept it going doesn't start it.
    watch(window * 2, () => memory(3.5), machine, window * 5 + 3);
    expect(low(machine)).toEqual([]);
  });

  it("measures the processor against the container's own cores", () => {
    const busy = (share: number) =>
      low(
        watch(window, (minute) => ({
          processor: { seconds: 500 + minute * 60 * 2 * share, cores: 2 },
        })),
      );
    expect(busy(0.95)).toEqual([
      { resource: "processor", used: expect.closeTo(1.9), limit: 2 },
    ]);
    expect(busy(0.6)).toEqual([]);
  });

  it("warns of a disk at once, unless a large one still has room", () => {
    expect(low(watch(0, () => storage(6.8, 8)))).toEqual([
      { resource: "storage", used: 6.8 * GB, limit: 8 * GB },
    ]);
    expect(low(watch(0, () => storage(5, 8)))).toEqual([]);
    expect(low(watch(0, () => storage(900, 1000)))).toEqual([]);
    expect(low(watch(0, () => storage(995, 1000)))).toHaveLength(1);
  });

  it("shows what's used before half an hour is up", () => {
    const machine = watch(1, (minute) => ({
      ...memory(3.8),
      processor: { seconds: minute * 60, cores: 2 },
    }));
    expect(machine.current()).toEqual([
      expect.objectContaining({ resource: "memory", isLow: false }),
      { resource: "processor", used: 1, limit: 2, isLow: false },
    ]);
    // Processor time takes two readings.
    expect(
      watch(0, () => ({ processor: { seconds: 9, cores: 2 } })).current(),
    ).toEqual([]);
  });

  it("lists the worst first, and nothing it couldn't read", () => {
    const all = watch(window, (minute) => ({
      ...memory(3.9),
      ...storage(7.9, 8),
      processor: { seconds: minute * 60, cores: 1 },
    }));
    expect(low(all).map(({ resource }) => resource)).toEqual([
      "memory",
      "storage",
      "processor",
    ]);
    expect(watch(window, () => ({})).current()).toEqual([]);
  });
});
