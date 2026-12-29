import { z } from "zod";

/**
 * Whether, and when, someone answers a text, private or in a group: a model
 * scores a few things about it, each on its own, and this weighs them with what
 * can simply be counted. Asking a model for the decision itself gave a
 * different answer from each model; these scores agree across models, and a
 * weight can be changed without rewording anything.
 */

const question = <T extends string>(...choices: [T, ...T[]]) =>
  z.object({
    description: z.string().min(1),
    criteria: z.record(z.enum(choices), z.string().min(1)),
  });

/** How they are with their phone: a lasting trait, never judged per text. */
const HABIT = z.enum(["SLOW", "ORDINARY", "FLOODS"]);
export type Habit = z.infer<typeof HABIT>;

const WEIGHTS = z.object({
  talk: z.number().default(1.05),
  ask: z.number().default(3.93),
  stuck: z.number().default(5),
  none: z.number().default(0.2),
  some: z.number().default(0.91),
  friend: z.number().default(1),
  compels: z.number().default(1.1),
  spark: z.number().default(0.7),
  slow: z.number().default(-0.35),
  floods: z.number().default(0.63),
  /** Hands taken, or a look they'd have to sneak. */
  no: z.number().default(3.4),
  peek: z.number().default(1.5),
  floodsPeek: z.number().default(0.5),
  /** The chat's length tires them from here on, per message, up to a limit. */
  tiresFrom: z.number().default(2),
  perText: z.number().default(0.4),
  floodsPerText: z.number().default(0.06),
  tiresMost: z.number().default(6),
  /** Each other chat going on at the same time. */
  perChat: z.number().default(0.2),
  chatsMost: z.number().default(0.6),
  /** How much of both still counts when someone really needs them. */
  ease: z.number().default(0.4),
  bar: z.number().default(1),
  /** A busy group tires them from this many lines in the last hour. */
  groupFrom: z.number().default(3),
  perLine: z.number().default(0.1),
  /** Each line of their own there in the last ten minutes. */
  perOwn: z.number().default(0.4),
  /**
   * Of their own lines there in the last ten minutes, how many are free when
   * someone from outside the world names them.
   */
  outsiderOwn: z.number().default(6),
  /**
   * For this many sim minutes after they let a chat go, a send there from
   * another turn is held back `holds` times, with a reminder; then it goes.
   */
  closed: z.number().min(0).default(90),
  holds: z.number().int().min(0).default(1),
});

/** Minutes of silence after their own text before each look at the phone. */
const AGAIN = z.object({
  minutes: z.array(z.number().positive()).min(1).default([3, 6]),
  /** An ordinary person waits this many times as long for an answer. */
  ask: z.number().positive().default(10),
  /** And this many times as long after a remark, once. */
  talk: z.number().positive().default(60),
  slow: z.number().positive().default(2),
  compels: z.number().positive().default(0.6),
  none: z.number().positive().default(2),
});

/** `rubric.reply` in the perception skill. */
export const REPLY_RUBRIC = z.object({
  questions: z.object({
    need: question("NOTHING", "TALK", "ASK", "STUCK"),
    pull: question("NONE", "SOME", "FRIEND", "COMPELS"),
    free: question("NO", "PEEK", "YES"),
    spark: question("NO", "SOME", "STRONG"),
    /** Of their own unanswered text: what does it leave open? */
    left: question("NOTHING", "TALK", "ASK", "STUCK"),
  }),
  /** Asked of a group text, beside `pull`, `free` and `spark`. */
  group: z.object({
    need: question("NOTHING", "TALK", "ASK", "STUCK"),
    /** Is this chat the thing they are doing: a desk or a shift held there? */
    duty: question("NO", "YES"),
  }),
  habits: z.record(z.string(), HABIT).default({}),
  weights: WEIGHTS.prefault({}),
  again: AGAIN.prefault({}),
});
export type ReplyRubric = z.infer<typeof REPLY_RUBRIC>;

/** What is counted rather than judged. */
export interface ReplyCounts {
  /** Messages in this exchange, the new ones included. */
  readonly texts: number;
  /** Their other private chats with a message in the last ten minutes. */
  readonly live: number;
  /** Minutes since they last wrote here; null when they never have. */
  readonly ago: number | null;
  /** Minutes left in what they are doing; null when nothing is planned. */
  readonly minutesLeft: number | null;
  readonly asleep: boolean;
  /**
   * A person wrote it, not a character. No page of theirs says who that is, so
   * they would score as a stranger, and nobody tires of someone who is there.
   */
  readonly player: boolean;
  /**
   * Someone outside the world wrote it: in a group that names them, a line that
   * does. A visitor chat has hundreds of these an hour, so they are no
   * `player`.
   */
  readonly outsider: boolean;
  /**
   * Of a group text, with `texts` then counting its lines of the last hour:
   * whether it names them, and their own lines there of the last ten minutes.
   */
  readonly group?: { readonly named: boolean; readonly mine: number };
}

/** What Perception weighs the scores with; never shown to the model. */
export interface ReplyFacts {
  /** A text to answer, or their own that got no answer. */
  readonly about: "text" | "silence";
  readonly habit: Habit;
  readonly counts: ReplyCounts;
  readonly weights: ReplyRubric["weights"];
  readonly again: ReplyRubric["again"];
}

/** Answer in `minutes`, once what they are doing ends, or not at all. */
export type ReplyVerdict =
  | { readonly when: "now"; readonly minutes: number }
  | { readonly when: "later"; readonly minutes: number }
  | { readonly when: "break" }
  | { readonly when: "rest" };

