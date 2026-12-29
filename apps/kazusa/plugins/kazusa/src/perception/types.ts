import { z } from "zod";
export { STIMULUS, type Stimulus } from "../stimulus.ts";

const REACTION_RANGE = (defaults: { minMs: number; maxMs: number }) =>
  z
    .object({
      minMs: z.number().int().min(0).max(3_600_000).default(defaults.minMs),
      maxMs: z.number().int().min(0).max(3_600_000).default(defaults.maxMs),
    })
    .refine(({ minMs, maxMs }) => minMs <= maxMs, "minMs must not exceed maxMs")
    .prefault({});

/** A reaction delay drawn evenly from `range`. */
export function reactionMs(
  range: { readonly minMs: number; readonly maxMs: number },
  random: () => number = Math.random,
): number {
  return Math.round(range.minMs + (range.maxMs - range.minMs) * random());
}

export const PERCEPTION_CONFIG = z.object({
  maxModelCalls: z.number().int().min(1).max(100).default(6),
  maxToolCalls: z.number().int().min(1).max(100).default(12),
  /** Time in model calls; waiting on a tool (typing, the floor) is not. */
  maxThinkingSeconds: z.number().int().min(1).max(3600).default(180),
  /** The system agent's jobs are projects, not one character's reaction. */
  systemAgent: z
    .object({
      maxModelCalls: z.number().int().min(1).max(2000).default(500),
      maxToolCalls: z.number().int().min(1).max(4000).default(1000),
      maxThinkingSeconds: z.number().int().min(1).max(14_400).default(7200),
      /** Fresh runs `continue_work` may ask for before a person must speak. */
      maxContinuations: z.number().int().min(0).max(500).default(40),
    })
    .prefault({}),
  /**
   * Brains starting to think at once, across the cast. Others wait for a slot,
   * and what reaches them meanwhile joins the one turn they then take.
   */
  maxConcurrentBrains: z.number().int().min(1).max(200).default(16),
  /** Whoever is answering a player goes ahead in that line. */
  answerPlayersFirst: z.boolean().default(true),
  coalesceWindowMs: z.number().int().min(0).max(60_000).default(10_000),
  /**
   * Sim time a line heard mid-turn waits for what follows it, then is judged
   * together with everything heard by then. 0 judges each as it comes.
   */
  midTurnGatherMs: z.number().int().min(0).max(60_000).default(10_000),
  /**
   * Minutes in a conversation with only characters in it (no person there
   * listening) after which they leave it, whatever the model says: two who name
   * each other in every line otherwise argue in circles for an hour. 0 never.
   */
  longTalkMinutes: z
    .number()
    .int()
    .min(0)
    .max(24 * 60)
    .default(30),
  /**
   * Sim minutes someone talked out of a conversation among characters
   * (`longTalkMinutes`) leaves what those characters say in person unheard,
   * unless a person speaks. 0: they can be drawn straight back in.
   */
  talkedOutRestMinutes: z
    .number()
    .int()
    .min(0)
    .max(24 * 60)
    .default(30),
  /**
   * Turns characters may take in a conversation in person since a person there
   * last spoke before they wait for that person, rather than answer each
   * other's lines; at least one more than the characters there. 0 never. Live:
   * Plana and Arona took 11 turns in two minutes after Sensei's last line,
   * Plana asking the same thing four times (2026-12-25).
   */
  waitForPersonTurns: z.number().int().min(0).max(100).default(4),
  /**
   * Sim minutes after their own last line in a conversation in person (or their
   * joining it) before the model may have them drift out: people drift out
   * after falling quiet, not mid-exchange. 0 any time.
   */
  driftAfterQuietMinutes: z.number().int().min(0).max(60).default(3),
  maxBatchSize: z.number().int().min(1).max(100).default(16),
  maxBatchChars: z.number().int().min(32_000).max(256_000).default(48_000),
  /** Up to a minute, the decision runtime's own limit (`decisions/direct.ts`). */
  decisionTimeoutMs: z.number().int().min(1).max(60_000).default(30_000),
  /**
   * Sim time after which an unread line of an in-person conversation is moot:
   * the talk has moved on, as it would for anyone who wasn't listening. The
   * newest line of each conversation always stays. 0 keeps every line.
   */
  staleChatterMs: z.number().int().min(0).max(86_400_000).default(120_000),
  /** Longest real wait between readiness checks for delayed attention. */
  readinessPollMs: z.number().int().min(10).max(60_000).default(30_000),
  /**
   * Real time before a hand-off that failed with no answer is settled from the
   * brain transcript and, if the brain never got it, handed over again.
   */
  handoffRetryMs: z.number().int().min(0).max(600_000).default(30_000),
  /**
   * Sim time an idle character takes to react to lines they chose to attend to,
   * drawn evenly from each range: nobody answers the instant a line ends. In
   * person it is the whole delay (the latency answer is a phone-check delay and
   * does not apply there): `inPerson` with a person in the conversation,
   * `unattended` among characters only, who need not keep a person's pace and
   * cost a model call per line; otherwise (`remote`) a floor under that delay.
   * Automatic wakes (the console, task check-ins) and busy characters are not
   * delayed. 0..0 reacts at once.
   */
  reactionDelayMs: z
    .object({
      inPerson: REACTION_RANGE({ minMs: 4_000, maxMs: 12_000 }),
      unattended: REACTION_RANGE({ minMs: 10_000, maxMs: 30_000 }),
      remote: REACTION_RANGE({ minMs: 15_000, maxMs: 45_000 }),
    })
    .prefault({}),
  /**
   * The reaction delay grows with the characters in the conversation (people
   * playing in it are not counted): each one beyond two adds
   * `perExtraCharacter` of it, up to `max` times. With many characters
   * listening the quickest would otherwise answer sooner than one listener
   * does, and a slower group lets the first reply land before the rest react.
   */
  groupReactionScale: z
    .object({
      perExtraCharacter: z.number().min(0).max(10).default(0.5),
      max: z.number().min(1).max(20).default(3),
    })
    .prefault({}),
  /**
   * In person, conversations tire: each time a character reacted there within
   * `windowMs` (sim time) multiplies their next reaction delay by `perReply`,
   * up to `max` times, so a conversation nobody plays in trails off instead of
   * running forever. With a person in it, gently (`attended`): a quick
   * back-and-forth slows a little, never so much they seem not to listen. The
   * same count is shown to the decision as `youReplied`.
   */
  conversationFatigue: z
    .object({
      windowMs: z.number().int().min(0).max(86_400_000).default(900_000),
      perReply: z.number().min(1).max(10).default(1.5),
      max: z.number().min(1).max(100).default(8),
      attended: z
        .object({
          perReply: z.number().min(1).max(10).default(1.2),
          max: z.number().min(1).max(100).default(2),
        })
        .prefault({}),
    })
    .prefault({}),
});

