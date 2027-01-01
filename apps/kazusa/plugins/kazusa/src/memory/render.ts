import { shortDate } from "../context-engine/format.ts";
import { isGuest } from "../identity.ts";
import { DEPTHS } from "./knowledge.ts";
import { PASSAGE_FLOOR, type Entity, type Signal } from "./retrieve.ts";
import {
  LATELY,
  LINKED,
  paragraphsOf,
  plainLinks,
  type Note,
  type Page,
} from "./page.ts";
import { LEARNED } from "./lessons.ts";

export interface RenderOptions {
  /** Whole entities are kept or dropped, never cut. */
  readonly maxTokens: number;
  readonly estimate: (text: string) => number;
  /** A person's name by id, for note sources. */
  readonly nameOf: (id: string) => string | undefined;
}

const flatten = (text: string): string => text.replace(/\s+/g, " ").trim();

const label = (entity: Entity): string => {
  const page = (entity.personal ?? entity.world)!;
  if (page.kind === "story")
    return page.date ? `${page.name} (${shortDate(page.date)})` : page.name;
  const name = entity.world?.name ?? page.name;
  const id = page.personId ?? entity.world?.personId ?? entity.id;
  return `${name} \`${id}\``;
};

function noteLine(note: Note, nameOf: RenderOptions["nameOf"]): string {
  const told = note.source.match(/^told by (.+)$/)?.[1];
  const overheard = note.source.match(/^overheard (.+)$/)?.[1];
  const how = told
    ? `${nameOf(told) ?? told} told you`
    : overheard
      ? `you overheard ${nameOf(overheard) ?? overheard}`
      : ({
          "seen it": "you saw",
          "read it": "you read",
          "my guess": "your guess",
          "always known": "you've long known",
        }[note.source] ?? note.source);
  const hedge = note.certainty === "sure" ? "" : ` (${note.certainty})`;
  return `  - ${shortDate(note.date)}, ${how}: ${note.text}${hedge}`;
}

/** The first paragraph of a section, and of a story's, the rest one by one. */
function paragraphsIn(
  page: Page | undefined,
  text: string,
): [string, ...string[]] {
  if (page?.kind !== "story") return [text];
  const [first = "", ...account] = paragraphsOf(text);
  return [first, ...account];
}

/**
 * What they know of one thing, as deep as `depth` lets them; with `shown`, only
 * the parts whose text is in it (`entityParts`, `inFocus`), in the same words.
 */
export function renderEntity(
  entity: Entity,
  nameOf: RenderOptions["nameOf"],
  shown?: ReadonlySet<string>,
): string {
  const keep = (text: string): boolean => !shown || shown.has(text);
  // A link reads as what it links to.
  const flat = (text: string): string =>
    flatten(plainLinks(text, (id) => nameOf(id) ?? id));
  const own: Page | undefined = entity.personal;
  const canon = entity.world;
  const relation = own?.relation ? ` (${own.relation})` : "";
  const familiar =
    DEPTHS.indexOf(entity.knowledge.depth) >= DEPTHS.indexOf("familiar");
  // The world's page as deep as they know it, then their own page on top.
  // Someone known only from their own page: who they are to them in a line.
  const summaryText = flat(canon ? canon.summary : (own?.summary ?? ""));
  const summary = summaryText && keep(summaryText) ? summaryText : "";
  const lead =
    canon && familiar && keep(flat(canon.lead)) ? flat(canon.lead) : "";
  const world = !canon
    ? ""
    : lead && lead.includes(summary)
      ? lead
      : [summary, lead].filter(Boolean).join(" ");
  const ownView = own ? flat(own.lead || own.summary) : "";
  const mine = keep(ownView) ? ownView : "";
  const view = world || mine || (canon ? "" : summary);
  // Known only through a group: who they are, not them.
  const through = entity.knowledge.through
    ? (nameOf(entity.knowledge.through) ?? entity.knowledge.through)
    : undefined;
  const thing = canon?.kind === "person" ? "them" : "it";
  const hedge = own
    ? ""
    : entity.knowledge.depth === "heard of"
      ? ` (you've only heard of ${thing}${through ? `, through ${through}` : ""})`
      : through
        ? ` (through ${through})`
        : "";
  const lines = [
    `${label(entity)}${relation}:${view ? ` ${view}` : ""}${hedge}`,
  ];
  if (entity.groups?.length && (!shown || summary))
    lines[0] += ` In: ${entity.groups.map((id) => nameOf(id) ?? id).join(", ")}.`;
  if (world && mine && mine !== world) lines[0] += ` Your view: ${mine}`;
  if (own?.theyThinkOfMe && keep(flat(own.theyThinkOfMe)))
    lines[0] += ` You guess they think: ${flat(own.theyThinkOfMe)}`;
  const threads = (own?.openThreads ?? []).map(flat).filter(keep);
  if (threads.length) lines[0] += ` Unfinished: ${threads.join("; ")}`;
  if (own) {
    const notes = [...own.notes].sort((a, b) => b.date.localeCompare(a.date));
    for (const note of notes)
      if (keep(flat(note.text)))
        lines.push(noteLine({ ...note, text: flat(note.text) }, nameOf));
  }
  for (const line of entity.history)
    if (keep(flat(line.text)))
      lines.push(
        `  - ${shortDate(line.date)}${line.news ? ", the news" : line.to ? ", word reached you" : ""}: ${flat(line.text)}`,
      );
  if (entity.knowledge.depth === "intimate" && canon) {
    for (const section of canon.sections.filter(
      (section) => !section.knownBy.length,
    ))
      if (keep(`${section.title}: ${flat(section.text)}`))
        lines.push(`${section.title}: ${flat(section.text)}`);
    for (const note of canon.notes)
      if (keep(flat(note.text)))
        lines.push(noteLine({ ...note, text: flat(note.text) }, nameOf));
    const open = canon.openThreads.map(flat).filter(keep);
    if (open.length) lines.push(open.join("; "));
  }
  if (own) {
    for (const section of own.sections) {
      const [first, ...rest] = paragraphsIn(own, section.text);
      lines.push(
        ...[`${section.title}: ${flat(first)}`, ...rest.map(flat)].filter(keep),
      );
    }
  }
  return lines.join("\n");
}

