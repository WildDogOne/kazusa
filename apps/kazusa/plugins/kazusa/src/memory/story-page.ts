import { shortDate } from "../context-engine/format.ts";
import { LINKED, paragraphsOf, parsePage } from "./page.ts";
import { sectionOf, withField, withLead, withSection } from "./writes.ts";
import type { Said } from "./said.ts";

/**
 * Something that happened to a character, as a page of their own wiki
 * (memory.md §7.8): what they call it as its name, all of it in a sentence as
 * its opening, and then in full, each part under its day, with links to who and
 * what is in it. A last section links the stories it came out of or led to.
 */
/** A page a story can link to, and the names it may go by in the telling. */
export interface Linkable {
  readonly id: string;
  readonly names: readonly string[];
}

const flat = (text: string): string => text.replace(/\s+/g, " ").trim();
const SLUG_CHARS = 60;

/**
 * The page's id: its date, what it is about where Latin letters can say it, and
 * a number where that is taken.
 */
export function storyId(
  date: string,
  about: string,
  isTaken: (id: string) => boolean,
): string {
  const slug = about
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, SLUG_CHARS)
    .replace(/^-+|-+$/g, "");
  const id = `${date}-${slug || "story"}`;
  let n = 1;
  while (isTaken(n > 1 ? `${id}-${n}` : id)) n += 1;
  return n > 1 ? `${id}-${n}` : id;
}

/** A link to a page under `label`, whatever a visitor's name has in it. */
export const linkTo = (id: string, label: string): string =>
  `[[${id}|${flat(label.replace(/[[\]|]+/g, " "))}]]`;

const LETTER = /[\p{L}\p{N}_]/u;
const LINKS = /\[\[[^\]]*\]\]/g;

/**
 * Where `name` stands in `text` as a whole word, outside `taken`; -1 for
 * nowhere. "Ann" is in "Ann-san" and not in "Mary-Ann".
 */
function nameAt(
  text: string,
  name: string,
  taken: readonly (readonly [number, number])[] = [],
): number {
  const latin = /^\p{Script=Latin}/u.test(name);
  let at = name.length > 1 ? text.indexOf(name) : -1;
  while (
    at >= 0 &&
    ((latin &&
      (/[\p{L}\p{N}_-]/u.test(text[at - 1] ?? " ") ||
        LETTER.test(text[at + name.length] ?? " "))) ||
      taken.some(([from, to]) => at >= from && at < to))
  )
    at = text.indexOf(name, at + 1);
  return at;
}

/** Whether one of these names is in it. */
export const hasName = (text: string, names: readonly string[]): boolean =>
  names.some((name) => nameAt(text, name) >= 0);

/**
 * What a visitor is called: the name they go by, and without what they add to
 * it ("ann (night courier)", "Ann | Chess Club"), each also as it begins a
 * sentence.
 */
