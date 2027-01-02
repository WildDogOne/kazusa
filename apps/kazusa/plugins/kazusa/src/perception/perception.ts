import type { FailureReason } from "./failure-reason.ts";
import type { SimulationSettings } from "@kazusa/client";
import { isOutsider, isUser } from "../identity.ts";
import { resetContinuations } from "./continue.ts";
import { deadlineSignal } from "../deadline.ts";
import { inBackground, runtimeGone } from "../background.ts";
import { createHash } from "node:crypto";
import {
  KeyedAsyncQueue,
  type OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import type {
  DecisionAnswer,
  DecisionBatch,
  DecisionOutcome,
  DecisionRuntimeV1,
} from "openclaw/plugin-sdk/decisions";
import type { GetReplyOptions } from "openclaw/plugin-sdk/reply-runtime";
import type { Clock } from "../clock/clock.ts";
import { NEVER } from "../clock/types.ts";
import {
  formatSessionHeader,
  formatSimTime,
} from "../context-engine/format.ts";
import {
  quietConversationOf,
  type DecisionContextAssembler,
} from "../context-engine/decision-context.ts";
import { conversationId } from "../messaging/conversations.ts";
import {
  FLOOR_CHOICES,
  type SpeechFacts,
  type SpeechJudgment,
} from "../messaging/floor.ts";
import { stimulusKey } from "../stimulus.ts";
import { calledIn } from "../names.ts";
import type { StateStore } from "../state.ts";
import type {
  DecisionStore,
  DecisionWindow,
  RecordedDecision,
} from "./decision-database.ts";
import { openPerceptionStores } from "./stores.ts";
export type { StateStore } from "../state.ts";
import type { ActiveTask, TaskStore } from "../taskman/types.ts";
import { personLabel } from "../person-label.ts";
import { z } from "zod";
import {
  PERCEPTION_CONFIG,
  STIMULUS,
  latencyMs,
  reactionMs,
  groupScale,
  fatigueScale,
  type AttentionDecision,
  type DecisionTrace,
  type PerceptionConfig,
  type PerceptionDecisionRecord,
  type SpeechSource,
  type ConversationSource,
  type Stimulus,
} from "./types.ts";
import { BrainSlots, headStartMs } from "./brain-slots.ts";
import { replyTiming, type ReplyTimingChoice } from "./reply-timing.ts";
import { slowedUntil, type Pace } from "./pace.ts";
import { patience, weighReply, type ReplyFacts } from "./reply-score.ts";
import { openTaskStore } from "../taskman/store.ts";
import {
  bundledSkillText,
  pluginSkillText,
  type SkillText,
} from "../skill-text.ts";

/**
 * `action` marks attention already approved. `QUEUE_NEXT` waits for the next
 * turn; `until` holds it back further: it is ready once `notBefore` passes or
 * its bound task is over, whichever is first. `STEER` is the steer queue: all
 * of it goes into the running turn in one steer, else into the next turn.
 */
export interface PendingItem extends Stimulus {
  action?: "QUEUE_NEXT" | "STEER";
  /** A steer that lets the line being said aloud finish first. */
  atPause?: boolean;
  /** Recheck chat coverage once the ongoing reply has finished. */
  reviewAfterRun?: boolean;
  until?: {
    taskId?: string;
    notBefore?: number;
    /** Timed as among characters only: nobody a person plays was waiting. */
    unattended?: true;
  };
  /** Keys of the later messages of a burst, whose text is in this item. */
  burstKeys?: string[];
  /** When the burst's latest message was sent. */
  burstAt?: number;
  /** Sim time it was first held for the rest of its sender's message. */
  heldAt?: number;
  /** Reaches them at once even when slowed (`pace.ts`). */
  prompt?: boolean;
  /** Waits, unjudged, for a slowed character's next turn. */
  paced?: boolean;
}

/** A sender's messages this close together in sim time are one thing to read. */
const BURST_WINDOW_MS = 60_000;
/** Sim time a held text waits for a bubble just sent to join it. */
const HOLD_SETTLE_MS = 5_000;
/**
 * Phone reading windows when someone texts into the chat currently open in
 * `send_message`: brief enough to stay responsive, long enough to bundle
 * multi-bubble bursts (especially while the peer is still typing).
 */
const ON_SCREEN_COALESCE_MS = 2_500;
const ON_SCREEN_TYPING_COALESCE_MS = 5_000;

const keysOf = (item: PendingItem): string[] => [
  stimulusKey(item),
  ...(item.burstKeys ?? []),
];

/** Judged like anything else again. */
const unpace = (item: PendingItem): void => {
  if (!item.paced) return;
  delete item.paced;
  delete item.action;
  delete item.until;
};

const LATENCY_ANCHORS = z.array(z.looseObject({ minutes: z.number().min(0) }));

/** One live conversation in person, as opposed to a chat on the phone. */
const isHuddle = (item: Stimulus): boolean =>
  item.sessionKey.includes(":chat:huddle:");

/** Whether a line names this character (`calledIn`). */
const namedIn = calledIn;

/** Someone's line in a chat, as opposed to a sighting or a check-in. */
const isChatLine = (item: Stimulus): boolean =>
  !item.deadline &&
  !item.idle &&
  !item.silence &&
  item.sessionKey.includes(":chat:");

/** Something in a private chat on the phone: a text, or their own unanswered. */
const isPrivate = (item: Stimulus): boolean =>
  !item.deadline && !item.idle && item.sessionKey.includes(":chat:direct:");

/** A text, private or in a group, is scored (`reply-score.ts`). */
const isScored = (item: Stimulus): boolean =>
  isPrivate(item) ||
  (isChatLine(item) && item.sessionKey.includes(":chat:group:"));

/** Sim time after their own text before anything is asked about its silence. */
const FIRST_SILENCE_MS = 3 * 60_000;

/**
 * Called by name, they at least look up: a line from someone else that names
 * them is never let pass in silence, nor the conversation left over it. The
 * model's IGNORE becomes a reaction (idle) or an answer after the turn (busy);
 * everything else stays its call. Live: Gemma 4 let Plana drift out of a long
 * talk while Arona and Sensei called her by name three times (2026-12-24).
 */
export function answerName(
  agentId: string,
  items: readonly PendingItem[],
  busy: boolean,
  decision: AttentionDecision & DecisionTrace,
): AttentionDecision & DecisionTrace {
  if (
    decision.source !== "model" ||
    decision.talkedOut ||
    decision.waitingForPerson
  )
    return decision;
  const named = namedIn(agentId);
  if (
    !items.some(
      (item) =>
        isChatLine(item) && item.sender !== agentId && named.test(item.text),
    )
  )
    return decision;
  const { tunedOut: _left, ...kept } = decision;
  if (decision.action !== "IGNORE") return kept;
  // Not let pass, so not let go of either (`closes`).
  const { closes: _closes, ...answered } = kept;
  return {
    ...answered,
    action: busy ? "QUEUE_NEXT" : "STEER",
    note: "called by name, not let pass",
  };
}

/**
 * A line whose fate the player would want to know: a text, or what the player
 * said in person. Others' talk in person is mostly overheard, and not caught.
 */
const worthShowing = (item: Stimulus): boolean =>
  isChatLine(item) && (!isHuddle(item) || item.byPlayer === true);

/** How much of a line the timeline shows. */
const EXCERPT_CHARS = 100;

/** In characters, not UTF-16 units, so an emoji is never cut in half. */
const excerptOf = (text: string): string => {
  const characters = Array.from(text.replace(/\s+/g, " ").trim());
  return characters.length <= EXCERPT_CHARS
    ? characters.join("")
    : `${characters
        .slice(0, EXCERPT_CHARS - 1)
        .join("")
        .trimEnd()}…`;
};

/**
 * The record of a decision the player would want to see, or nothing: lines of
 * `heard` left unread or set aside, or a conversation stopped following.
 */
function worthKeeping(
  agentId: string,
  decision: AttentionDecision & DecisionTrace,
  heard: readonly PendingItem[],
  task: ActiveTask | undefined,
  simTime: number,
): PerceptionDecisionRecord | undefined {
  // Deferred with nothing going on, the lines are taken in at the next turn.
  const outcome =
    decision.action === "IGNORE"
      ? "ignored"
      : decision.action === "DEFER" && task
        ? "deferred"
        : undefined;
  const lines = outcome
    ? heard.filter(worthShowing).map((item) => ({
        messageId: item.id,
        chatId: conversationId(agentId, item.sessionKey),
        sender: item.sender,
        excerpt: excerptOf(item.text),
        ...(item.burstKeys?.length ? { count: 1 + item.burstKeys.length } : {}),
      }))
    : [];
  if (!lines.length && !decision.tunedOut) return undefined;
  const endAt = task ? Date.parse(task.endAt) : Number.NaN;
  return {
    simTime,
    wallTime: Date.now(),
    ...(lines.length ? { outcome } : {}),
    lines,
    ...(decision.tunedOut
      ? {
          tunedOut: conversationId(
            agentId,
            `agent:${agentId}:${decision.tunedOut}`,
          ),
        }
      : {}),
    ...(task && endAt > simTime
      ? {
          activity: {
            type: task.type,
            description: task.description,
            endAt,
          },
        }
      : {}),
  };
}

/** `shared/skills/perception/SKILL.md` `metadata.rubricVersion`. */
const RUBRIC_VERSION = "22";

/*
 * A way to take back each steer in custody, by delivery id. A run's end may
 * reach a different registration from the one that sent the steer, so the whole
 * process shares them.
 */
const CUSTODY = Symbol.for("kazusa.perception.steer-custody");
function steerCustody(): Map<string, AbortController> {
  const scope = globalThis as { [CUSTODY]?: Map<string, AbortController> };
  return (scope[CUSTODY] ??= new Map<string, AbortController>());
}

/**
 * Brain runs that failed one after another, whoever they were; a run that gets
 * through clears it. Once `OUTAGE_AFTER` have, the cause is most likely the
 * provider or the network, and one more character waking is one more run
 * failing, which OpenClaw retries for about 100 s. Live, an outage of 3 h
 * failed 436 runs for 33 characters. So idle check-ins wait, and one character
 * at a time is checked in on, less and less often. Deadlines and messages are
 * still handed over, so each character can fail once more.
 */
export interface BrainOutage {
  /** Failed runs in a row. */
  failures: number;
  /** The last failed run, which every registration may report. */
  runId?: string;
  /** Real time before which nobody is checked in on. */
  nextProbeAt: number;
  /** The wait before the try after next; it doubles up to a limit. */
  waitMs: number;
}

export function noBrainOutage(): BrainOutage {
  return { failures: 0, nextProbeAt: 0, waitMs: 0 };
}

const OUTAGE_AFTER = 3;
const OUTAGE_FIRST_WAIT_MS = 60_000;
const OUTAGE_MAX_WAIT_MS = 15 * 60_000;

/** At is real time: this reports on the host, not the world. */
export interface BrainFailure {
  readonly error: string;
  readonly at: number;
  readonly runId: string;
  /** Why, as OpenClaw sorted it (`failure-reason.ts`), when it's known. */
  readonly reason?: FailureReason;
  /** The provider of the model that failed. */
  readonly provider?: string;
}

export interface PerceptionState extends Pace {
  pending: PendingItem[];
  brainRun?: string;
  /** Why the latest run failed, until a run gets through. */
  failure?: BrainFailure;
  brainContext?: string;
  /** Guidance skills the running turn has been given (`guidanceFor`). */
  guidance?: string[];
  /** Stimulus keys and chats the running turn has taken in. */
  brainKeys?: string[];
  brainChats?: string[];
  /** The turn under way was woken by nudges alone, and nothing came since. */
  brainNudge?: boolean;
  /**
   * Retained until host adoption; an interrupted handoff must not be blindly
   * replayed.
   */
  deliveries?: PerceptionDelivery[];
  /**
   * Handed back with an interrupted send's result, but taken in only once a
   * model call reading it completes. Live, runs hit their limit with the result
   * unread; its lines go back to waiting if the run ends first.
   */
  carried?: CarriedDelivery[];
  stopped?: boolean;
  /**
   * The last task check-in taken in (its stimulus key). A later wake for a task
   * that has already ended builds the same check-in again (start-up and stage
   * changes set every lease's wake again), and it is not delivered twice.
   */
  checkedIn?: string;
  /**
   * Conversations in person they stopped following, and when (sim time):
   * whatever was said there until then goes unheard, even arriving later.
   */
  tunedOut?: { conversation: string; at: number }[];
  /**
   * Talked out of a conversation among characters: who was talking there, and
   * when (sim time). Leaving alone wasn't enough: the next line naming them
   * drew them straight back in as a newcomer, its half hour begun again, and
   * the Game Development club went on for two hours with Midori talked out five
   * times (2026-12-25).
   */
  talkedOut?: { with: string[]; at: number }[];
  /** Chats they let go, by address. */
  letGo?: Record<string, LetGo>;
  /** When a person, or anyone with a real need, last wrote in a chat. */
  owed?: Record<string, number>;
}

/** Said where they had already stopped listening. */
/** The check-in at the end of `task`, as `deadline` builds it. */
function checkIn(
  agentId: string,
  task: { readonly id: string; readonly endAt: string },
): Pick<Stimulus, "id" | "sessionKey"> {
  return {
    id: `task-deadline:${task.id}:${task.endAt}`,
    sessionKey: `agent:${agentId}:tasks`,
  };
}

/**
 * Said in person by someone they were talked out of a conversation with, while
 * they rest from it: not heard. A person's line is always heard.
 */
function resting(
  state: PerceptionState,
  item: Pick<Stimulus, "sender" | "sessionKey" | "timestamp">,
  restMs: number,
): boolean {
  if (!restMs) return false;
  if (!item.sessionKey.includes(":chat:huddle:")) return false;
  return (state.talkedOut ?? []).some(
    (entry) =>
      entry.with.includes(item.sender) &&
      item.timestamp >= entry.at &&
      item.timestamp - entry.at < restMs,
  );
}

function unheard(
  state: PerceptionState,
  item: { readonly sessionKey: string; readonly timestamp: number },
): boolean {
  const conversation = formatSessionHeader(item.sessionKey);
  return (state.tunedOut ?? []).some(
    (entry) =>
      entry.conversation === conversation && item.timestamp <= entry.at,
  );
}

export interface PerceptionDelivery {
  id: string;
  agentId: string;
  mode: "steer" | "followup";
  message: string;
  ids: string[];
  keys: string[];
  sessionKeys?: string[];
  /** Every item in it is a nudge of the clock (`Stimulus.nudge`). */
  nudge?: boolean;
  /** The guidance skills its message carries. */
  guidance?: string[];
}

/** A chat they let go: when, until when it counts, and the sends still held. */
interface LetGo {
  readonly at: number;
  readonly until: number;
  holds: number;
}

/** Whose lines were read, and which. */
type ReadLines = Pick<PerceptionDelivery, "agentId" | "keys" | "sessionKeys">;

/** The guidance skills, by what they are for. */
const GUIDANCE = {
  lifecycle: "task-lifecycle",
} as const;

/** Guidance skills for a delivery, by name, and their bodies as it says them. */
interface Guidance {
  readonly names: readonly string[];
  readonly text: string;
}

export interface CarriedDelivery extends PerceptionDelivery {
  /** A model call has begun reading it: the sender sees it read. */
  shown?: boolean;
}

/** Keys handed to the brain and not yet settled: never judged or sent again. */
function inCustody(state: PerceptionState): Set<string> {
  return new Set(
    [...(state.deliveries ?? []), ...(state.carried ?? [])].flatMap(
      (delivery) => delivery.keys,
    ),
  );
}

/** Who is in a conversation, as the reaction delay sees it. */
export interface Company {
  /** Members no person plays. */
  readonly characters: number;
  /** A person plays one of the members. */
  readonly attended: boolean;
  /**
   * Turns characters took there since a person there last spoke (runs of lines
   * from one sender), while one is listening.
   */
  readonly turnsSincePerson?: number;
  /**
   * Sim time from which it has been talk among characters only for `agentId`:
   * the latest of their own joining, a person's last line there (or joining),
   * and the earliest joining of the other characters there now. Undefined when
   * not known.
   */
  readonly charactersOnlySince?: number;
}

export interface PerceptionDeps {
  readonly clock: Pick<Clock, "time" | "now">;
  /**
   * The world's reply-timing choice in Settings, read at each reaction; absent,
   * the config's timing alone.
   */
  readonly replyTiming?: () => ReplyTimingChoice;
  readonly api?: OpenClawPluginApi;
  readonly config?: Partial<PerceptionConfig>;
  readonly assertCurrent?: () => void;
  /** One inbox record per character, keyed by agent id ("inbox"). */
  readonly stateStore?: StateStore<PerceptionState>;
  /** Attention decisions, for the timeline (`decisions.sqlite`). */
  readonly decisionStore?: DecisionStore;
  readonly tasks?: Pick<TaskStore, "lookup">;
  readonly deliver?: (
    delivery: PerceptionDelivery,
    lifecycle: NonNullable<GetReplyOptions["turnAdoptionLifecycle"]>,
  ) => Promise<void>;
  /** The world's Simulation settings now; absent: nobody slows down. */
  readonly simulation?: () => SimulationSettings;
  /** Shared by every registration in the process; absent: this one's own. */
  readonly slots?: BrainSlots;
  /** Shared by every registration in the process; absent: this one's own. */
  readonly outage?: BrainOutage;
  readonly evaluateDecision?: DecisionRuntimeV1["evaluate"];
  readonly assembleDecisionContext?: DecisionContextAssembler;
  /**
   * Observes each decision, with the record kept for the timeline when it is
   * one worth showing; must not throw or block routing.
   */
  readonly onDecision?: (
    agentId: string,
    decision: AttentionDecision & DecisionTrace,
    record?: PerceptionDecisionRecord,
  ) => void;
  /**
   * When a foreseen stimulus's moment comes: what actually happens? Its
   * producer re-checks the world (and may judge it) and returns the stimulus as
   * it happens, or `undefined` to drop it unseen.
   */
  /**
   * The per-character lock, shared by every instance in the process: two
   * instances draining one character decided and delivered the same stimuli
   * twice. Each test gets its own.
   */
  readonly serial?: KeyedAsyncQueue;
  /**
   * Whether a handoff left over from before a restart, or one that failed
   * without an answer, reached the brain. Absent: it stays quarantined.
   */
  readonly adopted?: (delivery: PerceptionDelivery) => Promise<boolean>;
  /**
   * The instance that does work no call is waiting on (timers, hand-offs): the
   * Gateway's own registration's (`hostShare`). Absent: this one.
   */
  readonly host?: () => Perception | undefined;
  /** This registration's runtime is gone: let the next one be host. */
  readonly forgetHost?: () => void;
  /** Whether models can be called yet (`models/ready.ts`). Absent: they can. */
  readonly modelsReady?: () => boolean;
  /** Whether the character is simulated. Absent: everyone is. */
  readonly onstage?: (agentId: string) => Promise<boolean>;
  /**
   * Whether a person plays them. Then what reaches them goes to that person,
   * who sees it in their client; their model is handed nothing.
   */
  readonly played?: (agentId: string) => Promise<boolean>;
  /**
   * Whose ledgers a brain hears from: the console's are who it wears
   * (`console.ts`). Absent: their own.
   */
  readonly speaksAs?: (agentId: string) => string;
  /** Live in-person conversation, validated against current membership. */
  readonly realtime?: (agentId: string, item: Stimulus) => Promise<boolean>;
  /**
   * Who is in that conversation: how many members, and whether a person plays
   * one of them. Absent or undefined: two, with a person, so the reaction keeps
   * a person's pace and is not scaled.
   */
  readonly company?: (
    agentId: string,
    item: Stimulus,
  ) => Promise<Company | undefined>;
  /**
   * A brain is about to be handed this message to start a turn on: begin what
   * its first build will wait for (the memory embedding). Must not block.
   */
  readonly warm?: (agentId: string, message: string) => void;
  /**
   * What a new turn needs settled before it starts, such as the voice message
   * it is offered: started at its reservation, awaited before its dispatch.
   * Never rejects.
   */
  readonly prepare?: (
    delivery: PerceptionDelivery,
    stop: AbortSignal,
  ) => Promise<void>;
  /** Their turn ended, or never started: what `prepare` settled is past. */
  readonly turnOver?: (agentId: string) => void;
  readonly confirm?: (
    agentId: string,
    item: Stimulus,
  ) => Promise<Stimulus | undefined>;
  /** Where its wording comes from. Absent: the Gateway's skills, else Kazusa's. */
  readonly text?: SkillText;
}

/**
 * What a delivery says, with no words of its own: chat lines carry their
 * `chat:` address, things seen have none, check-ins are their own skill text,
 * then the guidance skills for the moment (`guidanceFor`). No closing reminder:
 * all it said, the system prompt, the tools and the voice anchor say.
 */
function formatDeliveryMessage(
  bundle: PendingItem[],
  simTime: number,
  guidance?: string,
): string {
  const chatItems = bundle.filter(isChatLine);
  const silences = bundle.filter((item) => item.silence);
  // Things seen around them, recorded in their own `:tasks` ledger.
  const sightings = bundle.filter(
    (item) =>
      !item.deadline && !item.idle && !item.sessionKey.includes(":chat:"),
  );
  const deadlineItems = bundle.filter((item) => Boolean(item.deadline));
  const idleItems = bundle.filter((item) => Boolean(item.idle));

  const parts: string[] = [];
  if (chatItems.length)
    parts.push(
      chatItems
        .map(
          (item) =>
            `- [${personLabel(item.senderName, item.sender)} ${formatSimTime(item.timestamp)}] (${formatSessionHeader(item.sessionKey)}): ${item.text}`,
        )
        .join("\n"),
    );
  if (silences.length)
    parts.push(
      silences
        .map(
          (item) => `- (${formatSessionHeader(item.sessionKey)}): ${item.text}`,
        )
        .join("\n"),
    );
  if (sightings.length)
    parts.push(
      sightings
        .map((item) => `- [${formatSimTime(item.timestamp)}] ${item.text}`)
        .join("\n"),
    );

  // Check-ins need no stamp of their own: the delivery stamp is the time they
  // reach the character, and a deadline's text names the planned time.
  for (const item of [...deadlineItems, ...idleItems]) parts.push(item.text);

  // What to do about it, after what happened.
  if (guidance) parts.push(guidance);

  // OpenClaw stamps each user turn at the LLM boundary with its wall-clock
  // write time in the host timezone, unless the text already opens with a
  // `[... YYYY-MM-DD HH:mm` envelope. Lead with simulation time so the character
  // never sees the operator's clock.
  return `[${formatSimTime(simTime)}]\n${parts.join("\n\n")}`;
}

/**
 * Universal Perception Attention Gate. Evaluates incoming stimuli through
 * TypeSafe AI's Jev Decision Model against the agent's current activity for
 * both idle and busy states.
 */
/** Times someone waiting for the floor recomposes per brain run (`reconsiders`). */
const MAX_RECONSIDERATIONS = 2;

/** Longest an answer someone decided on counts as "about to reply" (wall). */
const REPLYING_TTL_MS = 180_000;

/** A huddle's or group chat's address shared by everyone in it, else undefined. */
const groupConversation = (sessionKey: string): string | undefined =>
  /:chat:(huddle|group):/.test(sessionKey)
    ? formatSessionHeader(sessionKey)
    : undefined;

export class Perception {
  private readonly serial: KeyedAsyncQueue;
  private readonly slots: BrainSlots;
  private readonly outage: BrainOutage;
  private readonly api?: OpenClawPluginApi;
  private readonly deps: PerceptionDeps;
  private readonly config: PerceptionConfig;
  private readonly text: SkillText;
  private readonly store: StateStore<PerceptionState>;
  private readonly decisionStore: DecisionStore;
  private readonly taskStore: Pick<TaskStore, "lookup">;
  private readonly lifetime = new AbortController();
  private readonly debounceTimers = new Map<string, () => void>();
  /**
   * Group conversations (`chat:huddle:…`) to the people who decided to answer
   * there and have not finished, each with when that stops counting (wall
   * time), for `othersReplying`.
   */
  private readonly replying = new Map<string, Map<string, number>>();
  /**
   * Group conversations to who reacted there and when (sim time), for
   * conversationFatigue and `youReplied`.
   */
  private readonly replied = new Map<string, Map<string, number[]>>();
  /** Reconsiderations before speaking, per brain run (`reconsiders`). */
  private readonly reconsidered = new Map<
    string,
    { readonly run: string; count: number }
  >();
  private readonly debounceReadyAt = new Map<string, number>();
  private readonly readinessTimers = new Map<string, NodeJS.Timeout>();
  private speech?: SpeechSource;
  private conversations?: ConversationSource;
  private readonly readListeners = new Set<
    (delivery: ReadLines) => void | Promise<void>
  >();
  private readonly brainStateListeners = new Set<
    (agentId: string, brain: "idle" | "thinking", queued: number) => void
  >();

  constructor(deps: PerceptionDeps) {
    this.deps = deps;
    this.api = deps.api;
    this.serial = deps.serial ?? new KeyedAsyncQueue();
    this.slots = deps.slots ?? new BrainSlots();
    this.outage = deps.outage ?? noBrainOutage();
    this.text =
      deps.text ?? (this.api ? pluginSkillText(this.api) : bundledSkillText());

    this.config = PERCEPTION_CONFIG.parse(
      this.deps.config ?? this.api?.pluginConfig?.perception ?? {},
    );

    if (this.deps.stateStore && this.deps.decisionStore) {
      this.store = this.deps.stateStore;
      this.decisionStore = this.deps.decisionStore;
    } else if (this.api) {
      const stores = openPerceptionStores(this.api);
      this.store = stores.inbox;
      this.decisionStore = stores.decisions;
    } else {
      throw new Error(
        "Perception requires an api or stateStore and decisionStore dependencies.",
      );
    }

    if (this.deps.tasks) {
      this.taskStore = this.deps.tasks;
    } else if (this.api) {
      this.taskStore = openTaskStore(this.api);
    } else {
      throw new Error("Perception requires an api or a tasks dependency.");
    }
  }

  private assertCurrent(): void {
    this.lifetime.signal.throwIfAborted();
    this.deps.assertCurrent?.();
  }

  /**
   * Who drains and hands over once no call is waiting: the host registration's
   * instance. A later registration's runtime can go while the plugin runs on,
   * and work it started from a timer would then fail.
   */
  private host(): Perception {
    return this.deps.host?.() ?? this;
  }

  /** Drains them on the host, outside any caller. */
  private drainLater(agentId: string): void {
    const host = this.host();
    inBackground(
      host.deps.api,
      () => host.drain(agentId),
      (error) => {
        host.warn(error);
      },
    );
  }

  async receive(agentId: string, input: Stimulus): Promise<void> {
    const stimulus = STIMULUS.parse(input);
    if (isUser(stimulus.sender)) resetContinuations(agentId);
    const self = this.deps.speaksAs?.(agentId) ?? agentId;
    if (
      !stimulus.sessionKey.startsWith(`agent:${self}:chat:`) &&
      stimulus.sessionKey !== `agent:${agentId}:tasks`
    ) {
      throw new Error(
        "Perception input must belong to the recipient's chat or task ledger.",
      );
    }
    // Offstage, nobody is there to see it happen (`forgetForeseen`).
    if (
      stimulus.foreseen &&
      this.deps.onstage &&
      !(await this.deps.onstage(agentId))
    )
      return;
    const fromPlayer =
      isChatLine(stimulus) &&
      (stimulus.byPlayer === true || isOutsider(stimulus.sender));
    const prompt =
      fromPlayer ||
      stimulus.opening === true ||
      stimulus.resume === true ||
      (isChatLine(stimulus) &&
        (await this.slowed(stimulus.sender)) === undefined);
    let pendingCount = 0;
    let shouldDrain = false;
    // A person's line in person: always heard, and it ends any rest from
    // talk among characters (`talkedOut`).
    const personInPerson =
      stimulus.sessionKey.includes(":chat:huddle:") &&
      (isUser(stimulus.sender) || (await this.played(stimulus.sender)));
    await this.change(
      agentId,
      (state) => {
        if (unheard(state, stimulus)) return;
        if (personInPerson) delete state.talkedOut;
        else if (
          resting(state, stimulus, this.config.talkedOutRestMinutes * 60_000)
        )
          return;

        const alreadyPending = state.pending.some((item) =>
          keysOf(item).includes(stimulusKey(stimulus)),
        );
        if (alreadyPending) {
          // If the stimulus is already pending and the handoff was explicitly stopped
          // (proven rejected/abandoned) without an in-flight delivery, retry resumes the handoff.
          if (state.stopped && !state.deliveries?.length) {
            state.stopped = false;
            shouldDrain = true;
            pendingCount = state.pending.filter(
              (item) =>
                !item.action && !inCustody(state).has(stimulusKey(item)),
            ).length;
          }
          return;
        }
        // The check-in for this ended task came already and was taken in.
        if (stimulus.deadline) {
          if (state.checkedIn === stimulusKey(stimulus)) return;
          state.checkedIn = stimulusKey(stimulus);
        }

        // Only their latest text there can be waiting for an answer.
        if (stimulus.silence) {
          const handedOver = inCustody(state);
          const { since } = stimulus.silence;
          if (
            state.pending.some(
              (item) =>
                item.silence &&
                item.sessionKey === stimulus.sessionKey &&
                item.silence.since > since,
            )
          )
            return;
          state.pending = state.pending.filter(
            (item) =>
              !item.silence ||
              item.sessionKey !== stimulus.sessionKey ||
              handedOver.has(stimulusKey(item)),
          );
        }
        if (!state.deliveries?.length) state.stopped = false;
        if (fromPlayer) state.playerAt = stimulus.timestamp;
        // Something new there opens a chat they had let go.
        if (!stimulus.silence)
          delete state.letGo?.[formatSessionHeader(stimulus.sessionKey)];
        const burst = this.burstFor(state, stimulus);
        if (burst) {
          burst.text = `${burst.text}\n${stimulus.text}`;
          burst.burstKeys = [...(burst.burstKeys ?? []), stimulusKey(stimulus)];
          burst.burstAt = stimulus.timestamp;
          // A player can take the sender over mid-burst.
          if (stimulus.byPlayer) {
            burst.byPlayer = true;
            burst.oneToOne = stimulus.oneToOne === true;
          }
          if (prompt) {
            burst.prompt = true;
            unpace(burst);
          }
        } else state.pending.push(prompt ? { ...stimulus, prompt } : stimulus);
        pendingCount = state.pending.filter(
          (item) => !item.action && !inCustody(state).has(stimulusKey(item)),
        ).length;
        shouldDrain = !state.stopped;
      },
      false,
    );

    if (!shouldDrain) return;

    // If batch size threshold reached, flush immediately without debouncing
    if (pendingCount >= this.config.maxBatchSize) {
      const existing = this.debounceTimers.get(agentId);
      if (existing) {
        existing();
        this.debounceTimers.delete(agentId);
      }
      await this.drain(agentId);
      return;
    }

    // In-person exchanges keep only a short burst window. A text in the chat
    // they are typing into waits a couple seconds (longer while the peer is
    // still typing) so multi-bubble bursts are judged together rather than
    // steering on the first line.
    const onScreen = this.onScreen(agentId, [stimulus]).length > 0;
    // The console answers its operator like someone in the room: a player
    // asking for help shouldn't wait out the world's batching window.
    const isConsole =
      this.deps.api?.runtime.config.current().agents?.defaults?.systemAgent
        ?.agentId === agentId;
    const inPerson =
      isConsole ||
      (!onScreen && Boolean(await this.deps.realtime?.(agentId, stimulus)));
    const windowMs = inPerson
      ? Math.min(this.config.coalesceWindowMs, 250)
      : onScreen
        ? Math.min(
            this.config.coalesceWindowMs,
            this.speech?.peerTyping?.(agentId, stimulus.sessionKey)
              ? ON_SCREEN_TYPING_COALESCE_MS
              : ON_SCREEN_COALESCE_MS,
          )
        : this.config.coalesceWindowMs;
    if (windowMs > 0) {
      const existing = this.debounceTimers.get(agentId);
      const readyAt = Date.now() + windowMs;
      if (existing && readyAt >= (this.debounceReadyAt.get(agentId) ?? 0))
        return;
      existing?.();
      // Reserve while ingress still owns admission, including the time spent
      // waiting. A bare timer would inherit a request/tool scope that can close.
      // Keep the fixed first-arrival window: a quiet-period debouncer would
      // change attention timing under continuous traffic.
      const ready = new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          this.debounceTimers.delete(agentId);
          this.debounceReadyAt.delete(agentId);
          resolve(true);
        }, windowMs);
        this.debounceTimers.set(agentId, () => {
          clearTimeout(timer);
          this.debounceReadyAt.delete(agentId);
          resolve(false);
        });
        this.debounceReadyAt.set(agentId, readyAt);
      });
      // The host is chosen again after the wait: the one seen now can be
      // disposed by then.
      inBackground(
        this.host().deps.api,
        async () => {
          if (await ready) await this.host().drain(agentId);
        },
        (error) => {
          this.host().warn(error);
        },
      );
    } else {
      await this.drain(agentId);
    }
  }

  /**
   * `note` is what the lease's end means elsewhere, such as an arrival: said
   * instead of the check-in, as nothing was meant to be wrapped up.
   */
  async deadline(agentId: string, note?: string): Promise<void> {
    const task = await this.taskStore.lookup(agentId);
    if (!task?.id) return;
    const simNow = this.deps.clock.time();
    if (
      !Number.isFinite(Date.parse(task.endAt)) ||
      Date.parse(task.endAt) > simNow
    )
      return;
    const stimulus: Stimulus = {
      ...checkIn(agentId, task),
      sender: "kazusa:clock",
      // A world's own wording may still name the activity and its time.
      text:
        note ??
        this.text(
          "kazusa-deliveries#check-in",
          {
            type: task.type,
            time: formatSimTime(Date.parse(task.endAt)),
            note: "",
          },
          { agentId },
        ),
      deadline: { taskId: task.id, endAt: task.endAt },
      // An arrival is news: only the plain reminder is a nudge.
      ...(note === undefined ? { nudge: true } : {}),
      timestamp: Date.parse(task.endAt),
    };
    await this.receive(agentId, stimulus);
  }

  async idleWake(agentId: string): Promise<void> {
    const outage = this.outage;
    if (outage.failures >= OUTAGE_AFTER) {
      // Runs keep failing: only one character at a time is woken into that,
      // whoever is next due, so one broken character can't hold the others.
      const now = Date.now();
      if (now < outage.nextProbeAt) return;
      if (!(await this.checkIn(agentId))) return;
      outage.nextProbeAt = now + outage.waitMs;
      outage.waitMs = Math.min(outage.waitMs * 2, OUTAGE_MAX_WAIT_MS);
      return;
    }
    await this.checkIn(agentId);
  }

  /** An idle check-in, unless the activity is still running: whether sent. */
  private async checkIn(agentId: string): Promise<boolean> {
    const task = await this.taskStore.lookup(agentId);
    const simNow = this.deps.clock.time();
    if (
      task &&
      Number.isFinite(Date.parse(task.endAt)) &&
      Date.parse(task.endAt) > simNow
    ) {
      return false;
    }
    // One check-in waits at a time: asking again only retries the one there,
    // which picks the queue back up after a failed run.
    const waiting = (await this.store.lookup(agentId))?.pending.find(
      (item) => item.idle && !item.resume,
    );
    const stimulus: Stimulus = {
      id: waiting?.id ?? `task-idle:${agentId}:${simNow}`,
      sessionKey: `agent:${agentId}:tasks`,
      sender: "kazusa:taskman",
      text:
        waiting?.text ??
        this.text("kazusa-deliveries#idle-check-in", {}, { agentId }),
      idle: true,
      nudge: true,
      timestamp: waiting?.timestamp ?? simNow,
    };
    await this.receive(agentId, stimulus);
    // The one there is already pending, so receiving it again changes
    // nothing: drain, so a queue that lost its place in the slot line asks
    // again. Live, a slot granted under a plugin runtime OpenClaw had retired
    // threw, was given back, and left its character's queue waiting with
    // nobody in line for it (v6 run, 2026-12-05).
    if (waiting) await this.drain(agentId);
    return true;
  }

  /**
   * Captures the prompt body currently being processed by the character's
   * brain.
   *
   * When new sensory stimuli arrive while the brain is busy, Jev compares the
   * incoming stimulus against this active thought context to determine whether
   * the stimulus warrants an immediate interruption (STEER) or can wait
   * (QUEUE_NEXT).
   */
  async attending(agentId: string, text: string): Promise<void> {
    await this.change(
      agentId,
      (state) => {
        state.brainContext = text.slice(-this.config.maxBatchChars);
      },
      false,
    );
  }

  private notifyBrainState(
    agentId: string,
    brain: "idle" | "thinking",
    queued: number,
  ): void {
    for (const listener of this.brainStateListeners) {
      try {
        listener(agentId, brain, queued);
      } catch (err: unknown) {
        this.warn(err);
      }
    }
  }

  onBrainStateChange(
    listener: (
      agentId: string,
      brain: "idle" | "thinking",
      queued: number,
    ) => void,
  ): () => void {
    this.brainStateListeners.add(listener);
    return () => {
      this.brainStateListeners.delete(listener);
    };
  }

  async getBrainState(agentId: string): Promise<{
    brain: "idle" | "thinking";
    /** Their run, told apart: `waiting` was handed over and hasn't begun. */
    run?: "waiting" | "thinking";
    queued: number;
    failure?: BrainFailure;
  }> {
    const state = await this.store.lookup(agentId);
    const handedOver =
      state?.brainRun === "external" ||
      (!state?.brainRun &&
        !state?.stopped &&
        state?.deliveries?.some((delivery) => delivery.mode === "followup"));
    return {
      ...(handedOver
        ? { run: "waiting" as const }
        : state?.brainRun
          ? { run: "thinking" as const }
          : {}),
      brain: state?.brainRun ? "thinking" : "idle",
      queued: state?.pending?.length ?? 0,
      ...(state?.failure ? { failure: state.failure } : {}),
    };
  }

  /**
   * What the turn starting or under way was handed: its stimulus keys and the
   * chats they came from. A turn reserved but not yet taken in is the one
   * starting, so its delivery is it.
   */
  async runInput(agentId: string): Promise<{
    readonly keys: readonly string[];
    readonly sessionKeys: readonly string[];
    /** Woken by nudges of the clock alone: nothing new to answer. */
    readonly nudge: boolean;
  }> {
    const state = await this.store.lookup(agentId);
    const starting = state?.deliveries?.find(
      (delivery) => delivery.mode === "followup",
    );
    return starting
      ? {
          keys: starting.keys,
          sessionKeys: starting.sessionKeys ?? [],
          nudge: starting.nudge === true,
        }
      : {
          keys: state?.brainKeys ?? [],
          sessionKeys: state?.brainChats ?? [],
          nudge: state?.brainNudge === true,
        };
  }

  /**
   * Records why a run failed, or with nothing, that one got through. A run
   * `stopped` on purpose (a shutdown, a run limit) says nothing about whether
   * runs get through, so the count of failing ones stands.
   */
  async noteRunOutcome(
    agentId: string,
    failure?: BrainFailure,
    stopped = false,
  ): Promise<void> {
    if (!stopped) this.noteOutage(failure);
    let queued = 0;
    let brain: "idle" | "thinking" = "idle";
    let changed = false;
    await this.change(
      agentId,
      (state) => {
        if (!failure && !state.failure) return;
        if (failure) {
          state.failure = failure;
          // It did nothing for them: the next need not wait.
          delete state.turnAt;
        } else delete state.failure;
        queued = state.pending.length;
        brain = state.brainRun ? "thinking" : "idle";
        changed = true;
      },
      false,
    );
    if (changed) this.notifyBrainState(agentId, brain, queued);
  }

  private noteOutage(failure?: BrainFailure): void {
    const outage = this.outage;
    if (!failure) {
      if (outage.failures >= OUTAGE_AFTER)
        this.api?.logger.info(
          `Perception: a brain run got through after ${outage.failures} failed in a row; idle check-ins resume.`,
        );
      delete outage.runId;
      Object.assign(outage, noBrainOutage());
      return;
    }
    if (outage.runId === failure.runId) return;
    outage.runId = failure.runId;
    outage.failures += 1;
    if (outage.failures !== OUTAGE_AFTER) return;
    outage.nextProbeAt = Date.now() + OUTAGE_FIRST_WAIT_MS;
    outage.waitMs = OUTAGE_FIRST_WAIT_MS * 2;
    this.api?.logger.warn(
      `Perception: ${OUTAGE_AFTER} brain runs failed in a row (${failure.error}); idle check-ins wait, and one character at a time is checked in on until a run gets through.`,
    );
  }

  async started(agentId: string, runId: string): Promise<void> {
    let queued = 0;
    await this.change(
      agentId,
      (state) => {
        if (state.brainRun === runId) return;
        state.brainRun = runId;
        queued = state.pending.length;
      },
      false,
    );
    this.notifyBrainState(agentId, "thinking", queued);
  }

  async ended(agentId: string, runId: string, stopped: boolean): Promise<void> {
    for (const [conversation, people] of this.replying) {
      people.delete(agentId);
      if (!people.size) this.replying.delete(conversation);
    }
    let queued = 0;
    let changed = false;
    await this.change(agentId, (state) => {
      if (state.brainRun === runId || state.brainRun === "external") {
        this.deps.turnOver?.(agentId);
        delete state.brainRun;
        delete state.brainContext;
        delete state.guidance;
        delete state.brainKeys;
        delete state.brainChats;
        delete state.brainNudge;
        // A steer still in custody when its turn ends was refused, and OpenClaw
        // would run it as a turn of its own. Take it back: its items, still in
        // the steer queue, join the next turn with everything else.
        const refused = state.deliveries?.filter(
          (delivery) => delivery.mode === "steer",
        );
        if (refused?.length) {
          for (const delivery of refused)
            steerCustody().get(delivery.id)?.abort();
          state.deliveries = state.deliveries?.filter(
            (delivery) => delivery.mode !== "steer",
          );
          if (!state.deliveries?.length) delete state.deliveries;
        }
        // Handed back with a send's result that no model call finished
        // reading: the run hit a limit, failed or was stopped. Its lines wait
        // for the next turn, steer queue first.
        if (state.carried) {
          const unread = inCustody({ pending: [], carried: state.carried });
          for (const item of state.pending)
            if (unread.has(stimulusKey(item))) delete item.atPause;
          delete state.carried;
        }
        state.stopped = stopped;
        // Cut off: the next need not wait.
        if (stopped) delete state.turnAt;
        queued = state.pending.length;
        changed = true;
      } else return;
    });
    if (changed) {
      this.notifyBrainState(agentId, "idle", queued);
    }
  }

  /** Let attention see, and cut off, what the character is saying. */
  attachSpeech(source: SpeechSource): void {
    this.speech = source;
  }

  /**
   * They began a send. A steer still waiting for the host would land only after
   * it, minutes of typing later, so take it back: draining hands its items to
   * the send instead, which stops before a word is typed.
   */
  async speaking(agentId: string): Promise<void> {
    await this.change(agentId, (state) => {
      const waiting = state.deliveries?.filter(
        (delivery) => delivery.mode === "steer",
      );
      if (!waiting?.length) return;
      for (const delivery of waiting) steerCustody().get(delivery.id)?.abort();
      state.deliveries = state.deliveries?.filter(
        (delivery) => delivery.mode !== "steer",
      );
      if (!state.deliveries?.length) delete state.deliveries;
    });
  }

  /**
   * Text lines in the chat they are typing into: shorter coalesce window so
   * multi-bubble bursts reach Jev promptly once the peer finishes.
   */
  private onScreen(agentId: string, items: PendingItem[]): PendingItem[] {
    const typing = this.speech?.current(agentId)?.sessionKey;
    if (!typing) return [];
    const chat = formatSessionHeader(typing);
    if (chat.startsWith("chat:huddle:")) return [];
    return items.filter(
      (item) =>
        isChatLine(item) &&
        !isHuddle(item) &&
        formatSessionHeader(item.sessionKey) === chat,
    );
  }

  /**
   * Lines naming them in the huddle they are saying something into: judged at
   * once, not gathered with the rest of the room, and their next line waits on
   * the judgment (`hold`). Someone jabbed at mid-sentence stops to take it in.
   */
  private namedAloud(agentId: string, items: PendingItem[]): PendingItem[] {
    const saying = this.speech?.current(agentId)?.sessionKey;
    if (!saying) return [];
    const chat = formatSessionHeader(saying);
    if (!chat.startsWith("chat:huddle:")) return [];
    const named = namedIn(agentId);
    return items.filter(
      (item) =>
        isChatLine(item) &&
        item.sender !== agentId &&
        formatSessionHeader(item.sessionKey) === chat &&
        named.test(item.text),
    );
  }

  /**
   * Whether a conversation among characters only has run past `longTalkMinutes`
   * for them: nobody a person plays is there listening. Live: Momoi and Aris
   * argued in circles for 50 minutes, every line naming the other, and the
   * model never let either drift out (2026-12-24). Counted from when it became
   * characters only (`charactersOnlySince`), not from their joining. Live:
   * Serika walked with Sensei for 40 minutes, Sensei fell quiet for 18, and
   * Shiroko walking up got her "talked out" with Shiroko on Shiroko's first
   * line: everything Shiroko said after went unheard, and Serika answered
   * Sensei's question about Shiroko's offer as if it were about her
   * (2026-12-30).
   */
  private async talkedOut(
    agentId: string,
    conversation: string,
    minutesIn: number | undefined,
    bundle: readonly PendingItem[],
  ): Promise<boolean> {
    const limit = this.config.longTalkMinutes;
    if (!limit || minutesIn === undefined || minutesIn < limit) return false;
    const item = bundle.find(
      (line) => formatSessionHeader(line.sessionKey) === conversation,
    );
    const company = this.deps.company;
    if (!item || !company) return false;
    try {
      const present = await company(agentId, item);
      if (present === undefined || present.attended) return false;
      const since = present.charactersOnlySince;
      if (since === undefined) return true;
      return (this.deps.clock.time() - since) / 60_000 >= limit;
    } catch (error) {
      this.warn(error);
      return false;
    }
  }

  /**
   * Whether every line in `bundle` is a character's, said in person where a
   * person is listening who hasn't spoken for `waitForPersonTurns` turns of the
   * characters there (at least one more than there are characters).
   */
  private async waitingForPerson(
    agentId: string,
    bundle: readonly PendingItem[],
  ): Promise<boolean> {
    const limit = this.config.waitForPersonTurns;
    const company = this.deps.company;
    if (!limit || !company || bundle.length === 0) return false;
    for (const item of bundle) {
      if (!isChatLine(item) || !isHuddle(item)) return false;
      if (isUser(item.sender) || (await this.played(item.sender))) return false;
    }
    try {
      const around = await Promise.all(
        bundle.map((item) => company(agentId, item)),
      );
      return around.every(
        (present) =>
          present?.attended === true &&
          (present.turnsSincePerson ?? 0) >=
            Math.max(limit, present.characters + 1),
      );
    } catch (error) {
      this.warn(error);
      return false;
    }
  }

  /** Whether the sender of these texts is still typing in that chat. */
  private unfinished(agentId: string, items: readonly PendingItem[]): boolean {
    return items.some(
      (item) =>
        isChatLine(item) &&
        !isHuddle(item) &&
        this.speech?.peerTyping?.(agentId, item.sessionKey) === true,
    );
  }

  /** Held for the rest of its sender's message, a minute at most. */
  private held(agentId: string, item: PendingItem, now: number): boolean {
    if (item.heldAt === undefined) return false;
    const waited = now - item.heldAt;
    return (
      waited < HOLD_SETTLE_MS ||
      (waited < BURST_WINDOW_MS && this.unfinished(agentId, [item]))
    );
  }

  /** Let attention take someone out of a conversation they stopped following. */
  attachConversations(source: ConversationSource): void {
    this.conversations = source;
  }

  /**
   * These lines were read: shown to the brain (adopted into a turn, or found
   * adopted when an interrupted handoff is reconciled at startup), or seen and
   * let go.
   */
  onRead(listener: (delivery: ReadLines) => void | Promise<void>): () => void {
    this.readListeners.add(listener);
    return () => {
      this.readListeners.delete(listener);
    };
  }

  private async notifyRead(delivery: ReadLines): Promise<void> {
    for (const listener of this.readListeners) {
      try {
        await listener(delivery);
      } catch (err: unknown) {
        this.warn(err);
      }
    }
  }

  /**
   * A persisted run ID is not a lock. An unconfirmed handoff is reconciled with
   * the brain transcript: adopted input is done (its turn ran, or was cut off
   * mid-way; replaying it could repeat tools), and input the brain never got
   * goes back to waiting. Without a way to tell, it is quarantined.
   */
  async recover(): Promise<void> {
    const entries = await this.store.entries();
    const read: PerceptionDelivery[] = [];
    await Promise.all(
      entries.map(({ key: agentId }) =>
        this.change(
          agentId,
          async (state) => {
            // Sightings kept from before going offstage never happen
            // (`forgetForeseen`).
            if (this.deps.onstage && !(await this.deps.onstage(agentId)))
              state.pending = state.pending.filter((item) => !item.foreseen);
            const adopted = this.deps.adopted;
            if (state.deliveries?.length && adopted) {
              for (const delivery of state.deliveries) {
                let done: boolean;
                try {
                  done = await adopted(delivery);
                } catch (error) {
                  this.warn(error);
                  continue;
                }
                if (done) {
                  read.push(delivery);
                  const keys = new Set(delivery.keys);
                  state.pending = state.pending.filter(
                    (item) => !keys.has(stimulusKey(item)),
                  );
                }
                state.deliveries = state.deliveries?.filter(
                  (item) => item.id !== delivery.id,
                );
              }
              if (!state.deliveries?.length) {
                delete state.deliveries;
                state.stopped = false;
              }
            }
            if (state.deliveries?.length) {
              // The previous process may have handed this exact input to the
              // host before saving its receipt. Keep it for reconciliation, not
              // an automatic duplicate turn with potentially repeated tools.
              state.stopped = true;
              this.warn(
                `Unconfirmed brain handoff retained for ${agentId}: ${state.deliveries.map((delivery) => delivery.id).join(", ")}`,
              );
            }
            if (state.brainRun) delete state.turnAt;
            delete state.brainRun;
            delete state.brainContext;
            delete state.guidance;
            delete state.brainKeys;
            delete state.brainChats;
            delete state.brainNudge;
            // Whatever a send handed back before the restart waits again.
            delete state.carried;
          },
          true,
        ),
      ),
    );
    for (const delivery of read) await this.notifyRead(delivery);
  }

  private async change(
    agentId: string,
    update: (state: PerceptionState) => void | Promise<void>,
    autoDrain = true,
  ): Promise<void> {
    const delivery = await this.serial.enqueue(agentId, async () => {
      this.assertCurrent();
      const stored = await this.store.lookup(agentId);
      const state = stored ?? { pending: [] };
      // Read back unchanged, a record is not written again: draining an idle
      // character is a read, not a write queued behind everyone else's.
      const before = stored && JSON.stringify(stored);
      await update(state);
      if (JSON.stringify(state) !== before) await this.save(agentId, state);
      if (autoDrain && !state.stopped) return this.drainState(agentId, state);
    });
    // Host dispatch can await this agent's lifecycle callbacks. Never run it
    // under the state lock: new stimuli and start/end events must keep flowing.
    if (delivery) await this.submit(delivery);
  }

  private async save(agentId: string, state: PerceptionState): Promise<void> {
    this.assertCurrent();
    await this.store.register(agentId, state, {
      assertCurrent: () => this.assertCurrent(),
    });
  }

  async drain(agentId: string): Promise<void> {
    await this.change(agentId, () => {});
  }

  /**
   * Going offstage: an offstage observer saw nothing, so what they were due to
   * notice never happens for them. Paused or offstage nothing drains, so left
   * here these only pile up until `confirm` refuses them all. Texts still
   * wait.
   */
  async forgetForeseen(agentId: string): Promise<void> {
    await this.change(
      agentId,
      (state) => {
        state.pending = state.pending.filter((item) => !item.foreseen);
      },
      false,
    );
  }

  /**
   * They read these lines themselves (`list_chats` opening a chat): nothing
   * waiting for them brings them up again. A line already handed to the brain
   * stays with its turn.
   */
  async readElsewhere(agentId: string, keys: readonly string[]): Promise<void> {
    if (!keys.length) return;
    const read = new Set(keys);
    await this.change(
      agentId,
      (state) => {
        const handedOver = inCustody(state);
        state.pending = state.pending.filter(
          (item) =>
            keysOf(item).some((key) => handedOver.has(key)) ||
            !keysOf(item).every((key) => read.has(key)),
        );
      },
      false,
    );
  }

  /**
   * The clock runs again, or the models are ready: take up whatever waited for
   * it. Only characters with something waiting: draining an empty inbox does
   * nothing.
   */
  async resume(): Promise<void> {
    const agents = (await this.store.entries())
      .filter(({ value }) => value.pending.length > 0 && !value.stopped)
      .map(({ key }) => key);
    await Promise.all(agents.map((agentId) => this.drain(agentId)));
  }

  /**
   * A person plays them: nothing waits for their model. Everything queued is
   * cleared; what has already happened is marked read, since the person sees it
   * in their client, so senders see it read and, handed back, the model finds
   * what the person left unanswered among chats awaiting a reply. A handoff in
   * custody is left for its run to settle.
   */
  private async toPlayer(
    agentId: string,
    state: PerceptionState,
  ): Promise<undefined> {
    const read = this.clearFor(agentId, state);
    state.playerAt = this.deps.clock.time();
    await this.save(agentId, state);
    // Read receipts go through Messaging's own queue, never this lock.
    if (read) void this.notifyRead(read);
    return undefined;
  }

  /** Empties the inbox but for what is in custody; returns what was read. */
  private clearFor(
    agentId: string,
    state: PerceptionState,
  ): PerceptionDelivery | undefined {
    const reserved = inCustody(state);
    const now = this.deps.clock.time();
    const cleared = state.pending.filter(
      (item) => !reserved.has(stimulusKey(item)),
    );
    state.pending = state.pending.filter((item) =>
      reserved.has(stimulusKey(item)),
    );
    const seen = cleared.filter(
      (item) =>
        item.timestamp <= now && !item.foreseen && !item.deadline && !item.idle,
    );
    return seen.length ? this.deliveryOf(agentId, seen, "followup") : undefined;
  }

  /**
   * A person takes them over: their queue goes, even when a stopped turn left
   * the inbox halted.
   */
  async takeOver(agentId: string): Promise<void> {
    let read: PerceptionDelivery | undefined;
    await this.change(
      agentId,
      (state) => {
        read = this.clearFor(agentId, state);
        state.playerAt = this.deps.clock.time();
      },
      false,
    );
    if (read) await this.notifyRead(read);
  }

  private batch(items: PendingItem[]): PendingItem[] {
    const selected: PendingItem[] = [];
    let count = 0;
    let chars = 0;
    for (const item of items) {
      if (
        count >= this.config.maxBatchSize ||
        chars + item.text.length > this.config.maxBatchChars
      )
        break;
      selected.push(item);
      // Everything a slowed character's turn waited for comes with it.
      if (!item.paced) count += 1;
      chars += item.text.length;
    }
    return selected;
  }

  /**
   * A batch in the order given. What doesn't fit is never what a player said
   * while anything else could wait instead: it may be why this turn came
   * early.
   */
  private batchWithPlayers(items: PendingItem[]): PendingItem[] {
    const chosen = new Set(
      this.batch([
        ...items.filter((item) => item.byPlayer),
        ...items.filter((item) => !item.byPlayer),
      ]),
    );
    return items.filter((item) => chosen.has(item));
  }

  /** A batch with the steer queue taken first, in the order they came. */
  private batchUrgentFirst(items: PendingItem[]): PendingItem[] {
    const chosen = new Set(
      this.batchWithPlayers([
        ...items.filter((item) => item.action === "STEER"),
        ...items.filter((item) => item.action !== "STEER"),
      ]),
    );
    return items.filter((item) => chosen.has(item));
  }

  /**
   * Unread lines of in-person conversation the talk has left behind: older than
   * `staleChatterMs`, but never a conversation's newest line, so none goes
   * silent. A phone message waits however long it takes.
   */
  private mootChatter(
    pending: readonly PendingItem[],
    reserved: ReadonlySet<string>,
  ): PendingItem[] {
    const limit = this.config.staleChatterMs;
    if (!limit) return [];
    const said = (item: PendingItem): number => item.burstAt ?? item.timestamp;
    const newest = new Map<string, PendingItem>();
    for (const item of pending) {
      if (!isHuddle(item)) continue;
      const latest = newest.get(item.sessionKey);
      if (!latest || said(item) >= said(latest))
        newest.set(item.sessionKey, item);
    }
    const now = this.deps.clock.time();
    return pending.filter(
      (item) =>
        isHuddle(item) &&
        newest.get(item.sessionKey) !== item &&
        !reserved.has(stimulusKey(item)) &&
        now - said(item) > limit,
    );
  }

  private isCurrent(item: Stimulus, task?: ActiveTask): boolean {
    if (item.idle) {
      return (
        item.resume || !task || Date.parse(task.endAt) <= this.deps.clock.time()
      );
    }
    if (!item.deadline) return true;
    return (
      item.deadline.taskId === task?.id &&
      item.deadline.endAt === task.endAt &&
      Date.parse(task.endAt) <= this.deps.clock.time()
    );
  }

  /** Approved attention waits until its delay passes or its activity ends. */
  private isReady(item: PendingItem, task?: ActiveTask): boolean {
    const now = this.deps.clock.time();
    // A foreseen stimulus has not happened yet.
    if (item.timestamp > now) return false;
    const until = item.until;
    if (!until) return true;
    if (until.notBefore !== undefined && until.notBefore <= now) return true;
    if (until.taskId === undefined) return until.notBefore === undefined;
    return !task || task.id !== until.taskId || Date.parse(task.endAt) <= now;
  }

  /**
   * Re-check readiness when the earliest delay should pass. Task boundaries
   * arrive as deadline stimuli or brain ends, so only `notBefore` needs a
   * timer; the poll cap absorbs clock speed changes and advances.
   */
  private armReadiness(
    agentId: string,
    items: readonly PendingItem[],
    /** A sim time to look again at as well, such as a gather's end. */
    at?: number,
  ): void {
    const existing = this.readinessTimers.get(agentId);
    if (existing) clearTimeout(existing);
    this.readinessTimers.delete(agentId);
    const { simTime, speed } = this.deps.clock.now();
    const times = [
      ...items.flatMap((item) => [
        ...(item.until?.notBefore === undefined ? [] : [item.until.notBefore]),
        ...(item.timestamp > simTime ? [item.timestamp] : []),
      ]),
      // Already due (a drain took longer than the wait): look again at once.
      ...(at !== undefined ? [at] : []),
    ];
    if (!times.length || this.lifetime.signal.aborted) return;
    const wait =
      speed > 0
        ? Math.min(
            this.config.readinessPollMs,
            Math.max(0, Math.ceil((Math.min(...times) - simTime) / speed)),
          )
        : this.config.readinessPollMs;
    const timer = setTimeout(() => {
      this.readinessTimers.delete(agentId);
      this.drainLater(agentId);
    }, wait);
    timer.unref();
    this.readinessTimers.set(agentId, timer);
  }

  private async drainState(
    agentId: string,
    state: PerceptionState,
  ): Promise<PerceptionDelivery | undefined> {
    // Lifted once this drain is done: a steer it decided is carried into the
    // speech by then, so the held line never goes out ahead of it.
    const holds: (() => void)[] = [];
    try {
      return await this.drainHeld(agentId, state, holds);
    } finally {
      for (const release of holds) release();
    }
  }

  private async drainHeld(
    agentId: string,
    state: PerceptionState,
    holds: (() => void)[],
  ): Promise<PerceptionDelivery | undefined> {
    // Saved as it is now (`change`): waiting for a slowed character's turn is
    // looked at every half minute, mostly to find nothing changed.
    const stored = JSON.stringify(state);
    while (!state.stopped) {
      this.assertCurrent();
      // A paused world is frozen: nothing is judged or handed over until the
      // clock runs again (`resume`). Live, a paused meeting of four ran a
      // hundred bubbles at one sim instant.
      // A person plays them: nothing waits for a model, paused or not.
      if (this.deps.played && (await this.deps.played(agentId)))
        return await this.toPlayer(agentId, state);
      // Just started: a call now could fail on a model not listed yet. The
      // console's too, though it runs while the world is paused.
      if (this.deps.modelsReady && !this.deps.modelsReady()) return undefined;
      const systemAgent =
        this.deps.api?.runtime.config.current().agents?.defaults?.systemAgent
          ?.agentId === agentId;
      if (this.deps.clock.now().speed <= 0 && !systemAgent) return undefined;
      // Offstage, the same holds for one character: what reaches them waits,
      // unjudged, until they come back (`drain`).
      if (this.deps.onstage && !(await this.deps.onstage(agentId)))
        return undefined;
      const task = await this.taskStore.lookup(agentId);
      const reserved = inCustody(state);
      // Keep reserved entries until their host lifecycle resolves custody.
      state.pending = state.pending.filter(
        (item) => reserved.has(stimulusKey(item)) || this.isCurrent(item, task),
      );
      const moot = new Set(
        this.mootChatter(state.pending, reserved).flatMap(keysOf),
      );
      if (moot.size) {
        state.pending = state.pending.filter(
          (item) => !moot.has(stimulusKey(item)),
        );
        this.api?.logger.info(
          `Perception ${agentId}: let ${moot.size} unread lines of conversation go`,
        );
      }
      const available = state.pending.filter(
        (item) => !reserved.has(stimulusKey(item)),
      );
      const busy = Boolean(state.brainRun || state.deliveries?.length);
      const now = this.deps.clock.time();
      const unjudged = available.filter(
        (item) =>
          !item.action &&
          item.timestamp <= now &&
          // Mid-turn they may be writing there; asked once the turn is over.
          (busy ? !item.silence : !this.held(agentId, item, now)),
      );
      const happened = this.batch(unjudged);
      // A look they meant to take can wait for a free slot, and be answered
      // meanwhile.
      const looking = available.filter(
        (item) => item.silence && item.action && !item.foreseen,
      );
      // A foreseen stimulus is kept only if it still happens now.
      const unconfirmed = new Set<string>();
      for (const item of [...happened, ...looking]) {
        if (!(item.foreseen || item.silence) || !this.deps.confirm) continue;
        const happened = await this.confirmed(agentId, item);
        // Confirmed once is confirmed: it happened as told, and is now ordinary.
        if (happened) {
          item.text = happened.text;
          delete item.foreseen;
        } else unconfirmed.add(stimulusKey(item));
      }
      if (unconfirmed.size) {
        state.pending = state.pending.filter(
          (item) => !unconfirmed.has(stimulusKey(item)),
        );
        await this.save(agentId, state);
        continue;
      }
      if (
        !systemAgent &&
        (await this.pace(agentId, state, task, available, now))
      ) {
        await this.save(agentId, state);
        continue;
      }
      // Someone who already decided to react in a conversation face to face,
      // and is only taking their moment (reactionDelayMs), hears what is said
      // there meanwhile as part of that reaction: no judgment per line, which
      // was one decision per listener for every line of a lively room.
      if (!busy && !systemAgent) {
        const joined = await this.joinScheduled(agentId, available, happened);
        if (joined) {
          this.api?.logger.info(
            `Perception ${agentId}: ${joined} lines join a reaction already scheduled`,
          );
          await this.save(agentId, state);
          continue;
        }
      }
      const asked = systemAgent
        ? []
        : unjudged.concat(available.filter((item) => item.reviewAfterRun));
      const scored = asked.some(isScored);
      // Texts that come while they think wait for the turn to end, and are
      // then scored like any other. Only one in the chat they are typing into
      // can stop them.
      if (scored && busy) {
        const typing = this.onScreen(agentId, unjudged);
        const parked = unjudged.filter(
          (item) => isScored(item) && !typing.includes(item),
        );
        if (parked.length) {
          for (const item of parked) {
            item.action = "QUEUE_NEXT";
            item.reviewAfterRun = true;
          }
          await this.save(agentId, state);
          continue;
        }
      }
      const reviewed = !busy
        ? available.filter(
            (item) =>
              item.reviewAfterRun &&
              item.timestamp <= now &&
              !this.held(agentId, item, now) &&
              this.isReady(item, task),
          )
        : [];
      const queuedReview = reviewed.length > 0;
      // What a turn left for review is judged with what was still gathering
      // when it ended, so the turn that follows has both.
      const review = queuedReview ? this.batch([...reviewed, ...happened]) : [];
      // Mid-turn, what is heard close together in one conversation is judged
      // together: its first line waits `midTurnGatherMs` for what follows
      // (most often the rest of one person's bubbles), and that conversation's
      // lines heard by then are one decision instead of one each. Each
      // conversation gathers on its own, so a line said to them is never
      // judged, and let go, along with talk elsewhere. Lines in the chat they
      // are typing into are judged at once, on their own, so they can still
      // stop what they type; the rest keep gathering.
      const midTurn = busy && !queuedReview && !systemAgent;
      const named = midTurn
        ? this.namedAloud(agentId, unjudged).filter((item) => !item.foreseen)
        : [];
      const typedInto = midTurn
        ? this.batch(
            [...this.onScreen(agentId, unjudged), ...named].filter(
              (item) => !item.foreseen,
            ),
          )
        : [];
      const first = midTurn
        ? happened.reduce<PendingItem | undefined>(
            (oldest, item) =>
              !oldest || item.timestamp < oldest.timestamp ? item : oldest,
            undefined,
          )
        : undefined;
      const gatherUntil = first
        ? first.timestamp + this.config.midTurnGatherMs
        : undefined;
      const gathering = gatherUntil !== undefined && gatherUntil > now;
      // Each scored chat is scored by itself: who writes, and what they need,
      // differ. Whatever is answered, that one look shows them all of it.
      // An unanswered text of their own comes last: judged with a text that
      // waits in that chat, it took the text down with it.
      const due = queuedReview ? review : happened;
      const others = due.filter((item) => !item.silence);
      const next = others.length ? others : due;
      const chatNow =
        scored && !busy ? next.find(isScored)?.sessionKey : undefined;
      const fresh = chatNow
        ? next.filter((item) => isScored(item) && item.sessionKey === chatNow)
        : queuedReview
          ? next
          : typedInto.length
            ? typedInto
            : gathering
              ? []
              : first
                ? next.filter((item) => item.sessionKey === first.sessionKey)
                : next;
      // An interruption already approved goes into what they are saying
      // before another conversation is judged: that judgment can take seconds,
      // and the words would be out by then.
      const steering =
        fresh.length && state.brainRun
          ? this.batch(available.filter((item) => item.action === "STEER"))
          : [];
      if (steering.length) {
        const guidance = await this.guidanceFor(agentId, state, "steer");
        if (this.carry(agentId, state, steering, guidance)) {
          await this.save(agentId, state);
          continue;
        }
      }
      if (!fresh.length) {
        // The steer queue goes into the running turn whole. A send under way
        // carries it back with its result; otherwise the host takes it, one
        // steer at a time: what is approved while one is in custody joins the
        // next.
        const steer = state.brainRun
          ? this.batch(available.filter((item) => item.action === "STEER"))
          : [];
        if (steer.length) {
          const guidance = await this.guidanceFor(agentId, state, "steer");
          if (this.carry(agentId, state, steer, guidance)) {
            await this.save(agentId, state);
            continue;
          }
          if (
            !state.deliveries?.some((delivery) => delivery.mode === "steer")
          ) {
            // What is still gathering is looked at again when the gather ends.
            if (gathering)
              this.armReadiness(
                agentId,
                available.filter((item) => item.timestamp > now),
                gatherUntil,
              );
            return this.reserve(agentId, state, steer, "steer");
          }
        }
        if (JSON.stringify(state) !== stored) await this.save(agentId, state);
        if (busy || !available.length) {
          // A busy brain drains when it ends; only what has not happened yet
          // needs a timer meanwhile.
          this.armReadiness(
            agentId,
            available.filter((item) => item.timestamp > now),
            gathering ? gatherUntil : undefined,
          );
          return;
        }
        if (
          !available.some(
            (item) =>
              item.timestamp <= now &&
              !this.held(agentId, item, now) &&
              (systemAgent || this.isReady(item, task)),
          )
        ) {
          this.armReadiness(
            agentId,
            available,
            available.some((item) => this.held(agentId, item, now))
              ? now + HOLD_SETTLE_MS
              : undefined,
          );
          return;
        }
        // Picking up the phone shows everything that was waiting, but not
        // what has not happened yet.
        const waiting = this.batchUrgentFirst(
          available.filter((item) => item.timestamp <= now),
        );
        if (!systemAgent && !this.takeSlot(agentId, waiting)) {
          await this.save(agentId, state);
          return;
        }
        return this.reserve(agentId, state, waiting, "followup");
      }
      const unfinished = !busy && this.unfinished(agentId, fresh);
      const classified: AttentionDecision & DecisionTrace =
        systemAgent ||
        (!busy && fresh.every((item) => item.deadline || item.idle))
          ? { action: "STEER", delayMs: 0, source: "automatic" }
          : busy && this.reconsiders(agentId, state, fresh)
            ? {
                action: "STEER",
                delayMs: 0,
                source: "automatic",
                note: "reconsidering before speaking",
              }
            : await (() => {
                if (named.some((item) => fresh.includes(item))) {
                  const release = this.speech?.hold?.(agentId);
                  if (release) {
                    holds.push(release);
                    this.api?.logger.info(
                      `Perception ${agentId}: named mid-speech, their next line waits on the judgment`,
                    );
                  }
                }
                return this.classify(
                  agentId,
                  state,
                  task,
                  fresh,
                  busy,
                  queuedReview,
                );
              })();
      this.assertCurrent();
      const decision = answerName(agentId, fresh, busy, classified);
      // Not yet: the silence is looked at again when their patience ends.
      if (decision.lookAt !== undefined) {
        for (const item of fresh) {
          item.timestamp = decision.lookAt;
          item.foreseen = true;
        }
        await this.save(agentId, state);
        continue;
      }
      // A chat rests on a whole message, not on its first bubbles: judged one
      // by one, the next bubble woke them for what they had just let pass.
      // The sender's typing is read before the judgment too: the last bubble
      // may land during it, and joins these lines once this drain lets go.
      if (
        decision.rests &&
        (unfinished || this.unfinished(agentId, fresh)) &&
        fresh.every(
          (item) =>
            item.heldAt === undefined || now - item.heldAt < BURST_WINDOW_MS,
        )
      ) {
        // From here, not from before the judgment: at 10x that took the hold.
        const heldAt = this.deps.clock.time();
        for (const item of fresh) item.heldAt ??= heldAt;
        this.api?.logger.info(
          `Perception ${agentId}: held a text until its sender is done typing`,
        );
        await this.save(agentId, state);
        continue;
      }
      if (decision.owed)
        for (const item of fresh) {
          const chat = formatSessionHeader(item.sessionKey);
          const owed = (state.owed ??= {});
          // An older line may come late: the newest is what they owe.
          owed[chat] = Math.max(
            owed[chat] ?? -Infinity,
            item.burstAt ?? item.timestamp,
          );
        }
      if (decision.closes) {
        const { ms, holds } = decision.closes;
        const at = this.deps.clock.time();
        state.letGo = Object.fromEntries(
          Object.entries(state.letGo ?? {}).filter(
            ([, chat]) => chat.until > at,
          ),
        );
        for (const item of fresh)
          state.letGo[formatSessionHeader(item.sessionKey)] = {
            at,
            until: at + ms,
            holds,
          };
      }
      // Out of a conversation they stopped following before anything else, so
      // what is left is judged on its own. Only a leave that happened counts.
      const { tunedOut, ...judged } = decision;
      const heard = tunedOut
        ? await this.stopFollowing(
            agentId,
            state,
            fresh,
            tunedOut,
            decision.talkedOut === true,
          )
        : fresh;
      const left = tunedOut !== undefined && heard !== fresh;
      // In-person attention has no simulated phone-check delay. Keep Jev's
      // choice: a person may still decline to engage or finish an activity.
      // An idle character still takes a moment to react (reactionDelayMs):
      // all of the delay in person, a floor under the phone-check otherwise.
      const reacts =
        judged.action === "STEER" && !busy && judged.source !== "automatic";
      const inPerson = this.deps.realtime;
      const realtime =
        (judged.delayMs > 0 || reacts) && inPerson
          ? (
              await Promise.all(heard.map((item) => inPerson(agentId, item)))
            ).some(Boolean)
          : false;
      // Among characters only, nobody waits on them: they take their time.
      // The more characters in the conversation, the longer each one takes.
      const company = this.deps.company;
      const around =
        reacts && company
          ? await Promise.all(heard.map((item) => company(agentId, item)))
          : [];
      const someone =
        around.length === 0 || around.some((c) => c?.attended ?? true);
      const characters = Math.max(2, ...around.map((c) => c?.characters ?? 2));
      // In person, each recent reaction there slows the next: among
      // characters only, until the conversation trails off; with a person in
      // it, gently. One reaction answers the whole bundle, so it is as tired
      // as its freshest conversation: one they wore out does not slow a line
      // from another.
      const timing = replyTiming(this.config, this.deps.replyTiming?.() ?? {});
      const fatigue = timing.conversationFatigue;
      const own = reacts && realtime ? this.ownReplies(agentId, heard) : {};
      const tired =
        reacts && realtime
          ? fatigueScale(
              heard.length
                ? Math.min(...heard.map((item) => own[item.sessionKey] ?? 0))
                : 0,
              someone ? fatigue.attended : fatigue,
            )
          : 1;
      if (reacts) this.noteReplied(agentId, heard);
      const reaction = reacts
        ? Math.round(
            tired *
              groupScale(characters, timing.groupReactionScale) *
              reactionMs(
                timing.reactionDelayMs[
                  !realtime ? "remote" : someone ? "inPerson" : "unattended"
                ],
              ),
          )
        : 0;
      const effective: AttentionDecision & DecisionTrace = {
        ...judged,
        delayMs: realtime ? reaction : Math.max(judged.delayMs, reaction),
        ...(left ? { tunedOut } : {}),
      };
      const { action, delayMs } = effective;
      if (action === "STEER" && !busy && !systemAgent)
        this.noteReplying(agentId, heard);
      // start_task/delay_task can execute while Jev is evaluating.
      const currentTask = await this.taskStore.lookup(agentId);
      const current = heard.filter((item) => this.isCurrent(item, currentTask));
      for (const item of current) delete item.reviewAfterRun;
      const stale = new Set(
        heard
          .filter((item) => !this.isCurrent(item, currentTask))
          .map(stimulusKey),
      );
      state.pending = state.pending.filter(
        (item) => !stale.has(stimulusKey(item)),
      );
      const activeTask =
        currentTask && Date.parse(currentTask.endAt) > this.deps.clock.time()
          ? currentTask
          : undefined;
      // Recorded with the activity the lines now wait for, not the one judged
      // against.
      await this.recordDecision(
        agentId,
        effective,
        fresh,
        busy,
        activeTask,
        heard,
      );
      // An answer can come while they decide, also to a look that waited for a
      // slot and would go along.
      const answered = new Set<string>();
      if (action === "STEER" && this.deps.confirm)
        for (const item of [...current, ...looking])
          if (item.silence && !(await this.confirmed(agentId, item)))
            answered.add(stimulusKey(item));
      if (answered.size) {
        state.pending = state.pending.filter(
          (item) => !answered.has(stimulusKey(item)),
        );
        await this.save(agentId, state);
        if (current.some((item) => answered.has(stimulusKey(item)))) continue;
      }
      if (action === "STEER" && current.length && !busy && delayMs > 0) {
        const notBefore = this.deps.clock.time() + delayMs;
        for (const item of current) {
          item.action = "QUEUE_NEXT";
          item.until = {
            notBefore,
            ...(activeTask ? { taskId: activeTask.id } : {}),
            ...(reacts && realtime && !someone ? { unattended: true } : {}),
          };
        }
        await this.save(agentId, state);
        continue;
      }
      // Into the steer queue, sent from the top of the loop.
      if (action === "STEER" && current.length && busy) {
        for (const item of current) item.action = "STEER";
        await this.save(agentId, state);
        continue;
      }
      if (action === "STEER" && current.length) {
        const approved = available.filter(
          (item) =>
            this.isCurrent(item, currentTask) &&
            item.action &&
            !item.reviewAfterRun &&
            !answered.has(stimulusKey(item)) &&
            !current.some((entry) => stimulusKey(entry) === stimulusKey(item)),
        );
        const admitted = this.batchWithPlayers([
          ...current,
          ...approved.filter((item) => item.action === "STEER"),
          ...approved.filter((item) => item.action !== "STEER"),
        ]);
        // Left out for a player's line: judged already, so it waits its turn.
        for (const item of current)
          if (!admitted.includes(item)) item.action = "QUEUE_NEXT";
        if (!systemAgent && !this.takeSlot(agentId, admitted)) {
          await this.save(agentId, state);
          return;
        }
        return this.reserve(agentId, state, admitted, "followup");
      }
      const ignored = new Set<string>();
      for (const item of current) {
        if (
          busy &&
          item.sessionKey.includes(":chat:") &&
          (action === "QUEUE_NEXT" || action === "DEFER")
        )
          item.reviewAfterRun = true;
        if (action === "DEFER") {
          item.action = "QUEUE_NEXT";
          if (activeTask) item.until = { taskId: activeTask.id };
        } else if (action === "QUEUE_NEXT" || item.deadline || item.idle)
          item.action = "QUEUE_NEXT";
        else for (const key of keysOf(item)) ignored.add(key);
      }
      state.pending = state.pending.filter(
        (item) => !ignored.has(stimulusKey(item)),
      );
      await this.save(agentId, state);
      // Let go by its scores, a text is seen and left: they keep what it said.
      if (decision.rests && ignored.size)
        await this.notifyRead({
          agentId,
          keys: [...ignored],
          sessionKeys: [...new Set(current.map((item) => item.sessionKey))],
        });
      // Continue through all unevaluated batches, including after IGNORE.
    }
  }

  /** Whether a person plays `id`; false when nobody can say. */
  private async played(id: string): Promise<boolean> {
    try {
      return (await this.deps.played?.(id)) ?? false;
    } catch (error) {
      this.warn(error);
      return false;
    }
  }

  /** The sim time of a slowed character's next turn; undefined at full pace. */
  private async slowed(
    agentId: string,
    state?: PerceptionState,
    task?: ActiveTask,
  ): Promise<number | undefined> {
    const settings = this.deps.simulation?.();
    if (!settings) return undefined;
    const pace = state ?? (await this.store.lookup(agentId));
    if (!pace) return undefined;
    return slowedUntil(
      pace,
      settings,
      state ? task : await this.taskStore.lookup(agentId),
      this.deps.clock.time(),
    );
  }

  /**
   * Slowed, what isn't `prompt` waits for their next turn, never judged. The
   * end of an activity never waits: they would stand there, doing nothing.
   * Whether anything changed.
   */
  private async pace(
    agentId: string,
    state: PerceptionState,
    task: ActiveTask | undefined,
    available: readonly PendingItem[],
    now: number,
  ): Promise<boolean> {
    state.playerAt ??= now;
    const notBefore = await this.slowed(agentId, state, task);
    const never = this.deps.simulation?.().slowAfterHours === "never";
    let changed = false;
    for (const item of available) {
      if (item.paced) {
        // Back at full pace, it comes with their next turn, at its old time at
        // the latest.
        if (notBefore === undefined) {
          if (!never) continue;
          unpace(item);
        } else if (item.until?.notBefore !== notBefore)
          item.until = { notBefore };
        else continue;
      } else if (item.action || item.foreseen || item.timestamp > now) continue;
      else if (item.silence) {
        // Looked at in their own next turn at the earliest, and judged then,
        // which is what ends the looking. Nobody wonders at a slowed friend's
        // silence before that friend had a turn.
        let look = notBefore ?? NEVER;
        const turn = await this.slowed(item.sender);
        if (turn !== undefined && turn > now) {
          const { turnAt = NEVER } =
            (await this.store.lookup(item.sender)) ?? {};
          if (turnAt < item.silence.since)
            look = Math.max(look, turn + FIRST_SILENCE_MS);
        }
        if (look <= now) continue;
        item.timestamp = look;
        item.foreseen = true;
      } else if (
        notBefore !== undefined &&
        !item.prompt &&
        !item.deadline &&
        !item.idle
      ) {
        item.paced = true;
        item.action = "QUEUE_NEXT";
        item.until = { notBefore };
      } else continue;
      changed = true;
    }
    return changed;
  }

  /**
   * Whether to hold back a send of theirs into a chat they let go lately, so
   * they decide again. Never while a person or a real need there is newer than
   * their own last line (`spokeAt`). Each one held is logged.
   */
  async holdBack(
    agentId: string,
    sessionKey: string,
    spokeAt: number | null,
  ): Promise<boolean> {
    const chat = formatSessionHeader(sessionKey);
    let held: LetGo | undefined;
    await this.change(
      agentId,
      (state) => {
        const left = state.letGo?.[chat];
        const owed = state.owed?.[chat];
        if (!left || left.until <= this.deps.clock.time() || left.holds <= 0)
          return;
        if (owed !== undefined && (spokeAt === null || spokeAt < owed)) return;
        left.holds -= 1;
        held = left;
      },
      false,
    );
    if (!held) return false;
    const minutes = Math.round((this.deps.clock.time() - held.at) / 60_000);
    this.api?.logger.info(
      `Perception ${agentId}: held back a send ${JSON.stringify({ chat, minutes })}`,
    );
    return true;
  }

  /** What a foreseen stimulus comes to now; undefined when it doesn't happen. */
  private async confirmed(
    agentId: string,
    item: PendingItem,
  ): Promise<Stimulus | undefined> {
    try {
      return await this.deps.confirm?.(agentId, item);
    } catch (error) {
      this.warn(error);
      return undefined;
    }
  }

  /** The look at the phone after this one, should nothing come till then. */
  private nextLook(
    item: PendingItem,
    { messageId, looks }: NonNullable<Stimulus["silence"]>,
  ): PendingItem {
    const since = this.deps.clock.time();
    return {
      id: `silence:${messageId}:${looks + 1}`,
      sessionKey: item.sessionKey,
      sender: item.sender,
      ...(item.senderName ? { senderName: item.senderName } : {}),
      text: item.text,
      timestamp: since + FIRST_SILENCE_MS,
      foreseen: true,
      silence: { messageId, looks: looks + 1, since },
    };
  }

  /**
   * They stopped following a conversation in person: out of it, and everything
   * said there so far goes unheard, as ignored lines do: this batch's, and any
   * still waiting, unless already handed to the brain. Returns what they still
   * heard, or the same batch when they couldn't leave (no longer in it).
   * Attention routing never fails over it.
   */
  private async stopFollowing(
    agentId: string,
    state: PerceptionState,
    bundle: PendingItem[],
    conversation: string,
    talkedOut = false,
  ): Promise<PendingItem[]> {
    let left: false | readonly string[] = false;
    try {
      left =
        (await this.conversations?.tuneOut(agentId, conversation)) ?? false;
    } catch (error) {
      this.warn(error);
    }
    if (!left) return bundle;
    const talking: string[] = [];
    for (const id of left)
      if (id !== agentId && !isUser(id) && !(await this.played(id)))
        talking.push(id);
    if (talkedOut && talking.length)
      state.talkedOut = [
        ...(state.talkedOut ?? []),
        { with: talking, at: this.deps.clock.time() },
      ].slice(-4);
    state.tunedOut = [
      ...(state.tunedOut ?? []).filter(
        (entry) => entry.conversation !== conversation,
      ),
      { conversation, at: this.deps.clock.time() },
    ].slice(-8);
    const handedOver = inCustody(state);
    const gone = new Set(
      [...bundle, ...state.pending]
        .filter(
          (item) =>
            unheard(state, item) &&
            !keysOf(item).some((key) => handedOver.has(key)),
        )
        .flatMap(keysOf),
    );
    state.pending = state.pending.filter(
      (item) => !gone.has(stimulusKey(item)),
    );
    return bundle.filter((item) => !gone.has(stimulusKey(item)));
  }

  /**
   * `agentId` decided to answer `items`: until their turn ends (or
   * REPLYING_TTL_MS passes, should it never start), others in those group
   * conversations are told someone is about to reply.
   */
  private noteReplying(agentId: string, items: readonly PendingItem[]): void {
    const until = Date.now() + REPLYING_TTL_MS;
    for (const item of items) {
      const conversation = groupConversation(item.sessionKey);
      if (!conversation) continue;
      let people = this.replying.get(conversation);
      if (!people)
        this.replying.set(conversation, (people = new Map<string, number>()));
      people.set(agentId, until);
    }
  }

  /** `agentId` reacted to `items`: counts towards conversationFatigue. */
  private noteReplied(agentId: string, items: readonly PendingItem[]): void {
    const now = this.deps.clock.time();
    const seen = new Set<string>();
    for (const item of items) {
      const conversation = groupConversation(item.sessionKey);
      if (!conversation || seen.has(conversation)) continue;
      seen.add(conversation);
      let people = this.replied.get(conversation);
      if (!people)
        this.replied.set(conversation, (people = new Map<string, number[]>()));
      people.set(agentId, [...(people.get(agentId) ?? []), now]);
    }
  }

  /**
   * How often `agentId` reacted within conversationFatigue.windowMs, by the
   * bundle's session keys (group conversations they reacted in only).
   */
  private ownReplies(
    agentId: string,
    items: readonly PendingItem[],
  ): Record<string, number> {
    const since =
      this.deps.clock.time() - this.config.conversationFatigue.windowMs;
    const counts: Record<string, number> = {};
    for (const item of items) {
      const conversation = groupConversation(item.sessionKey);
      const people = conversation && this.replied.get(conversation);
      const times = people && people.get(agentId);
      if (!people || !times || item.sessionKey in counts) continue;
      const recent = times.filter((at) => at > since);
      if (recent.length) people.set(agentId, recent);
      else people.delete(agentId);
      if (!people.size) this.replied.delete(conversation);
      if (recent.length) counts[item.sessionKey] = recent.length;
    }
    return counts;
  }

  /** How many others are about to reply, by the bundle's session keys. */
  private othersReplying(
    agentId: string,
    items: readonly PendingItem[],
  ): Record<string, number> {
    const now = Date.now();
    const counts: Record<string, number> = {};
    for (const item of items) {
      const conversation = groupConversation(item.sessionKey);
      const people = conversation && this.replying.get(conversation);
      if (!people || item.sessionKey in counts) continue;
      let others = 0;
      for (const [id, until] of people) {
        if (until <= now) people.delete(id);
        else if (id !== agentId) others++;
      }
      if (!people.size) this.replying.delete(conversation);
      if (others) counts[item.sessionKey] = others;
    }
    return counts;
  }

  /**
   * Gives each line in `happened` the timing of a reaction already scheduled in
   * its conversation face to face (an idle wake waiting out its delay), so it
   * is heard with that reaction rather than judged on its own. Returns how many
   * lines joined. Foreseen lines and deadlines are judged as ever.
   *
   * A line that waits because they are slowed (`paced`) is no reaction. Live,
   * Sensei walked up to three slowed characters in a café, and what Sensei said
   * joined such a line and waited the hour with it (2027-01-02). Nor does a
   * person's line join a reaction timed as among characters only, which can be
   * minutes off: it is judged, and answered at a person's pace. Of several
   * reactions there, a line joins the soonest.
   */
  private async joinScheduled(
    agentId: string,
    available: readonly PendingItem[],
    happened: readonly PendingItem[],
  ): Promise<number> {
    const now = this.deps.clock.time();
    const scheduled = new Map<string, NonNullable<PendingItem["until"]>>();
    for (const item of available)
      if (
        item.action === "QUEUE_NEXT" &&
        !item.paced &&
        item.until?.notBefore !== undefined &&
        item.until.notBefore > now &&
        item.until.notBefore <
          (scheduled.get(item.sessionKey)?.notBefore ?? Infinity)
      )
        scheduled.set(item.sessionKey, item.until);
    if (!scheduled.size) return 0;
    let joined = 0;
    for (const item of happened) {
      const until = scheduled.get(item.sessionKey);
      if (!until || item.foreseen || item.deadline) continue;
      if (
        until.unattended &&
        (item.byPlayer ||
          isOutsider(item.sender) ||
          (await this.played(item.sender)))
      )
        continue;
      if (!(await this.deps.realtime?.(agentId, item))) continue;
      item.action = "QUEUE_NEXT";
      item.until = { ...until };
      joined++;
    }
    return joined;
  }

  /**
   * Someone waiting for the floor with nothing of their reply said yet takes in
   * what others say there before they speak, as people in a conversation do:
   * the queued line is dropped (the steer interrupts the send) and the brain
   * answers what was said meanwhile, or says nothing. Without this, several
   * people who each composed a reply to one line all said it, in turn, after
   * the talk had moved on. At most MAX_RECONSIDERATIONS per brain run, so a
   * lively room cannot keep someone recomposing forever; after that the model
   * judges as usual.
   */
  private reconsiders(
    agentId: string,
    state: PerceptionState,
    fresh: readonly PendingItem[],
  ): boolean {
    const run = state.brainRun;
    const speech = this.speech?.current(agentId);
    if (
      !run ||
      !speech?.sessionKey ||
      speech.medium !== "speaking" ||
      speech.state !== "waiting_for_floor" ||
      speech.said.length > 0 ||
      !fresh.length ||
      !fresh.every(
        (item) => item.sessionKey === speech.sessionKey && !item.deadline,
      )
    )
      return false;
    const seen = this.reconsidered.get(agentId);
    const count = seen?.run === run ? seen.count : 0;
    if (count >= MAX_RECONSIDERATIONS) return false;
    this.reconsidered.set(agentId, { run, count: count + 1 });
    return true;
  }

  private async classify(
    agentId: string,
    state: PerceptionState,
    task: ActiveTask | undefined,
    bundle: PendingItem[],
    busy: boolean,
    queuedReview = false,
  ): Promise<AttentionDecision & DecisionTrace> {
    // With no judgment to go on, a group chat can wait for the activity to end
    // and anything else for the next turn; none is worth breaking into one.
    const fallback = bundle.every((item) =>
      item.sessionKey.includes(":chat:group:"),
    )
      ? "DEFER"
      : "QUEUE_NEXT";
    const silence = bundle.find((item) => item.silence)?.silence;
    const admit = (note: string) =>
      ({
        // With no judgment to go on, nobody chases an answer.
        action: silence ? "IGNORE" : fallback,
        delayMs: 0,
        source: "fallback",
        note,
      }) as const;
    const assemble = this.deps.assembleDecisionContext;
    const api = this.api;
    const evaluate =
      this.deps.evaluateDecision ??
      (api?.runtime.decisions
        ? (
            batch: DecisionBatch,
            opts: Parameters<DecisionRuntimeV1["evaluate"]>[1],
          ) => api.runtime.decisions.evaluate(batch, opts)
        : undefined);
    if (!assemble || !evaluate) return admit("no decision runtime");
    const timeout = new AbortController();
    const signal = AbortSignal.any([this.lifetime.signal, timeout.signal]);
    const timer = setTimeout(
      () =>
        timeout.abort(
          new DOMException(
            "Perception decision deadline exceeded",
            "TimeoutError",
          ),
        ),
      this.config.decisionTimeoutMs,
    );
    const question = busy ? "attention_allocation" : "wake_decision";
    let onAbort: (() => void) | undefined;
    try {
      const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () =>
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new Error("Decision cancelled"),
          );
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      let anchors: number[] = [];
      /** The conversation `still_following` asked about, if it was asked. */
      let quietIn: string | undefined;
      /** How long they have been in it, in sim minutes, when known. */
      let minutesIn: number | undefined;
      /** How long they have said nothing there, in sim minutes, when known. */
      let quietMinutes: number | undefined;
      let reply: ReplyFacts | undefined;
      const work = async (): Promise<DecisionOutcome> => {
        const speech = busy ? this.speech?.current(agentId) : undefined;
        const { reply: facts, ...batch } = await assemble(agentId, {
          activeTask: task,
          brainStatus: busy ? "busy_thinking" : "idle",
          brainContext: state.brainContext,
          queuedReview,
          ...(speech ? { currentSpeech: speech } : {}),
          ...(() => {
            const others = this.othersReplying(agentId, bundle);
            return Object.keys(others).length ? { othersReplying: others } : {};
          })(),
          ...(() => {
            const own = this.ownReplies(agentId, bundle);
            return Object.keys(own).length ? { ownReplies: own } : {};
          })(),
          incomingBundle: bundle,
          pendingQueue: state.pending
            .filter(
              (item) =>
                !bundle.some(
                  (incoming) => stimulusKey(incoming) === stimulusKey(item),
                ) &&
                (item.action ||
                  state.deliveries?.some((delivery) =>
                    delivery.keys.includes(stimulusKey(item)),
                  )),
            )
            .slice(-16),
          signal,
        });
        signal.throwIfAborted();
        reply = facts;
        quietIn = batch.questions.still_following
          ? quietConversationOf(batch)
          : undefined;
        const asked = (batch.state as { quietIn?: { minutesIn?: unknown } })
          .quietIn?.minutesIn;
        minutesIn = typeof asked === "number" ? asked : undefined;
        const quiet = (batch.state as { quietIn?: { quietMinutes?: unknown } })
          .quietIn?.quietMinutes;
        quietMinutes = typeof quiet === "number" ? quiet : undefined;
        const latency = batch.questions.response_latency;
        if (latency?.type === "score") {
          const parsed = LATENCY_ANCHORS.safeParse(latency.criteria);
          if (parsed.success)
            anchors = parsed.data.map((level) => level.minutes);
        }
        return evaluate(batch, {
          agentId,
          purpose: `perception.${question}`,
          rubricVersion: RUBRIC_VERSION,
          timeoutMs: this.config.decisionTimeoutMs,
          signal,
        });
      };
      const outcome = await Promise.race([work(), aborted]);
      const following =
        outcome.status === "ok"
          ? outcome.result.answers.still_following
          : undefined;
      const about = bundle.find((item) => item.silence) ?? bundle[0];
      const verdict = (): AttentionDecision & DecisionTrace => {
        if (reply) {
          if (outcome.status !== "ok") {
            this.warn(
              `Decision unavailable: ${outcome.reason}; falling back to ${fallback}`,
            );
            return admit(`decision unavailable: ${outcome.reason}`);
          }
          return (
            this.weigh(reply, outcome.result.answers, task, about) ??
            admit("unusable scores")
          );
        }
        const answer =
          outcome.status === "ok"
            ? outcome.result.answers[question]
            : undefined;
        if (answer?.type !== "choice") {
          if (outcome.status !== "ok") {
            this.warn(
              `Decision unavailable: ${outcome.reason}; falling back to ${fallback}`,
            );
            return admit(`decision unavailable: ${outcome.reason}`);
          }
          return admit(`no choice answer to ${question}`);
        }
        const { choice } = answer;
        const model = {
          source: "model",
          choice,
        } as const;
        if (choice === "IGNORE")
          return { action: "IGNORE", delayMs: 0, ...model };
        if (choice === "DEFER")
          return { action: "DEFER", delayMs: 0, ...model };
        if (busy && choice === "QUEUE_NEXT")
          return { action: "QUEUE_NEXT", delayMs: 0, ...model };
        if (busy && choice === "STEER")
          return { action: "STEER", delayMs: 0, ...model };
        const latency =
          outcome.status === "ok"
            ? outcome.result.answers.response_latency
            : undefined;
        if (!busy && choice === "WAKE" && queuedReview)
          return { action: "STEER", delayMs: 0, ...model };
        if (!busy && choice === "WAKE" && latency?.type === "score")
          return {
            action: "STEER",
            delayMs: latencyMs(latency.score, anchors),
            ...model,
            latencyScore: latency.score,
          };
        return admit(`unusable answer ${choice} to ${question}`);
      };
      const result = verdict();
      // Waking for these very lines means they still follow them; otherwise
      // tuning out holds for that conversation, whatever the main answer.
      const wholly = bundle.every(
        (item) => formatSessionHeader(item.sessionKey) === quietIn,
      );
      if (
        quietIn &&
        result.source === "model" &&
        (await this.talkedOut(agentId, quietIn, minutesIn, bundle))
      )
        return {
          ...result,
          ...(wholly ? { action: "IGNORE" as const, delayMs: 0 } : {}),
          tunedOut: quietIn,
          talkedOut: true,
          note: "talked long enough among characters",
        };
      // Characters talking past a person who stopped answering wait for them.
      if (
        result.source === "model" &&
        result.action !== "IGNORE" &&
        result.action !== "DEFER" &&
        (await this.waitingForPerson(agentId, bundle))
      )
        return {
          ...result,
          action: "IGNORE" as const,
          delayMs: 0,
          waitingForPerson: true,
          note: "waiting for the person there to answer",
        };
      // Just spoken there (or just joined), they are still in it: drifting
      // out comes after falling quiet. Live: Plana left 4 seconds after her
      // own line, on an action of Arona's that didn't name her (2026-12-24).
      const justSpoke =
        quietMinutes !== undefined &&
        quietMinutes < this.config.driftAfterQuietMinutes;
      return quietIn &&
        following?.type === "choice" &&
        following.choice === "TUNED_OUT" &&
        !justSpoke &&
        !(wholly && result.action === "STEER")
        ? { ...result, tunedOut: quietIn }
        : result;
    } catch (error) {
      this.assertCurrent(); // Disposal is cancellation, never a fallback brain turn.
      this.warn(error);
      return admit(String(error));
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  /** What a private text's scores come to (`reply-score.ts`). */
  private weigh(
    facts: ReplyFacts,
    answers: Readonly<Record<string, DecisionAnswer>>,
    task: ActiveTask | undefined,
    { sessionKey, silence }: Stimulus,
  ): (AttentionDecision & DecisionTrace) | undefined {
    const scores = Object.fromEntries(
      Object.entries(answers).flatMap(([name, answer]) =>
        answer.type === "choice" ? [[name, answer.choice]] : [],
      ),
    );
    const now = this.deps.clock.time();
    const trace = {
      source: "model",
      note: JSON.stringify({
        chat: formatSessionHeader(sessionKey),
        ...scores,
        habit: facts.habit,
        ...facts.counts,
      }),
    } as const;
    if (facts.about === "silence") {
      if (!silence) return undefined;
      const minutes = patience(scores, facts, silence.looks);
      if (minutes === undefined)
        return { action: "IGNORE", delayMs: 0, choice: "LEAVE_IT", ...trace };
      // Hands full or asleep, they look once what they are doing is over.
      const busyHands = scores.free === "NO" || facts.counts.asleep;
      const due = silence.since + minutes * 60_000;
      const over = task ? Date.parse(task.endAt) : now;
      const lookAt = busyHands
        ? Math.max(due, over > now ? over : now + FIRST_SILENCE_MS)
        : due;
      return lookAt > now
        ? { action: "QUEUE_NEXT", delayMs: 0, choice: "WAIT", lookAt, ...trace }
        : { action: "STEER", delayMs: 0, choice: "LOOK", ...trace };
    }
    const verdict = weighReply(scores, facts);
    if (!verdict) return undefined;
    const real = scores.need === "ASK" || scores.need === "STUCK";
    const { player, outsider, group } = facts.counts;
    // What a visitor said to them by name is theirs to answer, once admitted.
    const owed =
      real ||
      (player && scores.need !== "NOTHING") ||
      (outsider && group?.named && verdict.when !== "rest")
        ? { owed: true }
        : {};
    if (verdict.when === "rest")
      return {
        action: "IGNORE",
        delayMs: 0,
        choice: "REST",
        rests: true,
        // Nothing from a person, nothing real and no desk they hold is shut.
        ...(real || player || outsider || scores.duty === "YES"
          ? {}
          : {
              closes: {
                ms: facts.weights.closed * 60_000,
                holds: facts.weights.holds,
              },
            }),
        ...owed,
        ...trace,
      };
    // With nothing to wait for the end of, a break is now.
    if (verdict.when === "break")
      return task && Date.parse(task.endAt) > now
        ? { action: "DEFER", delayMs: 0, choice: "BREAK", ...owed, ...trace }
        : { action: "STEER", delayMs: 0, choice: "BREAK", ...owed, ...trace };
    if (verdict.when !== "now" && verdict.when !== "later") return undefined;
    return {
      action: "STEER",
      delayMs: Math.round(verdict.minutes * 60_000),
      choice: verdict.when.toUpperCase(),
      ...owed,
      ...trace,
    };
  }

  /**
   * How badly a character wants in, about to speak while someone else has the
   * floor. Their own impulse, not a stimulus: asked outside the attention lock,
   * and never recorded as attention. Anything unusable is the next pause, never
   * a cut-in.
   */
  async judgeSpeech(
    agentId: string,
    facts: SpeechFacts,
  ): Promise<SpeechJudgment> {
    const decide = (
      judgment: SpeechJudgment,
      source: "model" | "fallback",
      note?: string,
    ): SpeechJudgment => {
      this.api?.logger.info(
        `Perception ${agentId}: speech -> ${judgment.floor} (${source})${note ? ` note=${JSON.stringify(note)}` : ""}`,
      );
      return judgment;
    };
    const ordinary: SpeechJudgment = { floor: "NEXT" };
    const assemble = this.deps.assembleDecisionContext;
    const api = this.api;
    const evaluate =
      this.deps.evaluateDecision ??
      (api?.runtime.decisions
        ? (
            batch: DecisionBatch,
            opts: Parameters<DecisionRuntimeV1["evaluate"]>[1],
          ) => api.runtime.decisions.evaluate(batch, opts)
        : undefined);
    if (!assemble || !evaluate)
      return decide(ordinary, "fallback", "no decision runtime");
    const deadline = deadlineSignal(this.config.decisionTimeoutMs, [
      this.lifetime.signal,
    ]);
    const { signal } = deadline;
    try {
      const [state, task] = await Promise.all([
        this.store.lookup(agentId),
        this.taskStore.lookup(agentId),
      ]);
      const speech = this.speech?.current(agentId);
      const batch = await assemble(agentId, {
        activeTask: task,
        brainStatus: "busy_thinking",
        brainContext: state?.brainContext,
        ...(speech ? { currentSpeech: speech } : {}),
        incomingBundle: [],
        pendingQueue: [],
        speech: facts,
        signal,
      });
      const outcome = await evaluate(batch, {
        agentId,
        purpose: "perception.speech",
        rubricVersion: RUBRIC_VERSION,
        timeoutMs: this.config.decisionTimeoutMs,
        signal,
      });
      if (outcome.status !== "ok")
        return decide(ordinary, "fallback", outcome.reason);
      const { floor } = outcome.result.answers;
      const choice =
        floor?.type === "choice"
          ? FLOOR_CHOICES.find((option) => option === floor.choice)
          : undefined;
      return choice
        ? decide({ floor: choice }, "model")
        : decide(ordinary, "fallback", "unusable answer");
    } catch (error) {
      this.assertCurrent();
      return decide(ordinary, "fallback", String(error));
    } finally {
      deadline.dispose();
    }
  }

  /** The unread item this message continues, if the sender is mid-burst. */
  private burstFor(
    state: PerceptionState,
    stimulus: Stimulus,
  ): PendingItem | undefined {
    if (!isChatLine(stimulus)) return undefined;
    const last = state.pending.findLast(
      (item) => item.sessionKey === stimulus.sessionKey && !item.silence,
    );
    if (
      !last ||
      last.sender !== stimulus.sender ||
      last.reviewAfterRun ||
      inCustody(state).has(stimulusKey(last)) ||
      stimulus.timestamp - (last.burstAt ?? last.timestamp) > BURST_WINDOW_MS ||
      last.text.length + stimulus.text.length >= this.config.maxBatchChars
    )
      return undefined;
    return last;
  }

  /** Read each time: Settings can change it while characters wait. */
  private brainLimit(): number {
    return this.slots.limit(this.config.maxConcurrentBrains);
  }

  /**
   * False when every brain slot is taken. What was admitted stays approved and
   * unreserved, so the turn built when their slot opens can include it.
   */
  private takeSlot(agentId: string, admitted: PendingItem[]): boolean {
    const onGrant = (): void => {
      const host = this.host();
      inBackground(
        host.deps.api,
        async () => {
          try {
            await host.drain(agentId);
          } finally {
            // Nothing to hand over after all: stale, paused or sent offstage.
            if (!this.slots.isDispatching(agentId))
              this.slots.release(agentId, this.brainLimit());
          }
        },
        (error) => {
          host.warn(error);
        },
      );
    };
    const held = this.slots.acquire(
      agentId,
      this.brainLimit(),
      onGrant,
      this.slots.playersFirst(this.config.answerPlayersFirst)
        ? headStartMs(admitted)
        : 0,
    );
    if (!held) for (const item of admitted) item.action ??= "QUEUE_NEXT";
    return held;
  }

  /**
   * What the character should do about what reaches them, said with it: a
   * missing or ended activity calls for choosing one (`task-lifecycle`). Busy,
   * they get nothing: told when to stay longer, two busy turns in three did
   * (v4). How to talk face to face is the tools' to say. Chosen from their
   * state here, where the delivery is written, and inlined whole: no marker in
   * the text selects anything. A steer adds only what its turn was not given
   * yet.
   */
  private async guidanceFor(
    agentId: string,
    state: PerceptionState,
    mode: PerceptionDelivery["mode"],
  ): Promise<Guidance | undefined> {
    // Called once a brain slot is taken and before the turn is dispatched:
    // a throw here would strand the slot, so a failure costs only the
    // guidance.
    try {
      return await this.chooseGuidance(agentId, state, mode);
    } catch (error: unknown) {
      this.warn(error);
      return undefined;
    }
  }

  private async chooseGuidance(
    agentId: string,
    state: PerceptionState,
    mode: PerceptionDelivery["mode"],
  ): Promise<Guidance | undefined> {
    // The console has no activity in the world to choose.
    if (
      this.deps.api?.runtime.config.current().agents?.defaults?.systemAgent
        ?.agentId === agentId
    )
      return undefined;
    const skills = GUIDANCE;
    const now = this.deps.clock.time();
    const task = await this.taskStore.lookup(agentId);
    const needsActivity = !task || Date.parse(task.endAt) <= now;
    const given = new Set(
      mode === "steer"
        ? [
            ...(state.guidance ?? []),
            ...[...(state.deliveries ?? []), ...(state.carried ?? [])].flatMap(
              (delivery) => delivery.guidance ?? [],
            ),
          ]
        : [],
    );
    const names = (needsActivity ? [skills.lifecycle] : []).filter(
      (name) => !given.has(name),
    );
    if (!names.length) return undefined;
    return {
      names,
      text: names.map((name) => this.text.body(name, { agentId })).join("\n\n"),
    };
  }

  private deliveryOf(
    agentId: string,
    bundle: PendingItem[],
    mode: PerceptionDelivery["mode"],
    guidance?: Guidance,
  ): PerceptionDelivery {
    const keys = bundle.flatMap(keysOf);
    const sessionKeys = [
      ...new Set(
        bundle
          .filter(
            (item) => !item.deadline && item.sessionKey.includes(":chat:"),
          )
          .map((item) => item.sessionKey),
      ),
    ];
    return {
      id: createHash("sha256")
        .update(JSON.stringify([agentId, [...keys].sort()]))
        .digest("hex"),
      agentId,
      mode,
      keys,
      ids: bundle.map((item) => item.id),
      sessionKeys,
      ...(bundle.length && bundle.every((item) => item.nudge === true)
        ? { nudge: true }
        : {}),
      ...(guidance?.names.length ? { guidance: [...guidance.names] } : {}),
      message: formatDeliveryMessage(
        bundle,
        this.deps.clock.time(),
        guidance?.text,
      ),
    };
  }

  /**
   * Steering lands at the next tool boundary. Mid-speech, that boundary is the
   * open send_message, so the steer goes back with its result: stopped first
   * and handed to the host after, the turn's next model call started before the
   * steer arrived, and the brain typed on blind until its next tool call. False
   * when no send is under way to carry it. It is taken in once a model call
   * reading it completes (`thought`).
   */
  private carry(
    agentId: string,
    state: PerceptionState,
    bundle: PendingItem[],
    guidance?: Guidance,
  ): boolean {
    const delivery = this.deliveryOf(agentId, bundle, "steer", guidance);
    const carried = this.speech?.interrupt(agentId, {
      message: delivery.message,
      atPause: bundle.every((item) => item.atPause),
    });
    if (!carried) return false;
    state.carried = [...(state.carried ?? []), delivery];
    return true;
  }

  /**
   * A model call began, reading whatever an interrupted send handed back: the
   * sender sees it read. Must not block the call.
   */
  async thinking(agentId: string): Promise<void> {
    const shown: PerceptionDelivery[] = [];
    await this.change(
      agentId,
      (state) => {
        for (const delivery of state.carried ?? []) {
          if (delivery.shown) continue;
          delivery.shown = true;
          shown.push(delivery);
        }
      },
      false,
    );
    for (const delivery of shown) await this.notifyRead(delivery);
  }

  /** A model call completed: what it was handed is taken in. */
  async thought(agentId: string): Promise<void> {
    const unread: PerceptionDelivery[] = [];
    await this.change(
      agentId,
      (state) => {
        if (!state.carried?.length) return;
        for (const delivery of state.carried) {
          this.adopt(state, delivery);
          if (!delivery.shown) unread.push(delivery);
        }
        delete state.carried;
      },
      false,
    );
    for (const delivery of unread) await this.notifyRead(delivery);
  }

  /** The brain has it: done waiting, and part of what it is thinking about. */
  private adopt(state: PerceptionState, delivery: PerceptionDelivery): void {
    state.pending = state.pending.filter(
      (item) => !delivery.keys.includes(stimulusKey(item)),
    );
    if (state.deliveries)
      state.deliveries = state.deliveries.filter(
        (item) => item.id !== delivery.id,
      );
    // Bridges adoption to the native start event; steering preserves the
    // existing run ID. Never label a turn with its source message ID.
    state.brainRun ??= "external";
    const steer = delivery.mode === "steer";
    if (!steer) state.turnAt = this.deps.clock.time();
    state.guidance = [
      ...new Set([
        ...(steer ? (state.guidance ?? []) : []),
        ...(delivery.guidance ?? []),
      ]),
    ];
    state.brainKeys = [
      ...(steer ? (state.brainKeys ?? []) : []),
      ...delivery.keys,
    ];
    state.brainChats = [
      ...new Set([
        ...(steer ? (state.brainChats ?? []) : []),
        ...(delivery.sessionKeys ?? []),
      ]),
    ];
    // Anything else steered in is something to answer.
    if (delivery.nudge === true && (!steer || state.brainNudge === true))
      state.brainNudge = true;
    else delete state.brainNudge;
    state.brainContext = (
      delivery.mode === "steer"
        ? `${state.brainContext ?? ""}\n${delivery.message}`
        : delivery.message
    ).slice(-this.config.maxBatchChars);
  }

  private async reserve(
    agentId: string,
    state: PerceptionState,
    bundle: PendingItem[],
    mode: PerceptionDelivery["mode"],
  ): Promise<PerceptionDelivery> {
    try {
      const delivery = this.deliveryOf(
        agentId,
        bundle,
        mode,
        await this.guidanceFor(agentId, state, mode),
      );
      if (mode === "followup") {
        // A new turn: its first build needs this message's embedding, so start
        // it now rather than after the run begins.
        try {
          this.deps.warm?.(agentId, delivery.message);
        } catch (error: unknown) {
          this.warn(error);
        }
        void this.deps.prepare?.(delivery, this.lifetime.signal);
        this.slots.dispatch(agentId);
      } else steerCustody().set(delivery.id, new AbortController());
      state.deliveries = [...(state.deliveries ?? []), delivery];
      // What is handed over is theirs to answer after all.
      for (const item of bundle)
        delete state.letGo?.[formatSessionHeader(item.sessionKey)];
      // One look, and if still nothing comes, a later one: planned as this one
      // is handed over, so it never comes due while this one waits for a slot.
      for (const item of bundle) {
        if (!item.silence) continue;
        const later = this.nextLook(item, item.silence);
        // There already when this look had to be handed over again.
        state.pending = state.pending.filter(
          (entry) => stimulusKey(entry) !== stimulusKey(later),
        );
        state.pending.push(later);
      }
      await this.save(agentId, state);
      return delivery;
    } catch (error) {
      // `submit` gives a new turn's slot back; it never runs now. A new turn
      // only starts with no other dispatch of theirs, so the slot is this
      // one's (a steer holds none).
      if (mode === "followup") {
        this.deps.turnOver?.(agentId);
        this.slots.release(agentId, this.brainLimit());
      }
      throw error;
    }
  }

  /** Wait for adoption or deferred custody, not for the whole character turn. */
  private submit(delivery: PerceptionDelivery): Promise<void> {
    // Its run outlives the caller: the host hands it over.
    const host = this.host();
    if (host !== this) return host.submit(delivery);
    return new Promise((resolve, reject) => {
      let adopted = false;
      let deferred = false;
      let failed = false;
      // Only a steer has one; aborted once its turn ended without it (`ended`).
      const custody =
        delivery.mode === "steer" ? steerCustody().get(delivery.id) : undefined;
      const takenBack = (): boolean => custody?.signal.aborted === true;
      const fail = async (
        error: unknown,
        uncertain: boolean,
      ): Promise<void> => {
        if (takenBack()) {
          resolve();
          return;
        }
        this.warn(error);
        if (adopted || failed) return;
        failed = true;
        // This registration's runtime is gone: the next hand-off goes through
        // another.
        if (runtimeGone(error)) this.deps.forgetHost?.();
        try {
          await this.change(
            delivery.agentId,
            (state) => {
              if (!state.deliveries?.some((item) => item.id === delivery.id))
                return;
              state.stopped = true;
              if (!uncertain) {
                if (delivery.mode === "followup")
                  this.deps.turnOver?.(delivery.agentId);
                state.deliveries = state.deliveries?.filter(
                  (item) => item.id !== delivery.id,
                );
              }
            },
            false,
          );
        } finally {
          reject(error instanceof Error ? error : new Error(String(error)));
          if (uncertain) this.settleLater(delivery);
        }
      };
      const reportFailure = (error: unknown, uncertain = true): void => {
        void fail(error, uncertain).catch((failure: unknown) =>
          this.warn(failure),
        );
      };
      const lifecycle: NonNullable<GetReplyOptions["turnAdoptionLifecycle"]> = {
        admission: "exclusive",
        ownerKey: delivery.id,
        ...(custody ? { abortSignal: custody.signal } : {}),
        onAdopted: async () => {
          let held = false;
          await this.change(
            delivery.agentId,
            (state) => {
              if (!state.deliveries?.some((item) => item.id === delivery.id))
                return;
              held = true;
              this.adopt(state, delivery);
            },
            false,
          );
          // Adopted just as it was taken back: its turn starts aborted, and
          // its items wait for the next one.
          if (!held && takenBack()) return;
          adopted = true;
          resolve();
          await this.notifyRead(delivery);
          // Inputs can arrive while this reservation waits for adoption. Let
          // Jev assess them now; do not leave urgent arrivals asleep until the
          // newly started brain turn ends. Do not await a second host dispatch
          // from inside the first host's adoption callback.
          this.drainLater(delivery.agentId);
        },
        onDeferred: () => {
          // The host may retain this callback past dispatch's return. Keep our
          // pending copy until onAdopted; return ingress control immediately.
          deferred = true;
          resolve();
          return true;
        },
        onAbandoned: () =>
          reportFailure(
            new Error(`Brain handoff rejected: ${delivery.id}`),
            false,
          ),
        onSettled: () => {
          steerCustody().delete(delivery.id);
          if (!adopted && !failed)
            reportFailure(
              new Error(`Brain handoff unconfirmed: ${delivery.id}`),
            );
        },
      };
      // Start outside the state lock, and observe the full dispatch promise even
      // after ingress has returned. Errors after adoption must never replay tools.
      inBackground(
        this.deps.api,
        async () => {
          try {
            this.assertCurrent();
            if (!this.deps.deliver)
              throw new Error("Perception requires a brain delivery adapter");
            // Its turn ended before it could even be sent.
            if (takenBack()) {
              steerCustody().delete(delivery.id);
              resolve();
              return;
            }
            if (delivery.mode === "followup" && this.deps.prepare)
              await this.deps.prepare(delivery, this.lifetime.signal);
            await this.deps.deliver(delivery, lifecycle);
          } finally {
            if (delivery.mode === "followup")
              this.slots.release(delivery.agentId, this.brainLimit());
          }
          if (!adopted && !deferred && !failed) {
            reportFailure(
              new Error(
                `Brain dispatch returned without adoption: ${delivery.id}`,
              ),
            );
          }
        },
        (error) => {
          reportFailure(error);
        },
      );
    });
  }

  /**
   * A hand-off that failed with no answer leaves them stopped, waiting on it.
   * After a while the brain transcript tells, as after a restart (`recover`):
   * what reached the brain is done, and the rest is handed over again. Live, a
   * failed hand-off left a character idle with two lines queued for hours.
   */
  private settleLater(delivery: PerceptionDelivery): void {
    if (!this.deps.adopted) return;
    const timer = setTimeout(() => {
      const host = this.host();
      // No registration stands: the next start's `recover` settles it.
      if (host.lifetime.signal.aborted) return;
      inBackground(
        host.deps.api,
        () => host.settle(delivery),
        (error) => {
          host.warn(error);
        },
      );
    }, this.config.handoffRetryMs);
    timer.unref?.();
  }

  private async settle(failed: PerceptionDelivery): Promise<void> {
    const adopted = this.deps.adopted;
    if (!adopted) return;
    let read: PerceptionDelivery | undefined;
    try {
      await this.change(
        failed.agentId,
        async (state) => {
          // The same attempt: a later hand-off of the same lines has the same
          // id, and is settled by its own end.
          const delivery = state.deliveries?.find(
            (item) =>
              item.id === failed.id &&
              item.mode === failed.mode &&
              item.message === failed.message,
          );
          if (!delivery) return;
          if (await adopted(delivery)) {
            read = delivery;
            const keys = new Set(delivery.keys);
            state.pending = state.pending.filter(
              (item) => !keys.has(stimulusKey(item)),
            );
          } else if (delivery.mode === "followup")
            this.deps.turnOver?.(failed.agentId);
          state.deliveries = state.deliveries?.filter(
            (item) => item !== delivery,
          );
          if (!state.deliveries?.length) {
            delete state.deliveries;
            state.stopped = false;
          }
        },
        false,
      );
    } catch (error) {
      // Still can't tell: later.
      this.warn(error);
      this.settleLater(failed);
      return;
    }
    if (read) await this.notifyRead(read);
    // A hand-off that fails again settles itself again.
    await this.drain(failed.agentId);
  }

  /**
   * Logs and reports one decision, and keeps it for the timeline when the
   * player would want to see it: lines of `heard` (the batch, less what went
   * unheard with a conversation they stopped following) left unread or set
   * aside, or the conversation itself. A failed write is logged and never fails
   * attention routing.
   */
  private async recordDecision(
    agentId: string,
    decision: AttentionDecision & DecisionTrace,
    bundle: readonly PendingItem[],
    busy: boolean,
    task: ActiveTask | undefined,
    heard: readonly PendingItem[] = bundle,
  ): Promise<void> {
    const simTime = this.deps.clock.time();
    let record: PerceptionDecisionRecord | undefined;
    try {
      record = worthKeeping(agentId, decision, heard, task, simTime);
    } catch (error) {
      this.warn(error);
    }
    if (record) {
      try {
        this.decisionStore.record(agentId, record);
      } catch (error) {
        this.warn(error);
      }
    }
    try {
      this.deps.onDecision?.(agentId, decision, record);
    } catch (error) {
      this.warn(error);
    }
    const detail = [
      decision.choice && `choice=${decision.choice}`,
      decision.latencyScore !== undefined &&
        `latencyScore=${decision.latencyScore}`,
      decision.delayMs > 0 &&
        `delay=${Math.round(decision.delayMs / 1000)}s readyAt=${formatSimTime(simTime + decision.delayMs)}`,
      decision.note && `note=${JSON.stringify(decision.note)}`,
      decision.tunedOut && `tunedOut=${decision.tunedOut}`,
    ].filter(Boolean);
    this.api?.logger.info(
      `Perception ${agentId}: ${busy ? "attention_allocation" : "wake_decision"} -> ${decision.action} (${decision.source}) for ${bundle.length} stimuli${detail.length ? ` ${detail.join(" ")}` : ""}`,
    );
  }

  /** The decisions kept for the timeline in a sim-time window, newest first. */
  async decisions(window: DecisionWindow): Promise<RecordedDecision[]> {
    return this.decisionStore.window(window);
  }

  private warn(error: unknown): void {
    this.api?.logger.warn(`Perception: ${String(error)}`);
  }

  dispose(): void {
    this.lifetime.abort();
    this.readListeners.clear();
    this.brainStateListeners.clear();
    for (const cancel of this.debounceTimers.values()) cancel();
    this.debounceTimers.clear();
    this.debounceReadyAt.clear();
    for (const timer of this.readinessTimers.values()) clearTimeout(timer);
    this.readinessTimers.clear();
  }
}
