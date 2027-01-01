import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { namesOf } from "../context-engine/decision-context.ts";
import { shortDate } from "../context-engine/format.ts";
import { isGuest, isUser } from "../identity.ts";
import { pageIdOf } from "./familiarity.ts";
import { searchWords, type MemoryIndex } from "./index.ts";
import { LEARNED, lessonsIn, withLesson } from "./lessons.ts";
import {
  LATELY,
  LINKED,
  ONES,
  type Page,
  type PageKind,
  parsePage,
  plainLinks,
} from "./page.ts";
import { mentionsIn, pageNames, sightOf } from "./retrieve.ts";
import type { Said, Speaker } from "./said.ts";
import { readSource } from "./source.ts";
import {
  hasName,
  type Linkable,
  storyId,
  storyText,
  visitorNames,
  withPart,
  withSaid,
  withStory,
  withStrength,
} from "./story-page.ts";
import {
  newPage,
  sectionOf,
  withField,
  withLead,
  withoutPlansBefore,
  withSection,
} from "./writes.ts";

/**
 * What a look back reads and writes of a character's own wiki (memory.md §7.8):
 * who they are, what they remember of late and what they know of who and what
 * came up; then their stories, and what those changed.
 */
export interface OwnLife {
  /** Who they are; how they have been, and what they learned about life. */
  readonly self: (agentId: string) => {
    readonly card: string;
    readonly lately?: string;
  };
  /** The stories that moved last, the last one at the end. */
  readonly stories: (agentId: string, most: number) => readonly ToldStory[];
  /** The last message any story of theirs tells of. */
  readonly toldThrough: (agentId: string) => number;
  /**
   * The pages about these people and about what `words` bring up, theirs and
   * the world's, and who of the people has none.
   */
  readonly wiki: (
    agentId: string,
    people: readonly Speaker[],
    words: string,
  ) => {
    readonly pages: readonly WikiEntry[];
    readonly unknown: readonly Speaker[];
  };
  /** The page that goes by this name, theirs or the world's. */
  readonly find: (agentId: string, name: string) => WikiEntry | undefined;
  /** Writes down what a look back came to. */
  readonly keep: (
    agentId: string,
    look: {
      /** How they have been lately, or nothing new. */
      readonly lately: string;
      /** Who spoke or was there. */
      readonly cast: readonly Speaker[];
      readonly pages: readonly (PageChange & {
        readonly said: readonly Said[];
      })[];
      readonly stories: readonly StoryPart[];
    },
  ) => void;
}

/** A story of theirs as its page tells it. */
export interface ToldStory {
  readonly id: string;
  readonly title: string;
  readonly what: string;
  /** All of it so far. */
  readonly told: string;
  /** The day of its last part, as a reader says it. */
  readonly seen: string;
  readonly said: readonly Said[];
}

/** What they know of someone or something, as a look back is shown it. */
export interface WikiEntry {
  readonly id: string;
  readonly name: string;
  readonly person: boolean;
  /** Someone's own id, where the page's is another (a visitor's). */
  readonly personId?: string;
  /** The world has a page on it, so everybody can look up what it is. */
  readonly known: boolean;
  /** What their own page says it is. */
  readonly is: string;
  /** `text` has all that a look back may put something else in place of. */
  readonly whole: boolean;
  /** The single ones of its kind on their page. */
  readonly each: readonly (readonly [name: string, text: string])[];
  readonly text: string;
}

/** What a look back changes on one page; what is left empty stays. */
export interface PageChange {
  /** The page of a thing they have or the world has. */
  readonly id?: string;
  /** Whom it is about, if someone. */
  readonly person?: Speaker;
  readonly name: string;
  /**
   * They had all of their page in front of them. If not, what it is stays as it
   * says, and so does what is open: nobody can keep what they didn't see.
   */
  readonly whole?: boolean;
  /** What it is; the world's own page keeps saying that itself. */
  readonly is: string;
  /** What they or it are to them now. */
  readonly now: string;
  readonly thinks?: string;
  readonly each: readonly (readonly [name: string, text: string])[];
}

/** A story, or what comes next in one. */
export interface StoryPart {
  /** The page it goes on. */
  readonly page?: string;
  readonly title: string;
  readonly what: string;
  readonly told: string;
  /** Sim dates it began and ended on. */
  readonly date: string;
  readonly seen: string;
  readonly strength?: number;
  readonly learned?: string;
  /** What it came out of: a page, or one of these stories by its place. */
  readonly cameFrom?: string | number;
  readonly places: readonly string[];
  readonly said: readonly Said[];
}

