import { describe, expect, it, vi } from "vitest";
import { createMilestones, type MilestoneStore } from "./milestones.ts";

function memoryStore(): MilestoneStore & { writes: number } {
  const values = new Map<string, { at: string }>();
  const store = {
    writes: 0,
    async registerIfAbsent(key: string, value: { at: string }) {
      store.writes += 1;
      if (values.has(key)) return false;
      values.set(key, value);
      return true;
    },
    async lookup(key: string) {
      return values.get(key);
    },
  };
  return store;
}

describe("createMilestones", () => {
  it("reads every milestone, null until reached", async () => {
    const milestones = createMilestones(memoryStore());
    expect(await milestones.read()).toEqual({
      welcome: null,
      firstPlay: null,
      firstTurn: null,
      firstOwnerMessage: null,
    });
  });

  it("keeps the first time a milestone is reached", async () => {
    const store = memoryStore();
    let now = new Date("2026-12-20T10:00:00.000Z");
    const first = createMilestones(store, { now: () => now });
    await first.reach("firstPlay");
    now = new Date("2026-12-20T11:00:00.000Z");
    await first.reach("firstPlay");
    // Another plugin instance, or the Gateway after a restart.
    await createMilestones(store, { now: () => now }).reach("firstPlay");

    expect((await first.read()).firstPlay).toBe("2026-12-20T10:00:00.000Z");
    // This instance asked the store once.
    expect(store.writes).toBe(2);
  });

  it("warns and tries again later when the store fails", async () => {
    const store = memoryStore();
    const failing: MilestoneStore = {
      ...store,
      registerIfAbsent: vi
        .fn()
        .mockRejectedValueOnce(new Error("database is locked"))
        .mockImplementation((key, value) => store.registerIfAbsent(key, value)),
    };
    const warn = vi.fn();
    const milestones = createMilestones(failing, { warn });

    await milestones.reach("welcome");
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("Milestone welcome not kept"),
    );
    await milestones.reach("welcome");
    expect((await milestones.read()).welcome).not.toBeNull();
  });
});