/** What one part of an entity says (memory.md §7.2). */
export type PartKind =
  | "name"
  | "summary"
  | "lead"
  | "view"
  | "guess"
  | "thread"
  | "note"
  | "history"
  | "section"
  /** The rest of a story under its first words. */
  | "account";

/**
 * One part of what they know of an entity, as `renderEntity` words it: each
 * text appears in the whole entity verbatim, so whether a part was shown is
 * whether its text is in what was rendered, whichever renderer made it.
 * `passage` is the wiki passage it comes from (`chunksOf`), for what a cue
 * reached.
 */
export interface EntityPart {
  readonly kind: PartKind;
  readonly text: string;
  readonly passage?: string;
  /** A note's or history line's date. */
  readonly date?: string;
}

/** An entity's parts, in `renderEntity`'s order. */
export function entityParts(
  entity: Entity,
  nameOf: RenderOptions["nameOf"],
): EntityPart[] {
  const flat = (text: string): string =>
    flatten(plainLinks(text, (id) => nameOf(id) ?? id));
  const own: Page | undefined = entity.personal;
  const canon = entity.world;
  const familiar =
    DEPTHS.indexOf(entity.knowledge.depth) >= DEPTHS.indexOf("familiar");
  const parts: EntityPart[] = [
    {
      kind: "name",
      text: `${label(entity)}${own?.relation ? ` (${own.relation})` : ""}`,
    },
  ];
  // Someone known only from their own page: who they are to them in a line.
  const summary = flat(canon ? canon.summary : (own?.summary ?? ""));
  const lead = canon && familiar ? flat(canon.lead) : "";
  const mine = own ? flat(own.lead || own.summary) : "";
  if (summary)
    parts.push({
      kind: "summary",
      text: summary,
      passage: canon ? canon.summary : own!.summary,
    });
  if (lead && lead !== summary)
    parts.push({ kind: "lead", text: lead, passage: canon!.lead });
  if (mine && mine !== summary && mine !== lead)
    parts.push({
      kind: "view",
      text: mine,
      passage: own!.lead || own!.summary,
    });
  if (own?.theyThinkOfMe)
    parts.push({
      kind: "guess",
      text: flat(own.theyThinkOfMe),
      passage: own.theyThinkOfMe,
    });
  for (const thread of own?.openThreads ?? [])
    parts.push({ kind: "thread", text: flat(thread), passage: thread });
  for (const note of own?.notes ?? [])
    parts.push({
      kind: "note",
      text: flat(note.text),
      passage: note.text,
      date: note.date,
    });
  for (const line of entity.history)
    parts.push({
      kind: "history",
      text: flat(line.text),
      passage: line.text,
      date: line.date,
    });
  if (entity.knowledge.depth === "intimate" && canon) {
    for (const section of canon.sections.filter(
      (section) => !section.knownBy.length,
    ))
      parts.push({
        kind: "section",
        text: `${section.title}: ${flat(section.text)}`,
      });
    for (const note of canon.notes)
      parts.push({
        kind: "note",
        text: flat(note.text),
        passage: note.text,
        date: note.date,
      });
    for (const thread of canon.openThreads)
      parts.push({ kind: "thread", text: flat(thread), passage: thread });
  }
  for (const section of own?.sections ?? []) {
    const [first, ...rest] = paragraphsIn(own, section.text);
    parts.push({ kind: "section", text: `${section.title}: ${flat(first)}` });
    for (const text of rest) parts.push({ kind: "account", text: flat(text) });
  }
  return parts;
}