/** How many times the reaction delay `replies` recent reactions make it. */
export function fatigueScale(
  replies: number,
  fatigue: { readonly perReply: number; readonly max: number },
): number {
  return Math.min(fatigue.max, fatigue.perReply ** replies);
}

/** How many times the reaction delay a conversation of `characters` takes. */
export function groupScale(
  characters: number,
  scale: { readonly perExtraCharacter: number; readonly max: number },
): number {
  return Math.min(
    scale.max,
    1 + scale.perExtraCharacter * Math.max(0, characters - 2),
  );
}
export type PerceptionConfig = z.infer<typeof PERCEPTION_CONFIG>;
export type AttentionAction = "STEER" | "QUEUE_NEXT" | "DEFER" | "IGNORE";

/** A categorical decision plus, for an idle wake, its simulated reply delay. */
export interface AttentionDecision {
  readonly action: AttentionAction;
  readonly delayMs: number;
}

/**
 * How an attention decision was reached, logged for debugging. `automatic`
 * skips the model (the system console, or idle task check-ins); `fallback` is
 * taken when the model was unavailable: it defers a group chat and queues
 * everything else for the next turn, never interrupting one.
 */
export interface DecisionTrace {
  readonly source: "model" | "automatic" | "fallback";
  /** The model's categorical answer, when it gave one. */
  readonly choice?: string;
  /** The model's response-latency score, mapped to `delayMs`. */
  readonly latencyScore?: number;
  /** A private chat let go, unless its sender is still typing there. */
  readonly rests?: boolean;
  /**
   * A chat let go: for how long in sim time, and how many sends of their other
   * turns are held back there.
   */
  readonly closes?: { readonly ms: number; readonly holds: number };
  /** A person, or anyone with a real need, is waiting on this chat. */
  readonly owed?: boolean;
  /** Sim time to look at an unanswered text of theirs again, when not yet. */
  readonly lookAt?: number;
  /** Why the fallback was taken, or a private text's scores. */
  readonly note?: string;
  /**
   * The conversation in person (its address) they stopped following: its lines
   * in this batch went unheard, and they left it.
   */
  readonly tunedOut?: string;
  /**
   * That conversation ran past `longTalkMinutes` among characters only: they
   * leave it even when named there (`answerName`).
   */
  readonly talkedOut?: true;
  /**
   * Characters there took `waitForPersonTurns` since the person there last
   * spoke: they wait for that person, even when another character names them.
   */
  readonly waitingForPerson?: true;
}

