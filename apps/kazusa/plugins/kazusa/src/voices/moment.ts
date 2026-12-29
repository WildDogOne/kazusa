/**
 * Whether a turn may send someone a voice message. Code settles what it knows,
 * Jev answers narrow questions in named levels, and code combines them. The
 * character still chooses: passing only offers it (`voices.md`).
 */
import type {
  DecisionEntry,
  DecisionRuntimeV1,
} from "openclaw/plugin-sdk/decisions";
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  parseSkillMarkdown,
  type ParsedSkillDocument,
  type SkillLoader,
} from "../context-engine/skill-loader.ts";
import type { ChatLine } from "../messaging/messaging.ts";
import { chatAddress } from "../messaging/conversations.ts";
import { deadlineSignal } from "../deadline.ts";
import { personLabel } from "../person-label.ts";
import type { PerceptionDelivery } from "../perception/perception.ts";
import type { ActiveTask } from "../taskman/types.ts";

/** Each question's levels, from the ones that rule it out upwards. */
export const LEVELS = {
  them: ["ABOVE", "DISTANT", "JUNIOR", "CLOSE"],
  news: ["ONE_LINE", "NOTHING", "LIVELY", "STORY"],
  typing: ["FREE", "AWKWARD", "HARD"],
  around: ["HUSH", "SOME", "FINE"],
} as const;

type Question = keyof typeof LEVELS;
export type Answers = {
  readonly [Q in Question]: (typeof LEVELS)[Q][number];
};

const HOUR = 3_600_000;
/** None this soon after their last one. */
const QUIET_MS = HOUR;
/** From then to here the score is held down, less as time passes. */
const EASED_MS = 4 * HOUR;
/** And never more than this many in a day of world time. */
const PER_DAY = 3;

/**
 * How much of the score their earlier voice messages leave, from 0 to 1. `sent`
 * is when they sent them, `tripFrom` when the trip they are on began.
 */
export function spacing(
  now: number,
  sent: readonly number[],
  tripFrom?: number,
): number {
  // One does for the whole walk, however long it is.
  if (tripFrom !== undefined && sent.some((at) => at <= now && at >= tripFrom))
    return 0;
  const today = sent.filter((at) => at <= now && at > now - 24 * HOUR);
  if (today.length >= PER_DAY) return 0;
  if (!today.length) return 1;
  const since = now - Math.max(...today);
  if (since < QUIET_MS) return 0;
  return Math.min(1, 0.5 + (0.5 * (since - QUIET_MS)) / (EASED_MS - QUIET_MS));
}

/**
 * What each level counts for, and the score a moment is offered at. They are in
 * the rubric's frontmatter, so a world changes them without a restart.
 */
export interface Weights {
  readonly limit: number;
  readonly them: Record<Answers["them"], number>;
  readonly news: Record<Answers["news"], number>;
  readonly still: Record<Answers["typing"], number>;
  readonly moving: Record<Answers["typing"], number>;
  readonly around: Record<Answers["around"], number>;
}

/*
 * Whom it is for and who would hear it multiply, so a clear no to either sinks
 * it. What there is to tell and how much of a bother typing is add up, half
 * each. `habit` is how much of a voice-message person they are; 1 for everyone
 * until something settles it once per character.
 */
export function score(
  weights: Weights,
  answers: Answers,
  moving: boolean,
  spaced: number,
  habit = 1,
): number {
  return (
    weights.them[answers.them] *
    weights.around[answers.around] *
    ((weights.news[answers.news] +
      weights[moving ? "moving" : "still"][answers.typing]) /
      2) *
    spaced *
    habit
  );
}

const weightsFor = <L extends string>(levels: readonly L[]) =>
  z.object(
    Object.fromEntries(
      levels.map((level) => [level, z.number().min(0).max(1)]),
    ) as Record<L, z.ZodNumber>,
  );

/** `shared/skills/voice-judgment/SKILL.md` frontmatter. */
const RUBRIC = z.object({
  metadata: z.object({ rubricVersion: z.string() }),
  rubric: z.object({
    instructions: z.string().min(1),
    questions: z.record(
      z.string(),
      z.object({
        description: z.string().min(1),
        criteria: z.record(z.string(), z.string().min(1)),
      }),
    ),
  }),
  weights: z.object({
    limit: z.number().positive(),
    them: weightsFor(LEVELS.them),
    news: weightsFor(LEVELS.news),
    still: weightsFor(LEVELS.typing),
    moving: weightsFor(LEVELS.typing),
    around: weightsFor(LEVELS.around),
  }),
});