const TEXT_SCORES = z.object({
  need: z.enum(["NOTHING", "TALK", "ASK", "STUCK"]),
  pull: z.enum(["NONE", "SOME", "FRIEND", "COMPELS"]),
  free: z.enum(["NO", "PEEK", "YES"]),
  spark: z.enum(["NO", "SOME", "STRONG"]),
  duty: z.enum(["NO", "YES"]).optional(),
});
const SILENCE_SCORES = z.object({
  left: z.enum(["NOTHING", "TALK", "ASK", "STUCK"]),
  pull: z.enum(["NONE", "SOME", "FRIEND", "COMPELS"]),
  free: z.enum(["NO", "PEEK", "YES"]),
});

/** Already in the chat, or reading it at a glance (minutes). */
const SOON = 0.25;
const GLANCE = 1.5;
/** A chat they wrote in this lately is still in their hand (minutes). */
const IN_HAND = 10;
/** A chat they haven't written in for this long is no longer going (minutes). */
const GOING = 30;
/** Someone free who puts a real need off comes back to it (minutes). */
const PUT_OFF = 15;

/** Undefined when a score is missing or unknown. */
export function weighReply(
  scores: Readonly<Record<string, string>>,
  {
    habit,
    counts,
    weights: w,
  }: Pick<ReplyFacts, "habit" | "counts" | "weights">,
): ReplyVerdict | undefined {
  const parsed = TEXT_SCORES.safeParse(scores);
  if (!parsed.success) return undefined;
  const { need, free, spark } = parsed.data;
  if (need === "NOTHING") return { when: "rest" };
  const { group } = counts;
  const named = group?.named ?? true;
  // A visitor talking to them by name: not the stranger the scores would see,
  // and the room's noise is not theirs. Only their own lines tire them.
  const visitor = group !== undefined && named && counts.outsider;
  const pull =
    (counts.player || visitor) && parsed.data.pull !== "COMPELS"
      ? "FRIEND"
      : parsed.data.pull;
  const duty = group !== undefined && parsed.data.duty === "YES";
  const real = need !== "TALK";
  // Asleep, nothing wakes them; it is there in the morning.
  if (counts.asleep) {
    const morning = group
      ? named && (real || counts.player)
      : real || counts.player || counts.texts <= IN_HAND;
    return { when: morning ? "break" : "rest" };
  }
  // Their desk or shift is that chat: whoever asks for them there is the job.
  if (duty && (named || real)) return { when: "now", minutes: SOON };
  const floods = habit === "FLOODS";
  const want =
    { TALK: w.talk, ASK: w.ask, STUCK: w.stuck }[need] *
      { NONE: w.none, SOME: w.some, FRIEND: w.friend, COMPELS: w.compels }[
        pull
      ] +
    { NO: 0, SOME: w.spark / 2, STRONG: w.spark }[spark] +
    { SLOW: w.slow, ORDINARY: 0, FLOODS: w.floods }[habit];
  const hands = {
    NO: w.no,
    PEEK: floods ? w.floodsPeek : w.peek,
    YES: 0,
  }[free];
  // A person, or a real need of theirs, weighs less against them.
  const ease = named && counts.player ? 0 : named && real ? w.ease : 1;
  const length =
    ease *
    Math.min(
      w.tiresMost,
      visitor
        ? w.perOwn * Math.max(0, group.mine - w.outsiderOwn)
        : group
          ? w.perLine * Math.max(0, counts.texts - w.groupFrom) +
            w.perOwn * group.mine
          : (floods ? w.floodsPerText : w.perText) *
            Math.max(0, counts.texts - w.tiresFrom),
    );
  const chats = visitor
    ? 0
    : ease * Math.min(w.chatsMost, w.perChat * counts.live);
  // Named in a group by a person, or by someone who can't go on without them.
  const called =
    group !== undefined &&
    named &&
    (need === "STUCK" || (counts.player && free !== "NO"));
  if (called || want - hands - length - chats >= w.bar)
    return {
      when: "now",
      minutes:
        need === "STUCK" || (counts.ago !== null && counts.ago <= IN_HAND)
          ? SOON
          : GLANCE,
    };
  if (group) {
    // Only a line for them is worth coming back to, or someone stuck.
    const owed = named
      ? real || counts.player
      : need === "STUCK" && want >= w.bar;
    if (!owed) return { when: "rest" };
  } else if (!real && !counts.player) {
    // Banter that finds them busy in a chat already going is left. The first
    // line after a quiet spell still gets its answer at a break.
    const going = counts.ago !== null && counts.ago <= GOING;
    if (
      free === "YES" ||
      counts.texts > IN_HAND ||
      (going && pull !== "COMPELS")
    )
      return { when: "rest" };
  }
  return free === "YES" || counts.minutesLeft === null
    ? { when: "later", minutes: PUT_OFF }
    : { when: "break" };
}

/**
 * How long their own text goes unanswered before look number `look` (from 0) at
 * the phone, in minutes since they last wrote or looked; undefined when they
 * leave it. A look only shows them nothing came: writing again is theirs to
 * decide.
 */
export function patience(
  scores: Readonly<Record<string, string>>,
  { habit, again }: Pick<ReplyFacts, "habit" | "again">,
  look: number,
): number | undefined {
  const parsed = SILENCE_SCORES.safeParse(scores);
  const minutes = again.minutes[look];
  if (!parsed.success || minutes === undefined) return undefined;
  if (habit === "FLOODS") return minutes;
  const { left, pull } = parsed.data;
  if (left === "NOTHING" || (left === "TALK" && look > 0)) return undefined;
  return (
    minutes *
    { STUCK: 1, ASK: again.ask, TALK: again.talk }[left] *
    (habit === "SLOW" ? again.slow : 1) *
    { NONE: again.none, SOME: 1, FRIEND: 1, COMPELS: again.compels }[pull]
  );
}
