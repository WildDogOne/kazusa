import { describe, expect, it, vi } from "vitest";
import { Clock, sleepSim, untilRunning, type ClockCell } from "./clock.ts";
import type { ClockPersistedRecord, ClockStore } from "./types.ts";

function createInMemoryStore(): ClockStore {
  const store = new Map<string, ClockPersistedRecord>();
  return {
    async lookup(key: string): Promise<ClockPersistedRecord | undefined> {
      return store.get(key);
    },
    async register(key: string, value: ClockPersistedRecord): Promise<void> {
      store.set(key, value);
    },
  };
}

describe("Clock", () => {
  it("initializes with a default snapshot", async () => {
    const clock = new Clock({
      store: createInMemoryStore(),
      initialTime: "2026-10-21T08:00:00.000Z",
    });

    expect(clock.now().formatted).toMatch(/Wednesday/);
    expect(clock.now().speed).toBe(1);
    await clock.close();
  });

  it("persists time and speed", async () => {
    const store = createInMemoryStore();
    const clock = new Clock({ store, initialTime: "2026-10-21T08:00:00.000Z" });
    await clock.advance(4 * 60);
    await clock.setSpeed(2.5);
    await clock.close();

    const restored = new Clock({ store });
    await restored.init();
    expect(restored.now().formatted).toContain("12:00:00 PM");
    expect(restored.now().speed).toBe(2.5);
    await restored.close();
  });

  it("knows whether time ever ran, across a restart", async () => {
    const store = createInMemoryStore();
    const fresh = new Clock({ store, initialTime: 1_000, defaultSpeed: 0 });
    await fresh.init();
    expect(fresh.hasRun()).toBe(false);
    await fresh.advance(1);
    await fresh.close();

    const paused = new Clock({ store, initialTime: 1_000, startPaused: true });
    await paused.init();
    expect(paused.hasRun()).toBe(true);

    const running = new Clock({
      store: createInMemoryStore(),
      initialTime: 1_000,
      defaultSpeed: 1,
    });
    await running.init();
    expect(running.hasRun()).toBe(true);
  });

  it("knows time ran in a world without a configured start", async () => {
    const store = createInMemoryStore();
    const fresh = new Clock({ store, defaultSpeed: 0 });
    await fresh.init();
    expect(fresh.hasRun()).toBe(false);
    await fresh.setSpeed(1);
    await fresh.setSpeed(0);
    await fresh.close();

    const restored = new Clock({ store, defaultSpeed: 0 });
    await restored.init();
    expect(restored.hasRun()).toBe(true);

    // Kept before `ran` was, and running then: it ran.
    const kept = createInMemoryStore();
    await kept.register("primary", { simTime: 5_000, speed: 2 });
    const legacy = new Clock({ store: kept, startPaused: true });
    await legacy.init();
    expect(legacy.hasRun()).toBe(true);
  });

  it("starts paused when asked, at the time it kept", async () => {
    const store = createInMemoryStore();
    await store.register("primary", { simTime: 1_000, speed: 10 });
    const clock = new Clock({ store, startPaused: true });
    await clock.init();
    expect(clock.now()).toMatchObject({ simTime: 1_000, speed: 0 });
    expect(await store.lookup("primary")).toEqual({
      simTime: 1_000,
      speed: 0,
      ran: true,
    });
  });

  it("holds the world for a reason until time runs again, across a restart", async () => {
    const store = createInMemoryStore();
    const clock = new Clock({ store, initialTime: 1_000 });
    const seen: unknown[] = [];
    clock.onClockChange((snapshot) => {
      seen.push(snapshot.hold);
    });
    const hold = { provider: "openrp", problem: "credit", at: 5 } as const;
    expect(await clock.hold(hold)).toMatchObject({ speed: 0, hold });
    // The first reason is the one shown; a paused clock takes no new one.
    expect(
      await clock.hold({ provider: "openai", problem: "key", at: 6 }),
    ).toBeUndefined();
    expect(seen).toEqual([hold]);

    const restarted = new Clock({ store });
    await restarted.init();
    expect(restarted.now()).toMatchObject({ speed: 0, hold });

    await restarted.setSpeed(0);
    expect(restarted.now().hold).toEqual(hold);
    await restarted.setSpeed(1);
    expect(restarted.now().hold).toBeUndefined();
    expect((await store.lookup("primary"))?.hold).toBeUndefined();
  });

  it("gives a clock already paused the reason, and keeps it still", async () => {
    const clock = new Clock({ store: createInMemoryStore(), defaultSpeed: 0 });
    const hold = { provider: "openrp", problem: "credit", at: 1 } as const;
    expect(await clock.hold(hold)).toMatchObject({ speed: 0, hold });
  });

  it("isn't held when the hold couldn't be saved", async () => {
    const store = createInMemoryStore();
    const clock = new Clock({ store, initialTime: 1_000 });
    await clock.init();
    store.register = async () => {
      throw new Error("busy");
    };
    await expect(
      clock.hold({ provider: "openrp", problem: "credit", at: 1 }),
    ).rejects.toThrow("busy");
    expect(clock.now().speed).toBe(1);
    expect(clock.now().hold).toBeUndefined();
  });

  it("keeps why it was held through an ordinary start", async () => {
    const store = createInMemoryStore();
    const hold = { provider: "openrp", problem: "credit", at: 1 } as const;
    await store.register("primary", { simTime: 1_000, speed: 0, hold });
    const clock = new Clock({ store, startPaused: true });
    await clock.init();
    expect(clock.now()).toMatchObject({ speed: 0, hold });
  });

  it("stands still before the kept clock is read, when it starts paused", () => {
    const clock = new Clock({
      store: createInMemoryStore(),
      startPaused: true,
    });
    expect(clock.now().speed).toBe(0);
  });

  it("drops a hold that comes with a loaded save", async () => {
    const store = createInMemoryStore();
    const hold = { provider: "openrp", problem: "credit", at: 1 } as const;
    await store.register("primary", { simTime: 1_000, speed: 0, hold });
    const clock = new Clock({ store, startPaused: true, loadedSave: true });
    await clock.init();
    expect(clock.now().hold).toBeUndefined();
    expect((await store.lookup("primary"))?.hold).toBeUndefined();
  });

  it("only advances simulated time forward", async () => {
    const clock = new Clock({ store: createInMemoryStore() });

    await expect(clock.advance(0)).rejects.toThrow(
      "Advance duration must be positive",
    );
    await expect(clock.advance(-1)).rejects.toThrow(
      "Advance duration must be positive",
    );
    await clock.close();
  });

  it("notifies listeners after a clock adjustment", async () => {
    const clock = new Clock({
      store: createInMemoryStore(),
      initialTime: "2026-10-21T12:00:00.000Z",
    });
    const events: Array<{ speed: number; simTime: number }> = [];
    const unsubscribe = clock.onClockChange((snapshot): void => {
      events.push({ speed: snapshot.speed, simTime: snapshot.simTime });
    });

    await clock.setSpeed(2);
    await clock.advance(60);
    unsubscribe();
    await clock.setSpeed(3);

    expect(events).toHaveLength(2);
    expect(events[0]?.speed).toBe(2);
    expect(events[1]?.speed).toBe(2);
    await clock.close();
  });

  it("shares time, speed, and listeners between clocks over one cell", async () => {
    const store = createInMemoryStore();
    const cell: ClockCell = {
      simTime: 0,
      anchorTime: 0,
      speed: 0,
      listeners: new Set(),
    };
    const serving = new Clock({
      store,
      cell,
      initialTime: "2026-10-21T08:00:00.000Z",
    });
    await serving.init();
    const running = new Clock({ store, cell });
    await running.init();
    const speeds: number[] = [];
    running.onClockChange((snapshot): void => {
      speeds.push(snapshot.speed);
    });

    await serving.setSpeed(0);
    const paused = running.time();
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(running.now().speed).toBe(0);
    expect(running.time()).toBe(paused);
    expect(speeds).toEqual([0]);
    await running.persist();
    expect((await store.lookup("primary"))?.speed).toBe(0);
  });
});

describe("waiting on a paused world", () => {
  const paused = (speed = 0) => {
    const state = { speed };
    return {
      state,
      clock: { now: () => ({ simTime: 0, speed: state.speed, formatted: "" }) },
    };
  };

  it("holds a sim sleep while paused; a release lets go of it", async () => {
    const { clock } = paused();
    const release = new AbortController();
    let done: boolean | undefined;
    void sleepSim(clock, 1_000, new AbortController().signal, {
      release: release.signal,
      pollMs: 5,
    }).then((value) => (done = value));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(done).toBeUndefined();
    release.abort();
    await vi.waitFor(() => expect(done).toBe(false));
  });

  it("waits for the clock to run, or for a release", async () => {
    const { clock, state } = paused();
    let ran = false;
    void untilRunning(clock, undefined, 5).then(() => (ran = true));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ran).toBe(false);
    state.speed = 1;
    await vi.waitFor(() => expect(ran).toBe(true));
    await untilRunning(paused().clock, AbortSignal.abort());
  });
});
