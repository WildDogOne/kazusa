import type { BrainRun as BrainRunView } from "@kazusa/client";
import { playedNow } from "../stage/stage.ts";
import {
  abortAgentHarnessRun,
  resolveActiveEmbeddedRunSessionId,
} from "openclaw/plugin-sdk/agent-harness-runtime";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import type { Clock } from "../clock/clock.ts";
import { formatClock } from "../context-engine/format.ts";
import { currentConfig } from "../current-config.ts";
import { pluginSkillText } from "../skill-text.ts";
import {
  chooseActivity,
  LOOKUP_NAMES,
  MAX_LOOKUPS,
  rejectActivityChoice,
  turnOf,
} from "../turn.ts";
import { PERCEPTION_CONFIG } from "./types.ts";

/**
 * What still runs near a run's end, so it can always report: speaking, and
 * opening the chat to text in (`send_message` needs an address).
 */
const SPEECH_TOOLS: ReadonlySet<string> = new Set([
  "send_message",
  "speak",
  "create_group",
  "continue_work",
]);

/**
 * One of these is a run's choice of what to do (`chooseActivity`); until it is
 * made, never refused near the end either: a run that can't choose what comes
 * next leaves its character on an activity that is already over.
 */
const ACTIVITY_TOOLS: ReadonlySet<string> = new Set([
  "start_task",
  "delay_task",
]);

/**
 * Never refused near the end either: keeping what they learned. A daytime
 * `reflect` refuses itself, and the hard limits still end the run.
 */
const MEMORY_TOOLS: ReadonlySet<string> = new Set(["reflect", "remember"]);

/**
 * What still runs once a run's context is nearly full, besides speaking: saving
 * the job's files, so the fresh run `continue_work` starts can take it up.
 */
const SAVE_TOOLS: ReadonlySet<string> = new Set([
  "write",
  "edit",
  "apply_patch",
]);

/** Model calls kept back so a run can still say where things stand. */
const WRAP_UP_MODEL_CALLS = 2;
/** Share of a run's thinking time after which it is told to wrap up. */
const WRAP_UP_TIME_SHARE = 0.8;
/**
 * How full the console's run gets before it hands over its job: this share of
 * the model's room, or this many tokens in a model with far more. Every call
 * sends all of it again, and a fresh run with the job's files does as well.
 */
const HAND_OVER_CONTEXT_SHARE = 0.8;
const HAND_OVER_CONTEXT_TOKENS = 200_000;
/**
 * Builds in a row told to hand over before the run may go on anyway, until
 * OpenClaw compacts it (`compact` in the context engine): a model that never
 * listens would spend every call it has left on refusals.
 */
const HAND_OVER_ASKS = 3;

interface RunLimits {
  readonly maxModelCalls: number;
  readonly maxToolCalls: number;
  readonly maxThinkingSeconds: number;
}

function isSystemAgent(api: OpenClawPluginApi, agentId: string): boolean {
  return currentConfig(api).agents?.defaults?.systemAgent?.agentId === agentId;
}

/** A character's limits for one brain run; the system agent has its own. */
export function brainRunLimits(
  api: OpenClawPluginApi,
  agentId: string,
): RunLimits {
  const limits = PERCEPTION_CONFIG.parse(api.pluginConfig?.perception ?? {});
  return isSystemAgent(api, agentId) ? limits.systemAgent : limits;
}

interface BrainRun {
  readonly agentId: string;
  readonly controller: AbortController;
  /** Grows once when the run takes on a night's sleep (`roomForSleep`). */
  limits: RunLimits;
  /** Time spent in model calls that have ended, as the host measured them. */
  thoughtMs: number;
  /** Model calls under way, by call id: when each started. */
  readonly thinking: Map<string, number>;
  /** The model its latest call went to. */
  model?: string;
  /** When it last moved on: handed over, begun, a call ended, a tool called. */
  movedAt: number;
  timer?: ReturnType<typeof setTimeout>;
  readonly models: Set<string>;
  readonly tools: Set<string>;
  /** Builds in a row that left its context nearly full (`noteContextUse`). */
  fullBuilds: number;
  readonly expire: (reason: string) => void;
  /**
   * Cancels OpenClaw's run of this session, while this run still owns it. Once
   * stopped, it is asked again when the session is known (`brainRun`).
   */
  readonly cancelHost: () => void;
  sessionKey?: string;
  sessionId?: string;
  readonly dispose: () => void;
}

