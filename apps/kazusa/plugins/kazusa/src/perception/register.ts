import { createConsole } from "../console.ts";
import { beginTurn } from "../turn.ts";
import { forgetRegistration, hostShare, inBackground } from "../background.ts";
import { createHash, randomUUID } from "node:crypto";
import {
  KeyedAsyncQueue,
  type OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import { parseAgentSessionKey } from "openclaw/plugin-sdk/routing";
import { z } from "zod";
import type { Clock } from "../clock/clock.ts";
import type { DecisionContextAssembler } from "../context-engine/decision-context.ts";
import { withJournalSeq, type KazusaRealtimeBroadcaster } from "../realtime.ts";
import {
  noBrainOutage,
  Perception,
  type BrainOutage,
  type PerceptionDeps,
} from "./perception.ts";
import {
  PERCEPTION_CONFIG,
  type AttentionDecision,
  type DecisionTrace,
  type PerceptionDecisionRecord,
} from "./types.ts";
import { decisionEvent } from "./decision-database.ts";
import type { ThinkingLevel } from "@kazusa/client";
import { adoptedByBrain, registerBrainChannel } from "./brain-channel.ts";
import { brainRunBegan, registerBrainRunLimits } from "./run-limits.ts";
import {
  callErrorReason,
  failureCause,
  type ErrorObservation,
  type FailureCause,
} from "./failure-reason.ts";
import {
  ensureAuthProfileStore,
  listProfilesForProvider,
} from "openclaw/plugin-sdk/provider-auth";
import { readVisibleSessionTranscriptMessageEntries } from "openclaw/plugin-sdk/session-transcript-runtime";
import { inlineKeyId, type AuthStoreView } from "../providers/pause.ts";
import { requestContinuation, takeContinuation } from "./continue.ts";
import {
  forgetClaimed,
  forgetUnsaid,
  takeClaimed,
  takeUnsaid,
} from "./unsaid.ts";
import { remindOnce, unansweredPrompt, type LeftOnRead } from "./unanswered.ts";
import {
  contextSettings,
  contextSettingsBase,
} from "../context-engine/settings.ts";
import { sharedBrainSlots } from "./brain-slots.ts";
import { sharedReplyTiming } from "./reply-timing.ts";

const LIFECYCLE = z.object({
  phase: z.enum(["start", "finishing", "end", "error"]),
  error: z.string().optional(),
  aborted: z.boolean().optional(),
  stopReason: z.string().optional(),
  /** OpenClaw's sorting of a failed model call, when one failed. */
  errorObservation: z
    .object({
      provider: z.string().optional(),
      model: z.string().optional(),
      failoverReason: z.string().optional(),
    })
    .optional(),
});

/** OpenClaw's text for a failed call it didn't sort out. */
const GENERIC_FAILURE = /couldn't finish this reply/;

/** One lock per character for the whole process, like the clock cell. */
const SHARED_PERCEPTION_QUEUE = Symbol.for("kazusa.perception.serial");

// One count of failing brain runs, whichever registration hears of them.
const OUTAGE = Symbol.for("kazusa.perception.outage");
function sharedBrainOutage(): BrainOutage {
  const scope = globalThis as { [OUTAGE]?: BrainOutage };
  return (scope[OUTAGE] ??= noBrainOutage());
}

function sharedPerceptionQueue(): KeyedAsyncQueue {
  const scope = globalThis as { [SHARED_PERCEPTION_QUEUE]?: KeyedAsyncQueue };
  return (scope[SHARED_PERCEPTION_QUEUE] ??= new KeyedAsyncQueue());
}

/** Each registration's Perception; the host's does work no call waits on. */
const HOSTS = hostShare<Perception>(Symbol.for("kazusa.perception.host"));

/** The Perception that work no call waits on goes to (`hostShare`). */
export function hostPerception(): Perception | undefined {
  return HOSTS.current();
}

/** The world's choice in Settings, before recovery asks for any slot. */
async function chooseBrainLimit(api: OpenClawPluginApi): Promise<void> {
  const base = contextSettingsBase(api.pluginConfig);
  try {
    const { overrides } = await contextSettings(api).resolve(base);
    sharedBrainSlots().choose(
      overrides.maxConcurrentBrains,
      base.maxConcurrentBrains,
    );
    sharedBrainSlots().choosePlayersFirst(overrides.answerPlayersFirst);
    sharedReplyTiming().choose(overrides);
  } catch (error) {
    api.logger.warn(
      `Perception: can't read how many may think at once; using the config's ${base.maxConcurrentBrains}: ${String(error)}`,
    );
  }
}

export function registerPerception(
  api: OpenClawPluginApi,
  deps: {
    readonly clock: Pick<Clock, "time" | "init" | "now" | "onClockChange">;
    readonly assembleDecisionContext?: DecisionContextAssembler;
    readonly broadcaster?: KazusaRealtimeBroadcaster;
    /** Confirms a foreseen stimulus when its moment comes. */
    readonly confirm?: PerceptionDeps["confirm"];
    /** Whether a character is simulated; offstage, input waits. */
    readonly onstage?: PerceptionDeps["onstage"];
    /** Whether a person plays them; their input goes to that person. */
    readonly played?: PerceptionDeps["played"];
    readonly realtime?: PerceptionDeps["realtime"];
    readonly company?: PerceptionDeps["company"];
    /** The world's Simulation settings, as they are now. */
    readonly simulation?: PerceptionDeps["simulation"];
    /** Starts a turn's memory embedding at handoff (Memory). */
    readonly warm?: PerceptionDeps["warm"];
    readonly prepare?: PerceptionDeps["prepare"];
    readonly turnOver?: PerceptionDeps["turnOver"];
    /** The reasoning level each brain turn runs at (Models). */
    readonly thinking?: (agentId: string) => Promise<ThinkingLevel | undefined>;
    /** The chat model each brain turn runs on, `provider/model` (Models). */
    readonly model?: (agentId: string) => Promise<string | undefined>;
    /** The decision model; absent: OpenClaw's (`api.runtime.decisions`). */
    readonly evaluateDecision?: PerceptionDeps["evaluateDecision"];
    /** A brain run of theirs began. */
    readonly onRunStarted?: (agentId: string) => void;
    /** A brain run of theirs is over, however it went. */
    readonly onRunEnded?: (agentId: string) => Promise<void>;
    /**
     * Direct chats among a finished turn's where a person wrote last
     * (Messaging): handed back once (`unanswered.ts`).
     */
    readonly leftOnRead?: (
      agentId: string,
      sessionKeys: readonly string[],
    ) => Promise<readonly LeftOnRead[]>;
  },
): Perception {
  const lifetime = new AbortController();
  const endBrainRun = registerBrainRunLimits(api, deps.clock);
  // Perception keeps the decisions worth showing for the timeline; this only
  // broadcasts them to live observers.
  const onDecision = (
    agentId: string,
    decision: AttentionDecision & DecisionTrace,
    record?: PerceptionDecisionRecord,
  ): void => {
    if (record)
      deps.broadcaster?.broadcast({
        type: "journal",
        event: withJournalSeq(decisionEvent(agentId, record)),
      });
  };
  const systemConsole = createConsole(api);
  const perception = new Perception({
    api,
    clock: deps.clock,
    assertCurrent: () => lifetime.signal.throwIfAborted(),
    deliver: registerBrainChannel(api, lifetime.signal, {
      ...(deps.thinking ? { thinking: deps.thinking } : {}),
      ...(deps.model ? { model: deps.model } : {}),
    }),
    adopted: adoptedByBrain(api),
    ...(deps.evaluateDecision
      ? { evaluateDecision: deps.evaluateDecision }
      : {}),
    assembleDecisionContext: deps.assembleDecisionContext,
    onDecision,
    serial: sharedPerceptionQueue(),
    slots: sharedBrainSlots(),
    ...(deps.simulation ? { simulation: deps.simulation } : {}),
    outage: sharedBrainOutage(),
    replyTiming: () => sharedReplyTiming().current(),
    ...(deps.confirm ? { confirm: deps.confirm } : {}),
    ...(deps.onstage ? { onstage: deps.onstage } : {}),
    ...(deps.played ? { played: deps.played } : {}),
    speaksAs: (agentId) => systemConsole.speaksAs(agentId),
    ...(deps.realtime ? { realtime: deps.realtime } : {}),
    ...(deps.company ? { company: deps.company } : {}),
    ...(deps.warm ? { warm: deps.warm } : {}),
    ...(deps.prepare ? { prepare: deps.prepare } : {}),
    ...(deps.turnOver ? { turnOver: deps.turnOver } : {}),
    host: () => HOSTS.current(),
    forgetHost: () => {
      forgetRegistration(api);
    },
  });
  HOSTS.offer(api, perception);
  // =========================================================================
  // 1. LIFECYCLE: onDispose (Generational Isolation & Teardown)
  // WHAT OPENCLAW DOES:
  // Fires when the plugin is unloaded, reloaded, or the Gateway daemon terminates.
  // WHAT KAZUSA DOES:
  // Aborts the lifetime AbortController and disposes Perception, canceling in-flight
  // debounce timers, serial task queues, and decision timeouts.
  // DESIGN FIT:
  // Guarantees clean generational boundaries during config updates and hot reloads,
  // preventing phantom background tasks or duplicate handoffs from stale instances.
  // =========================================================================
  api.lifecycle.onDispose?.(() => {
    lifetime.abort();
    perception.dispose();
  });

  // Nothing is handed over while the clock is paused; when it runs again,
  // whatever waited is taken up. Every registration listens, but only the host
  // resumes (all share the lock and the store): live, a later per-turn
  // registration had no decision runtime, and every resume fell back. Kept per
  // registration so the listening outlives any one of them.
  const unsubscribe = deps.clock.onClockChange((now, before) => {
    if (before.speed > 0 || now.speed <= 0) return;
    const host = HOSTS.current();
    if (host && host !== perception) return;
    // In the background: the play request that started the clock answers at
    // once instead of waiting for every inbox to be read.
    inBackground(
      api,
      () => perception.resume(),
      (error) => api.logger.warn(`Perception: resume failed: ${String(error)}`),
    );
  });
  api.lifecycle.onDispose?.(unsubscribe);

  // The system agent's long jobs: a fresh run once this one has ended.
  const limits = PERCEPTION_CONFIG.parse(api.pluginConfig?.perception ?? {});
  api.registerTool({
    contextVersion: 2,
    create: (context) => [
      {
        name: "continue_work",
        label: "Continue Work",
        description:
          "For a job too big for one run: start a fresh run as soon as this one ends. It remembers nothing of this run except your files and `note`, so save your progress first. Stops working after many runs in a row without the user speaking.",
        parameters: {
          type: "object",
          properties: {
            note: {
              type: "string",
              description: "What to do next, and which file holds the plan.",
            },
          },
          required: ["note"],
          additionalProperties: false,
        },
        async execute(_id: string, input: unknown) {
          const { note } = z.object({ note: z.string().min(1) }).parse(input);
          const accepted =
            !!context.agentId &&
            requestContinuation(
              context.agentId,
              note,
              limits.systemAgent.maxContinuations,
            );
          const text = accepted
            ? "A fresh run starts when this one ends. Finish your turn now."
            : "No more runs without the user. Tell them where things stand and that they can say continue.";
          return { content: [{ type: "text" as const, text }], details: text };
        },
      },
    ],
  });
  // =========================================================================
  // 2. INGRESS HOOK: before_dispatch (Attention Admission & Claiming)
  // WHAT OPENCLAW DOES:
  // Fires when an inbound message arrives from any channel adapter (Discord,
  // Telegram, WhatsApp, Web, etc.) before default session dispatch.
  // WHAT KAZUSA DOES:
  // Intercepts all incoming messages to character chat sessions (`agent:<id>:chat:...`),
  // stamps in-world simulation time from Clock, builds a deterministic SHA-256 deduplication ID,
  // and routes the stimulus into `perception.receive()`. Returns `{ handled: true }` to claim
  // the event and suppress OpenClaw's default unmanaged LLM auto-reply.
  // DESIGN FIT:
  // Acts as the sensory boundary of the character's mind. External chatter never
  // directly invokes inference; instead, stimuli are queued into the Attention Gate
  // for Jev to evaluate against the character's ongoing task and active thoughts.
  // =========================================================================
  api.on("before_dispatch", async (event, ctx) => {
    const sessionKey = ctx.sessionKey ?? event.sessionKey ?? "";
    const owner = parseAgentSessionKey(sessionKey);
    if (!owner?.rest.startsWith("chat:")) return;
    try {
      let sender = ctx.senderId ?? event.senderId;
      if (!sender || sender === "unknown" || sender === "user") {
        if (owner.rest.startsWith("chat:direct:")) {
          const directPeer = owner.rest.slice("chat:direct:".length);
          if (directPeer) sender = directPeer;
        } else if (api.pluginConfig && "user" in api.pluginConfig) {
          const configuredUser = api.pluginConfig.user as
            { id?: string } | undefined;
          if (configuredUser?.id) sender = configuredUser.id;
        }
      }
      sender = sender ?? "unknown";
      if (sender === owner.agentId) return { handled: true };
      const text = event.content || event.body;
      if (!text) {
        api.logger.warn(
          "Perception: empty/media-only input needs a producer text summary",
        );
        return { handled: true };
      }
      // Native hook timestamps are wall-clock, not simulation time. Future
      // send_message producers call receive() with their captured sim timestamp.
      // A native source ID is scoped to its provider/account/conversation.
      const sourceId = event.messageId ?? ctx.messageId ?? randomUUID();
      const id = createHash("sha256")
        .update(
          JSON.stringify([
            event.channel ?? ctx.channelId,
            ctx.accountId,
            sessionKey,
            sourceId,
          ]),
        )
        .digest("hex");
      await perception.receive(owner.agentId, {
        id,
        sessionKey,
        sender,
        text,
        timestamp: deps.clock.time(),
      });
    } catch (error) {
      api.logger.warn(
        `Perception ingress retained or rejected: ${String(error)}`,
      );
    }
    return { handled: true };
  });

  // =========================================================================
  // 3. SECURITY & ROUTING HOOK: before_agent_run (Single Brain Constraint)
  // WHAT OPENCLAW DOES:
  // Fires immediately before an agent turn executes on any session key.
  // WHAT KAZUSA DOES:
  // Blocks execution (`outcome: "block"`) on any session other than `agent:<id>:brain`.
  // Cron jobs are exempted so scheduled background heartbeats can reach `before_agent_reply`.
  // DESIGN FIT:
  // Enforces the core Kazusa architecture: a character possesses a single unified
  // consciousness (`agent:<id>:brain`). Direct chat ledger sessions are passive storage;
  // characters perceive incoming chat events and speak exclusively via explicit messaging tools.
  // =========================================================================
  api.on("before_agent_run", (_event, ctx) => {
    // Task cron sessions only reach the claiming hook below, never inference.
    if (ctx.trigger === "cron" || ctx.jobId) return;
    const owner = parseAgentSessionKey(ctx.sessionKey ?? "");
    if (
      owner?.rest !== "brain" ||
      (ctx.agentId && owner.agentId !== ctx.agentId)
    ) {
      return {
        outcome: "block",
        reason: "Kazusa character turns require agent:<id>:brain",
      };
    }
  });

  // =========================================================================
  // 4. REAL-TIME EVENT STREAM: agent.events (Cognitive State Tracking)
  // WHAT OPENCLAW DOES:
  // Emits real-time lifecycle event notifications (`phase: "start" | "end" | "error"`).
  // WHAT KAZUSA DOES:
  // - On "start": Transitions Perception to Busy mode, recording `state.brainRun`.
  //   Incoming stimuli will now be classified by Jev as STEER (interrupt) vs QUEUE_NEXT vs IGNORE.
  // - On "end" / "error" / "aborted": Transitions Perception back to Idle mode.
  //   Reviews queued chat coverage against the completed reply, then drains
  //   the remaining stimuli as one consolidated batch.
  // DESIGN FIT:
  // Synchronizes physical brain thinking states with attention gating without polling.
  // =========================================================================
  // What an interrupted send handed back is read once a model call starts on
  // it, and taken in once one completes; a run that ends first leaves it
  // waiting. Never block the model call on the attention lock.
  const brainOf = (sessionKey: string | undefined): string | undefined => {
    const owner = parseAgentSessionKey(sessionKey ?? "");
    return owner?.rest === "brain" ? owner.agentId : undefined;
  };
  const warnPerception = (err: unknown) =>
    api.logger.warn(`Perception: ${String(err)}`);
  api.on("model_call_started", (event, ctx) => {
    const agentId = brainOf(ctx.sessionKey ?? event.sessionKey);
    if (agentId)
      inBackground(api, () => perception.thinking(agentId), warnPerception);
  });
  api.on("model_call_ended", (event, ctx) => {
    const agentId = brainOf(ctx.sessionKey ?? event.sessionKey);
    if (agentId && event.outcome === "completed")
      inBackground(api, () => perception.thought(agentId), warnPerception);
  });

  /**
   * Why a run failed, for the player: OpenClaw's reason when it made one, else
   * read from the key's profile or the run's last call. Never throws: a failure
   * is kept with its text alone if this can't tell.
   */
  const causeOf = async (
    agentId: string,
    error: string,
    observation: ErrorObservation | undefined,
  ): Promise<FailureCause> => {
    try {
      let view: AuthStoreView | undefined;
      const store = () => (view ??= ensureAuthProfileStore() as AuthStoreView);
      const cause = failureCause(error, observation, {
        profile: (id) => store().usageStats?.[id],
        profilesOf: (provider) => {
          if (!provider) return Object.keys(store().usageStats ?? {});
          const saved = listProfilesForProvider(
            store() as Parameters<typeof listProfilesForProvider>[0],
            provider,
          );
          // A key in `openclaw.json` has stats but no saved profile.
          return saved.length ? saved : [inlineKeyId(provider)];
        },
        now: Date.now,
      });
      if (cause.reason || !GENERIC_FAILURE.test(error)) return cause;
      // A turn too long for the model is told only by the call's own error.
      const reason = callErrorReason(await lastCallError(agentId));
      return reason ? { ...cause, reason } : cause;
    } catch (err: unknown) {
      api.logger.warn(
        `Perception: no reason read for a failed run: ${String(err)}`,
      );
      return {};
    }
  };
  const lastCallError = async (
    agentId: string,
  ): Promise<string | undefined> => {
    const sessionKey = `agent:${agentId}:brain`;
    const sessionId = (
      await api.runtime.agent.session.getSessionEntryAsync({
        agentId,
        sessionKey,
      })
    )?.sessionId?.trim();
    if (!sessionId) return undefined;
    const rows = await readVisibleSessionTranscriptMessageEntries({
      agentId,
      sessionKey,
      sessionId,
    });
    const last = rows.findLast(({ message }) => message.role === "assistant");
    const text = (last?.message as { errorMessage?: unknown } | undefined)
      ?.errorMessage;
    return typeof text === "string" ? text : undefined;
  };

  // `finishing` can carry a run's error ahead of its final event.
  const runErrors = new Map<
    string,
    { error: string; observation?: ErrorObservation }
  >();
  api.agent.events.registerAgentEventSubscription({
    id: "perception",
    streams: ["lifecycle"],
    async handle(event) {
      const owner = parseAgentSessionKey(event.sessionKey ?? "");
      const data = LIFECYCLE.safeParse(event.data);
      if (!owner || !data.success || owner.rest !== "brain") return;

      if (data.data.phase === "finishing") {
        // Each of the host's retries finishes too: only the last one counts,
        // so an attempt that got through clears one that timed out before it.
        if (data.data.error)
          runErrors.set(event.runId, {
            error: data.data.error,
            observation: data.data.errorObservation,
          });
        else runErrors.delete(event.runId);
      } else if (data.data.phase === "start") {
        brainRunBegan(event.runId);
        try {
          await perception.started(owner.agentId, event.runId);
        } catch (err: unknown) {
          api.logger.warn(`Perception started error: ${String(err)}`);
        }
        try {
          deps.onRunStarted?.(owner.agentId);
        } catch (err: unknown) {
          api.logger.warn(`Perception: as the run began: ${String(err)}`);
        }
      } else {
        endBrainRun(event.runId);
        // What the turn was handed, read before `ended` forgets it.
        const turnChats = deps.leftOnRead
          ? await perception
              .runInput(owner.agentId)
              .then((input) => input.sessionKeys)
              .catch(() => [] as readonly string[])
          : [];
        try {
          await perception.ended(
            owner.agentId,
            event.runId,
            data.data.phase === "error" ||
              data.data.aborted === true ||
              data.data.stopReason === "aborted",
          );
        } catch (err: unknown) {
          api.logger.warn(`Perception ended error: ${String(err)}`);
        }
        try {
          await deps.onRunEnded?.(owner.agentId);
        } catch (err: unknown) {
          api.logger.warn(`Perception: after the run: ${String(err)}`);
        }
        // Only here is the run truly over: `agent_end` also fires for each of
        // the host's retries, and what arrives then joins the expired run.
        const note = takeContinuation(owner.agentId);
        const unsaid = takeUnsaid(owner.agentId);
        const claimed = takeClaimed(owner.agentId);
        const finishing = runErrors.get(event.runId);
        const error = data.data.error ?? finishing?.error;
        // `finishing`'s observation still explains an end with the same text,
        // not one with a different error of its own.
        const observation =
          data.data.errorObservation ??
          (!data.data.error || data.data.error === finishing?.error
            ? finishing?.observation
            : undefined);
        runErrors.delete(event.runId);
        const stoppedOnPurpose =
          data.data.aborted === true || data.data.stopReason === "aborted";
        const failed = error && !stoppedOnPurpose;
        try {
          await perception.noteRunOutcome(
            owner.agentId,
            failed
              ? {
                  error,
                  at: Date.now(),
                  runId: event.runId,
                  ...(await causeOf(owner.agentId, error, observation)),
                }
              : undefined,
            stoppedOnPurpose,
          );
        } catch (err: unknown) {
          api.logger.warn(`Perception: run outcome not kept: ${String(err)}`);
        }
        // A fresh run would most likely fail the same way, so a person decides.
        if (note && !failed) {
          try {
            await perception.receive(owner.agentId, {
              id: `continue:${owner.agentId}:${randomUUID()}`,
              sessionKey: `agent:${owner.agentId}:tasks`,
              sender: "kazusa:taskman",
              text: `Carry on with your work: ${note}`,
              idle: true,
              resume: true,
              timestamp: deps.clock.time(),
            });
          } catch (err: unknown) {
            api.logger.warn(`Perception: continue_work failed: ${String(err)}`);
          }
        }
        // A person's DM the turn saw and left without a word: once more.
        if (!failed && !stoppedOnPurpose && turnChats.length && deps.leftOnRead)
          try {
            for (const chat of await deps.leftOnRead(
              owner.agentId,
              turnChats,
            )) {
              if (!remindOnce(owner.agentId, chat)) continue;
              api.logger.info(
                `Perception ${owner.agentId}: ${chat.peer}'s direct message left unanswered, handed back`,
              );
              await perception.receive(owner.agentId, {
                id: `unanswered:${chat.sessionKey}:${chat.lastId}`,
                sessionKey: `agent:${owner.agentId}:tasks`,
                sender: "kazusa:messaging",
                text: unansweredPrompt(chat),
                idle: true,
                resume: true,
                timestamp: deps.clock.time(),
              });
            }
          } catch (err: unknown) {
            api.logger.warn(
              `Perception: unanswered message not handed back: ${String(err)}`,
            );
          }
        // They wrote out what to say and never said it: one turn to say it.
        // A run that failed or was stopped has nothing to hand back.
        if (failed || stoppedOnPurpose) forgetUnsaid(owner.agentId);
        else if (unsaid) {
          api.logger.info(
            `Perception ${owner.agentId}: handing back speech never said`,
          );
          try {
            await perception.receive(owner.agentId, {
              id: `unsaid:${owner.agentId}:${event.runId}`,
              sessionKey: `agent:${owner.agentId}:tasks`,
              sender: "kazusa:taskman",
              text: unsaidPrompt(unsaid),
              idle: true,
              // Now, not when what they are doing ends: live, one in bed
              // waited the night to say goodnight.
              resume: true,
              timestamp: deps.clock.time(),
            });
          } catch (err: unknown) {
            // Never handed back: no second chance under way to let go.
            forgetUnsaid(owner.agentId);
            api.logger.warn(
              `Perception: unsaid speech not handed back: ${String(err)}`,
            );
          }
        }
        // They said they sent word and sent nothing: one turn to send it. Not
        // with speech never said, which already asks them to act with tools.
        if (failed || stoppedOnPurpose || unsaid) forgetClaimed(owner.agentId);
        else if (claimed) {
          api.logger.info(
            `Perception ${owner.agentId}: handing back word said to be sent`,
          );
          try {
            await perception.receive(owner.agentId, {
              id: `claimed:${owner.agentId}:${event.runId}`,
              sessionKey: `agent:${owner.agentId}:tasks`,
              sender: "kazusa:taskman",
              text: claimedPrompt(claimed),
              idle: true,
              resume: true,
              timestamp: deps.clock.time(),
            });
          } catch (err: unknown) {
            forgetClaimed(owner.agentId);
            api.logger.warn(
              `Perception: claimed send not handed back: ${String(err)}`,
            );
          }
        }
      }
    },
  });

  // =========================================================================
  // 5. TURN CONTEXT & DEADLINE HOOK: before_agent_reply
  // WHAT OPENCLAW DOES:
  // Fires right before prompt compilation and generation for an admitted agent turn.
  // WHAT KAZUSA DOES:
  // - Dual purpose:
  //   1. Cron runs for a character: claimed silently. Activity ends wake from
  //      Taskman's own timer; a world's old `Wake <id>` jobs only repeat that
  //      until `cron_reconciled` removes them.
  //   2. Brain Sessions (Attended Thought Tracking): Captures `event.cleanedBody` via
  //      `perception.attending(owner.agentId, event.cleanedBody)`.
  // DESIGN FIT:
  // Gives Jev awareness of the brain's active thoughts (`brainContext`) so it can make
  // informed interrupt/defer decisions when new stimuli arrive while the brain is busy.
  // =========================================================================
  api.on("before_agent_reply", async (event, ctx) => {
    if (ctx.trigger === "cron" || ctx.jobId) return { handled: true };
    const owner = parseAgentSessionKey(ctx.sessionKey ?? "");
    if (
      owner?.rest !== "brain" ||
      (ctx.agentId && ctx.agentId !== owner.agentId)
    ) {
      return { handled: true };
    }
    beginTurn(owner.agentId);
    await perception.attending(owner.agentId, event.cleanedBody);
  });

  // =========================================================================
  // 6. STARTUP RECOVERY: gateway_start (State Reconciliation)
  // WHAT OPENCLAW DOES:
  // Fires once after all plugins and Gateway services have completed startup.
  // WHAT KAZUSA DOES:
  // Initializes Clock state and calls `perception.recover()`. Identifies unconfirmed
  // deliveries or interrupted turns from a prior crash/restart and safely resets
  // locks so characters can resume thinking without duplicate tool execution.
  // DESIGN FIT:
  // Provides crash resilience and zero state loss across Gateway restarts.
  // =========================================================================
  api.on("gateway_start", async () => {
    if (lifetime.signal.aborted) return;
    try {
      await deps.clock.init();
      if (lifetime.signal.aborted) return;
      await chooseBrainLimit(api);
      await perception.recover();
    } catch (error) {
      if (lifetime.signal.aborted) return;
      throw error;
    }
  });
  return perception;
}

/** The turn that hands back speech written out and never said. */
export function unsaidPrompt(text: string): string {
  // Most of it quoted back: enough to recognise it. Cut by code point, so
  // an emoji is never halved.
  const points = Array.from(text);
  const quoted =
    points.length > 600 ? `${points.slice(0, 599).join("").trimEnd()}…` : text;
  return [
    "Your last turn ended on this, written out but never said, so nobody heard it:",
    quoted,
    "Writing speech or actions out does nothing. If you still mean it, say it now with `speak` (or `send_message` to someone who isn't with you), and act with your tools; if it no longer fits, end with NO_REPLY.",
  ].join("\n\n");
}

/** The turn that hands back word they said they sent, and never sent. */
export function claimedPrompt(text: string): string {
  const points = Array.from(text);
  const quoted =
    points.length > 600 ? `${points.slice(0, 599).join("").trimEnd()}…` : text;
  return [
    "You said this aloud, as if you had sent someone word:",
    quoted,
    "Nothing was sent: saying or acting out a message reaches nobody. If you meant to tell someone who isn't with you, send it now with `send_message` (to them, or to a group they are in). If it was only talk, or already done another way, end with NO_REPLY.",
  ].join("\n\n");
}
