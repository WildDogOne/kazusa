import type {
  DecisionAnswer,
  DecisionBatch,
} from "openclaw/plugin-sdk/decisions";
import type { ParsedSkillDocument } from "../context-engine/skill-loader.ts";
import type {
  OwnLife,
  PageChange,
  StoryPart,
  ToldStory,
  WikiEntry,
} from "../memory/own-life.ts";
import { isGuest } from "../identity.ts";
import type { Speaker } from "../memory/said.ts";
import { visitorNames } from "../memory/story-page.ts";
import { mediumOf } from "../messaging/chunks.ts";
import type { SkillText } from "../skill-text.ts";
import type { StatsService } from "../stats/register.ts";
import type { StoriesConfig } from "./config.ts";
import { judgedIn, type NewLine, questionsAbout } from "./judgment.ts";
import { type ListenDeps, lookedThrough } from "./listen.ts";
import {
  type Answer,
  answerIn,
  type Block,
  blocksOf,
  cameFrom,
  type Line,
  newIn,
  numbered,
  sameName,
  type Span,
  strengthOf,
  takenPartIn,
  UnreadableAnswer,
  wasNamed,
} from "./stories.ts";

/**
 * Looking back (memory.md §7.8): once enough was said around someone, the chat
 * model answers as them, in one go, what of it they will still remember and
 * what it changed for them. The decision model then judges the stories, code
 * makes their strength of it, and all of it goes on pages of their own wiki.
 */
export interface LookDeps extends ListenDeps {
  readonly config: Pick<
    StoriesConfig,
    "lookAfterChars" | "restHours" | "lookAfterHours"
  >;
  readonly text: SkillText;
  /** Asks the memory model; its reply's text. */
  readonly ask: (
    prompt: string,
    maxTokens: number,
    signal?: AbortSignal,
  ) => Promise<string>;
  /**
   * Asks the decision model; nothing where it can't answer such a question, as
   * against one that can't be reached, which throws.
   */
  readonly decide: (
    agentId: string,
    batch: DecisionBatch,
    rubricVersion: string,
    signal?: AbortSignal,
  ) => Promise<Readonly<Record<string, DecisionAnswer>> | undefined>;
  /** What it is asked by: the `story-judgment` skill. */
  readonly rubric: (agentId: string) => Promise<ParsedSkillDocument>;
  /** Their own wiki and `MEMORY.md`. */
  readonly life: OwnLife;
  /** The world's states a look back changes (`stats.review`). */
  readonly states?: StatsService["review"];
  /** Looks begun: for the process, whichever registration began them. */
  readonly looks: Looks;
}

/** An answer that is still to be judged and kept. */
interface Asked {
  readonly through: number;
  readonly blocks: readonly Block[];
  readonly shown: Shown;
  readonly people: readonly Speaker[];
  readonly answer: Answer;
}

export interface Looks {
  /** Who is looking back now. */
  readonly running: Set<string>;
  /** What was answered and paid for, until it is kept. */
  readonly asked: Map<string, Asked>;
  /** Of whom no answer could be used: how much to read the next time. */
  readonly atMost: Map<string, number>;
}
export const noLooks = (): Looks => ({
  running: new Set(),
  asked: new Map(),
  atMost: new Map(),
});

const HOUR_MS = 3_600_000;
/** The most one look reads. */
const LOOK_CHARS = 60_000;
/** Lines nobody will answer about are let go once they are this few. */
const LEAST_CHARS = 2_000;
/** Stories shown: the last to move. */
const LATEST = 9;
/** Of a story told at length, the last characters shown. */
const TOLD_CHARS = 2_500;
/** People shown: who said most. */
const PEOPLE = 14;
const ANSWER_TOKENS = 6_000;
/** Stories one look keeps at most, far more than it is asked for. */
const STORIES = 6;

const lengthOf = (lines: readonly Line[]): number =>
  lines.reduce((sum, { text }) => sum + text.length, 0);

