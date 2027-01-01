import { formatCompany, type Company } from "../messaging/company.ts";
import { currentConfig } from "../current-config.ts";
import { randomUUID } from "node:crypto";
import type { JournalEventOf } from "@kazusa/client";
import type {
  OpenClawPluginApi,
  OpenClawPluginToolContext,
} from "openclaw/plugin-sdk/core";
import { listAgentIds } from "openclaw/plugin-sdk/agent-scope-runtime";
import { z } from "zod";
import type { Clock } from "../clock/clock.ts";
import { untilRunning } from "../clock/clock.ts";
import { shutdownSignal } from "../shutdown.ts";
import { hostShare, standing } from "../background.ts";
import { simulationNow } from "../simulation/settings.ts";
import { openTaskStore } from "./store.ts";
import { categoryOf } from "./category.ts";
import {
  noteClaimed,
  noteUnsaid,
  settledClaimed,
  settledUnsaid,
} from "../perception/unsaid.ts";
import {
  claimedSend,
  dropNote,
  unsaidSpeech,
  endedOnTypedCall,
  keepNote,
  noteOf,
  notesOf,
  openNotesStore,
} from "./notes.ts";
import { parseAgentSessionKey } from "openclaw/plugin-sdk/routing";
import { appendLedgerEntry } from "../ledger.ts";
import { describeTool, pluginSkillText } from "../skill-text.ts";
import type { KazusaRealtimeBroadcaster } from "../realtime.ts";
import { withJournalSeq } from "../realtime.ts";
import type { Perception } from "../perception/perception.ts";
import type { PlayedActivity, Stage } from "../stage/stage.ts";
import { sharedSupervisorCell, startIdleSupervisor } from "./supervisor.ts";
import { executeDelayTask, executeStartTask } from "./taskman.ts";
import { createWakeSchedule, type WakeSchedule } from "./wakes.ts";
import {
  TASK_CATEGORIES,
  type ActiveTask,
  type DelayTaskParams,
  type StartTaskParams,
  type TaskCategory,
  type TaskExtension,
  type TaskStore,
  type TaskToolArguments,
  type ToolExecutionContext,
} from "./types.ts";

const TASKMAN_CONFIG_SCHEMA = z.object({
  categories: z
    .array(z.string().min(1))
    .min(1)
    .default([...TASK_CATEGORIES]),
  supervisor: z
    .object({
      enabled: z.boolean().default(true),
      intervalMs: z.number().positive().default(60_000),
      maxAgentsPerTick: z.number().int().positive().default(2),
    })
    .default({
      enabled: true,
      intervalMs: 60_000,
      maxAgentsPerTick: 2,
    }),
});

/**
 * Wakes at the end of each onstage character's activity, shared by every
 * instance of this plugin in the Gateway process: an agent turn may run task
 * tools on a separately loaded instance, which must reach the same schedule.
 * The oldest live instance to say how to wake someone (`wakeWith`) does it, the
 * Gateway's own (`hostShare`); each stops only its own when disposed.
 */
interface TaskWakes {
  schedule?: WakeSchedule;
  /** Oldest first, with the registration each came from. */
  readonly handlers: {
    readonly wake: (agentId: string) => void;
    readonly live: () => boolean;
  }[];
  /** Per character, the latest `synchronize` to start: it alone may set. */
  readonly syncs: Map<string, number>;
}

const SHARED_TASK_WAKES = Symbol.for("kazusa.taskman.wakes");

/** Which registration's idle supervisor ticks: the host's. */
const SUPERVISORS = hostShare<object>(Symbol.for("kazusa.taskman.supervisors"));

function sharedTaskWakes(): TaskWakes {
  const scope = globalThis as { [SHARED_TASK_WAKES]?: TaskWakes };
  return (scope[SHARED_TASK_WAKES] ??= { handlers: [], syncs: new Map() });
}

/** Forgets every wake and who does them; each test starts fresh. */

/**
 * Required object parameters left out, filled in empty. Only objects: a missing
 * string or number still says something is wrong.
 */