export function visitorNames(name: string): string[] {
  const short = name.split(/[|([（【]/)[0].replace(/[^\p{L}\p{N}]+$/u, "");
  return [
    ...new Set(
      [name, short]
        .filter((one) => one.length > 1)
        .flatMap((one) => [one, `${one[0].toUpperCase()}${one.slice(1)}`]),
    ),
  ];
}

/** `text` with the first mention of each page made a link to it. */
export function withLinks(text: string, pages: readonly Linkable[]): string {
  let linked = text;
  const done = new Set<string>();
  // The longest name first, whoever's: "Mara Vell" is not "Mara" and a "Vell".
  const called = pages
    .flatMap(({ id, names }) => names.map((name) => ({ id, name })))
    .sort((a, b) => b.name.length - a.name.length);
  for (const { id, name } of called) {
    if (done.has(id)) continue;
    const taken = [...linked.matchAll(LINKS)].map(
      ({ 0: link, index }) => [index, index + link.length] as const,
    );
    const at = nameAt(linked, name, taken);
    if (at < 0) continue;
    linked = `${linked.slice(0, at)}${linkTo(id, name)}${linked.slice(at + name.length)}`;
    done.add(id);
  }
  return linked;
}

/** A part of a story, and what the whole of it comes to by now. */
export interface StoryTold {
  /** What they call it. */
  readonly title: string;
  /** All of it in a sentence: what comes to mind of it once it fades. */
  readonly what: string;
  /** Sim dates this part began and ended on. */
  readonly date: string;
  readonly seen: string;
  /** This part, in full. */
  readonly told: string;
}

const paragraphs = (text: string): string =>
  paragraphsOf(text).map(flat).join("\n\n");

/** The part under its day, unless `before` ends with one of that day. */
const partOf = (
  { date, told }: StoryTold,
  touched: readonly Linkable[],
  before = "",
): string => {
  const day = shortDate(date);
  const last = [...before.matchAll(/^## (.+?)[ \t]*$/gm)].at(-1)?.[1];
  return `${last === day ? "" : `## ${day}\n\n`}${withLinks(paragraphs(told), touched)}`;
};

/** What changes on the page each time: how it stands, until when, and who. */
const standing = (
  raw: string,
  { what, seen }: StoryTold,
  touched: readonly Linkable[],
): string => {
  const all = new Set([
    ...parsePage(raw, "stories/story.md").touched,
    ...touched.map(({ id }) => id),
  ]);
  return [
    ["seen", seen],
    ["touched", JSON.stringify([...all])],
  ].reduce(
    (text, [field, value]) => withField(text, field, value),
    withLead(raw, withLinks(flat(what), touched)),
  );
};

/** The page of a story, new. */
export function storyText(
  story: StoryTold,
  touched: readonly Linkable[],
): string {
  const title = flat(story.title);
  return standing(
    [
      "---",
      `name: ${JSON.stringify(title)}`,
      `date: ${story.date}`,
      "---",
      "",
      `# ${title}`,
      "",
      partOf(story, touched),
      "",
    ].join("\n"),
    story,
    touched,
  );
}

const AFTER_PARTS = new RegExp(`^## (?:${LINKED}|Notes)[ \\t]*$`, "m");

/** The page with the next part of it, and what it comes to now. */
export function withPart(
  raw: string,
  story: StoryTold,
  touched: readonly Linkable[],
): string {
  const at = raw.search(AFTER_PARTS);
  const part = partOf(story, touched, at < 0 ? raw : raw.slice(0, at));
  return standing(
    at < 0
      ? `${raw.trimEnd()}\n\n${part}\n`
      : `${raw.slice(0, at)}${part}\n\n${raw.slice(at)}`,
    story,
    touched,
  );
}

/** The page with how strong a memory it is: never less than it says. */
export const withStrength = (raw: string, strength: number): string =>
  withField(
    raw,
    "strength",
    String(
      Math.max(strength, parsePage(raw, "stories/story.md").strength ?? 0),
    ),
  );

/** The page with a link to a story it came out of or led to, once. */
export function withStory(
  raw: string,
  how: "came out of" | "led to",
  other: { readonly id: string; readonly name: string },
): string {
  const links = sectionOf(raw, LINKED).trim();
  if (links.includes(`[[${other.id}|`)) return raw;
  return withSection(
    raw,
    LINKED,
    `${links}\n- ${how} ${linkTo(other.id, other.name)}`,
  );
}

/** Stretches one page keeps: of someone met every day, the latest. */
const SAID_KEPT = 40;

/** The page with these stretches too, each once, in the order they were said. */
export function withSaid(raw: string, more: readonly Said[]): string {
  if (!more.length) return raw;
  const { said } = parsePage(raw, "stories/story.md");
  const all = new Map(
    [...said, ...more].map((one) => [
      `${one.chatId}#${one.from}-${one.to}`,
      one,
    ]),
  );
  const latest = [...all]
    .sort(([, a], [, b]) => a.from - b.from)
    .slice(-SAID_KEPT)
    .map(([name]) => name);
  return withField(raw, "said", JSON.stringify(latest));
}