/** Who has enough new to look back on, or has waited long enough. */
export function due({ heard, config, now, looks }: LookDeps): string[] {
  return [...heard.waiting].flatMap(([agentId, lines]) => {
    const waited = now() - lines[0].at;
    return looks.asked.has(agentId) ||
      waited >= config.lookAfterHours * HOUR_MS ||
      (waited >= config.restHours * HOUR_MS &&
        lengthOf(lines) >= config.lookAfterChars)
      ? [agentId]
      : [];
  });
}

/** The oldest of these lines, `maxChars` of them at most but always one. */
function oldest(lines: readonly Line[], maxChars: number): Line[] {
  let chars = 0;
  const end = lines.findIndex(({ text }, i) => {
    chars += text.length;
    return chars > maxChars && i > 0;
  });
  return end < 0 ? [...lines] : lines.slice(0, end);
}

const paragraphs = (...parts: readonly (string | undefined)[]): string =>
  parts.filter(Boolean).join("\n\n");

/** Everyone else in these blocks, who said most first. */
function speakersIn(lines: readonly Line[]): Speaker[] {
  const spoke = new Map<string, { name: string; times: number }>();
  for (const { own, sender, senderName } of lines)
    if (!own)
      spoke.set(sender, {
        name: senderName,
        times: (spoke.get(sender)?.times ?? 0) + 1,
      });
  return [...spoke]
    .sort(([, a], [, b]) => b.times - a.times)
    .map(([id, { name }]) => ({ id, name }));
}

/** The stories and pages the answer names by number. */
interface Shown {
  readonly stories: readonly ToldStory[];
  readonly pages: readonly WikiEntry[];
}

/** One story as they are shown it: what they told, or its end if that is long. */
const storyShown = (
  { title, what, told, seen }: ToldStory,
  i: number,
  /** The block that takes it up again, where they stopped in the middle. */
  next?: number,
) =>
  `K${i + 1}. ${title} (last ${seen}${
    next === undefined
      ? ""
      : `, not over when you stopped: block ${next + 1} goes right on from here`
  })\n${
    told.length > TOLD_CHARS ? `${what}\n[…]${told.slice(-TOLD_CHARS)}` : told
  }`;

/** Every id these may go by where states are kept. */
const stateIds = (people: readonly Speaker[]): string[] =>
  people.flatMap(({ id }) => [id, `user:${id}`]);

/** What the answer changes of the states, by the ids they are kept under. */
function statesOf(answer: unknown, people: readonly Speaker[]): unknown {
  const { own, toward } = answer as Partial<Record<"own" | "toward", object>>;
  // Shown as "Mara Vell `mara`": either says whom it is about, the id better.
  // By a name a character and a visitor share, it is the character.
  const isId = (who: string) => (one: Speaker) =>
    stateIds([one]).some((id) => who === id || who.includes(`\`${id}\``));
  const meant = (who: string): Speaker | undefined => {
    const named = people.filter(({ name }) => name === who);
    return (
      people.find(isId(who)) ??
      named.find(({ id }) => !isGuest(id)) ??
      (named.length === 1 ? named[0] : undefined)
    );
  };
  return {
    own,
    toward: Object.fromEntries(
      Object.entries(toward ?? {}).flatMap(([who, values]) => {
        const one = meant(who);
        return one ? stateIds([one]).map((id) => [id, values]) : [];
      }),
    ),
  };
}