/**
 * Whether the cues reached this part (`Entity.reached`): its passage, or for a
 * summary the name-and-summary passage holding it, or for a section one of its
 * bullets.
 */
export function isReached(
  part: EntityPart,
  entity: Entity,
  nameOf: RenderOptions["nameOf"],
): boolean {
  const reached = entity.reached ?? [];
  if (!reached.length) return false;
  // Their own page's name-and-summary passage is their own view of it.
  const own = entity.personal;
  if (
    part.kind === "view" &&
    own &&
    reached.includes([own.name, ...own.aliases, own.summary].join(" · "))
  )
    return true;
  if (part.passage) {
    const passage = part.passage;
    return reached.some(
      (text) =>
        text === passage || (part.kind === "summary" && text.includes(passage)),
    );
  }
  // A section's bullet, its links read as the rendered text reads them.
  if (part.kind === "section")
    return reached.some((text) => {
      const words = flatten(
        plainLinks(text.replace(/^[^:]*:\s*/, ""), (id) => nameOf(id) ?? id),
      );
      return words.length >= 12 && part.text.includes(words);
    });
  return false;
}

/**
 * In front of them or named: who they are to them (summary) and what is still
 * open with them (threads) come to mind with them.
 */
const FRONT: readonly Signal[] = ["seed", "mention"];

export interface Focus {
  /** Sim time of the turn. */
  readonly now: number;
}

/** Reached notes an entry shows at most, the newest. */
export const MAX_FOCUS_NOTES = 3;

/** The date a sim time falls on, as day pages are named. */
const dateOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** A day page from yesterday on: shown whole, its dream with it. */
export const isRecentDay = (entity: Entity, focus: Focus): boolean =>
  entity.personal?.kind === "day" &&
  entity.id >= dateOf(focus.now - 86_400_000);

export function inFocus(
  entity: Entity,
  nameOf: RenderOptions["nameOf"],
  focus: Focus,
): Set<string> {
  // What bears on the moment, and little else: precision over reach, since
  // `recall` on a topic finds the rest. Labelled live turns (2026-12-01): of
  // what On your mind showed on ordinary turns, 24% of wiki tokens were of use
  // at all, the long views and openings a name match pulled in least of all;
  // what was needed was a note or thread a cue reached, the day's own page, or
  // who someone in front of them is.
  const front = entity.signals.some((signal) => FRONT.includes(signal));
  const parts = entityParts(entity, nameOf);
  if (entity.personal?.kind === "day")
    // Yesterday whole, dream and all; an older day as its line.
    return new Set(
      parts
        .filter(
          (part) =>
            isRecentDay(entity, focus) ||
            part.kind === "name" ||
            part.kind === "summary",
        )
        .map((part) => part.text),
    );
  // Something that happened to them, as they tell it: only what comes to mind
  // easily enough (`STORY`), or was named. In a sentence, and what it is linked
  // with: the rest is for those they still have in full (`renderOnYourMind`).
  if (
    entity.personal?.kind === "story" &&
    (front || (entity.recalled ?? 0) >= PASSAGE_FLOOR)
  )
    return new Set(
      parts
        .filter(
          ({ kind, text }) =>
            kind !== "account" &&
            (kind !== "section" || text.startsWith(`${LINKED}:`)),
        )
        .map((part) => part.text),
    );
  // The newest notes a cue reached: by day 7 a friend's entry showed a dozen.
  const notes = new Set(
    parts
      .filter((part) => part.kind === "note" && isReached(part, entity, nameOf))
      .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))
      .slice(0, MAX_FOCUS_NOTES),
  );
  return new Set(
    parts
      .filter(
        (part) =>
          part.kind === "name" ||
          notes.has(part) ||
          (part.kind === "thread" && isReached(part, entity, nameOf)) ||
          // Someone in front of them: who they are to them, how things are
          // between them, what is open, and what they think the other makes
          // of them.
          (front &&
            (part.kind === "summary" ||
              (part.kind === "section" && part.text.startsWith(`${LATELY}:`)) ||
              // What they learned of whom or what is at hand: to go by now.
              (part.kind === "section" &&
                part.text.startsWith(`${LEARNED}:`)) ||
              part.kind === "thread" ||
              part.kind === "guess")),
      )
      .map((part) => part.text),
  );
}

