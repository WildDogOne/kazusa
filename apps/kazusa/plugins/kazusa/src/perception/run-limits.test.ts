import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  beginBrainRun,
  currentBrainRun,
  brainRunBegan,
  brainRunLimits,
  brainRunNow,
  noteContextUse,
  registerBrainRunLimits,
  roomForSleep,
  stopBrainRuns,
} from "./run-limits.ts";
import { beginTurn } from "../turn.ts";
import { sharedPlayerIndex } from "../stage/stage.ts";

/** A person plays `id` (the stage's shared index), or nobody. */
function playing(id?: string) {
  sharedPlayerIndex().byPerson = new Map(id ? [["user:sensei", id]] : []);
}
import type { Clock } from "../clock/clock.ts";

const native = vi.hoisted(() => ({
  abort: vi.fn(() => true),
  resolve: vi.fn(() => "session-1"),
}));
vi.mock("openclaw/plugin-sdk/agent-harness-runtime", () => ({
  abortAgentHarnessRun: native.abort,
  resolveActiveEmbeddedRunSessionId: native.resolve,
}));
type Hook = (
  event: Record<string, unknown>,
  ctx: Record<string, unknown>,
) => unknown;
const ended: (() => void)[] = [];
function setup(
  limits: Record<string, unknown> = {
    maxModelCalls: 5,
    maxToolCalls: 2,
    maxThinkingSeconds: 5,
  },
  runId = "run-1",
) {
  const hooks = new Map<string, Hook>();
  const disposers: (() => void)[] = [];
  const api = {
    pluginConfig: { perception: limits },
    logger: { warn: vi.fn() },
    on: (name: string, hook: Hook) => hooks.set(name, hook),
    lifecycle: { onDispose: (dispose: () => void) => disposers.push(dispose) },
    runtime: {
      agent: { resolveAgentWorkspaceDir: () => "/tmp/kazusa-run-limits-test" },
      config: {
        current: () => ({
          agents: { defaults: { systemAgent: { agentId: "arona" } } },
        }),
      },
    },
  } as unknown as OpenClawPluginApi;
  const clock = { time: () => 0 } as Pick<Clock, "time">;
  const finish = registerBrainRunLimits(api, clock);
  const ctx = {
    runId,
    sessionKey: "agent:alice:brain",
    sessionId: "session-1",
  };
  const call = (name: string, event: Record<string, unknown>) =>
    hooks.get(name)?.(event, ctx);
  ended.push(() => {
    finish(runId);
    disposers.splice(0).forEach((dispose) => dispose());
  });
  return {
    api,
    finish: () => finish(runId),
    ctx,
    call,
    start: (callId: string) => call("model_call_started", { runId, callId }),
    end: (callId: string, durationMs: number) =>
      call("model_call_ended", { runId, callId, durationMs }),
    tool: (
      toolCallId: string,
      toolName = "read",
      params: Record<string, unknown> = {},
    ) =>
      call("before_tool_call", {
        toolName,
        params,
        toolCallId,
      }),
  };
}
afterEach(() => {
  ended.splice(0).forEach((end) => end());
  vi.useRealTimers();
  vi.clearAllMocks();
});
describe("brain run hard budgets", () => {
  it("gives each lookup its own budget: reading chats leaves recall alone", () => {
    const h = setup();
    Object.assign(h.ctx, { agentId: "lookups" });
    beginTurn("lookups");
    expect(h.tool("c1", "list_chats")).toBeUndefined();
    expect(h.tool("c2", "list_chats")).toBeUndefined();
    expect(h.tool("c3", "list_chats")).toMatchObject({ block: true });
    expect(h.tool("r1", "recall")).toBeUndefined();
    expect(h.tool("r2", "recall")).toBeUndefined();
    expect(h.tool("r3", "recall")).toMatchObject({ block: true });
  });

  it("releases only a natively rejected activity so its arguments can be corrected", () => {
    const h = setup();
    Object.assign(h.ctx, { agentId: "alice" });
    beginTurn("alice");
    expect(h.tool("first", "start_task")).toBeUndefined();
    expect(h.tool("blocked", "start_task")).toMatchObject({ block: true });
    h.call("after_tool_call", {
      toolName: "start_task",
      toolCallId: "blocked",
      result: { details: { status: "blocked" } },
    });
    expect(h.tool("still-blocked", "start_task")).toMatchObject({
      block: true,
    });
    h.call("after_tool_call", {
      toolName: "start_task",
      toolCallId: "first",
      result: { details: { success: false } },
    });
    expect(h.tool("corrected", "start_task")).toBeUndefined();
    h.call("after_tool_call", {
      toolName: "start_task",
      toolCallId: "corrected",
      result: { details: { success: true } },
    });
    expect(h.tool("too-soon", "start_task")).toMatchObject({ block: true });
  });
  it("refuses a second choice of activity in one run, whatever the clocks say", () => {
    const h = setup({
      maxModelCalls: 20,
      maxToolCalls: 20,
      maxThinkingSeconds: 60,
    });
    Object.assign(h.ctx, { agentId: "alice" });
    beginTurn("alice");
    h.start("m1");
    expect(h.tool("start", "start_task")).toBeUndefined();
    expect(h.tool("say", "speak")).toBeUndefined();
    expect(h.tool("again", "start_task")).toMatchObject({
      block: true,
      blockReason: expect.stringContaining("already chosen"),
    });
    expect(h.tool("longer", "delay_task")).toMatchObject({ block: true });
    beginTurn("alice");
    expect(h.tool("next-run", "delay_task")).toBeUndefined();
  });
  it("leaves the system agent's activity tools outside its brain alone", () => {
    const h = setup();
    Object.assign(h.ctx, { agentId: "arona", sessionKey: "agent:arona:main" });
    beginTurn("arona");
    expect(h.tool("a", "start_task")).toBeUndefined();
    expect(h.tool("b", "start_task")).toBeUndefined();
  });
  it("cancels OpenClaw's run of a turn handed over just before a takeover that starts after it", () => {
    const h = setup(
      { maxModelCalls: 5, maxToolCalls: 2, maxThinkingSeconds: 5 },
      "queued-run",
    );
    playing("alice");
    stopBrainRuns("alice", "a person took them over");
    h.start("model-1");
    expect(native.abort).toHaveBeenCalledWith("session-1");
    expect(h.tool("t")).toMatchObject({ block: true });
    playing();
  });
  it("stops a run under way when a person takes them, and any that starts until handed back", () => {
    const h = setup();
    const running = beginBrainRun(
      h.api,
      "alice",
      "run-1",
      new AbortController().signal,
    );
    playing("alice");
    stopBrainRuns("alice", "a person took them over");
    expect(running.signal.aborted).toBe(true);
    // Handed over a moment before the takeover, it starts after it.
    const late = beginBrainRun(
      h.api,
      "alice",
      "run-2",
      new AbortController().signal,
    );
    expect(late.signal.aborted).toBe(true);
    expect(h.tool("t")).toMatchObject({ block: true });
    playing();
    const after = beginBrainRun(
      h.api,
      "alice",
      "run-3",
      new AbortController().signal,
    );
    expect(after.signal.aborted).toBe(false);
    running.dispose();
    late.dispose();
    after.dispose();
  });
  it("blocks an excess tool before its side effects, without counting duplicate hook deliveries", () => {
    const h = setup();
    const budget = beginBrainRun(
      h.api,
      "alice",
      h.ctx.runId,
      new AbortController().signal,
    );
    h.start("model-1");
    expect(h.tool("a")).toBeUndefined();
    expect(h.tool("a")).toBeUndefined();
    expect(h.tool("b")).toBeUndefined();
    expect(h.tool("c")).toMatchObject({ block: true });
    budget.dispose();
  });
  it("still lets a run that is out of tool calls report before it ends", () => {
    const h = setup();
    h.start("m1");
    h.tool("a");
    h.tool("b");
    expect(h.tool("c")).toMatchObject({
      blockReason: expect.stringContaining("You can still speak"),
    });
    expect(h.tool("d", "send_message")).toBeUndefined();
    // Speaking in person, and opening a chat to text in, still run too.
    expect(h.tool("e", "speak")).toBeUndefined();
    expect(h.tool("f", "create_group")).toBeUndefined();
    expect(native.abort).not.toHaveBeenCalled();
  });
  it("keeps the last model calls for reporting", () => {
    const h = setup();
    h.start("m1");
    h.start("m2");
    expect(h.tool("a")).toBeUndefined();
    h.start("m3");
    expect(h.tool("b")).toMatchObject({ block: true });
    expect(h.tool("c", "send_message")).toBeUndefined();
  });
  it("tells a run to wrap up before its time expires", () => {
    vi.useFakeTimers();
    const h = setup();
    h.start("m1");
    vi.advanceTimersByTime(3999);
    expect(h.tool("a")).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(h.tool("b")).toMatchObject({ block: true });
    expect(h.tool("c", "send_message")).toBeUndefined();
    expect(native.abort).not.toHaveBeenCalled();
  });
  it("keeps the active native run as context owner when a steer is awaiting adoption", () => {
    const h = setup();
    h.start("m1");
    const queued = beginBrainRun(
      h.api,
      "alice",
      "queued-steer",
      new AbortController().signal,
    );
    try {
      expect(currentBrainRun("alice")).toBe("run-1");
    } finally {
      queued.dispose();
    }
  });
  it("still lets a run that is out of time choose what comes next", () => {
    const h = setup();
    h.start("m1");
    h.tool("a");
    h.tool("b");
    expect(h.tool("c")).toMatchObject({ block: true });
    expect(h.tool("d", "start_task")).toBeUndefined();
    expect(h.tool("e", "delay_task")).toBeUndefined();
  });
  it("keeps the last of a run's context for saving and handing over the job", () => {
    const h = setup({ maxModelCalls: 20 });
    h.start("m1");
    noteContextUse("run-1", 79_000, 100_000);
    expect(h.tool("a", "exec")).toBeUndefined();
    noteContextUse("run-1", 80_000, 100_000);
    expect(h.tool("b", "exec")).toMatchObject({ block: true });
    for (const name of ["edit", "send_message", "continue_work"])
      expect(h.tool(name, name)).toBeUndefined();
    // Compacted, it has room again.
    noteContextUse("run-1", 20_000, 100_000);
    expect(h.tool("c", "exec")).toBeUndefined();
    // A huge window is not all used: each call would send it again.
    noteContextUse("run-1", 200_000, 1_000_000);
    expect(h.tool("d", "exec")).toMatchObject({ block: true });
    // Told in three builds, however many tools each asked for.
    expect(h.tool("e", "exec")).toMatchObject({ block: true });
    for (const id of ["f", "g"]) {
      noteContextUse("run-1", 200_000, 1_000_000);
      expect(h.tool(id, "exec")).toMatchObject({ block: true });
    }
    noteContextUse("run-1", 200_000, 1_000_000);
    expect(h.tool("h", "exec")).toBeUndefined();
  });
  it("takes nothing off a turn's lookups or activity for calls refused as full", () => {
    const h = setup({ maxModelCalls: 20 });
    Object.assign(h.ctx, { agentId: "alice" });
    beginTurn("alice");
    h.start("m1");
    noteContextUse("run-1", 90_000, 100_000);
    for (const name of ["recall", "recall", "start_task"])
      expect(h.tool(`full-${name}`, name)).toMatchObject({ block: true });
    noteContextUse("run-1", 20_000, 100_000);
    for (const id of ["a", "b"]) expect(h.tool(id, "recall")).toBeUndefined();
    expect(h.tool("c", "start_task")).toBeUndefined();
  });
  it("counts the calls that compact a run as that run's own", () => {
    const h = setup({ maxModelCalls: 4 });
    h.start("m1");
    h.call("model_call_started", {
      runId: "run-1:compaction:ovf-1",
      callId: "run-1:compaction:ovf-1:model:1",
    });
    expect(currentBrainRun("alice")).toBe("run-1");
    // Two of its four calls: only the last two, kept to wrap up, are left.
    expect(h.tool("a")).toMatchObject({ block: true });
  });
  it("still lets a run that is out of time leave a chat, and nothing else of manage_chat", () => {
    const h = setup();
    h.start("m1");
    h.tool("a");
    h.tool("b");
    expect(
      h.tool("c", "manage_chat", {
        action: "leave",
        sessionKey: "chat:group:x",
      }),
    ).toBeUndefined();
    expect(
      h.tool("d", "manage_chat", { action: "rename", title: "Late" }),
    ).toMatchObject({ block: true });
  });
  it("gives a run that goes to sleep room to go over the day, once", () => {
    const h = setup();
    h.start("m1");
    expect(h.tool("t1")).toBeUndefined();
    expect(h.tool("t2")).toBeUndefined();
    expect(h.tool("t3")).toMatchObject({ block: true });
    roomForSleep("alice");
    roomForSleep("alice");
    for (let at = 4; at < 4 + 24; at++)
      expect(h.tool(`t${at}`)).toBeUndefined();
    expect(h.tool("t28")).toMatchObject({ block: true });
  });

  it("lets a run near its end still note and reflect", () => {
    const h = setup();
    h.start("m1");
    h.tool("a");
    h.tool("b");
    expect(h.tool("other")).toMatchObject({ block: true });
    expect(h.tool("note", "remember")).toBeUndefined();
    expect(h.tool("view", "reflect")).toBeUndefined();
  });

  it("spends none of its time waiting on tools", () => {
    vi.useFakeTimers();
    const h = setup();
    h.start("m1");
    vi.advanceTimersByTime(3000);
    h.end("m1", 3000);
    // Typing, waiting for the floor or a paused world: no model call.
    vi.advanceTimersByTime(60_000);
    expect(native.abort).not.toHaveBeenCalled();
    expect(h.tool("a")).toBeUndefined();
    h.start("m2");
    vi.advanceTimersByTime(1000);
    expect(h.tool("b")).toMatchObject({ block: true });
    vi.advanceTimersByTime(999);
    expect(native.abort).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(native.abort).toHaveBeenCalledTimes(1);
  });
  it("counts a model call once however many registrations hear it end", () => {
    vi.useFakeTimers();
    const h = setup();
    h.start("m1");
    h.end("m1", 3000);
    h.end("m1", 3000);
    expect(native.abort).not.toHaveBeenCalled();
    h.start("m2");
    h.end("m2", 2000);
    expect(native.abort).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("gives the configured system agent its own limits", () => {
    const h = setup({
      maxModelCalls: 3,
      systemAgent: { maxModelCalls: 50 },
    });
    h.ctx.sessionKey = "agent:arona:brain";
    for (const id of ["m1", "m2", "m3", "m4"]) h.start(id);
    expect(native.abort).not.toHaveBeenCalled();
    expect(h.tool("a")).toBeUndefined();
    expect(brainRunLimits(h.api, "arona").maxModelCalls).toBe(50);
    expect(brainRunLimits(h.api, "alice").maxModelCalls).toBe(3);
  });
  it("counts reused tool IDs in successive model calls", () => {
    const h = setup();
    h.start("model-1");
    h.tool("a");
    h.start("model-2");
    h.tool("a");
    expect(h.tool("b")).toMatchObject({ block: true });
  });
  it("caps model calls even for a native queued run whose dispatch has already returned", () => {
    const h = setup();
    h.start("m1");
    h.start("m1");
    h.start("m2");
    h.start("m3");
    h.start("m4");
    expect(native.abort).not.toHaveBeenCalled();
    h.start("m5");
    expect(native.abort).toHaveBeenCalledTimes(1);
    expect(h.tool("a", "send_message")).toMatchObject({ block: true });
  });
  it("expires after the elapsed budget and clears terminal timers", () => {
    vi.useFakeTimers();
    const h = setup();
    h.start("m1");
    vi.advanceTimersByTime(5000);
    expect(native.abort).toHaveBeenCalledTimes(1);
    h.finish();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("never cancels a newer run in the same session with an older timer", () => {
    vi.useFakeTimers();
    const older = setup();
    older.start("m1");
    vi.advanceTimersByTime(1000);
    const newer = setup(undefined, "run-2");
    newer.start("m1");
    vi.advanceTimersByTime(4000);
    expect(native.abort).not.toHaveBeenCalled();
    expect(newer.tool("a", "send_message")).toBeUndefined();
  });
  it("leaves non-brain agent work alone", () => {
    const h = setup();
    h.ctx.sessionKey = "agent:alice:main";
    h.start("m1");
    h.start("m2");
    h.start("m3");
    h.tool("a");
    h.tool("b");
    expect(h.tool("c")).toBeUndefined();
    expect(native.abort).not.toHaveBeenCalled();
  });
});

describe("a run repeating itself", () => {
  it("is not refused: only delivery knows what was heard", () => {
    // Live: refusing repeats blocked 69 lines nobody received and stopped one
    // real repeat in 130 (2026-11-05).
    const h = setup({
      maxModelCalls: 9,
      maxToolCalls: 9,
      maxThinkingSeconds: 60,
    });
    Object.assign(h.ctx, { agentId: "alice" });
    beginTurn("alice");
    h.start("model-1");
    const say = (toolCallId: string) =>
      h.call("before_tool_call", {
        toolName: "send_message",
        params: { sessionKey: "chat:a", messages: ["hello there, you"] },
        toolCallId,
      });
    expect(say("a")).toBeUndefined();
    expect(say("b")).toBeUndefined();
  });
});

describe("brainRunNow", () => {
  it("says what a run is on, and since when", () => {
    vi.useFakeTimers({ now: 1000 });
    try {
      const { api, call } = setup();
      beginBrainRun(api, "alice", "run-1", new AbortController().signal);
      expect(brainRunNow("alice", "waiting")).toEqual({
        phase: "waiting",
        since: 1000,
      });
      vi.setSystemTime(2000);
      brainRunBegan("run-1");
      expect(brainRunNow("alice", "thinking")).toEqual({
        phase: "working",
        since: 2000,
      });
      vi.setSystemTime(3000);
      call("model_call_started", { runId: "run-1", callId: "c1", model: "m" });
      vi.setSystemTime(4000);
      expect(brainRunNow("alice", "thinking")).toEqual({
        phase: "thinking",
        since: 3000,
        model: "m",
      });
      call("model_call_ended", {
        runId: "run-1",
        callId: "c1",
        durationMs: 1000,
      });
      expect(brainRunNow("alice", "thinking")).toEqual({
        phase: "working",
        since: 4000,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