export function withEmptyObjects(
  args: unknown,
  properties: Readonly<Record<string, unknown>>,
  required: readonly string[],
): unknown {
  if (!args || typeof args !== "object" || Array.isArray(args)) return args;
  const missing = required.filter(
    (name) =>
      !(name in args) &&
      (properties[name] as { type?: unknown } | undefined)?.type === "object",
  );
  if (!missing.length) return args;
  return {
    ...args,
    ...Object.fromEntries(missing.map((name) => [name, {}])),
  };
}
export function resetTaskWakes(): void {
  const wakes = sharedTaskWakes();
  wakes.schedule?.close();
  wakes.schedule = undefined;
  wakes.handlers.length = 0;
  wakes.syncs.clear();
}

export interface TaskmanService {
  readonly store: TaskStore;
  /** The kinds of activity this world has. */
  readonly categories: string[];
  onTaskChange(listener: (agentId: string) => void): () => void;
  attachSupervisor(perception: Perception): () => void;
  /** Re-reads one character's wake from their lease and stage. */
  reschedule(agentId: string): Promise<void>;
  /**
   * Cuts their activity short at `at`: a person took them over. Its row says
   * they stopped; whatever they do next is theirs, or their model's again.
   */
  end(agentId: string, at: number): Promise<void>;
  /**
   * Puts what they are doing now in new words at `at` (`speak`'s `doing`): the
   * same activity, its effects and end, told as it is now. Nothing without an
   * activity under way.
   */
  redescribe(agentId: string, description: string, at: number): Promise<void>;
  /**
   * What the person playing someone has them doing from now, or nothing in
   * particular: shown to the others and kept in their log. No lease, so no
   * wake.
   */
  setPlayed(
    agentId: string,
    activity: Pick<PlayedActivity, "type" | "description"> | undefined,
  ): Promise<void>;
  /** Logs that what a person had them doing is over. */
  finishPlayed(
    agentId: string,
    activity: PlayedActivity,
    at: number,
  ): Promise<void>;
  /**
   * What waking someone at the end of their activity does. The oldest live
   * registration's is used; returns a disposer.
   */
  wakeWith(wake: (agentId: string) => void): () => void;
}

/** How long an activity stands before `redescribe` may change it, sim ms. */
export const REDESCRIBE_GAP = 10 * 60_000;

