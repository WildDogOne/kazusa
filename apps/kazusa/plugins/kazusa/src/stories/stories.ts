import { shortDate } from "../context-engine/format.ts";
import { silenceOf, type Medium } from "../messaging/chunks.ts";
import type { Said, Speaker } from "../memory/said.ts";

/**
 * The parts of a look back (memory.md §7.8) that need no model and no store:
 * lines into blocks, the answer into stories and pages, and plain answers into
 * how strong a memory is.
 */

/** Something one character said, saw or heard and hasn't looked back on. */
export interface Line {
  readonly sequence: number;
  readonly chatId: string;
  /** Sim time. */
  readonly at: number;
  readonly own: boolean;
  /** Who said it, and the name they went by. */
  readonly sender: string;
  readonly senderName: string;
  /** Who said it and what was heard, as the model reads it. */
  readonly text: string;
  readonly medium: Medium;
  /** Said to more people than could be talking together. */
  readonly crowd: boolean;
  /** Where, face to face: its id, and its name. */
  readonly placeId?: string;
  readonly place?: string;
  /** The others it was said to; nobody listed for a crowd. */
  readonly company: readonly Speaker[];
}

/** One stretch of one chat, as one place or one talk. */
export interface Block {
  /** Sim times of its first and last line. */
  readonly at: number;
  readonly until: number;
  readonly text: string;
  /** How many of its lines are theirs. */
  readonly own: number;
  readonly medium: Medium;
  /** Who else spoke in it, or was there with few enough to be part of it. */
  readonly cast: readonly Speaker[];
  /** The place, face to face, where it is known. */
  readonly placeId?: string;
  /** Its lines, in their chat. */
  readonly said: Said;
}

/**
 * Characters of a talk before a new block begins. Hours in one room or a chat
 * that is never quiet hold many stories, and in one block each would have the
 * lines of all.
 */
const STRETCH_CHARS = 1_200;
/** A chat quiet for this long is another moment: a day of texts isn't one. */
const PAUSE_MS = 10 * 60_000;
/** Names a block's heading gives at most; in more company, some only watch. */
const NAMES = 8;
/** The place of someone between two places. */
const ON_THE_WAY = "way:";

const pauseOf = (medium: Medium): number =>
  medium === "in person" ? silenceOf(medium) : PAUSE_MS;

/**
 * Lines of one chat with no silence between them, oldest block first; none of a
 * crowd they said nothing in.
 */
export const blocksOf = (lines: readonly Line[]): Block[] =>
  stretchesOf(lines)
    .filter((block) => !block[0].crowd || block.some(({ own }) => own))
    .map(blockOf);

/** Without the stretches of texts they said nothing in: too much to read all. */
export function takenPartIn(lines: readonly Line[]): Line[] {
  const kept = new Set(
    stretchesOf(lines)
      .filter(
        (stretch) =>
          stretch[0].medium === "in person" || stretch.some(({ own }) => own),
      )
      .flat(),
  );
  return lines.filter((line) => kept.has(line));
}

function stretchesOf(lines: readonly Line[]): Line[][] {
  const open = new Map<string, { lines: Line[]; chars: number }>();
  const blocks: Line[][] = [];
  for (const line of lines) {
    const block = open.get(line.chatId);
    const last = block?.lines.at(-1);
    if (
      block &&
      last &&
      line.at - last.at <= pauseOf(line.medium) &&
      block.chars + line.text.length <= STRETCH_CHARS
    ) {
      block.lines.push(line);
      block.chars += line.text.length;
    } else {
      const started = [line];
      open.set(line.chatId, { lines: started, chars: line.text.length });
      blocks.push(started);
    }
  }
  return blocks;
}