/** Asks them about these lines. */
async function askThem(
  deps: LookDeps,
  agentId: string,
  lines: readonly Line[],
  signal?: AbortSignal,
): Promise<Omit<Asked, "through">> {
  const { life, states } = deps;
  const blocks = blocksOf(lines);
  const speakers = speakersIn(lines).slice(0, PEOPLE);
  const { pages, unknown } = life.wiki(
    agentId,
    speakers,
    lines.map(({ text }) => text).join("\n"),
  );
  const shown = { stories: life.stories(agentId, LATEST), pages };
  // Talk moves on while a look is asked, so most begin in the middle of a
  // scene. Asked whether one goes on, a small model says no.
  const next = blocks.findIndex(({ medium }) => medium === "in person");
  const going =
    next < 0
      ? undefined
      : cameFrom(
          [spanOf(blocks[next])],
          shown.stories.map((story) => spansOf(deps, agentId, story)),
        );
  const standing = await states?.text(agentId, stateIds(speakers));
  const { card, lately } = life.self(agentId);
  const count = String(blocks.length);
  const say = (
    section: string,
    values: Readonly<Record<string, string>> = {},
  ): string =>
    deps.text(
      `story-memory#${section}`,
      { me: deps.nameOf(agentId), count, ...values },
      { agentId },
    );
  const reply = await deps.ask(
    paragraphs(
      say("who", { card }),
      lately ? say("lately", { lately }) : undefined,
      shown.stories.length
        ? say("before", {
            stories: shown.stories
              .map((story, i) =>
                storyShown(story, i, i === going ? next : undefined),
              )
              .join("\n\n"),
          })
        : undefined,
      pages.length || unknown.length
        ? say("wiki", {
            pages: [
              ...pages.map(({ text }, i) => `P${i + 1}. ${text}`),
              ...(unknown.length
                ? [`No page yet: ${unknown.map(({ name }) => name).join(", ")}`]
                : []),
            ].join("\n"),
          })
        : undefined,
      say("heard"),
      numbered(blocks),
      say("ask"),
      standing ? say("states", { states: standing }) : undefined,
    ),
    ANSWER_TOKENS,
    signal,
  );
  const answer = answerIn(reply, {
    stories: shown.stories.length,
    pages: pages.length,
    blocks: blocks.length,
  });
  return { blocks, shown, people: speakers, answer };
}

/** Everyone who spoke or was there in these blocks. */
const castOf = (blocks: readonly Block[]): Speaker[] => [
  ...new Map(
    blocks.flatMap(({ cast }) => cast).map((one) => [one.id, one]),
  ).values(),
];

/** A page the answer changes, as far as what it says can be so. */
interface Turned {
  readonly change: PageChange;
  /** The blocks it came up in. */
  readonly blocks: readonly Block[];
}

/**
 * The pages an answer changes. Someone has to have been there, and a thing to
 * have come up by its name, or the model made it up.
 */
function pagesIn(
  { life, nameOf, namesOf }: LookDeps,
  agentId: string,
  { blocks, shown, answer }: Asked,
): Turned[] {
  const isCalled = ({ id, name }: Speaker, called: string): boolean =>
    [...(isGuest(id) ? visitorNames(name) : [name, ...namesOf(id)])].some(
      (one) => sameName(one) === sameName(called),
    );
  const words = blocks
    .map(({ text }) => text)
    .join("\n")
    .toLowerCase();
  // Characters first: a name they share with a visitor is theirs.
  const everyone = castOf(blocks).sort(
    (a, b) => Number(isGuest(a.id)) - Number(isGuest(b.id)),
  );
  const me = { id: agentId, name: nameOf(agentId) };
  /** Whether all of their page on it was in front of them. */
  const isWhole = (id: string): boolean =>
    shown.pages.some((one) => one.whole && (one.personId ?? one.id) === id);
  return answer.pages.flatMap((page) => {
    if (isCalled(me, page.name)) return [];
    const where = page.blocks.map((i) => blocks[i]);
    const here = castOf(where);
    const named = page.name ? life.find(agentId, page.name) : undefined;
    // A name says whom it is about better than a number does. A visitor who
    // goes by a character's name is never taken for them, nor they for one.
    const person = everyone.find(
      (one) =>
        isCalled(one, page.name) &&
        !(isGuest(one.id) && named?.person && named.known),
    );
    const shownAs =
      page.page === undefined ? undefined : shown.pages[page.page];
    const entry = person ? undefined : (shownAs ?? named);
    const { is, now, thinks } = page;
    if (person || entry?.person) {
      const id = person?.id ?? entry!.personId ?? entry!.id;
      const met = here.find((one) => one.id === id);
      if (!met) return [];
      return {
        change: {
          person: met,
          name: met.name,
          whole: isWhole(met.id),
          is,
          now,
          thinks,
          each: [],
        },
        blocks: where,
      };
    }
    const each = entry?.known
      ? []
      : page.each.filter(([name]) => wasNamed(name, words));
    const name = entry?.name ?? page.name;
    if (!entry && !each.length && !wasNamed(name, words)) return [];
    return {
      change: {
        ...(entry ? { id: entry.id, whole: isWhole(entry.id) } : {}),
        name,
        is,
        now,
        each,
      },
      blocks: where,
    };
  });
}