/** A text, or something the player said in person, that a character let pass. */
export interface PassedLine {
  readonly messageId: string;
  /** The chat it was said in. */
  readonly chatId: string;
  readonly sender: string;
  /** The start of it, as the character would have read it. */
  readonly excerpt: string;
  /**
   * Several messages a sender sent in a burst, read as one: `messageId` is the
   * first, and `excerpt` runs them together.
   */
  readonly count?: number;
}

/**
 * An attention decision the player would want to see: a text left unread or set
 * aside, the player unheard in person, a conversation stopped following. Kept
 * for the timeline. Every other decision (nine in ten are lines overheard in
 * person, and most of the rest are acted on at once) is only logged.
 */
export interface PerceptionDecisionRecord {
  /** Simulation time of the decision. */
  readonly simTime: number;
  /** Wall-clock time of the decision, to correlate with Gateway logs. */
  readonly wallTime: number;
  /**
   * What became of `lines`: `ignored`, left unread (or unheard, in person);
   * `deferred`, set aside until the current activity ends.
   */
  readonly outcome?: "ignored" | "deferred";
  /** Oldest first; empty when the decision only `tunedOut`. */
  readonly lines: readonly PassedLine[];
  /** The conversation in person (its chat) they stopped following. */
  readonly tunedOut?: string;
  /** What they were doing. */
  readonly activity?: {
    readonly type: string;
    readonly description: string;
    /** Sim ms. */
    readonly endAt: number;
  };
}

/** What the character is in the middle of saying through send_message. */
export interface CurrentSpeech {
  readonly sessionKey?: string;
  readonly medium?: "typing" | "speaking";
  readonly state?: "composing" | "waiting_for_floor";
  readonly said: readonly string[];
  readonly unsaid: readonly string[];
}

/** What stops a speech and comes back with its result. */
export interface SpeechHandoff {
  /** What reached them, as a delivery reads. */
  readonly message: string;
  /** Face to face, finish the line being said first. */
  readonly atPause?: boolean;
}

/**
 * Messaging's view of in-progress speech; Perception can cut it off. With a
 * handoff, `interrupt` returns whether a send was under way to carry it back.
 */
export interface SpeechSource {
  readonly current: (agentId: string) => CurrentSpeech | undefined;
  readonly interrupt: (agentId: string, handoff?: SpeechHandoff) => boolean;
  /** Hold the speaker's next line until the returned release (capped). */
  readonly hold?: (agentId: string) => () => void;
  /** Whether another participant currently has an active typing indicator here. */
  readonly peerTyping?: (agentId: string, sessionKey: string) => boolean;
}

/** Conversations attention can take someone out of. */
export interface ConversationSource {
  /**
   * Stop following a conversation in person: out of it, without a word in a
   * group, turning away in the open from one other. Whether they left (not when
   * no longer in it). Left: the others who were in it.
   */
  readonly tuneOut: (
    agentId: string,
    conversation: string,
  ) => Promise<false | readonly string[]>;
}

/**
 * Map a `response_latency` score onto its rubric anchors in log(1 + minutes)
 * space, with ±20% jitter so equal scores do not reply in lockstep.
 */
export function latencyMs(
  score: number,
  anchors: readonly number[],
  random: () => number = Math.random,
): number {
  if (!anchors.length || !Number.isFinite(score)) return 0;
  const position = Math.min(Math.max(score, 0), anchors.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const from = Math.log1p(anchors[lower]);
  const to = Math.log1p(anchors[upper]);
  const minutes = Math.expm1(from + (to - from) * (position - lower));
  return Math.round(minutes * 60_000 * (0.8 + 0.4 * random()));
}