function blockOf(lines: readonly Line[]): Block {
  const [first] = lines;
  const last = lines[lines.length - 1];
  const company = new Map(
    lines.flatMap((line) => line.company).map(({ id, name }) => [id, name]),
  );
  const spoke = lines
    .filter(({ own }) => !own)
    .map(({ sender, senderName }) => [sender, senderName] as const);
  const held = lines.find((line) => line.placeId);
  const place = held?.placeId?.startsWith(ON_THE_WAY)
    ? "on the way"
    : held?.place;
  const where =
    first.medium === "in person"
      ? ["in person", place].filter(Boolean).join(", ")
      : first.crowd
        ? "the big group chat"
        : "texts";
  const names = [...company.values()].slice(0, NAMES).join(", ");
  return {
    at: first.at,
    until: last.at,
    text: [
      `${momentOf(first.at)}, ${where}${names ? `, with ${names}` : ""}`,
      ...lines.map((line) => line.text),
    ].join("\n"),
    own: lines.filter(({ own }) => own).length,
    medium: first.medium,
    cast: [
      ...new Map([...(company.size <= NAMES ? company : []), ...spoke]),
    ].map(([id, name]) => ({ id, name })),
    ...(held?.placeId ? { placeId: held.placeId } : {}),
    said: { chatId: first.chatId, from: first.sequence, to: last.sequence },
  };
}

/** Blocks as the model reads them, numbered from 1. */
export const numbered = (blocks: readonly { readonly text: string }[]) =>
  blocks.map((block, i) => `== ${i + 1}. ${block.text}`).join("\n\n");

/** `Mar 8 14:05`. */
const momentOf = (at: number): string => {
  const iso = new Date(at).toISOString();
  return `${shortDate(iso.slice(0, 10))} ${iso.slice(11, 16)}`;
};

/** "3-5, 9" as numbers, those from 1 to `most` once each and in order. */
export function numbersIn(text: string, most: number): number[] {
  const found = new Set<number>();
  for (const [, from, to] of text.matchAll(/(\d+)(?:\s*[-–]\s*(\d+))?/g))
    for (let n = Number(from); n <= Math.min(Number(to ?? from), most); n += 1)
      if (n > 0) found.add(n);
  return [...found].sort((a, b) => a - b);
}

/** A story as the answer tells it. */
export interface StoryAnswer {
  /** The one shown to them that it goes on with, by its place. */
  readonly kept?: number;
  /** The blocks it happened in, by their place. */
  readonly blocks: readonly number[];
  readonly title: string;
  /** All of it in one sentence. */
  readonly what: string;
  /** All of it; of one that goes on, what came next. */
  readonly told: string;
  /** What they will do differently for it. */
  readonly learned?: string;
}

/** What the answer says of someone or something on their wiki. */
export interface PageAnswer {
  /** The page shown to them that it goes on, by its place. */
  readonly page?: number;
  readonly name: string;
  readonly blocks: readonly number[];
  readonly is: string;
  /** Single ones of its kind: a name, and what is told of it. */
  readonly each: readonly (readonly [name: string, text: string])[];
  readonly now: string;
  readonly thinks: string;
}

/** One look back, as it was answered. */
export interface Answer {
  readonly stories: readonly StoryAnswer[];
  readonly pages: readonly PageAnswer[];
  /** How they have been lately. */
  readonly lately: string;
  /** What changed of the states the world keeps about them, as it was given. */
  readonly states?: unknown;
}

/** What each part of the answer begins with, in capitals at a line's start. */
const FIELDS = [
  "STORY",
  "BLOCKS",
  "TITLE",
  "SHORT",
  "TOLD",
  "LEARNED",
  "PAGE",
  "NAME",
  "IS",
  "ONES",
  "NOW",
  "THINKS",
  "LATELY",
  "STATES",
] as const;
type Field = (typeof FIELDS)[number];
const FIELD = new RegExp(
  `^[*_#\\s]*(${FIELDS.join("|")})[*_]*:[*_]*[ \\t]*(.*)$`,
);
const flat = (text: string): string => text.replace(/\s+/g, " ").trim();
/** Without the marks a small model puts around a name or a title. */
const bare = (text: string): string =>
  flat(text)
    .replace(/^["“*_]+|["”*_]+$/g, "")
    .trim();