/** Characters of who they are that a look back is shown. */
const CARD_CHARS = 6_000;
/** Of what is said on one page, and of a world page's summary. */
const VIEW_CHARS = 900;
const SUMMARY_CHARS = 150;
/** Single ones of a kind shown, the last to be written down. */
const ONES_SHOWN = 12;
/** Notes shown of someone, the newest. */
const NOTES_SHOWN = 3;
/** Pages of the world on things that came up, and of their own. */
const WORLD_THINGS = 8;
const OWN_THINGS = 25;
/** Words of the longest name looked for. */
const NAME_WORDS = 4;

const flat = (text: string): string => text.replace(/\s+/g, " ").trim();
const key = (name: string): string =>
  (name.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");

/** How often every run of up to `NAME_WORDS` words comes up in a text. */
function runsOf(text: string): ReadonlyMap<string, number> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const runs = new Map<string, number>();
  for (let i = 0; i < words.length; i += 1)
    for (let n = 1; n <= NAME_WORDS && i + n <= words.length; n += 1) {
      const run = words.slice(i, i + n).join(" ");
      runs.set(run, (runs.get(run) ?? 0) + 1);
    }
  return runs;
}

const LINE = /^- ([^:]+): (.+)$/;
/** The single ones of its kind that a page lists. */
const eachOn = (page: Page | undefined): (readonly [string, string])[] =>
  (page?.sections.find(({ title }) => title === ONES)?.text ?? "")
    .split("\n")
    .flatMap((line) => {
      const [, name, text] = LINE.exec(line.trim()) ?? [];
      return name ? [[name, text] as const] : [];
    });

/** The page with these single ones too: one told again gives way to that. */
function withEach(raw: string, more: PageChange["each"]) {
  if (!more.length) return raw;
  // Whatever else is written there by hand stays as it is.
  const lines = sectionOf(raw, ONES).trim().split("\n").filter(Boolean);
  for (const [name, text] of more) {
    const at = lines.findIndex((line) => {
      const [, had] = LINE.exec(line) ?? [];
      // One of only an emoji has no words to go by.
      return had && (had === name || (key(name) && key(had) === key(name)));
    });
    if (at < 0) lines.push(`- ${name}: ${text}`);
    else lines[at] = `- ${LINE.exec(lines[at])![1]}: ${text}`;
  }
  // By any of their names the page comes to mind.
  const aliases = new Set([
    ...parsePage(raw, "concepts/x.md").aliases,
    ...lines.flatMap((line) => LINE.exec(line)?.[1] ?? []),
  ]);
  return withField(
    withSection(raw, ONES, lines.join("\n")),
    "aliases",
    JSON.stringify([...aliases]),
  );
}

/** What someone is to them in a few words, when it begins with that. */
const RELATION = /^([^.:;,—–\n]{2,40})[.:;,—–]\s+([^]+)$/;
const RELATION_WORDS = 4;

/** The page with how things stand now, in place of what was open before. */
function withNow(
  raw: string,
  now: string,
  { person, whole }: { readonly person: boolean; readonly whole: boolean },
): string {
  if (!now) return raw;
  const [, short, rest] = RELATION.exec(now) ?? [];
  const relation =
    person && short && short.split(" ").length <= RELATION_WORDS
      ? short
      : undefined;
  const next = withSection(raw, LATELY, relation ? rest : now);
  const settled =
    whole && /^## Open threads[ \t]*$/im.test(next)
      ? withSection(next, "Open threads", "")
      : next;
  return relation
    ? withField(settled, "relation", JSON.stringify(relation))
    : settled;
}