/** Registers task leases, the wakes at their ends, and the ledger. */
export function registerTaskman(
  api: OpenClawPluginApi,
  deps: {
    readonly clock: Clock;
    readonly broadcaster?: KazusaRealtimeBroadcaster;
    /** Modules that add `start_task` parameters and see leases first. */
    readonly extensions?: readonly TaskExtension[];
    /**
     * Only characters their own model plays have a wake: none offstage or while
     * a person plays them. Absent: everyone is simulated.
     */
    readonly stage?: Pick<Stage, "isSimulated" | "simulated" | "setActivity">;
    /** Who they talked with between two sim times (`Messaging.company`). */
    readonly company?: (
      agentId: string,
      from: number,
      to: number,
    ) => Promise<readonly Company[]>;
  },
): TaskmanService {
  const getConfig = () => currentConfig(api);
  const { clock } = deps;
  const text = pluginSkillText(api);
  const extensions = deps.extensions ?? [];
  // Read when a tool is built, not once: an extension's parameters can depend
  // on what the world defines now and on who the tool is for (their states).
  const contributed = (
    extension: TaskExtension,
    tool: "startTaskParameters" | "delayTaskParameters",
    agentId: string | undefined,
  ): Readonly<Record<string, unknown>> =>
    tool === "startTaskParameters" && extension.startTaskParametersFor
      ? extension.startTaskParametersFor(agentId)
      : extension[tool];
  const parametersOf = (
    tool: "startTaskParameters" | "delayTaskParameters",
    agentId?: string,
  ): Record<string, unknown> =>
    extensions.reduce<Record<string, unknown>>(
      (all, extension) => ({
        ...all,
        ...contributed(extension, tool, agentId),
      }),
      {},
    );
  // A tool requires only the extension properties it takes.
  const requiredBy = (
    tool: "startTaskParameters" | "delayTaskParameters",
    agentId?: string,
  ): string[] =>
    extensions.flatMap((extension) => {
      const parameters = contributed(extension, tool, agentId);
      return extension.required.filter((name) => name in parameters);
    });
  const store = openTaskStore(api);
  const taskChangeListeners = new Set<(agentId: string) => void>();
  const notifyTaskChange = (agentId: string) => {
    for (const listener of taskChangeListeners) {
      try {
        listener(agentId);
      } catch {
        // Ignore listener error
      }
    }
  };
  const config = TASKMAN_CONFIG_SCHEMA.parse(api.pluginConfig?.taskman ?? {});
  /** Read each time: Settings can change it while the world runs. */
  const minDuration = (): number => simulationNow(api).minActivityMinutes;
  const wakes = sharedTaskWakes();
  const schedule = (wakes.schedule ??= createWakeSchedule({
    clock,
    wake: (agentId) => {
      (
        wakes.handlers.find((handler) => handler.live()) ?? wakes.handlers[0]
      )?.wake(agentId);
    },
  }));

  /**
   * One character's wake, from their lease and stage. Calls can overlap (the
   * start-up pass over every lease, a task tool, a stage change): only the
   * latest to start sets the wake, so an older read never replaces a newer
   * end.
   */
  const synchronize = async (agentId: string): Promise<void> => {
    const sync = (wakes.syncs.get(agentId) ?? 0) + 1;
    wakes.syncs.set(agentId, sync);
    const task = await store.lookup(agentId);
    const simulated = !deps.stage || (await deps.stage.isSimulated(agentId));
    if (wakes.syncs.get(agentId) !== sync) return;
    schedule.set(
      agentId,
      task && simulated ? Date.parse(task.endAt) : undefined,
    );
  };

  // A clock edit (play, pause, a jump) moves every end in wall-clock time;
  // only the one timer is set again.
  const unsubscribeClockChange = clock.onClockChange(() => {
    schedule.rearm();
  });
  api.lifecycle.onDispose?.(unsubscribeClockChange);

  // Every lease's wake, once the Gateway is up. A lease that ended while it
  // was down wakes its character at once.
  api.on("gateway_start", async () => {
    await clock.init();
    for (const { key } of await store.entries()) await synchronize(key);
  });

  // Worlds from before wakes moved here kept one cron job per character, named
  // "Wake <id>". They would only repeat a wake; remove them.
  api.on("cron_reconciled", async (_event, ctx): Promise<void> => {
    const cron = ctx.getCron?.();
    if (!cron) return;
    const characters = new Set(listAgentIds(getConfig()));
    for (const job of await cron.list({ includeDisabled: true })) {
      ctx.abortSignal.throwIfAborted();
      if (
        job.declarationKey &&
        characters.has(job.declarationKey) &&
        job.name === `Wake ${job.declarationKey}`
      )
        await cron.remove(job.id);
    }
  });

  // Each brain turn ends on a line to themselves (`roleplay-conventions`):
  // kept with the activity it happened in. A retry of the
  // run replaces its note; a turn that ended on `NO_REPLY`, or on speech
  // written out instead of said, keeps none.
  const notes = openNotesStore(api);
  api.on("agent_end", async (event, ctx): Promise<void> => {
    const owner = parseAgentSessionKey(ctx.sessionKey ?? "");
    const runId = event.runId ?? ctx.runId;
    if (owner?.rest !== "brain" || !event.success || !runId) return;
    const text = noteOf(event.messages);
    // Speech they wrote out and never said: logged, and handed back once when
    // the run ends (perception), so what they meant to say gets said.
    const unsaid = unsaidSpeech(event.messages);
    if (unsaid) {
      const again = noteUnsaid(owner.agentId, unsaid);
      api.logger.info(
        `Taskman: ${owner.agentId} ended a turn on speech never said${
          again ? "" : " again; letting it go"
        }: ${JSON.stringify(Array.from(unsaid).length > 300 ? `${Array.from(unsaid).slice(0, 299).join("")}…` : unsaid)}`,
      );
    } else {
      settledUnsaid(owner.agentId);
      // Counted in the log: a tool call typed out (a task, say) never happened.
      if (endedOnTypedCall(event.messages))
        api.logger.info(
          `Taskman: ${owner.agentId} typed a tool call instead of making it; not kept as a note`,
        );
    }
    // Word they said they sent, with nothing sent: handed back the same way.
    const claimed = claimedSend(event.messages);
    if (claimed) {
      const again = noteClaimed(owner.agentId, claimed);
      api.logger.info(
        `Taskman: ${owner.agentId} said they sent word and sent nothing${
          again ? "" : " again; letting it go"
        }: ${JSON.stringify(Array.from(claimed).length > 300 ? `${Array.from(claimed).slice(0, 299).join("")}…` : claimed)}`,
      );
    } else settledClaimed(owner.agentId);
    try {
      // A retry that ended on nothing takes back what the run first noted.
      if (!text) return await dropNote(notes, owner.agentId, runId);
      const task = await store.lookup(owner.agentId);
      if (!task) return;
      await keepNote(notes, owner.agentId, task.id, {
        runId,
        at: clock.time(),
        text,
      });
    } catch (error: unknown) {
      api.logger.warn(
        `Taskman: ${owner.agentId}'s note not kept: ${String(error)}`,
      );
    }
  });

  const resolveExecutionContext = (
    toolContext?: OpenClawPluginToolContext,
  ): ToolExecutionContext => {
    const agentId = toolContext?.agentId ?? "main";
    return {
      agentId,
      store,
      clock,
      minDuration: minDuration(),
      text: (section, values) =>
        text(`kazusa-results#${section}`, values, { agentId }),
      async prepare(transition) {
        const prepared = [];
        for (const extension of extensions) {
          prepared.push(await extension.prepare(transition));
        }
        return prepared;
      },
      notes: async (taskId) => notesOf(notes, agentId, taskId),
      company: async (from, to) =>
        formatCompany((await deps.company?.(agentId, from, to)) ?? []),
      appendTaskLedgerEntry: (text, timestamp, metadata): Promise<void> =>
        appendLedgerEntry(api, {
          agentId,
          stream: "tasks",
          text,
          timestamp,
          metadata,
        }),
    };
  };

  // Their wording is the `kazusa-tools` skill's (`describeTool`).
  api.registerTool((toolContext) => ({
    ...describeTool(
      text,
      {
        name: "start_task",
        parameters: {
          type: "object",
          properties: {
            // No enum: a near miss is read as the category it means
            // (`categoryOf`), not refused.
            type: {
              type: "string",
              description: `One of: ${config.categories.join(", ")}.`,
            },
            description: { type: "string" },
            duration: { type: "number" },
            summary: { type: "string" },
            monologue: { type: "string" },
            ...parametersOf("startTaskParameters", toolContext?.agentId),
          },
          required: [
            "type",
            "description",
            "duration",
            ...requiredBy("startTaskParameters", toolContext?.agentId),
          ],
          additionalProperties: false,
        },
      },
      { minDuration: minDuration() },
      { agentId: toolContext?.agentId },
    ),
    // Every check-in uses this tool; deferring it behind Tool Search hides
    // its parameter descriptions (including extensions' `effects`).
    catalogMode: "direct-only",
    // Extensions' object parameters are required so models fill them, and
    // one left out means nothing changes: it is filled in empty rather than
    // refused. Live, 350 of 1,711 starts in a day were refused for a missing
    // `changes` alone, each a whole model call to send it again.
    prepareArguments: (args: unknown) =>
      withEmptyObjects(
        args,
        parametersOf("startTaskParameters", toolContext?.agentId),
        requiredBy("startTaskParameters", toolContext?.agentId),
      ),
    label: "Start or Transition Task",
    // What was said in the same reply is said first, where the character
    // still is: in parallel, a speak written before a trip ran after it had
    // begun, and 10.6% of those were refused as said on the way (v6 run).
    executionMode: "sequential",
    async execute(_id, params: TaskToolArguments<StartTaskParams>) {
      await clock.init();
      if (
        !toolContext?.agentId ||
        getConfig().agents?.defaults?.systemAgent?.agentId !==
          toolContext.agentId
      )
        await untilRunning(clock, shutdownSignal());
      const result = await executeStartTask(
        {
          ...params,
          type: categoryOf(params.type, config.categories) as TaskCategory,
        },
        resolveExecutionContext(toolContext),
      );
      if (result.success && result.task) {
        const agentId = toolContext?.agentId ?? "main";
        await synchronize(agentId);
        notifyTaskChange(agentId);
        deps.broadcaster?.broadcast({
          type: "journal",
          event: withJournalSeq({
            simTime: result.simTime,
            kind: "task.started",
            actors: [agentId],
            payload: result.payload,
          }),
        });
      }
      return {
        content: [
          {
            type: "text",
            text: result.message,
          },
        ],
        details: result,
      };
    },
  }));

  api.registerTool((toolContext) => ({
    ...describeTool(
      text,
      {
        name: "delay_task",
        parameters: {
          type: "object",
          properties: {
            minutesLeft: { type: "number" },
            reason: { type: "string" },
            monologue: { type: "string" },
            ...parametersOf("delayTaskParameters"),
          },
          required: ["minutesLeft", ...requiredBy("delayTaskParameters")],
          // No additionalProperties: false. Keeping on, Gemma writes a
          // start_task (summary, type, where) into delay_task; refused, it
          // rewrote it eleven times to the run's call limit (live). A delay
          // never reads them, so they are let through and left unread.
        },
      },
      {},
      { agentId: toolContext?.agentId },
    ),
    catalogMode: "direct-only",
    label: "Delay Task",
    // What was said in the same reply is said first, where the character
    // still is: in parallel, a speak written before a trip ran after it had
    // begun, and 10.6% of those were refused as said on the way (v6 run).
    executionMode: "sequential",
    async execute(_id, params: TaskToolArguments<DelayTaskParams>) {
      await clock.init();
      if (
        !toolContext?.agentId ||
        getConfig().agents?.defaults?.systemAgent?.agentId !==
          toolContext.agentId
      )
        await untilRunning(clock, shutdownSignal());
      const result = await executeDelayTask(
        params,
        resolveExecutionContext(toolContext),
      );
      if (
        result.success &&
        result.task &&
        result.payload &&
        result.simTime !== undefined
      ) {
        const agentId = toolContext?.agentId ?? "main";
        await synchronize(agentId);
        notifyTaskChange(agentId);
        deps.broadcaster?.broadcast({
          type: "journal",
          event: withJournalSeq({
            simTime: result.simTime,
            kind: "task.delayed",
            actors: [agentId],
            payload: result.payload,
          }),
        });
      }
      return {
        content: [{ type: "text", text: result.message }],
        details: result,
      };
    },
  }));

  /** One row of what a person has someone doing, logged and sent live. */
  const logPlayed = async (
    agentId: string,
    at: number,
    lines: string,
    metadata:
      | Pick<JournalEventOf<"task.started">, "kind" | "payload">
      | Pick<JournalEventOf<"task.stopped">, "kind" | "payload">,
  ): Promise<void> => {
    await appendLedgerEntry(api, {
      agentId,
      stream: "tasks",
      text: lines,
      timestamp: at,
      metadata,
    });
    deps.broadcaster?.broadcast({
      type: "journal",
      event: withJournalSeq({ simTime: at, actors: [agentId], ...metadata }),
    });
  };
  const finishPlayed: TaskmanService["finishPlayed"] = (
    agentId,
    { id, type, description },
    at,
  ) =>
    logPlayed(
      agentId,
      at,
      text("kazusa-results#ledger-finished", { type }, { agentId }),
      { kind: "task.stopped", payload: { taskId: id, type, description } },
    );

  return {
    store,
    categories: config.categories,
    finishPlayed,
    async setPlayed(agentId, activity) {
      if (!deps.stage) throw new Error("Nobody is played here.");
      if (activity && !config.categories.includes(activity.type))
        throw new Error(`This world has no activity "${activity.type}".`);
      await clock.init();
      const at = clock.time();
      const next: PlayedActivity | undefined = activity && {
        id: randomUUID(),
        type: activity.type,
        // The stage's store refuses a field that is there but undefined.
        ...(activity.description ? { description: activity.description } : {}),
        startedAt: at,
      };
      const before = (await deps.stage.setActivity(agentId, next))?.activity;
      if (!next && !before) return;
      notifyTaskChange(agentId);
      if (!next) return await finishPlayed(agentId, before!, at);
      const { id, type, description } = next;
      const say = (section: string, values: Record<string, string>) =>
        text(`kazusa-results#${section}`, values, { agentId });
      await logPlayed(
        agentId,
        at,
        [
          [
            ...(before ? [say("ledger-finished", { type: before.type })] : []),
            say("ledger-started", { type }),
          ].join(" "),
          ...(description ? [say("ledger-now", { description })] : []),
        ].join("\n"),
        {
          kind: "task.started",
          payload: {
            taskId: id,
            type,
            description,
            ...(before ? { replacedTaskId: before.id } : {}),
          },
        },
      );
    },
    onTaskChange(listener) {
      taskChangeListeners.add(listener);
      return () => {
        taskChangeListeners.delete(listener);
      };
    },
    attachSupervisor(perception: Perception): () => void {
      if (!config.supervisor.enabled) return () => {};
      const own = {};
      SUPERVISORS.offer(api, own);
      return startIdleSupervisor(api, {
        clock,
        store,
        perception,
        intervalMs: config.supervisor.intervalMs,
        maxAgentsPerTick: config.supervisor.maxAgentsPerTick,
        cell: sharedSupervisorCell(),
        isHost: () => (SUPERVISORS.current() ?? own) === own,
        ...(deps.stage ? { stage: deps.stage } : {}),
      });
    },
    async reschedule(agentId) {
      await synchronize(agentId);
    },
    async end(agentId, at) {
      const task = await store.lookup(agentId);
      if (!task || Date.parse(task.endAt) <= at) return;
      const ended: ActiveTask = {
        ...task,
        endAt: new Date(at).toISOString(),
        duration: Math.max(0, (at - Date.parse(task.startedAt)) / 60_000),
      };
      const payload = {
        taskId: task.id,
        type: task.type,
        description: task.description,
      };
      await appendLedgerEntry(api, {
        agentId,
        stream: "tasks",
        text: text(
          "kazusa-results#task-stopped",
          { type: task.type, description: task.description },
          { agentId },
        ),
        timestamp: at,
        metadata: { kind: "task.stopped", payload },
      });
      // The row first: if it can't be written, the activity stands, and the
      // next try stops it with its row.
      await store.register(agentId, ended);
      await synchronize(agentId);
      notifyTaskChange(agentId);
      deps.broadcaster?.broadcast({
        type: "journal",
        event: withJournalSeq({
          simTime: at,
          kind: "task.stopped",
          actors: [agentId],
          payload,
        }),
      });
    },
    async redescribe(agentId, description, at) {
      const task = await store.lookup(agentId);
      if (!task || Date.parse(task.endAt) <= at) return;
      if (task.description === description) return;
      // An activity is a stretch of time, not a pose: one put in new words
      // a moment ago stands (Arona's turned into "glaring at the screen" and
      // "staring at the door" a minute apart).
      if (at - Date.parse(task.describedAt ?? task.startedAt) < REDESCRIBE_GAP)
        return;
      await appendLedgerEntry(api, {
        agentId,
        stream: "tasks",
        text: text(
          "kazusa-results#task-redescribed",
          { type: task.type, description, before: task.description },
          { agentId },
        ),
        timestamp: at,
      });
      const redescribed: ActiveTask = {
        ...task,
        description,
        describedAt: new Date(at).toISOString(),
      };
      await store.register(agentId, redescribed);
      notifyTaskChange(agentId);
    },
    wakeWith(wake) {
      const handler = { wake, live: () => standing(api) };
      wakes.handlers.push(handler);
      return () => {
        const at = wakes.handlers.indexOf(handler);
        if (at >= 0) wakes.handlers.splice(at, 1);
      };
    },
  };
}