/**
 * The rubric as it is on disk now, the character's own copy before the world's
 * and Kazusa's, so an edit needs no restart. Only a missing file is passed
 * over: one that is there and can't be read means no offer, not the next
 * one's.
 */
export function rubricOf(
  skills: SkillLoader,
  agentId: string,
): ParsedSkillDocument {
  for (const root of skills.getCandidateRoots({ agentId })) {
    try {
      return parseSkillMarkdown(
        readFileSync(path.join(root, "voice-judgment", "SKILL.md"), "utf8"),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  throw new Error("No voice-judgment skill");
}

/**
 * One decision batch's questions, and the rubric's version: `them` once for
 * each person (`them_a`, about the state's `people.a`), the others once.
 */
export function questionsOf(
  skill: ParsedSkillDocument,
  people: readonly string[],
) {
  const { rubric, metadata, weights } = RUBRIC.parse(skill.frontmatter);
  const asked = Object.entries(LEVELS).flatMap(([of, levels]) =>
    of === "them"
      ? people.map((person) => ({ id: `them_${person}`, of, levels, person }))
      : [{ id: of, of, levels, person: "" }],
  );
  const questions = Object.fromEntries(
    asked.map(({ id, of, levels, person }) => {
      const question = rubric.questions[of];
      const criteria = Object.fromEntries(
        levels.map((level) => {
          const words = question?.criteria[level];
          if (!words) throw new Error(`voice-judgment lacks ${of}.${level}`);
          return [level, words];
        }),
      );
      return [
        id,
        {
          type: "choice" as const,
          instructions: `${rubric.instructions}\n\n${question.description.replaceAll("{person}", person)}`,
          criteria,
        },
      ];
    }),
  );
  return { questions, version: metadata.rubricVersion, weights };
}

/** What one side knows about a person, for the closeness question. */
export interface PersonBrief {
  readonly name: string;
  readonly relation?: string;
  readonly summary?: string;
  readonly groups?: readonly string[];
  readonly about?: string;
}

export interface Acquaintance {
  readonly you: PersonBrief;
  readonly them: PersonBrief;
  /** Their own page about the other. */
  readonly yours?: PersonBrief;
}

/** One judgment as it is kept, to tune the limit on without asking again. */
export interface VoiceRecord {
  readonly simTime: number;
  readonly wallTime: number;
  /** Those it was asked about, the ones being answered first. */
  readonly people: readonly string[];
  readonly moving: boolean;
  readonly spacing: number;
  /** Those of `people` it was offered for. */
  readonly passed: readonly string[];
  /** Real milliseconds from the start of judging to the answer. */
  readonly ms: number;
  /** One each for `people`, in their order. */
  readonly answers?: readonly Answers[];
  readonly scores?: readonly number[];
  readonly rubricVersion?: string;
  /** Why there are no answers. */
  readonly note?: string;
}

export interface VoiceMomentDeps {
  /** The world's Jev limit (`perception.decisionTimeoutMs`). */
  readonly timeoutMs: number;
  readonly now: () => number;
  /** Has a voice, and may send voice messages (`voices.messages`). */
  readonly voiced: (agentId: string) => Promise<boolean>;
  readonly task: (agentId: string) => Promise<ActiveTask | undefined>;
  readonly notes: (
    agentId: string,
    taskId: string,
  ) => Promise<readonly string[]>;
  /** The trip they are on, if on one. */
  readonly way: (agentId: string) => Promise<string | undefined>;
  readonly place: (agentId: string) => Promise<string | undefined>;
  /** Who is with them. */
  readonly company: (
    agentId: string,
  ) => Promise<readonly { readonly id: string; readonly name: string }[]>;
  /** When they sent voice messages, from a sim time on. */
  readonly sent: (agentId: string, since: number) => Promise<readonly number[]>;
  /** Their text chats with one person since a sim time, the latest first. */
  readonly texted: (
    agentId: string,
    since: number,
  ) => Promise<readonly string[]>;
  readonly acquaintance: (agentId: string, otherId: string) => Acquaintance;
  /** The chat's lines before this turn's. */
  readonly chat: (
    agentId: string,
    sessionKey: string,
    except: readonly string[],
  ) => Promise<readonly ChatLine[]>;
  /** What was lately said face to face where they were. */
  readonly aloud: (agentId: string) => Promise<readonly ChatLine[]>;
  readonly evaluate?: DecisionRuntimeV1["evaluate"];
  readonly rubric: (agentId: string) => ParsedSkillDocument;
  readonly record: (agentId: string, record: VoiceRecord) => void;
  readonly warn: (message: string) => void;
}

export interface VoiceOffer {
  /** Whom a voice message may go to, as the character reads it. */
  readonly to: string;
}

export interface VoiceMoments {
  /**
   * Judges a new turn's moment. Call it early and again before the turn starts:
   * one delivery is judged once. It waits for the world's Jev limit at most,
   * reads included, or until `stop` aborts; then no voice message. Never
   * rejects.
   */
  readonly prepare: (
    delivery: PerceptionDelivery,
    stop?: AbortSignal,
  ) => Promise<void>;
  /** What this turn was offered; the same from its start to its end. */
  readonly offered: (agentId: string) => VoiceOffer | undefined;
  /** A voice line is being sent there: true once a turn, to one it is for. */
  readonly use: (agentId: string, sessionKey: string) => boolean;
  /**
   * Their turn ended, or never started: its offer goes, and a judgment still
   * under way for it offers nothing.
   */
  readonly over: (agentId: string) => void;
}

/** Someone who isn't a character has no page to know them by. */
const DIRECT = /:chat:direct:(?!user:|guest:)(.+)$/;
const ASLEEP = "sleeping";
/** Asked about at most this many: most texts go to one of the latest few. */
const PEOPLE = ["a", "b", "c"] as const;

interface Offer extends VoiceOffer {
  readonly chats: ReadonlySet<string>;
  used: boolean;
}

interface Shared {
  /** The turn each character is on, or about to start. */
  readonly turns: Map<string, PerceptionDelivery>;
  /** The offer of each character's turn. */
  readonly offers: Map<string, Offer>;
  /** Deliveries judged, or being judged. */
  readonly prepared: WeakMap<PerceptionDelivery, Promise<void>>;
}

// Every registration serves the same turns: one may reserve a turn that another
// then starts.
const SHARED = Symbol.for("kazusa.voiceMoments");
function shared(): Shared {
  const holder = globalThis as { [SHARED]?: Shared };
  return (holder[SHARED] ??= {
    turns: new Map(),
    offers: new Map(),
    prepared: new WeakMap(),
  });
}

const lineOf = (line: ChatLine) => `${line.senderName}: ${line.text}`;
const clip = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length)} [...]` : text;

export function createVoiceMoments(deps: VoiceMomentDeps): VoiceMoments {
  const { turns, offers, prepared } = shared();

  async function judge(
    delivery: PerceptionDelivery,
    signal: AbortSignal,
  ): Promise<void> {
    const { agentId } = delivery;
    const started = performance.now();
    const evaluate = deps.evaluate;
    if (!evaluate) return;
    if (!(await deps.voiced(agentId))) return;
    const task = await deps.task(agentId);
    const now = deps.now();
    // A sleep that has run out is the turn they wake in.
    if (task?.type === ASLEEP && Date.parse(task.endAt) > now) return;
    // Together: one at a time, each waits its turn on a busy main thread.
    const day = now - 24 * HOUR;
    const began = task ? Date.parse(task.startedAt) : now;
    const [way, sent, company, texted] = await Promise.all([
      deps.way(agentId),
      // A trip may be longer than a day.
      deps.sent(agentId, Math.min(day, began)),
      deps.company(agentId),
      deps.texted(agentId, day),
    ]);
    const spaced = spacing(now, sent, way && task ? began : undefined);
    if (spaced === 0) return;
    // Those being answered, then those they were lately texting with. Someone
    // in the same place is spoken to.
    const here = new Set(company.map(({ id }) => id));
    const people = [
      ...new Set([...(delivery.sessionKeys ?? []).toReversed(), ...texted]),
    ]
      .flatMap((sessionKey) => {
        const id = DIRECT.exec(sessionKey)?.[1];
        return id && !here.has(id) ? [{ id, sessionKey }] : [];
      })
      .slice(0, PEOPLE.length)
      .map((person, i) => ({
        ...person,
        key: PEOPLE[i],
        known: deps.acquaintance(agentId, person.id),
      }));
    if (!people.length) return;
    const { questions, version, weights } = questionsOf(
      deps.rubric(agentId),
      people.map(({ key }) => key),
    );
    // No score exceeds `spaced`: too soon after the last one to be worth asking.
    if (weights.limit > spaced) return;
    const facts = {
      simTime: now,
      wallTime: Date.now(),
      people: people.map(({ id }) => id),
      moving: way !== undefined,
      spacing: spaced,
    };
    const keep = (
      rest: Pick<VoiceRecord, "answers" | "scores" | "rubricVersion" | "note">,
      limit = 1,
    ) => {
      // A turn that stopped waiting is not offered it, whatever came after.
      // Nor is a later turn: it has a judgment of its own.
      const passed =
        signal.aborted || turns.get(agentId) !== delivery
          ? []
          : people.filter((_, i) => (rest.scores?.[i] ?? 0) >= limit);
      try {
        deps.record(agentId, {
          ...facts,
          ...rest,
          passed: passed.map(({ id }) => id),
          ms: Math.round(performance.now() - started),
        });
      } catch (error) {
        deps.warn(`Voice moment: can't record: ${String(error)}`);
      }
      return passed;
    };
    try {
      const [notes, place, chats, aloud] = await Promise.all([
        task ? deps.notes(agentId, task.id) : [],
        deps.place(agentId),
        Promise.all(
          people.map(({ sessionKey }) =>
            deps.chat(agentId, sessionKey, delivery.keys),
          ),
        ),
        deps.aloud(agentId),
      ]);
      const state = {
        you: people[0].known.you,
        currentActivity: task
          ? { type: task.type, description: task.description }
          : "nothing in particular",
        notedDuringIt: notes.slice(-3),
        onTheWay: way ?? "not going anywhere",
        place: place ?? "unknown",
        withYou: company.map(({ name }) => name),
        saidAroundYouLately: aloud.slice(-8).map(lineOf),
        justArrived: clip(delivery.message, 1_500),
        people: Object.fromEntries(
          people.map(({ key, known }, i) => [
            key,
            {
              ...known.them,
              whatTheyAreToYou:
                known.yours ?? "You have written nothing about them.",
              chatWithThem: chats[i].slice(-6).map(lineOf),
            },
          ]),
        ),
      };
      const outcome = await evaluate(
        {
          state: JSON.parse(JSON.stringify(state)) as DecisionEntry,
          questions,
        },
        {
          agentId,
          purpose: "voice.moment",
          rubricVersion: version,
          timeoutMs: deps.timeoutMs,
          signal,
        },
      );
      if (outcome.status !== "ok") {
        keep({ rubricVersion: version, note: outcome.reason });
        return;
      }
      const level = <Q extends Question>(of: Q, id: string = of) => {
        const answer = outcome.result.answers[id];
        const choice = answer?.type === "choice" ? answer.choice : "";
        if (!(LEVELS[of] as readonly string[]).includes(choice))
          throw new Error(`unusable answer to ${id}`);
        return choice as Answers[Q];
      };
      const moment = {
        news: level("news"),
        typing: level("typing"),
        around: level("around"),
      };
      const answers = people.map(({ key }) => ({
        them: level("them", `them_${key}`),
        ...moment,
      }));
      const scores = answers.map((each) =>
        score(weights, each, way !== undefined, spaced),
      );
      const passed = keep(
        { rubricVersion: version, answers, scores },
        weights.limit,
      );
      if (passed?.length)
        offers.set(agentId, {
          chats: new Set(
            passed.map(({ sessionKey }) => chatAddress(sessionKey)),
          ),
          to: passed
            .map(({ id, known }) => personLabel(known.them.name, id))
            .join(" or "),
          used: false,
        });
    } catch (error) {
      keep({ note: String(error) });
    }
  }

  async function bounded(
    delivery: PerceptionDelivery,
    stop?: AbortSignal,
  ): Promise<void> {
    turns.set(delivery.agentId, delivery);
    offers.delete(delivery.agentId);
    // `stop` lives as long as the plugin: `AbortSignal.any` with it would keep
    // every turn in memory until then.
    const deadline = deadlineSignal(deps.timeoutMs, stop ? [stop] : []);
    const { signal } = deadline;
    try {
      if (signal.aborted) return;
      await Promise.race([
        judge(delivery, signal),
        new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        ),
      ]);
    } catch (error) {
      deps.warn(`Voice moment for ${delivery.agentId}: ${String(error)}`);
    } finally {
      deadline.dispose();
    }
  }

  return {
    prepare(delivery, stop) {
      let judgment = prepared.get(delivery);
      if (!judgment)
        prepared.set(delivery, (judgment = bounded(delivery, stop)));
      return judgment;
    },
    offered: (agentId) => offers.get(agentId),
    use(agentId, sessionKey) {
      const offer = offers.get(agentId);
      if (!offer || offer.used || !offer.chats.has(chatAddress(sessionKey)))
        return false;
      offer.used = true;
      return true;
    },
    over(agentId) {
      turns.delete(agentId);
      offers.delete(agentId);
    },
  };
}