/**
 * Words of everything they know of an entry (`full`) that the shown entry
 * leaves out: shown words are taken off one for one, so what is shown only in
 * focus (a summary in place of a long view) never counts against it.
 */
function heldWords(full: string, shown: string): number {
  const left = new Map<string, number>();
  for (const word of shown.split(/\s+/).filter(Boolean))
    left.set(word, (left.get(word) ?? 0) + 1);
  let held = 0;
  for (const word of full.split(/\s+/).filter(Boolean)) {
    const n = left.get(word) ?? 0;
    if (n) left.set(word, n - 1);
    else held += 1;
  }
  return held;
}

/**
 * Held back fewer words than this, an entry says nothing more: a marker would
 * cost about what it saves.
 */
export const MORE_WORDS_MIN = 12;

export { PASSAGE_FLOOR };
/**
 * Passages a turn shows, to the entries ranked highest: by score alone, a
 * plan's own procedure (0.48) lost to passages about whoever was talking.
 */
export const MAX_PASSAGES = 3;

/** Stories a turn shows at most, and in full: nobody tells two at once. */
export const MAX_STORIES = 2;
export const MAX_WHOLE_STORIES = 1;

/** The name a page goes by, for `recall` on it. */
export const entityName = (entity: Entity): string =>
  (entity.world ?? entity.personal)!.name;

/**
 * `On your mind`, most relevant first, each entity kept or dropped whole:
 * everything they know of it, or with `focus` what bears on the moment
 * (`inFocus`) and the passage the moment is most about (`PASSAGE_FLOOR`,
 * `MAX_PASSAGES`), and nothing of one where that is only its name. With `more`,
 * an entry that shows less than they know says how much more and how to get it,
 * as a file read says how many lines are left: a page read as one line looked
 * whole, and its rules in the rest never came to mind or to `recall`
 * (2026-12-02).
 */
export function renderOnYourMind(
  entities: readonly Entity[],
  options: RenderOptions & {
    readonly focus?: Focus;
    /** Stories they still have in full (`wholeStories`). */
    readonly whole?: ReadonlySet<string>;
    readonly more?: (entity: Entity, words: number) => string | undefined;
  },
): { readonly text: string; readonly ids: readonly string[] } {
  const parts: string[] = [];
  const ids: string[] = [];
  let remaining = options.maxTokens;
  let passagesLeft = MAX_PASSAGES;
  // Of their days, yesterday whole and one older as its line: by day 7 a turn
  // showed five and a half whole days, each with its dream.
  let recentDayLeft = 1;
  let olderDayLeft = 1;
  let storiesLeft = MAX_STORIES;
  let wholeLeft = MAX_WHOLE_STORIES;
  for (const entity of entities) {
    if (options.focus && entity.personal?.kind === "day") {
      if (isRecentDay(entity, options.focus)) {
        if (recentDayLeft <= 0) continue;
        recentDayLeft -= 1;
      } else {
        if (olderDayLeft <= 0) continue;
        olderDayLeft -= 1;
      }
    }
    const isStory = entity.personal?.kind === "story";
    if (options.focus && isStory && storiesLeft <= 0) continue;
    const shown = options.focus
      ? inFocus(entity, options.nameOf, options.focus)
      : undefined;
    const rendered = renderEntity(entity, options.nameOf, shown);
    // The passage the moment is most about, as it was cut: not for a day's
    // page, which shows whole, nor one already shown.
    const passage =
      shown && passagesLeft > 0 && !isStory && entity.personal?.kind !== "day"
        ? (entity.passages ?? [])
            .filter((candidate) => candidate.score >= PASSAGE_FLOOR)
            .map((candidate) =>
              flatten(
                plainLinks(candidate.text, (id) => options.nameOf(id) ?? id),
              ),
            )
            .find((text) => !rendered.includes(text))
        : undefined;
    if (shown && shown.size <= 1 && !passage) continue;
    // One they still have in full comes back so, if there is room for it, and
    // any that is named: that is asking for it.
    if (
      shown &&
      isStory &&
      wholeLeft > 0 &&
      (options.whole?.has(entity.id) || entity.signals.includes("mention"))
    ) {
      const whole = renderEntity(entity, options.nameOf);
      const tokens =
        options.estimate(whole) + (parts.length ? options.estimate("\n") : 0);
      if (tokens <= remaining) {
        parts.push(whole);
        ids.push(entity.id);
        remaining -= tokens;
        storiesLeft -= 1;
        wholeLeft -= 1;
        continue;
      }
    }
    let text = passage ? `${rendered}\n  ${passage}` : rendered;
    if (shown && options.more) {
      // What `recall` shows of it: everything they know.
      const held = heldWords(renderEntity(entity, options.nameOf), text);
      const more = held >= MORE_WORDS_MIN ? options.more(entity, held) : "";
      if (more) {
        const [first, ...rest] = text.split("\n");
        text = [`${first} ${more}`, ...rest].join("\n");
      }
    }
    const tokens =
      options.estimate(text) + (parts.length ? options.estimate("\n") : 0);
    if (tokens > remaining) continue;
    parts.push(text);
    ids.push(entity.id);
    remaining -= tokens;
    if (passage) passagesLeft -= 1;
    if (isStory) storiesLeft -= 1;
  }
  return { text: parts.join("\n"), ids };
}