const said = (text: string): string =>
  /^[^\p{L}\p{N}]*(?:none|nothing|n\/a)?[^\p{L}\p{N}]*$/iu.test(text)
    ? ""
    : flat(text);
/** Whatever it is called, it was not "great" to anybody but a small model. */
const plainly = (title: string): string =>
  bare(title).replace(/^(the) (?:great|grand|epic|legendary)\s+/i, "$1 ");

/** An answer that can't be used: a refusal, or half of one. */
export class UnreadableAnswer extends Error {}

/**
 * The answer in its parts. A small model lays them out in more than one way
 * (each page under its story, all pages last, with or without dividers), so a
 * part begins where its first field does, whatever stands before it.
 */
export function answerIn(
  reply: string,
  count: {
    readonly stories: number;
    readonly pages: number;
    readonly blocks: number;
  },
): Answer {
  type Part = Partial<Record<Field, string>>;
  const parts: Part[] = [];
  let part: Part | undefined;
  let field: Field | undefined;
  for (const line of reply.split("\n")) {
    if (/^\s*(?:={3,}|-{3,}|```.*)\s*$/.test(line)) {
      field = undefined;
      continue;
    }
    const [, name, rest] = FIELD.exec(line) ?? [];
    if (name) {
      field = name as Field;
      if (/^(?:STORY|PAGE|LATELY|STATES)$/.test(name)) parts.push((part = {}));
      if (part) part[field] = rest;
    } else if (part && field) part[field] = `${part[field]}\n${line}`;
  }
  if (!parts.length)
    throw new UnreadableAnswer("The reply has none of its parts.");
  const place = (text: string, mark: string, most: number) => {
    const n = Number(new RegExp(`\\b${mark}(\\d+)`).exec(text)?.[1]);
    return n >= 1 && n <= most ? n - 1 : undefined;
  };
  const blocks = (text = "") =>
    numbersIn(text, count.blocks).map((block) => block - 1);
  const only = (name: Field): string =>
    parts.findLast((one) => one[name] !== undefined)?.[name] ?? "";
  // Every answer ends with it, so one without was cut off, and what stands last
  // in it is a half sentence that would take the place of a whole page.
  if (!only("LATELY").trim())
    throw new UnreadableAnswer("The reply stops before its last line.");
  return {
    stories: parts.flatMap((one) => {
      const told = accountOf(one.TOLD ?? "");
      const title = plainly(one.TITLE ?? "");
      const kept = place(one.STORY ?? "", "K", count.stories);
      const learned = said(one.LEARNED ?? "");
      const where = blocks(one.BLOCKS);
      if (one.STORY === undefined || !told || !where.length) return [];
      if (!title && kept === undefined) return [];
      return {
        ...(kept === undefined ? {} : { kept }),
        blocks: where,
        title,
        what: flat(one.SHORT ?? "") || flat(told).slice(0, 200),
        told,
        ...(learned ? { learned } : {}),
      };
    }),
    pages: parts.flatMap((one) => {
      const page = place(one.PAGE ?? "", "P", count.pages);
      const name = bare(
        (one.NAME ?? "").replace(
          /\s*\((?:visitor|known|new|yours)[^)]*\)/i,
          "",
        ),
      );
      if (one.PAGE === undefined || (!name && page === undefined)) return [];
      return {
        ...(page === undefined ? {} : { page }),
        name,
        blocks: blocks(one.BLOCKS),
        is: said(one.IS ?? ""),
        each: eachIn(one.ONES ?? ""),
        now: said(one.NOW ?? ""),
        thinks: said(one.THINKS ?? ""),
      };
    }),
    lately: said(only("LATELY")),
    ...statesIn(only("STATES")),
  };
}

const eachIn = (text: string): (readonly [string, string])[] =>
  text.split("\n").flatMap((line) => {
    const [, name, what] = /^\s*[-*]\s*([^:]{2,60}):\s*(.+)$/.exec(line) ?? [];
    return name && bare(name) ? [[bare(name), flat(what)] as const] : [];
  });

function statesIn(text: string): Pick<Answer, "states"> {
  const [json] = /\{[^]*\}/.exec(text) ?? [];
  try {
    return json ? { states: JSON.parse(json) as unknown } : {};
  } catch {
    return {};
  }
}

/** Its paragraphs, none of which may begin a section of the page. */
const accountOf = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.trim().replace(/^(?:#+\s+)+/, ""))
    .filter(Boolean)
    .join("\n\n");

/** Words in a row that two tellings only share when one copies the other. */
const RUN = 6;

/** Every run of `RUN` words in a text. */
const runsIn = (text: string): Set<string> => {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(
    words.slice(RUN - 1).map((_, i) => words.slice(i, i + RUN).join(" ")),
  );
};

/**
 * What a telling adds to the page (`before`): a paragraph that mostly copies it
 * is left out. Shown a page to go on from, a small model may begin with its
 * end.
 */
export function newIn(told: string, before: string): string {
  const known = runsIn(before);
  return told
    .split("\n\n")
    .filter((paragraph) => {
      const runs = [...runsIn(paragraph)];
      return runs.filter((run) => known.has(run)).length * 2 <= runs.length;
    })
    .join("\n\n");
}

/** One name for the same thing: "The Glowing Puddings" is "glowing pudding". */
export const sameName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/^(?:the|an?) /, "")
    .replace(/(?<=\p{L}{3})s$/u, "");

/**
 * Whether a thing by this name came up in `words`, lower case: every longer
 * word of it, however it ends there.
 */
export function wasNamed(name: string, words: string): boolean {
  const stems = (name.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).map(
    (word) => word.slice(0, 5),
  );
  return (stems.length ? stems : [name.toLowerCase()]).every((stem) =>
    words.includes(stem),
  );
}

/** The plain questions about a story, each answered from 0 to 4. */
export const QUESTIONS = [
  "body",
  "stake",
  "hurt",
  "rare",
  "known",
  "tell",
] as const;
export type Answers = Readonly<Record<(typeof QUESTIONS)[number], number>>;

/** What each is worth, from 78 stories read by hand (memory.md §7.8). */
const WEIGHTS: Answers = {
  stake: 8,
  tell: 7,
  rare: 6,
  body: 6,
  known: 4,
  hurt: 4,
};
/** For every doubling of what they said in it. */
const LINES_WEIGHT = 3;
const BASE = -30;

/**
 * How strong a memory is, 0 to 100: a sum, so nothing asks a model how long
 * something will be remembered.
 */
export function strengthOf(answers: Answers, ownLines: number): number {
  const sum = QUESTIONS.reduce(
    (total, key) => total + WEIGHTS[key] * answers[key],
    BASE + LINES_WEIGHT * Math.log2(1 + ownLines),
  );
  return Math.round(Math.min(100, Math.max(0, sum)));
}

/** Where and when something happened, in one chat. */
export type Span = Pick<Block, "at" | "until" | "medium"> & {
  readonly chatId: string;
};
/** A story that begins this soon after another ended there came out of it. */
const SOON_MS = 20 * 60_000;

/**
 * Which of these earlier stories one came out of, if any: the one that ended
 * nearest to where it goes on, in the same place. Asked, a small model says
 * none.
 */
export function cameFrom(
  story: readonly Span[],
  earlier: readonly (readonly Span[])[],
): number | undefined {
  let nearest: { readonly gap: number; readonly i: number } | undefined;
  for (const [i, spans] of earlier.entries())
    for (const span of story)
      for (const before of spans) {
        if (span.medium !== "in person" || span.chatId !== before.chatId)
          continue;
        const gap = Math.abs(span.at - before.until);
        if (gap <= SOON_MS && gap <= (nearest?.gap ?? Infinity))
          nearest = { gap, i };
      }
  return nearest?.i;
}