// Turns and tools may execute through different plugin registrations.
const RUNS = Symbol.for("kazusa.brain.run-limits");
const OWNERS = Symbol.for("kazusa.brain.run-limit-owners");
function sessionOwners(): Map<string, string> {
  const scope = globalThis as { [OWNERS]?: Map<string, string> };
  return (scope[OWNERS] ??= new Map<string, string>());
}
function activeRuns(): Map<string, BrainRun> {
  const scope = globalThis as { [RUNS]?: Map<string, BrainRun> };
  return (scope[RUNS] ??= new Map<string, BrainRun>());
}

/**
 * How long a run has spent thinking: its model calls, ended and under way.
 * Waiting on a tool (typing, the floor, a paused world) is not thinking.
 */
function thinkingMs(run: BrainRun, now = Date.now()): number {
  let ms = run.thoughtMs;
  for (const startedAt of run.thinking.values()) ms += now - startedAt;
  return ms;
}

/** Ends the run once its thinking time is spent; only a model call spends it. */
function armExpiry(run: BrainRun): void {
  clearTimeout(run.timer);
  if (!run.thinking.size) return;
  const { maxThinkingSeconds } = run.limits;
  run.timer = setTimeout(
    () => run.expire(`${maxThinkingSeconds}s of thinking`),
    Math.max(0, maxThinkingSeconds * 1000 - thinkingMs(run)),
  );
  run.timer.unref();
}

/**
 * The run a model call is for. OpenClaw's own calls that compact a run come
 * under an id of theirs, `<run>:compaction:<id>`: taken for a new run, that one
 * would own the brain and never end.
 */
const runCalling = (runId: string): string => runId.split(":compaction:")[0];

/** The native dispatcher owns this signal through the complete run lifetime. */
export function beginBrainRun(
  api: OpenClawPluginApi,
  agentId: string,
  runId: string,
  lifetime: AbortSignal,
): { readonly signal: AbortSignal; readonly dispose: () => void } {
  const controller = new AbortController();
  const limits = brainRunLimits(api, agentId);
  // A queued host turn can outlive its dispatch call. Cancel the public
  // harness too, while this exact tracked run still owns the session.
  const cancelHost = (): void => {
    if (
      runs.get(runId) === state &&
      state.sessionKey &&
      state.sessionId &&
      sessionOwners().get(state.sessionKey) === runId &&
      resolveActiveEmbeddedRunSessionId(state.sessionKey) === state.sessionId
    )
      abortAgentHarnessRun(state.sessionId);
  };
  const expire = (reason: string): void => {
    if (controller.signal.aborted) return;
    api.logger.warn(`Brain run ${runId} stopped: ${reason}`);
    controller.abort(new Error(`Brain run limit: ${reason}`));
    cancelHost();
  };
  const state: BrainRun = {
    agentId,
    controller,
    limits,
    thoughtMs: 0,
    thinking: new Map(),
    movedAt: Date.now(),
    models: new Set(),
    tools: new Set(),
    fullBuilds: 0,
    expire,
    cancelHost,
    dispose: () => {
      clearTimeout(state.timer);
      if (runs.get(runId) === state) runs.delete(runId);
      if (state.sessionKey && sessionOwners().get(state.sessionKey) === runId)
        sessionOwners().delete(state.sessionKey);
    },
  };
  const runs = activeRuns();
  runs.set(runId, state);
  // A person plays them (a turn handed over just before they took them that
  // starts just after): it never gets to think.
  if (playedNow(agentId)) expire("a person plays them");
  return {
    signal: AbortSignal.any([lifetime, controller.signal]),
    dispose: () => {
      // Native agent_end owns cleanup once execution starts. A deferred
      // turn creates its own tracked budget when its first call starts.
      if (!state.models.size) state.dispose();
    },
  };
}

/**
 * A run that goes to sleep also goes over the day (`memory/sleep.ts`): a view
 * or two, a few notes, the day itself. That is more calls than a moment's
 * reaction, so the run under way gets this much more, once.
 */
const SLEEP_ROOM: RunLimits = {
  maxModelCalls: 8,
  maxToolCalls: 24,
  maxThinkingSeconds: 240,
};
const SLEPT = Symbol.for("kazusa.brain.run-limit-sleep");
function sleptRuns(): WeakSet<BrainRun> {
  const scope = globalThis as { [SLEPT]?: WeakSet<BrainRun> };
  return (scope[SLEPT] ??= new WeakSet<BrainRun>());
}