export function createOwnLife(deps: {
  readonly index: MemoryIndex;
  readonly workspaceOf: (agentId: string) => string;
  /** A write to their memories that playing makes, not they themselves. */
  readonly write: (
    agentId: string,
    file: string,
    change: (raw: string | undefined) => string,
  ) => void;
  /** A page id for a name. */
  readonly slug: (name: string) => string;
  /** Embeds what changed of their wiki, without waiting. */
  readonly embed: (agentId: string) => void;
  /** Sim time. */
  readonly now: () => number;
  readonly warn: (message: string) => void;
}): OwnLife {
  const { index, workspaceOf, write } = deps;
  const wikiOf = (agentId: string) => path.join(workspaceOf(agentId), "wiki");
  const memoryOf = (agentId: string) =>
    path.join(workspaceOf(agentId), "MEMORY.md");
  const nameOf = (id: string): string =>
    index.world().pages.get(id)?.name ?? id;
  const plain = (text: string): string => flat(plainLinks(text, nameOf));

  /** What they know of a page, in the words of both. */
  const entryOf = (
    agentId: string,
    id: string,
    personId?: string,
    personal = index.personal(agentId),
  ): WikiEntry | undefined => {
    const canon = index.world().pages.get(id);
    const own = personal.get(id);
    const page = canon ?? own;
    if (!page || page.kind === "story" || page.kind === "day") return undefined;
    const section = (wanted: string) =>
      own?.sections.find(({ title }) => title === wanted)?.text ?? "";
    const now = [own?.relation && `${own.relation}.`, section(LATELY)]
      .filter(Boolean)
      .join(" ");
    const standing = [
      own?.lead,
      // As they are asked to write it: before the lead it ends up in that.
      now && `Now: ${now}`,
      own?.openThreads.length && `Open: ${own.openThreads.join("; ")}`,
    ]
      .filter(Boolean)
      .join(" ");
    const view = [
      standing,
      own?.theyThinkOfMe && `What they think of you: ${own.theyThinkOfMe}`,
      ...lessonsIn(section(LEARNED)).map(({ text }) => `Learned: ${text}`),
      ...[...(own?.notes ?? [])]
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, NOTES_SHOWN)
        .map(({ text }) => `Noted: ${text}`),
    ]
      .filter(Boolean)
      .join(" ");
    const each = eachOn(own);
    const everybody =
      canon &&
      (view
        ? !own?.lead && canon.summary
        : `Nothing of your own yet. Everybody knows: ${canon.summary}`);
    return {
      id,
      name: page.name,
      person: page.kind === "person",
      ...((personId ?? page.personId)
        ? { personId: personId ?? page.personId }
        : {}),
      known: canon !== undefined,
      is: plain(own?.lead ?? ""),
      whole: plain(standing).length <= VIEW_CHARS,
      each,
      text: [
        `${page.name}${personId && isGuest(personId) ? " (visitor)" : ""} (${canon ? "known" : "yours"}): ${[
          plain(view).slice(0, VIEW_CHARS),
          everybody && plain(everybody).slice(0, SUMMARY_CHARS),
        ]
          .filter(Boolean)
          .join(" ")}`,
        ...each
          .slice(-ONES_SHOWN)
          .map(([name, text]) => `   - ${name}: ${plain(text)}`),
      ].join("\n"),
    };
  };
  /** Their own pages on things nobody else has one on. */
  const ownThings = (agentId: string): Page[] => {
    const { pages } = index.world();
    return [...index.personal(agentId).values()].filter(
      ({ id, kind }) => kind === "concept" && !pages.has(id),
    );
  };
  const storyPages = (agentId: string): Page[] =>
    [...index.personal(agentId).values()].filter(
      ({ kind }) => kind === "story",
    );
  /** The day of its last part; one written by hand may have none. */
  const dayOf = ({ seen, date }: Page): string => {
    const day = seen ?? date;
    return day ? shortDate(day.slice(0, 10)) : "";
  };
  const lastSaid = ({ said }: Page): number =>
    Math.max(0, ...said.map(({ to }) => to));

  /** Whom and what a story's words name, of what has a page to link to. */
  const touchedBy = (
    agentId: string,
    words: string,
    cast: readonly Speaker[],
  ): Map<string, Linkable> => {
    const world = index.world();
    const personal = index.personal(agentId);
    const { candidates } = sightOf(index, { agentId, now: deps.now() });
    const touched = new Map<string, Linkable>();
    const isCharacter = (called: string): boolean =>
      [...world.pages.values()].some(
        (page) =>
          page.kind === "person" &&
          namesOf(page.id, page).some(
            (one) => one.toLowerCase() === called.toLowerCase(),
          ),
      );
    for (const { id, name } of cast) {
      const page = pageIdOf(id);
      if (!isGuest(id) || !personal.has(page)) continue;
      const names = visitorNames(name);
      // The words can't say which of two by one name they mean.
      if (hasName(words, names) && !names.some(isCharacter))
        touched.set(page, { id: page, names });
    }
    for (const id of mentionsIn(words, candidates.values())) {
      const page = candidates.get(id)!;
      if (id === agentId || page.kind === "story" || touched.has(id)) continue;
      const names =
        page.kind === "person" ? namesOf(id, page) : pageNames(page);
      if (page.kind !== "person" || world.pages.has(id))
        touched.set(id, { id, names });
      else {
        // Nor is anyone else the world has no page on taken for a character.
        const own = names.filter((name) => !isCharacter(name));
        if (hasName(words, own)) touched.set(id, { id, names: own });
      }
    }
    return touched;
  };

  const writePage = (
    agentId: string,
    id: string,
    kind: PageKind,
    change: (raw: string | undefined) => string,
  ): void => {
    const wiki = wikiOf(agentId);
    write(agentId, path.join(wiki, readSource(wiki, id, kind).path), change);
  };

  const keepPage = (
    agentId: string,
    {
      id: known,
      person,
      name,
      is,
      now,
      thinks,
      each,
      whole = false,
      said,
    }: PageChange & {
      readonly said: readonly Said[];
    },
  ): void => {
    if (person && isUser(person.id)) return;
    const id = known ?? (person ? pageIdOf(person.id) : deps.slug(name));
    if (!id) return;
    const world = index.world().pages.get(id);
    const page = index.personal(agentId).get(id);
    writePage(
      agentId,
      id,
      page?.kind ?? world?.kind ?? (person ? "person" : "concept"),
      (raw) => {
        let next =
          raw ??
          newPage(
            world?.name ?? name,
            "seen it",
            person && isGuest(person.id) ? person.id : undefined,
          );
        // What everybody can look up is on the world's page.
        if (is && !world && (whole || !page?.lead)) next = withLead(next, is);
        next = withNow(next, now, { person: person !== undefined, whole });
        if (thinks) next = withSection(next, "What they think of me", thinks);
        return withSaid(world ? next : withEach(next, each), said);
      },
    );
  };

  /** A lesson goes on the page of whom or what it names, else in `MEMORY.md`. */
  const learn = (
    agentId: string,
    { learned: text, seen: date }: StoryPart,
    story: { readonly id: string; readonly name: string },
    cast: readonly Speaker[],
  ): void => {
    if (!text) return;
    const lesson = { date, text };
    const about = [...touchedBy(agentId, text, cast).keys()].find((id) =>
      index.personal(agentId).has(id),
    );
    if (about)
      writePage(
        agentId,
        about,
        index.personal(agentId).get(about)!.kind,
        (raw) => withLesson(raw!, lesson, [story]),
      );
    else
      write(agentId, memoryOf(agentId), (raw) =>
        withLesson(raw ?? "", lesson, [story]),
      );
  };

  const keepStory = (
    agentId: string,
    story: StoryPart,
    cast: readonly Speaker[],
    ids: readonly string[],
  ): string => {
    const { title, what, told, places } = story;
    const personal = index.personal(agentId);
    const { pages } = index.world();
    const touched = touchedBy(agentId, [title, what, told].join("\n"), cast);
    for (const place of places)
      if (pages.has(place) && !touched.has(place))
        touched.set(place, { id: place, names: [] });
    const id =
      story.page ?? storyId(story.date, title, (taken) => personal.has(taken));
    const from =
      typeof story.cameFrom === "number" ? ids[story.cameFrom] : story.cameFrom;
    const cause = from === undefined ? undefined : personal.get(from);
    writePage(agentId, id, "story", (raw) => {
      let next =
        story.page && raw
          ? withPart(raw, story, [...touched.values()])
          : storyText(story, [...touched.values()]);
      if (story.strength !== undefined)
        next = withStrength(next, story.strength);
      next = withSaid(next, story.said);
      return cause ? withStory(next, "came out of", cause) : next;
    });
    if (cause)
      writePage(agentId, cause.id, "story", (raw) =>
        withStory(raw!, "led to", { id, name: title }),
      );
    learn(agentId, story, { id, name: title }, cast);
    return id;
  };

  return {
    self: (agentId) => {
      const page = index.world().pages.get(agentId);
      const parts = (page?.sections ?? []).filter(
        ({ title }) => title !== "Profile",
      );
      const inner = parts.filter(({ title }) =>
        /^(?:Inner|Voice|In (?:his|her|their) own)\b/i.test(title),
      );
      const card = [
        page?.lead,
        ...(inner.length ? inner : parts).map(
          ({ title, text }) => `## ${title}\n\n${text}`,
        ),
      ]
        .filter(Boolean)
        .join("\n\n");
      const file = memoryOf(agentId);
      const memory = existsSync(file) ? readFileSync(file, "utf8") : "";
      const lately = [
        plain(sectionOf(memory, LATELY)),
        ...lessonsIn(sectionOf(memory, LEARNED)).map(
          ({ text }) => `Learned: ${text}`,
        ),
      ]
        .filter(Boolean)
        .join("\n");
      return {
        card: plainLinks(card, nameOf).slice(0, CARD_CHARS),
        ...(lately ? { lately } : {}),
      };
    },
    stories: (agentId, most) =>
      storyPages(agentId)
        .sort((a, b) => lastSaid(a) - lastSaid(b) || a.id.localeCompare(b.id))
        .slice(-most)
        .map((page) => ({
          id: page.id,
          title: page.name,
          what: plain(page.lead),
          told: page.sections
            .filter(({ title }) => title !== LINKED)
            .map(({ text }) => plainLinks(text, nameOf))
            .join("\n\n"),
          seen: dayOf(page),
          said: page.said,
        })),
    toldThrough: (agentId) => Math.max(0, ...storyPages(agentId).map(lastSaid)),
    wiki: (agentId, people, words) => {
      const world = index.world();
      const personal = index.personal(agentId);
      const { candidates } = sightOf(index, { agentId, now: deps.now() });
      const met = people
        .filter(({ id }) => !isUser(id))
        .map((person) => ({
          person,
          entry: entryOf(agentId, pageIdOf(person.id), person.id, personal),
        }));
      const runs = runsOf(words);
      const cameUp = (page: Page): number =>
        [...new Set([page.name, ...page.aliases].map(key))].reduce(
          (sum, name) => sum + (name.length > 2 ? (runs.get(name) ?? 0) : 0),
          0,
        );
      const known = [...candidates.values()]
        .filter(({ id }) => world.pages.get(id)?.kind === "concept")
        .map((page) => ({ page, times: cameUp(page) }))
        .filter(({ times }) => times)
        .sort((a, b) => b.times - a.times)
        .slice(0, WORLD_THINGS);
      const own = ownThings(agentId);
      const heard = new Set(own.length > OWN_THINGS ? searchWords(words) : []);
      /** Named, or about the same: all of them would not fit. */
      const near = (page: Page): number => {
        const about = new Set(
          searchWords([page.name, page.lead, ...page.aliases].join(" ")),
        );
        const shared = [...about].filter((word) => heard.has(word)).length;
        return cameUp(page) + shared / Math.sqrt(about.size || 1);
      };
      const things = (
        own.length > OWN_THINGS
          ? own
              .map((page) => ({ page, near: near(page) }))
              .sort((a, b) => b.near - a.near)
              .slice(0, OWN_THINGS)
              .map(({ page }) => page)
          : own
      ).map(({ id }) => id);
      return {
        pages: [
          ...met.flatMap(({ entry }) => entry ?? []),
          ...[...known.map(({ page }) => page.id), ...things].flatMap(
            (id) => entryOf(agentId, id, undefined, personal) ?? [],
          ),
        ],
        unknown: met.flatMap(({ person, entry }) => (entry ? [] : person)),
      };
    },
    find: (agentId, name) => {
      const wanted = key(name).replace(/^(?:the|an?) /, "");
      if (!wanted) return undefined;
      const goesBy = (page: Page): boolean =>
        [page.name, page.id, ...page.aliases].some(
          (one) => key(one).replace(/^(?:the|an?) /, "") === wanted,
        );
      const isOne = ({ kind }: Page) => kind !== "story" && kind !== "day";
      const page =
        [...index.personal(agentId).values()].find(
          (one) => isOne(one) && goesBy(one),
        ) ?? [...index.world().pages.values()].find(goesBy);
      return page && entryOf(agentId, page.id);
    },
    keep: (agentId, { lately, cast, pages, stories }) => {
      // Asked again, the whole look would be paid for again.
      const kept = <T>(what: string, keep: () => T): T | undefined => {
        try {
          return keep();
        } catch (error) {
          deps.warn(
            `Memory: ${agentId} did not keep ${what}: ${String(error)}`,
          );
          return undefined;
        }
      };
      // First, so that the stories can link to them.
      for (const page of pages)
        kept(`what they think of ${page.name}`, () => keepPage(agentId, page));
      const ids: string[] = [];
      for (const story of stories)
        ids.push(
          kept("a story", () => keepStory(agentId, story, cast, ids)) ?? "",
        );
      const today = new Date(deps.now()).toISOString().slice(0, 10);
      const file = memoryOf(agentId);
      const before = existsSync(file) ? readFileSync(file, "utf8") : "";
      const next = (raw: string): string => {
        const text = withoutPlansBefore(raw, today);
        return lately ? withSection(text, LATELY, lately) : text;
      };
      if (next(before) !== before)
        kept("how they have been", () =>
          write(agentId, file, (raw) => next(raw ?? "")),
        );
      deps.embed(agentId);
    },
  };
}