/** What of these pages is new, for the decision model to hold against them. */
function newLines(
  { life }: LookDeps,
  agentId: string,
  pages: readonly Turned[],
): (NewLine & { readonly at: number })[] {
  return pages.flatMap(({ change: { name, is, each } }, at) => {
    const before = life.find(agentId, name);
    const known = new Set(
      [name, ...(before?.each ?? []).map(([one]) => one)].map(sameName),
    );
    return each
      .filter(([one]) => !known.has(sameName(one)))
      .map(([one, text]) => ({
        at,
        page: name,
        is: before?.is || (is ?? ""),
        name: one,
        text,
      }));
  });
}

/** Without the lines that belong elsewhere, which get pages of their own. */
function sorted(
  { life }: LookDeps,
  agentId: string,
  pages: readonly Turned[],
  foreign: readonly (NewLine & { readonly at: number })[],
): Turned[] {
  const own = pages.map((page, at): Turned => {
    const out = new Set(
      foreign.filter((line) => line.at === at).map(({ name }) => name),
    );
    if (!out.size) return page;
    const { change, blocks } = page;
    // They took part in its words too: then it keeps the ones it had.
    const had = Boolean(life.find(agentId, change.name)?.is);
    return {
      blocks,
      change: {
        ...change,
        ...(had ? { is: "", now: "" } : {}),
        each: change.each.filter(([name]) => !out.has(name)),
      },
    };
  });
  return [
    ...own,
    ...foreign.map(({ at, name, text }) => ({
      blocks: pages[at].blocks,
      change: { name, is: text, now: "", each: [] },
    })),
  ];
}

const spanOf = ({ at, until, medium, said }: Block): Span => ({
  at,
  until,
  medium,
  chatId: said.chatId,
});

/** Where and when a story of theirs happened, as far as the chats still say. */
const spansOf = (
  { messages }: LookDeps,
  agentId: string,
  { said }: ToldStory,
): Span[] =>
  said
    .filter(({ chatId }) => mediumOf(chatId) === "in person")
    .flatMap(({ chatId, to }) => {
      const chunk = messages.chunkHolding(
        { chatId, sequence: to },
        { open: true },
      );
      if (!chunk) return [];
      // The talk may have gone on since: it ended with its own last line.
      const last = messages
        .chunkLines(agentId, chunk)
        .findLast(({ sequence }) => sequence <= to);
      return {
        chatId,
        medium: "in person" as const,
        at: chunk.firstAt,
        until: last?.timestamp ?? chunk.lastAt,
      };
    });

const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** The stories an answer tells, each once, with what is new of it. */
function storiesIn(
  deps: LookDeps,
  agentId: string,
  { blocks, shown, answer }: Asked,
): (Omit<StoryPart, "strength"> & {
  readonly blocks: readonly Block[];
  /** All that is told of it. */
  readonly all: string;
})[] {
  // Those they had, then those before it in this answer.
  const spans = shown.stories.map((story) => spansOf(deps, agentId, story));
  const causes: (string | number)[] = shown.stories.map(({ id }) => id);
  const before = new Set<number | string>();
  return answer.stories
    .flatMap((story) => {
      const kept =
        story.kept === undefined ? undefined : shown.stories[story.kept];
      const told = newIn(story.told, kept?.told ?? "");
      const same = story.kept ?? told;
      if (!told || before.has(same)) return [];
      before.add(same);
      return [{ ...story, told, page: kept }];
    })
    .slice(0, STORIES)
    .map(({ title, what, told, learned, kept, page, blocks: where }, n) => {
      const its = where.map((i) => blocks[i]);
      const here = its.map(spanOf);
      const cause = page ? undefined : cameFrom(here, spans);
      if (page) spans[kept!] = [...spans[kept!], ...here];
      else {
        spans.push(here);
        causes.push(n);
      }
      return {
        ...(page ? { page: page.id } : {}),
        title: page?.title ?? title,
        what,
        told,
        all: [page?.told, told].filter(Boolean).join("\n\n"),
        date: dayOf(its[0].at),
        seen: dayOf(Math.max(...its.map(({ until }) => until))),
        ...(learned ? { learned } : {}),
        ...(cause === undefined ? {} : { cameFrom: causes[cause] }),
        places: [...new Set(its.flatMap(({ placeId }) => placeId ?? []))],
        said: its.map(({ said }) => said),
        blocks: its,
      };
    });
}