export function roomForSleep(agentId: string): void {
  const runId = currentBrainRun(agentId);
  const run = runId ? activeRuns().get(runId) : undefined;
  if (!run || sleptRuns().has(run)) return;
  sleptRuns().add(run);
  run.limits = {
    maxModelCalls: run.limits.maxModelCalls + SLEEP_ROOM.maxModelCalls,
    maxToolCalls: run.limits.maxToolCalls + SLEEP_ROOM.maxToolCalls,
    maxThinkingSeconds:
      run.limits.maxThinkingSeconds + SLEEP_ROOM.maxThinkingSeconds,
  };
  armExpiry(run);
}

/**
 * A person took them over: every brain run of theirs under way stops (its model
 * call is cancelled, what it would still say or do is refused). One that starts
 * while they are played stops as it starts (`playedNow`).
 */
export function stopBrainRuns(agentId: string, reason: string): void {
  for (const run of [...activeRuns().values()])
    if (run.agentId === agentId) run.expire(reason);
}

/** The id of a character's brain run under way, from before it starts. */
/**
 * Brain runs under way across the world, and how many of them are in a model
 * call right now (the rest wait on a tool: typing, the floor, a paused world).
 * For the world's load (`world-load/`).
 */
export function brainRunsNow(): {
  readonly runs: number;
  readonly thinking: number;
} {
  let thinking = 0;
  for (const run of activeRuns().values())
    if (run.thinking.size > 0) thinking++;
  return { runs: activeRuns().size, thinking };
}

export function currentBrainRun(agentId: string): string | undefined {
  const owner = sessionOwners().get(`agent:${agentId}:brain`);
  if (owner && activeRuns().has(owner)) return owner;
  return [...activeRuns()].findLast(([, run]) => run.agentId === agentId)?.[0];
}

/** The host began a run it was handed. */
export function brainRunBegan(runId: string): void {
  const run = activeRuns().get(runId);
  if (run) run.movedAt = Date.now();
}

/** What a character's run is doing, and since when (real time). */
export function brainRunNow(
  agentId: string,
  state: "waiting" | "thinking",
): BrainRunView {
  const run = activeRuns().get(currentBrainRun(agentId) ?? "");
  if (state === "waiting") return { phase: "waiting", since: run?.movedAt };
  const [calledAt] = run?.thinking.values() ?? [];
  return calledAt === undefined
    ? { phase: "working", since: run?.movedAt }
    : { phase: "thinking", since: calledAt, model: run?.model };
}

/** What the console's run filled of its room, at the engine's last build. */
export function noteContextUse(
  runId: string,
  tokens: number,
  room: number,
): void {
  const run = activeRuns().get(runId);
  if (!run) return;
  const full = Math.min(
    room * HAND_OVER_CONTEXT_SHARE,
    HAND_OVER_CONTEXT_TOKENS,
  );
  run.fullBuilds = tokens >= full ? run.fullBuilds + 1 : 0;
}

function brainRun(
  api: OpenClawPluginApi,
  runId: string | undefined,
  sessionKey: string | undefined,
  sessionId: string | undefined,
): BrainRun | undefined {
  const agentId = sessionKey?.match(/^agent:([^:]+):brain$/)?.[1];
  if (!runId || !agentId) return undefined;
  if (!activeRuns().has(runId))
    beginBrainRun(api, agentId, runId, new AbortController().signal);
  const state = activeRuns().get(runId);
  if (state) {
    state.sessionKey = sessionKey;
    state.sessionId = sessionId;
    sessionOwners().set(sessionKey, runId);
    // Stopped before its session was known: a turn handed over a moment before
    // a person took them, that OpenClaw starts in their one brain session just
    // after. OpenClaw's run goes too, not only its tools. (A steer waiting in
    // the turn that was stopped is taken back when that turn ends: `ended`.)
    if (state.controller.signal.aborted) state.cancelHost();
  }
  return state;
}

