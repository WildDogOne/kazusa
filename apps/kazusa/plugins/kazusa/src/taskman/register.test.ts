import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import type { Clock } from "../clock/clock.ts";
vi.mock("../ledger.ts", () => ({ appendLedgerEntry: vi.fn(async () => {}) }));
import { StreamEventSchema } from "@kazusa/client";
import { appendLedgerEntry } from "../ledger.ts";
import { withJournalSeq, type KazusaRealtimeBroadcaster } from "../realtime.ts";
import { resetStateCaches } from "../state.ts";
import {
  registerTaskman,
  resetTaskWakes,
  withEmptyObjects,
} from "./register.ts";
import type { PlayedActivity } from "../stage/stage.ts";
import type { ActiveTask } from "./types.ts";

const T0 = Date.parse("2026-10-27T16:00:00.000Z");

describe("taskman journal events", () => {
  it("broadcasts the ledger row's sim time, so a reread keeps the same seq", async () => {
    const tasks = new Map<string, ActiveTask>();
    const tools = new Map<
      string,
      { execute: (id: string, params: unknown) => Promise<unknown> }
    >();
    const api = {
      config: { agents: { entries: { alice: {} } } },
      pluginConfig: {},
      logger: { warn: vi.fn(), info: vi.fn() },
      lifecycle: {},
      on: () => {},
      registerTool: (
        factory: (ctx: { agentId: string }) => {
          name: string;
          execute: (id: string, params: unknown) => Promise<unknown>;
        },
      ) => {
        const tool = factory({ agentId: "alice" });
        tools.set(tool.name, tool);
      },
      runtime: {
        agent: { resolveAgentWorkspaceDir: () => undefined },
        state: {
          openKeyedStore: () => ({
            lookup: async (key: string) => tasks.get(key),
            register: async (key: string, value: ActiveTask) => {
              tasks.set(key, value);
            },
          }),
        },
      },
    } as unknown as OpenClawPluginApi;
    Object.assign(api, {
      runtime: { ...api.runtime, config: { current: () => api.config } },
    });
    // A running clock: every read is later than the one before.
    let now = T0;
    const clock = {
      init: async () => {},
      time: () => (now += 250),
      now: () => ({ simTime: now, speed: 1 }),
      onClockChange: () => () => {},
    } as unknown as Clock;
    const broadcast = vi.fn();
    registerTaskman(api, {
      clock,
      broadcaster: { broadcast } as unknown as KazusaRealtimeBroadcaster,
    });

    // What a reply says before changing activity is said first.
    for (const name of ["start_task", "delay_task"])
      expect(
        (tools.get(name) as { executionMode?: string } | undefined)
          ?.executionMode,
      ).toBe("sequential");

    await tools.get("start_task")?.execute("call-1", {
      type: "studying",
      description: "Reading",
      duration: 60,
    });
    await tools.get("delay_task")?.execute("call-2", {
      minutesLeft: 65,
    });

    const reread = vi.mocked(appendLedgerEntry).mock.calls.map(([, entry]) => {
      const { kind, payload } = entry.metadata as {
        kind: string;
        payload: Record<string, unknown>;
      };
      return withJournalSeq({
        simTime: entry.timestamp,
        kind,
        actors: [entry.agentId],
        payload,
      });
    });
    expect(reread.map((row) => row.kind)).toEqual([
      "task.started",
      "task.delayed",
    ]);
    expect(broadcast.mock.calls.map(([{ event }]) => event.seq)).toEqual(
      reread.map((row) => row.seq),
    );
  });
});