/** Judges and keeps what they answered. */
async function keep(
  deps: LookDeps,
  agentId: string,
  asked: Asked,
  signal?: AbortSignal,
): Promise<void> {
  const { life } = deps;
  const stories = storiesIn(deps, agentId, asked);
  const pages = pagesIn(deps, agentId, asked);
  const lines = newLines(deps, agentId, pages);
  let judged: ReturnType<typeof judgedIn> | undefined;
  if (stories.length || lines.length) {
    const { batch, version } = questionsAbout(
      stories.map(({ all, blocks }) => ({
        told: all,
        lines: blocks.map(({ text }) => text).join("\n"),
      })),
      lines,
      deps.nameOf(agentId),
      await deps.rubric(agentId),
    );
    const said = await deps.decide(agentId, batch, version, signal);
    judged = said && judgedIn(said, stories.length, lines.length);
  }
  life.keep(agentId, {
    lately: asked.answer.lately,
    cast: castOf(asked.blocks),
    pages: sorted(
      deps,
      agentId,
      pages,
      lines.filter((_, i) => judged?.foreign.has(i)),
    ).map(({ change, blocks }) => ({
      ...change,
      said: blocks.map(({ said }) => said),
    })),
    stories: stories.map(({ blocks, all: _all, ...story }, i) => {
      const answers = judged?.stories[i];
      const own = blocks.reduce((sum, block) => sum + block.own, 0);
      return answers ? { ...story, strength: strengthOf(answers, own) } : story;
    }),
  });
}

/**
 * One look back. What is answered is held until it is kept, so a decision model
 * out of reach costs no second answer, and how far they looked is noted last,
 * so a restart in between asks again and loses nothing.
 */
export async function lookBack(
  deps: LookDeps,
  agentId: string,
  signal?: AbortSignal,
): Promise<void> {
  const { heard, looks, life } = deps;
  let asked = looks.asked.get(agentId);
  if (!asked) {
    // Stopped after its pages were written and before that was noted.
    const told = life.toldThrough(agentId);
    // Further than anything said, they are from another world's messages.
    if (
      told > (heard.marks.get(agentId) ?? 0) &&
      told <= deps.messages.lastSequence()
    )
      await lookedThrough(deps, agentId, told);
    const waiting = heard.waiting.get(agentId) ?? [];
    if (!waiting.length) return;
    const end = waiting[waiting.length - 1].sequence;
    // They said nothing: whatever happened, it was other people's.
    if (!waiting.some(({ own }) => own))
      return lookedThrough(deps, agentId, end);
    const worth =
      lengthOf(waiting) > LOOK_CHARS ? takenPartIn(waiting) : waiting;
    const lines = oldest(worth, looks.atMost.get(agentId) ?? LOOK_CHARS);
    const through =
      lines.length < worth.length ? lines[lines.length - 1].sequence : end;
    const reply = await askThem(deps, agentId, lines, signal).catch(
      async (error: unknown) => {
        if (!(error instanceof UnreadableAnswer)) throw error;
        // A line in it may be why: the next look reads half as much, and what
        // is left of that at last is let go.
        const chars = lengthOf(lines);
        if (chars > LEAST_CHARS && lines.length > 1)
          looks.atMost.set(agentId, chars / 2);
        else await lookedThrough(deps, agentId, through);
        throw error;
      },
    );
    asked = { ...reply, through };
    looks.asked.set(agentId, asked);
  }
  await keep(deps, agentId, asked, signal);
  looks.asked.delete(agentId);
  looks.atMost.delete(agentId);
  await lookedThrough(deps, agentId, asked.through);
  // After it is noted: moved twice, a state would be wrong.
  const { people, answer } = asked;
  if (deps.states && answer.states)
    await deps.states.apply(
      agentId,
      stateIds(people),
      statesOf(answer.states, people),
    );
}