export function registerBrainRunLimits(
  api: OpenClawPluginApi,
  clock: Pick<Clock, "time">,
): (runId: string) => void {
  // What a refused call says is the `kazusa-results` skill's.
  const text = pluginSkillText(api);
  const refuse = (
    result: string,
    agentId?: string,
    values: Readonly<Record<string, string>> = {},
  ) => ({
    block: true,
    blockReason: text(
      `kazusa-results#${result}`,
      values,
      agentId ? { agentId } : {},
    ),
  });
  api.on("model_call_started", (event, ctx) => {
    const state = brainRun(
      api,
      runCalling(event.runId),
      ctx.sessionKey ?? event.sessionKey,
      ctx.sessionId ?? event.sessionId,
    );
    if (!state || state.models.has(event.callId)) return;
    state.models.add(event.callId);
    state.thinking.set(event.callId, Date.now());
    state.model = event.model;
    armExpiry(state);
    if (state.models.size >= state.limits.maxModelCalls)
      state.expire(`${state.limits.maxModelCalls} model calls`);
  });
  api.on("model_call_ended", (event) => {
    const state = activeRuns().get(runCalling(event.runId));
    if (!state?.thinking.delete(event.callId)) return;
    state.thoughtMs += event.durationMs;
    state.movedAt = Date.now();
    armExpiry(state);
    if (state.thoughtMs >= state.limits.maxThinkingSeconds * 1000)
      state.expire(`${state.limits.maxThinkingSeconds}s of thinking`);
  });
  api.on("before_tool_call", (event, ctx) => {
    const runId = ctx.runId ?? event.runId;
    const state = runId ? activeRuns().get(runId) : undefined;
    if (state) state.movedAt = Date.now();
    // Before anything is counted: the run may go on after this, compacted, and
    // a call that never ran must not use up its lookups or its one activity.
    if (
      state &&
      !state.controller.signal.aborted &&
      state.fullBuilds > 0 &&
      state.fullBuilds <= HAND_OVER_ASKS &&
      !SPEECH_TOOLS.has(event.toolName) &&
      !SAVE_TOOLS.has(event.toolName) &&
      !MEMORY_TOOLS.has(event.toolName)
    )
      return refuse("context-full", ctx.agentId);
    if (ctx.agentId) {
      const turn = turnOf(ctx.agentId);
      if (LOOKUP_NAMES.has(event.toolName)) {
        const used = turn.lookups[event.toolName] ?? 0;
        if (used >= MAX_LOOKUPS) return refuse("lookup-limit", ctx.agentId);
        turn.lookups[event.toolName] = used + 1;
      }
      // One choice a run, in a character's own brain turns (`turn.ts`).
      if (
        ACTIVITY_TOOLS.has(event.toolName) &&
        ctx.sessionKey === `agent:${ctx.agentId}:brain` &&
        !chooseActivity(ctx.agentId, ctx.toolCallId ?? event.toolCallId)
      ) {
        const now = clock.time();
        return refuse("second-activity", ctx.agentId, {
          now: formatClock(now, now),
        });
      }
    }
    if (!state) return;
    if (state.controller.signal.aborted)
      return refuse("hard-limit", ctx.agentId);
    const callId = ctx.toolCallId ?? event.toolCallId;
    const key = callId ? `${state.models.size}:${callId}` : undefined;
    // A host can invoke a hook through multiple registrations; count once.
    if (key && state.tools.has(key)) return;
    // Near the end only speech and choosing what comes next still run, so a
    // run is never cut off without the chance to report or move on (a second
    // choice never gets here). The model-call limit bounds what follows.
    const { maxModelCalls, maxToolCalls, maxThinkingSeconds } = state.limits;
    // Leaving a chat is moving on too: refused, a duty student stayed in the
    // office chat after their shift (v6 run).
    const leaving =
      event.toolName === "manage_chat" && event.params?.action === "leave";
    if (
      !SPEECH_TOOLS.has(event.toolName) &&
      !ACTIVITY_TOOLS.has(event.toolName) &&
      !leaving &&
      // v6: 295 refused night notes told sleepers they could still speak.
      !MEMORY_TOOLS.has(event.toolName) &&
      (state.tools.size >= maxToolCalls ||
        state.models.size >= maxModelCalls - WRAP_UP_MODEL_CALLS ||
        thinkingMs(state) >= maxThinkingSeconds * 1000 * WRAP_UP_TIME_SHARE)
    )
      return refuse("out-of-time", ctx.agentId);
    state.tools.add(key ?? `uncorrelated:${state.tools.size}`);
  });
  api.on("after_tool_call", (event, ctx) => {
    // Only an explicit native rejection proves no activity was chosen. An
    // exception can follow a committed change, so it keeps the choice.
    if (!ctx.agentId || !ACTIVITY_TOOLS.has(event.toolName)) return;
    const result = event.result as
      { readonly details?: { readonly success?: boolean } } | undefined;
    if (result?.details?.success === false)
      rejectActivityChoice(ctx.agentId, ctx.toolCallId ?? event.toolCallId);
  });
  // The outer lifecycle owns cleanup, so provider fallback attempts cannot
  // reset a run's budget via their per-attempt agent_end hooks.
  return (runId) => activeRuns().get(runId)?.dispose();
}