describe("taskman wakes", () => {
  const task: ActiveTask = {
    id: "task-1",
    type: "studying",
    description: "Reading",
    duration: 60,
    startedAt: new Date(T0).toISOString(),
    endAt: new Date(T0 + 3_600_000).toISOString(),
  };
  const setup = () => {
    const tasks = new Map<string, ActiveTask>([["alice", task]]);
    const handlers = new Map<
      string,
      (event: unknown, ctx: unknown) => unknown
    >();
    const api = {
      config: { agents: { entries: { alice: {}, bob: {} } } },
      pluginConfig: {},
      logger: { warn: vi.fn(), info: vi.fn() },
      lifecycle: {},
      on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) =>
        handlers.set(name, handler),
      registerTool: () => {},
      runtime: {
        agent: { resolveAgentWorkspaceDir: () => undefined },
        state: {
          openKeyedStore: () => ({
            lookup: async (key: string) => tasks.get(key),
            register: async (key: string, value: ActiveTask) => {
              tasks.set(key, value);
            },
            entries: async () =>
              [...tasks].map(([key, value]) => ({ key, value, createdAt: 0 })),
          }),
        },
      },
    } as unknown as OpenClawPluginApi;
    Object.assign(api, {
      runtime: { ...api.runtime, config: { current: () => api.config } },
    });
    const state = { speed: 1, sim: T0, wall: T0 };
    const listeners: (() => unknown)[] = [];
    const clock = {
      init: async () => {},
      time: () => state.sim + (Date.now() - state.wall) * state.speed,
      now: () => ({ simTime: T0, speed: state.speed }),
      onClockChange: (listener: () => unknown) => {
        listeners.push(listener);
        return () => {};
      },
    } as unknown as Clock;
    const offstage = new Set<string>();
    const stage = { gate: undefined as Promise<void> | undefined };
    const played = new Map<string, PlayedActivity>();
    const broadcast = vi.fn();
    const taskman = registerTaskman(api, {
      clock,
      broadcaster: { broadcast } as unknown as KazusaRealtimeBroadcaster,
      stage: {
        setActivity: async (id, activity) => {
          const before = played.get(id);
          if (activity) played.set(id, activity);
          else played.delete(id);
          return {
            onstage: true,
            since: 0,
            ...(before ? { activity: before } : {}),
          };
        },
        isSimulated: async (id) => {
          await stage.gate;
          return !offstage.has(id);
        },
        simulated: async (ids) => ids.filter((id) => !offstage.has(id)),
      },
    });
    const woken: string[] = [];
    const stopFirst = taskman.wakeWith((id) => woken.push(id));
    return {
      stopFirst,
      handlers,
      taskman,
      woken,
      offstage,
      state,
      listeners,
      tasks,
      stage,
      played,
      broadcast,
    };
  };

  beforeEach(() => {
    resetTaskWakes();
    resetStateCaches();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    resetTaskWakes();
    vi.useRealTimers();
  });

  it("wakes an onstage character when their activity ends, never an offstage one", async () => {
    const { handlers, taskman, woken, offstage } = setup();
    offstage.add("alice");
    await handlers.get("gateway_start")?.({}, {});
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(woken).toEqual([]);

    // Back onstage after the end: woken at once.
    offstage.delete("alice");
    await taskman.reschedule("alice");
    await vi.advanceTimersByTimeAsync(0);
    expect(woken).toEqual(["alice"]);
  });

  it("logs what a person has someone doing, and wakes nobody for it", async () => {
    const { taskman, woken, tasks, played, broadcast } = setup();
    tasks.clear();
    vi.mocked(appendLedgerEntry).mockClear();
    await expect(
      taskman.setPlayed("alice", { type: "flying" }),
    ).rejects.toThrow(/no activity "flying"/);
    const changed: string[] = [];
    taskman.onTaskChange((id) => changed.push(id));
    await taskman.setPlayed("alice", {
      type: "eating",
      description: "Strawberry cake",
    });
    expect(played.get("alice")).toMatchObject({
      type: "eating",
      description: "Strawberry cake",
      startedAt: T0,
    });
    await taskman.setPlayed("alice", {
      type: "working",
      description: undefined,
    });
    expect(played.get("alice")).not.toHaveProperty("description");
    await taskman.setPlayed("alice", undefined);
    // Nothing to end: no row for it.
    await taskman.setPlayed("alice", undefined);
    const rows = vi
      .mocked(appendLedgerEntry)
      .mock.calls.map(([, { text, metadata }]) => [
        (metadata as { kind: string }).kind,
        text,
      ]);
    expect(rows).toEqual([
      ["task.started", 'Started eating.\n- Now: "Strawberry cake"'],
      ["task.started", "Finished eating. Started working."],
      ["task.stopped", "Finished working."],
    ]);
    for (const [event] of broadcast.mock.calls)
      expect(StreamEventSchema.safeParse(event).error).toBeUndefined();
    expect(broadcast).toHaveBeenCalledTimes(3);
    expect(changed).toEqual(["alice", "alice", "alice"]);
    expect(tasks.size).toBe(0);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    expect(woken).toEqual([]);
  });

  it("holds wakes while paused and keeps them when play resumes", async () => {
    const { handlers, woken, state, listeners } = setup();
    await handlers.get("gateway_start")?.({}, {});
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    Object.assign(state, { speed: 0, sim: T0 + 30 * 60_000, wall: Date.now() });
    listeners.forEach((listener) => listener());
    await vi.advanceTimersByTimeAsync(3 * 3_600_000);
    expect(woken).toEqual([]);
    Object.assign(state, { speed: 1, wall: Date.now() });
    listeners.forEach((listener) => listener());
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(woken).toEqual(["alice"]);
  });

  it("puts an activity in new words, keeping its kind and end", async () => {
    const { taskman, tasks } = setup();
    vi.mocked(appendLedgerEntry).mockClear();
    const at = T0 + 20 * 60_000;
    // Too soon after it began: it stands.
    await taskman.redescribe("alice", "Glaring at the book", T0 + 60_000);
    expect(tasks.get("alice")).toEqual(task);
    await taskman.redescribe("alice", "Done reading, off to lunch", at);
    expect(tasks.get("alice")).toEqual({
      ...task,
      description: "Done reading, off to lunch",
      describedAt: new Date(at).toISOString(),
    });
    expect(vi.mocked(appendLedgerEntry)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ agentId: "alice", timestamp: at }),
    );
    // The same words, or no activity under way: nothing.
    vi.mocked(appendLedgerEntry).mockClear();
    await taskman.redescribe("alice", "Done reading, off to lunch", at);
    await taskman.redescribe("alice", "Staring at the door", at + 60_000);
    await taskman.redescribe("alice", "Napping", T0 + 2 * 3_600_000);
    await taskman.redescribe("bob", "Napping", at);
    expect(vi.mocked(appendLedgerEntry)).not.toHaveBeenCalled();
    expect(tasks.get("alice")?.description).toBe("Done reading, off to lunch");
    expect(tasks.has("bob")).toBe(false);
  });

  it("never lets an older read replace a newer end", async () => {
    const { handlers, taskman, woken, stage } = setup();
    let open!: () => void;
    stage.gate = new Promise((resolve) => (open = resolve));
    // The start-up pass reads the old lease, then waits on the stage...
    const starting = handlers.get("gateway_start")?.({}, {});
    await vi.advanceTimersByTimeAsync(0);
    // ...while a task tool replaces it with one ending two hours later.
    await taskman.store.register("alice", {
      ...task,
      endAt: new Date(T0 + 3 * 3_600_000).toISOString(),
    });
    // Its own stage check answers at once, so it sets the new end first.
    stage.gate = undefined;
    await taskman.reschedule("alice");
    open();
    await starting;
    await vi.advanceTimersByTimeAsync(2 * 3_600_000);
    expect(woken).toEqual([]);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(woken).toEqual(["alice"]);
  });

  // A later registration (a turn's) can lose its runtime while the plugin runs
  // on: the Gateway's own, the oldest, wakes.
  it("wakes through the oldest handler until it stops, and removes a world's old wake cron jobs", async () => {
    const { handlers, taskman, woken, stopFirst } = setup();
    taskman.wakeWith(() => woken.push("second"));
    await handlers.get("gateway_start")?.({}, {});
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(woken).toEqual(["alice"]);
    stopFirst();
    await handlers.get("gateway_start")?.({}, {});
    await vi.advanceTimersByTimeAsync(0);
    expect(woken).toEqual(["alice", "second"]);

    const jobs = [
      { id: "1", declarationKey: "alice", name: "Wake alice" },
      { id: "2", declarationKey: "dreaming", name: "Dreaming" },
      { id: "3", declarationKey: "bob", name: "Something bob set up" },
    ];
    const cron = {
      list: async () => jobs,
      remove: vi.fn(async (id: string) => {
        jobs.splice(
          jobs.findIndex((job) => job.id === id),
          1,
        );
      }),
    };
    await handlers.get("cron_reconciled")?.(
      { enabled: true },
      { abortSignal: new AbortController().signal, getCron: () => cron },
    );
    expect(jobs.map(({ id }) => id)).toEqual(["2", "3"]);
  });
});

