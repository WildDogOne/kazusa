import { randomUUID } from "node:crypto";
import { formatClock } from "../context-engine/format.ts";
import type {
  ActiveTask,
  DelayTaskParams,
  DelayTaskResult,
  PreparedTaskCommit,
  StartTaskParams,
  StartTaskResult,
  TaskCommitReport,
  TaskToolArguments,
  TaskTransition,
  ToolExecutionContext,
} from "./types.ts";

interface CommittedExtensions {
  /** The lease as written. */
  readonly task: ActiveTask;
  /** Extension sentences, each prefixed with a space, or empty. */
  readonly notes: string;
  /** What extensions say with the result alone, or empty. */
  readonly aside: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/**
 * Let every extension see the lease first. One refusal leaves nothing written;
 * otherwise each extension commits against the final lease before it is
 * written.
 */
async function commitExtensions(
  ctx: ToolExecutionContext,
  transition: TaskTransition,
): Promise<{ readonly refusal: string } | CommittedExtensions> {
  let prepared: readonly PreparedTaskCommit[];
  try {
    prepared = (await ctx.prepare?.(transition)) ?? [];
  } catch (error: unknown) {
    return { refusal: error instanceof Error ? error.message : String(error) };
  }
  const { task } = transition;
  const reports: TaskCommitReport[] = [];
  for (const extension of prepared)
    reports.push((await extension.commit(task)) ?? extension);
  return {
    task,
    notes: reports
      .map(({ note }) => note?.trim())
      .filter((note): note is string => !!note)
      .map((note) => ` ${note}`)
      .join(""),
    aside: prepared
      .map(({ aside }) => aside?.trim())
      .filter((aside): aside is string => !!aside)
      .join("\n\n"),
    payload: reports.reduce<Record<string, unknown>>(
      (all, { payload }) => ({ ...all, ...payload }),
      {},
    ),
  };
}

export async function executeStartTask(
  params: TaskToolArguments<StartTaskParams>,
  ctx: ToolExecutionContext,
): Promise<StartTaskResult> {
  // A trip lasts as long as the way: it arrives when it ends, and a floor
  // of ten minutes made a two-minute walk down a hall take ten (live,
  // Kotori took a quarter of an hour to cross SCHALE).
  const floor = params.type === "traveling" ? 1 : ctx.minDuration;
  const duration = Math.max(
    floor,
    Math.round(params.duration || ctx.minDuration),
  );
  const timestamp = ctx.clock.time();
  const startedAt = new Date(timestamp).toISOString();
  const endAt = new Date(
    new Date(startedAt).getTime() + duration * 60_000,
  ).toISOString();
  const task: ActiveTask = {
    id: randomUUID(),
    type: params.type,
    description: params.description,
    startedAt,
    endAt,
    duration,
  };

  const priorTask = await ctx.store.lookup(ctx.agentId);
  // Read before the lease changes: everyone they talked with during it, this
  // turn's lines included.
  const company = priorTask
    ? await (ctx.company?.(Date.parse(priorTask.startedAt), timestamp) ?? "")
    : "";
  // Their notes go with the row of the activity they were kept in.
  const noted = priorTask ? await (ctx.notes?.(priorTask.id) ?? []) : [];
  const extensions = await commitExtensions(ctx, {
    kind: "started",
    agentId: ctx.agentId,
    at: timestamp,
    task,
    params,
  });
  if ("refusal" in extensions) {
    return {
      success: false,
      message: `Task not started: ${extensions.refusal}`,
    };
  }
  const lease = extensions.task;
  await ctx.store.register(ctx.agentId, lease);
  const priorSummary = params.summary?.trim();
  const started = `${ctx.text("task-started", {
    type: lease.type,
    description: lease.description,
    minutes: Math.round(lease.duration),
    now: formatClock(timestamp, timestamp),
  })}${extensions.notes} ${ctx.text("task-until", {
    // Say it's an end time: models read "Until about 05:09" as the current time.
    until: formatClock(Date.parse(lease.endAt), timestamp),
  })}`;
  const finished = !priorTask
    ? undefined
    : priorSummary
      ? ctx.text("task-finished-summary", {
          type: priorTask.type,
          summary: priorSummary,
        })
      : ctx.text("task-finished", { type: priorTask.type });
  const message = finished ? `${finished} ${started}` : started;
  const payload = {
    taskId: lease.id,
    type: lease.type,
    description: lease.description,
    duration: lease.duration,
    endAt: Date.parse(lease.endAt),
    summary: params.summary,
    monologue: params.monologue,
    replacedTaskId: priorTask?.id,
    ...(company ? { company } : {}),
    ...(noted.length
      ? { notes: noted.map(({ at, text }) => ({ at, text })) }
      : {}),
    ...extensions.payload,
  };
  // The log keeps what they did, not the result's travel notes, end time or
  // monologue: read back every turn, those were most of it, and characters
  // said them again.
  const entry = [
    [
      ...(priorTask
        ? [ctx.text("ledger-finished", { type: priorTask.type })]
        : []),
      ...(company ? [ctx.text("ledger-with", { people: company })] : []),
      ctx.text("ledger-started", { type: lease.type }),
    ].join(" "),
    ...(priorTask && priorSummary
      ? [ctx.text("ledger-went", { summary: priorSummary })]
      : []),
    ctx.text("ledger-now", { description: lease.description }),
  ].join("\n");
  await ctx.appendTaskLedgerEntry(entry, timestamp, {
    kind: "task.started",
    payload,
  });
  return {
    success: true,
    task: lease,
    message,
    ...(extensions.aside ? { aside: extensions.aside } : {}),
    payload,
    simTime: timestamp,
  };
}

export async function executeDelayTask(
  params: TaskToolArguments<DelayTaskParams>,
  ctx: ToolExecutionContext,
): Promise<DelayTaskResult> {
  const timestamp = ctx.clock.time();
  const current = await ctx.store.lookup(ctx.agentId);
  if (!current) {
    return { success: false, message: "No active task in progress to delay." };
  }

  if (!Number.isFinite(params.minutesLeft)) {
    return { success: false, message: ctx.text("task-no-estimate", {}) };
  }
  // From now, not from the planned end: an activity that already ran over
  // would otherwise still be over after it was extended. Never earlier than
  // planned, though: that would hurry a trip along (start_task changes plans).
  const endAt = Math.max(
    Date.parse(current.endAt),
    timestamp + Math.max(1, Math.round(params.minutesLeft)) * 60_000,
  );
  const task: ActiveTask = {
    ...current,
    id: current.id ?? randomUUID(),
    duration: (endAt - Date.parse(current.startedAt)) / 60_000,
    endAt: new Date(endAt).toISOString(),
  };
  const extensions = await commitExtensions(ctx, {
    kind: "delayed",
    agentId: ctx.agentId,
    at: timestamp,
    task,
    params,
  });
  if ("refusal" in extensions) {
    return {
      success: false,
      message: `Task not delayed: ${extensions.refusal}`,
    };
  }
  const lease = extensions.task;
  await ctx.store.register(ctx.agentId, lease);

  const reason = params.reason?.trim();
  const delayed = {
    minutes: Math.round((Date.parse(lease.endAt) - timestamp) / 60_000),
    until: formatClock(Date.parse(lease.endAt), timestamp),
    now: formatClock(timestamp, timestamp),
  };
  const message = `${
    reason
      ? ctx.text("task-delayed-reason", {
          ...delayed,
          reason: /[.!?]$/.test(reason) ? reason : `${reason}.`,
        })
      : ctx.text("task-delayed", delayed)
  }${extensions.notes}`;
  const payload = {
    taskId: lease.id,
    endAt: Date.parse(lease.endAt),
    reason: params.reason,
    monologue: params.monologue,
    ...extensions.payload,
  };
  // No text: an extension changes nothing a character needs to read again
  // (most of the log was these, and their reasons restated the activity). The
  // entry stays for the timeline, which reads its payload; every reader of
  // the text skips it.
  await ctx.appendTaskLedgerEntry("", timestamp, {
    kind: "task.delayed",
    payload,
  });
  return { success: true, task: lease, message, payload, simTime: timestamp };
}