/**
 * `People you know`: their own people pages, most familiar first (`scores`,
 * `familiarity.ts`), leaving out anyone already shown this turn (`exclude`).
 */
export function renderRoster(
  pages: Iterable<Page>,
  limit: number,
  worldName: (id: string) => string | undefined,
  scores: ReadonlyMap<string, number>,
  exclude: ReadonlySet<string>,
): string {
  const score = (page: Page): number =>
    scores.get(page.id) ?? Number.NEGATIVE_INFINITY;
  const people = [...pages]
    .filter(
      (page) =>
        page.kind === "person" &&
        // A visitor is known when they speak, but is nobody to go and find.
        !isGuest(page.personId ?? page.id) &&
        !exclude.has(page.id) &&
        !(page.personId !== undefined && exclude.has(page.personId)),
    )
    .sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id))
    .slice(0, limit);
  return people
    .map((page) => {
      const name = worldName(page.id) ?? page.name;
      const id = page.personId ?? page.id;
      return `${name} \`${id}\`${page.relation ? ` (${page.relation})` : ""}`;
    })
    .join("; ");
}

/** Words an entry `recall` shows unless it is what they asked for by name. */
export const RECALL_ENTRY_WORDS = 120;

/**
 * An entry as `recall` shows it: `whole` when they named it, else its first
 * `RECALL_ENTRY_WORDS` words, with `more` saying how much is left and how to
 * get it. Five whole pages led every recall, ahead of what was said.
 */
export function recallEntry(
  entity: Entity,
  nameOf: RenderOptions["nameOf"],
  query: string,
  more: (words: number) => string | undefined,
  /** The story they were after: all of it, whatever they called it. */
  isSought = false,
): string {
  const whole = renderEntity(entity, nameOf);
  const page = entity.world ?? entity.personal;
  const asked = query.toLowerCase();
  const named = [page?.name, ...(page?.aliases ?? []), entity.id].some(
    (name) => name && name.length > 1 && asked.includes(name.toLowerCase()),
  );
  if (named || isSought) return whole;
  let count = 0;
  const kept: string[] = [];
  for (const line of whole.split("\n")) {
    const words = line.split(/\s+/).filter(Boolean);
    if (count + words.length > RECALL_ENTRY_WORDS) {
      if (!kept.length) kept.push(words.slice(0, RECALL_ENTRY_WORDS).join(" "));
      break;
    }
    kept.push(line);
    count += words.length;
  }
  const shown = kept.join("\n");
  const held = heldWords(whole, shown);
  if (held < MORE_WORDS_MIN) return whole;
  const marker = more(held);
  if (!marker) return shown;
  const [first, ...rest] = shown.split("\n");
  return [`${first} ${marker}`, ...rest].join("\n");
}