describe("turn notes", () => {
  beforeEach(() => resetStateCaches());

  it("keeps the note a brain turn ends on with the activity, a retry replacing it", async () => {
    const task: ActiveTask = {
      id: "task-1",
      type: "studying",
      description: "Reading",
      duration: 60,
      startedAt: new Date(T0).toISOString(),
      endAt: new Date(T0 + 3_600_000).toISOString(),
    };
    const stores = new Map<string, Map<string, unknown>>();
    const handlers = new Map<
      string,
      (event: unknown, ctx: unknown) => unknown
    >();
    const api = {
      config: { agents: { entries: { alice: {} } } },
      pluginConfig: {},
      logger: { warn: vi.fn(), info: vi.fn() },
      lifecycle: {},
      on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) =>
        handlers.set(name, handler),
      registerTool: () => {},
      runtime: {
        agent: { resolveAgentWorkspaceDir: () => undefined },
        state: {
          openKeyedStore: ({ namespace }: { namespace: string }) => {
            const map =
              stores.get(namespace) ??
              stores
                .set(
                  namespace,
                  new Map(namespace === "turn-notes" ? [] : [["alice", task]]),
                )
                .get(namespace)!;
            return {
              lookup: async (key: string) => map.get(key),
              register: async (key: string, value: unknown) => {
                map.set(key, value);
              },
              entries: async () =>
                [...map].map(([key, value]) => ({ key, value, createdAt: 0 })),
            };
          },
        },
      },
    } as unknown as OpenClawPluginApi;
    Object.assign(api, {
      runtime: { ...api.runtime, config: { current: () => api.config } },
    });
    const clock = {
      init: async () => {},
      time: () => T0,
      now: () => ({ simTime: T0, speed: 1 }),
      onClockChange: () => () => {},
    } as unknown as Clock;
    registerTaskman(api, { clock });
    const end = handlers.get("agent_end")!;
    const said = (text: string) => [
      { role: "user", content: "hi" },
      { role: "assistant", content: [{ type: "text", text }] },
    ];
    const brain = { sessionKey: "agent:alice:brain" };
    await end(
      { success: true, runId: "r1", messages: said("Too tired.") },
      brain,
    );
    // A retry of the run replaces its note.
    await end({ success: true, runId: "r1", messages: said("Sleepy.") }, brain);
    // Not a brain turn, a failed one, or one that ended on NO_REPLY: none.
    await end(
      { success: true, runId: "r2", messages: said("Other.") },
      { sessionKey: "agent:alice:main" },
    );
    await end({ success: false, runId: "r3", messages: said("Lost.") }, brain);
    await end(
      { success: true, runId: "r4", messages: said("NO_REPLY") },
      brain,
    );
    expect(stores.get("turn-notes")?.get("alice")).toEqual({
      taskId: "task-1",
      notes: [{ runId: "r1", at: T0, text: "Sleepy." }],
    });
    // A retry of r1 that ends on NO_REPLY takes its note back.
    await end(
      { success: true, runId: "r1", messages: said("NO_REPLY") },
      brain,
    );
    expect(stores.get("turn-notes")?.get("alice")).toEqual({
      taskId: "task-1",
      notes: [],
    });
  });
});

describe("withEmptyObjects", () => {
  const properties = {
    changes: { type: "object" },
    afterwards: { type: "object" },
    where: { type: "string" },
  };
  const required = ["changes", "afterwards", "where"];

  it("fills a required object left out, and nothing else", () => {
    expect(
      withEmptyObjects(
        { type: "traveling", afterwards: { energy: "low→fine" } },
        properties,
        required,
      ),
    ).toEqual({
      type: "traveling",
      afterwards: { energy: "low→fine" },
      changes: {},
    });
  });

  it("leaves complete arguments as they came", () => {
    const args = { changes: {}, afterwards: {}, where: "dorm" };
    expect(withEmptyObjects(args, properties, required)).toBe(args);
  });
});
