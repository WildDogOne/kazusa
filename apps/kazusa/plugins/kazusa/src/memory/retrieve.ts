import type { PageLink } from "../messaging/episodes.ts";
import { pageIdOf } from "./familiarity.ts";
import { DEPTHS, type Depth, type Knowledge } from "./knowledge.ts";
import {
  cosine,
  personalScope,
  type MemoryIndex,
  type SearchHit,
} from "./index.ts";
import { NAME_LIKE_WORDS, searchWords, STOPWORDS } from "./index.ts";
import { LEVELS, type HistoryLine, type Note, type Page } from "./page.ts";

export interface RetrievalRequest {
  readonly agentId: string;
  /** What is happening to them now: the stimulus. */
  readonly stimulus: string;
  /** An ongoing concern, searched alongside the incoming stimulus. */
  readonly background?: string;
  /** Ids in front of them: people here, senders, the current place. */
  readonly seeds?: readonly string[];
  /** People they owe a reply: on their mind, but not who they face now. */
  readonly unanswered?: readonly string[];
  /**
   * What is physically in front of them. Contact shows a stranger's lead and an
   * unknown place, whatever their depth.
   */
  readonly contact?: readonly string[];
  /** Their plans for today, searched even when something else is perceived. */
  readonly plans?: readonly string[];
  /** How familiar each page is to them (`familiarity.ts`), by page id. */
  readonly familiarity?: ReadonlyMap<string, number>;
  /** How easily each of their stories comes to mind (`familiarity.ts`). */
  readonly stories?: ReadonlyMap<string, number>;
  /** One query vector, for callers with a single concern. */
  readonly queryVector?: Float32Array;
  /** One vector for each independently searched concern. */
  readonly queryVectors?: readonly Float32Array[];
  /** Sim time, for what counts as recent. */
  readonly now: number;
  /**
   * Texts that came to mind with this (recalled chat episodes): the pages they
   * name come up too, one hop, as a signal of their own.
   */
  readonly recalled?: readonly string[];
  /** What a named thing's own text brings to mind (on by default). */
  readonly associations?: boolean;
}

export type Signal =
  | "seed"
  | "mention"
  | "keyword"
  | "semantic"
  | "news"
  | "graph"
  | "salience"
  | "familiarity"
  /** Something that happened to them, near what is happening now. */
  | "story"
  /** Named in a conversation that came to mind with it. */
  | "episode";

/** A personal page and the world page with one id, as one thing they know. */
export interface Entity {
  readonly id: string;
  readonly personal?: Page;
  readonly world?: Page;
  readonly knowledge: Knowledge;
  readonly signals: readonly Signal[];
  readonly score: number;
  /** The text that brought it up, when it isn't already its lead. */
  readonly matched?: string;
  /**
   * Every passage of it the cues reached, by keyword or vector: what of it
   * bears on the moment.
   */
  readonly reached?: readonly string[];
  /**
   * The reached passages beyond its name and summary, by how near each is to
   * what the moment is about (cosine to the closest concern), best first; only
   * those embedded, and only when the turn has query vectors. Keyword and
   * vector hits score on scales of their own, so this one scale is what they
   * are compared by.
   */
  readonly passages?: readonly ScoredPassage[];
  /**
   * On a story a cue reached: how near it is to the moment, and how easily it
   * comes to mind, in one number (`STORY`).
   */
  readonly recalled?: number;
  /** Dated world events they have seen or heard, newest first. */
  readonly history: readonly HistoryLine[];
  /** A person's groups that they know well enough to know who is in them. */
  readonly groups?: readonly string[];
}

/**
 * A reached passage this near the moment (cosine to its closest concern) shows
 * under its entry. Read on 308 live turns (2026-12-03): below it, passages
 * mostly share the moment's register, not its subject.
 */
export const PASSAGE_FLOOR = 0.45;

export interface ScoredPassage {
  readonly text: string;
  readonly score: number;
}

export const WEIGHTS: Readonly<Record<Signal, number>> = {
  seed: 4,
  mention: 3,
  keyword: 1.5,
  semantic: 1.5,
  news: 1,
  graph: 1,
  episode: 1,
  salience: 0.5,
  familiarity: 0.5,
  story: 1.5,
};

/**
 * What brings a story to mind, added up on the scale of cosine: how near it is
 * to the moment, then how easily it is recalled. The one place to tune it.
 */
export const STORY = {
  /**
   * For each point of `storyActivation`: about 0.1 between a big day a week ago
   * and a small one a month ago, as much as between a passage on the subject
   * and one that only shares its tone.
   */
  activation: 0.03,
  /** Someone in it is in front of them, or named. */
  company: 0.03,
  /** Beside its cosine, for the words it shares with the moment. */
  words: 0.05,
  /** In place of a cosine, when there is none. */
  wordsAlone: 0.55,
  /**
   * Of the words worth searching for, the share it needs: two at least, or the
   * only one there is.
   */
  share: 0.4,
  /**
   * From here on it is what `recall` was after, and shows whatever else the
   * words name. Asked about 25 events in someone else's words, their own story
   * of it was in the first five 9 times; of what else they were asked, a fifth
   * is this near to one (2026-12-05).
   */
  sought: 0.55,
  /** At most this many a turn. */
  count: 4,
} as const;
export const RANK_CONSTANT = 10;
/** Keyword hits this far below the best are noise. */
export const KEYWORD_FLOOR = 0.3;
const MAX_KEYWORD_PAGES = 8;
/**
 * Words a page must share with what was said to come up on keywords alone: one
 * is chance ("activity", "new"), two are a subject. Their own pages need one,
 * since a single cue brings back what you wrote yourself.
 */
const MIN_KEYWORD_WORDS = 2;
/** Of the words worth searching for, the share a page merely heard of needs. */
const HEARD_OF_SHARE = 0.5;
const PERSONAL_BOOST = 1.5;
/** Below this cosine, text-embedding-3-small is mostly finding shared register. */
const SEMANTIC_FLOOR = 0.38;
const MAX_SEMANTIC_PAGES = 6;
const RECENT_MS = 3 * 86_400_000;
const MAX_NEWS_PAGES = 2;

/** The links in the parts of a page someone knowing it this well can see. */
function visibleLinks(page: Page, depth: Depth): string[] {
  const at = DEPTHS.indexOf(depth);
  return [
    ...(at >= DEPTHS.indexOf("heard of") ? page.linksAt.heard : []),
    ...(at >= DEPTHS.indexOf("familiar") ? page.linksAt.knows : []),
    ...(at >= DEPTHS.indexOf("intimate") ? page.linksAt.close : []),
  ];
}

const isOrdinaryWord = (word: string): boolean =>
  STOPWORDS.has(word) || NAME_LIKE_WORDS.has(word);

const normalized = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const isLatin = (text: string): boolean =>
  /^[\p{Script=Latin}\p{N} ]+$/u.test(text);

/** A short name can cue recall without identifying the subject of a write. */
function namesOf(page: Page, includeShortName = true) {
  const names = [page.name, ...page.aliases].map((name) => ({
    name,
    capitalized: false,
  }));
  // A one-word id is an ordinary word until someone writes it as a name.
  names.push({ name: page.id, capitalized: !/[-_]/.test(page.id) });
  if (page.kind === "person") {
    if (includeShortName && page.shortName)
      names.push({ name: page.shortName, capitalized: true });
    for (const part of page.name.split(/\s+/)) {
      if (part !== page.name) names.push({ name: part, capitalized: true });
    }
  }
  return names;
}

/**
 * Every name a page answers to, as `mentionsIn` reads them: for a search that
 * finds the text first and checks it with `mentionsIn` after.
 */
export const pageNames = (page: Page): string[] => [
  ...new Set(namesOf(page).map(({ name }) => name)),
];

/** Who and what this text names, most mentions first. */
export function mentionsIn(
  text: string,
  candidates: Iterable<Page>,
  mode: "recall" | "write" = "recall",
): string[] {
  const exact = new Map<string, Set<string>>();
  const capitalized = new Map<string, Set<string>>();
  /** Acronyms like `HQ` must be written exactly so. */
  const verbatim = new Map<string, Set<string>>();
  const nonLatin: Array<[string, string]> = [];
  for (const page of candidates) {
    const names = namesOf(page, mode === "recall");
    for (const { name, capitalized: needsCapital } of names) {
      const key = normalized(name);
      if (key.length < 2) continue;
      const casedShortName =
        mode === "recall" &&
        needsCapital &&
        name === page.shortName &&
        /^\p{Cased}/u.test(key);
      if (!isLatin(key) && !casedShortName) {
        nonLatin.push([key, page.id]);
        continue;
      }
      if (key.length < 3) {
        if (/^\p{Lu}+$/u.test(name)) {
          const owners = verbatim.get(name) ?? new Set<string>();
          owners.add(page.id);
          verbatim.set(name, owners);
          continue;
        }
        if (!casedShortName || isOrdinaryWord(key)) continue;
      }
      const map = needsCapital ? capitalized : exact;
      const owners = map.get(key) ?? new Set<string>();
      owners.add(page.id);
      map.set(key, owners);
    }
  }
  const counts = new Map<string, number>();
  const hit = (id: string): void => {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  };
  const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((match) => ({
    word: match[0],
    lower: match[0].toLowerCase(),
    startsSentence:
      match.index === 0 || /[.!?\n]\s*$/.test(text.slice(0, match.index)),
  }));
  for (let start = 0; start < words.length; start++) {
    for (let size = 5; size >= 1; size--) {
      if (start + size > words.length) continue;
      const span = words.slice(start, start + size);
      const key = span.map(({ lower }) => lower).join(" ");
      const owners = exact.get(key);
      if (owners) {
        for (const id of owners) hit(id);
        start += size - 1;
        break;
      }
      if (mode === "write" && size !== 1) continue;
      const [first] = span;
      if (size === 1) {
        for (const id of verbatim.get(first.word) ?? []) hit(id);
      }
      if (
        !/^\p{Lu}/u.test(first.word) ||
        (size === 1 && first.startsSentence && isOrdinaryWord(first.lower))
      )
        continue;
      const named = capitalized.get(key);
      if (named) {
        for (const id of named) hit(id);
        start += size - 1;
        break;
      }
    }
  }
  const flat = normalized(text);
  for (const [key, id] of nonLatin) if (flat.includes(key)) hit(id);
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id]) => id);
}

const LINE = /^\s*-\s*\[[^\]]*\]\s*(?:\([^)]*\))?:?\s*/;

/**
 * What was actually said: the words of each `- [...]` line, without its
 * envelope. Whatever else a delivery holds (a check-in, the closing reminder)
 * is wording from skills; with no lines at all, that is the text.
 */
export function spokenText(stimulus: string): string {
  const lines = stimulus.split(/\r?\n/).filter((line) => LINE.test(line));
  return lines.length
    ? lines.map((line) => line.replace(LINE, "")).join("\n")
    : stimulus;
}

/**
 * What was said in each chat, newest line first: one text per chat, so one long
 * conversation can't take every word a search keeps (`searchWords` keeps the
 * first 24) from another, and a chat's latest words are the ones kept. With
 * `named`, each line keeps who said it (`Name: words`), as a saved chat chunk
 * is embedded.
 */
export function spokenByChat(
  stimulus: string,
  options?: { readonly named?: boolean },
): string[] {
  const chats = new Map<string, string[]>();
  for (const line of stimulus.split(/\r?\n/)) {
    const envelope = LINE.exec(line)?.[0];
    if (envelope === undefined) continue;
    const chat = /\]\s*\(([^)]*)\)/.exec(envelope)?.[1] ?? "";
    const words = line.slice(envelope.length);
    const name = options?.named
      ? /\[\s*([^`\]]*?)\s*`/.exec(envelope)?.[1]
      : undefined;
    chats.set(chat, [
      name ? `${name}: ${words}` : words,
      ...(chats.get(chat) ?? []),
    ]);
  }
  return [...chats.values()].map((lines) => lines.join("\n"));
}

/**
 * Distinct concurrent concerns, each with the text its vector is searched by:
 * what was said in each chat (embedded as a chat chunk is, `Name: words`),
 * ongoing activity and plans. In one text, a long conversation took every
 * searched word from a short one (lab, 2026-11-30).
 */
export function searchConcerns(
  request: RetrievalRequest,
): Array<{ readonly text: string; readonly named: string }> {
  const spoken = spokenByChat(request.stimulus);
  const named = spokenByChat(request.stimulus, { named: true });
  const concerns = [
    ...(spoken.length
      ? spoken.map((text, i) => ({ text, named: named[i] }))
      : [{ text: request.stimulus, named: request.stimulus }]),
    { text: request.background ?? "", named: request.background ?? "" },
    {
      text: (request.plans ?? []).join("\n"),
      named: (request.plans ?? []).join("\n"),
    },
  ].map(({ text, named }) => ({ text: text.trim(), named: named.trim() }));
  const seen = new Set<string>();
  return concerns.filter(({ text }) => {
    if (!text || seen.has(text)) return false;
    seen.add(text);
    return true;
  });
}

/** The concerns' texts, as words are searched (`searchConcerns`). */
export function searchTexts(request: RetrievalRequest): string[] {
  return searchConcerns(request).map((concern) => concern.text);
}

export function searchText(request: RetrievalRequest): string {
  return searchTexts(request).join("\n");
}

/** Who sent the lines of a delivery, from `- [Name \`id` time] …`. */
export function sendersOf(stimulus: string): string[] {
  return [
    ...new Set(
      [
        ...stimulus.matchAll(/^\s*-\s*\[[^\]`]*`((?:user:)?[^`]+)`[^\]]*\]/gm),
      ].map((match) => match[1]),
    ),
  ];
}

const notesByDate = (page: Page): Note[] =>
  [...page.notes].sort((a, b) => b.date.localeCompare(a.date));

/** What one character can know of the wiki, as every signal checks it. */
export interface Sight {
  /** How well they know a page, by id. */
  readonly knowledgeOf: (id: string) => Knowledge;
  /** A dated line of a world page's history they have seen or heard of. */
  readonly heardOf: (pageId: string, line: HistoryLine) => boolean;
  /** A page that may come to their mind: their own, or one they know of. */
  readonly eligible: (id: string) => boolean;
  /** A passage their depth lets them read. */
  readonly visible: (hit: SearchHit) => boolean;
  /**
   * The pages they can name, by id: every eligible world page, and their own
   * under their own name and the world's alike.
   */
  readonly candidates: ReadonlyMap<string, Page>;
}

/**
 * What a character can know of the wiki (memory.md §7.2): which pages, which
 * passages of them by depth, and which dated lines. Every hop of a recall,
 * through the wiki or from a page to their chats, asks this.
 */
export function sightOf(
  index: MemoryIndex,
  request: Pick<RetrievalRequest, "agentId" | "contact" | "now">,
): Sight {
  const { agentId } = request;
  const world = index.world();
  const personal = index.personal(agentId);
  const scope = personalScope(agentId);
  const contact = new Set((request.contact ?? []).map(pageIdOf));
  const knowledgeOf = (id: string): Knowledge => {
    const known = world.depth(agentId, id, personal.has(id));
    return contact.has(id) && DEPTHS.indexOf(known.depth) < 2
      ? { depth: "familiar", why: "it is right in front of them" }
      : known;
  };
  const today = new Date(request.now).toISOString().slice(0, 10);
  /** News once it breaks, and what they have been there to see. */
  const heardOf = (pageId: string, line: HistoryLine): boolean => {
    if (line.date > today) return false;
    if (line.to?.includes(agentId)) return true;
    const seen = personal.get(pageId)?.seen;
    if (seen && line.date <= seen) return true;
    return line.news && knowledgeOf(pageId).depth !== "none";
  };
  const eligible = (id: string): boolean =>
    id !== agentId &&
    (personal.has(id) ||
      (world.pages.has(id) && knowledgeOf(id).depth !== "none"));
  // Keywords and vectors: only passages this character's depth lets them
  // read.
  const visible = (hit: SearchHit): boolean => {
    if (hit.scope === scope) return true;
    if (hit.pageId === agentId) return false;
    if (hit.layer === "H")
      return heardOf(hit.pageId, {
        date: hit.date ?? "",
        news: hit.news ?? false,
        text: hit.text,
      });
    const depth = knowledgeOf(hit.pageId).depth;
    const needed: Depth =
      hit.layer === "L0"
        ? "heard of"
        : hit.layer === "L1"
          ? "familiar"
          : "intimate";
    return DEPTHS.indexOf(depth) >= DEPTHS.indexOf(needed);
  };
  const candidates = new Map<string, Page>();
  for (const page of world.pages.values()) {
    if (eligible(page.id)) candidates.set(page.id, page);
  }
  for (const page of personal.values()) {
    // Their own name for a thing and the world's both bring it to mind.
    const worldPage = world.pages.get(page.id);
    candidates.set(
      page.id,
      worldPage
        ? {
            ...page,
            shortName: page.shortName ?? worldPage.shortName,
            aliases: [
              ...new Set([
                ...page.aliases,
                ...worldPage.aliases,
                worldPage.name,
              ]),
            ],
          }
        : page,
    );
  }
  return { knowledgeOf, heardOf, eligible, visible, candidates };
}

/**
 * The pages `text` names that a character can see, as passive recall follows
 * them to their chats (memory.md §7.2): not their own page, not a day, not
 * `skip`; each with its names and the vectors of only the passages their depth
 * lets them read. A page they don't know, or someone else's own page, is never
 * one: this hop asks the wiki's eligibility, the next the chat store's who
 * heard what.
 */
export function linkedPages(
  index: MemoryIndex,
  request: Pick<RetrievalRequest, "agentId" | "contact" | "now">,
  text: string,
  skip: ReadonlySet<string> = new Set(),
): PageLink[] {
  const sight = sightOf(index, request);
  return mentionsIn(text, sight.candidates.values())
    .filter((id) => !skip.has(id) && sight.eligible(id))
    .flatMap((id) => {
      const page = sight.candidates.get(id)!;
      if (page.kind === "day") return [];
      // What the page is (its name, summary and lead), not each note or
      // section: those are moments of their own, and every one of them
      // linking on its own curve brought unrelated chats.
      const vectors = index
        .passages(request.agentId, id)
        .filter(
          (passage) =>
            (passage.layer === "L0" || passage.layer === "L1") &&
            sight.visible(passage),
        )
        .flatMap((passage) => (passage.vector ? [passage.vector] : []));
      return [
        {
          id,
          names: pageNames(page),
          mentions: (words: string) => mentionsIn(words, [page]).includes(id),
          ...(vectors.length ? { vectors } : {}),
        },
      ];
    });
}

/**
 * Prefetch (memory.md §7.2): deterministic, no model, no tool. Every signal
 * only ever sees what this character could know.
 */
export function retrieve(
  index: MemoryIndex,
  request: RetrievalRequest,
): Entity[] {
  const { agentId } = request;
  const world = index.world();
  const personal = index.personal(agentId);
  const { knowledgeOf, heardOf, eligible, visible, candidates } = sightOf(
    index,
    request,
  );
  const scope = personalScope(agentId);
  const pageOf = (id: string): Page | undefined =>
    personal.get(id) ?? world.pages.get(id);

  const lists = new Map<Signal, string[]>();
  const matched = new Map<string, string>();
  const reached = new Map<string, Set<string>>();
  const reach = (pageId: string, text: string): void => {
    (reached.get(pageId) ?? reached.set(pageId, new Set()).get(pageId)!).add(
      text,
    );
  };

  lists.set(
    "seed",
    [...new Set((request.seeds ?? []).map(pageIdOf))].filter(
      (id) => pageOf(id) && eligible(id),
    ),
  );

  const searched = searchText(request);
  const backticked = [
    ...`${request.stimulus}\n${request.background ?? ""}`.matchAll(
      /`((?:user:|guest:)?[a-z0-9][a-z0-9_-]*)`/g,
    ),
  ].map((match) => pageIdOf(match[1]));
  lists.set("mention", [
    ...new Set([
      ...mentionsIn(searched, candidates.values()),
      ...backticked.filter((id) => pageOf(id) && eligible(id)),
      ...mentionsIn(request.background ?? "", candidates.values()),
    ]),
  ]);

  // What the conversations that came to mind name, one hop: only pages
  // they can see, as for any mention.
  lists.set("episode", [
    ...new Set(
      (request.recalled ?? []).flatMap((text) =>
        mentionsIn(text, candidates.values()),
      ),
    ),
  ]);

  // Their own mind answers before common knowledge does.
  const interleave = (lists: readonly string[][]): string[] => [
    ...new Set(
      Array.from(
        { length: Math.max(0, ...lists.map((list) => list.length)) },
        (_, rank) =>
          lists.flatMap((list) =>
            list[rank] === undefined ? [] : [list[rank]],
          ),
      ).flat(),
    ),
  ];
  // Their stories are searched and ranked on their own (`STORY`), so that
  // hundreds of them never take the places of what else they know.
  const isStory = (id: string): boolean => personal.get(id)?.kind === "story";
  const hasStories = [...personal.keys()].some(isStory);
  /** The words each story shares with the moment, against its best match. */
  const storyWords = new Map<string, number>();
  const storyNear = new Map<string, number>();
  const raise = (to: Map<string, number>, id: string, value: number): void => {
    if (value > (to.get(id) ?? -Infinity)) to.set(id, value);
  };
  const keywordLists = searchTexts(request).map((query) => {
    const found = index.search(agentId, query).filter(visible);
    const stories = hasStories
      ? index.search(agentId, query, { stories: true }).filter(visible)
      : [];
    const top = Math.max(found[0]?.score ?? 0, stories[0]?.score ?? 0);
    const told = stories.filter((hit) => hit.score >= top * KEYWORD_FLOOR);
    const shared = index.wordsMatched(agentId, query, [
      ...new Set(told.map((hit) => hit.pageId)),
    ]);
    const asked = searchWords(query).length;
    const needed = Math.min(
      asked,
      Math.max(MIN_KEYWORD_WORDS, asked * STORY.share),
    );
    for (const { pageId, score } of told)
      if ((shared.get(pageId) ?? 0) >= needed)
        raise(storyWords, pageId, score / top);
    const hits = found
      .map((hit) =>
        hit.scope === scope
          ? { ...hit, score: hit.score * PERSONAL_BOOST }
          : hit,
      )
      .sort((a, b) => b.score - a.score);
    const best = hits[0]?.score ?? 0;
    const ids = [
      ...new Set(
        hits
          .filter((hit) => hit.score >= best * KEYWORD_FLOOR)
          .map((hit) => hit.pageId),
      ),
    ];
    const words = index.wordsMatched(agentId, query, ids);
    const kept = ids
      .filter(
        (id) =>
          // Their own pages on one shared word, but a day: every day shares
          // a word with any moment, so a day needs what the world's need.
          (personal.has(id) && personal.get(id)!.kind !== "day") ||
          (lists.get("seed") ?? []).includes(id) ||
          (lists.get("mention") ?? []).includes(id) ||
          (words.get(id) ?? 0) >=
            (knowledgeOf(id).depth === "heard of"
              ? Math.max(MIN_KEYWORD_WORDS, asked * HEARD_OF_SHARE)
              : MIN_KEYWORD_WORDS),
      )
      .slice(0, MAX_KEYWORD_PAGES);
    for (const hit of hits) {
      if (!kept.includes(hit.pageId)) continue;
      if (hit.score >= best * KEYWORD_FLOOR) reach(hit.pageId, hit.text);
      if (hit.layer !== "L0" && !matched.has(hit.pageId))
        matched.set(hit.pageId, hit.text);
    }
    return kept;
  });
  lists.set("keyword", interleave(keywordLists));
  const vectors =
    request.queryVectors ?? (request.queryVector ? [request.queryVector] : []);
  lists.set(
    "semantic",
    interleave(
      vectors.map((vector) => {
        const ids: string[] = [];
        if (hasStories)
          for (const { pageId, score } of index
            .nearest(agentId, vector, { stories: true })
            .filter(visible))
            raise(storyNear, pageId, score);
        for (const hit of index.nearest(agentId, vector).filter(visible)) {
          if (hit.score < SEMANTIC_FLOOR) break;
          reach(hit.pageId, hit.text);
          if (ids.includes(hit.pageId)) continue;
          ids.push(hit.pageId);
          if (!matched.has(hit.pageId) && hit.layer !== "L0")
            matched.set(hit.pageId, hit.text);
          if (ids.length >= MAX_SEMANTIC_PAGES) break;
        }
        return ids;
      }),
    ),
  );

  // Graph: one hop from what is already in front of them: their own links
  // first, then the links in the parts of the world page they can see, and a
  // place's area.
  const sources = [
    ...(lists.get("seed") ?? []),
    ...(lists.get("mention") ?? []),
  ];
  const graph = new Map<string, number>();
  for (const source of new Set(sources)) {
    const own = personal.get(source);
    const canon = world.pages.get(source);
    const neighbors = [
      ...(own?.links ?? []),
      ...(own?.touched ?? []),
      ...(canon?.place && canon.parent ? [canon.parent] : []),
      ...(canon ? visibleLinks(canon, knowledgeOf(source).depth) : []),
      ...[...personal.values()]
        .filter(
          (page) =>
            page.links.includes(source) || page.touched.includes(source),
        )
        .map((page) => page.id),
    ]
      .map((reference) => world.resolve(reference) ?? reference)
      .filter(
        (id) => id !== source && pageOf(id) && !isStory(id) && eligible(id),
      );
    for (const id of new Set(neighbors))
      graph.set(id, (graph.get(id) ?? 0) + 1);
  }
  // Associations: what a named thing's own text brings to mind. Each
  // passage of it they can read searches the rest of what they know, under
  // the keyword signal's rules (their own pages on one shared word, the
  // world's on two); what it reaches comes up with the passage shown.
  if (request.associations !== false)
    for (const id of lists.get("mention") ?? []) {
      const page = pageOf(id);
      if (!page || page.kind === "person") continue;
      for (const passage of index
        .passages(agentId, id)
        .filter((passage) => passage.layer !== "L0" && visible(passage))) {
        const hits = index
          .search(agentId, passage.text)
          .filter(
            (hit) =>
              hit.pageId !== id &&
              hit.layer !== "L0" &&
              !isStory(hit.pageId) &&
              visible(hit),
          );
        const best = hits[0]?.score ?? 0;
        const near = hits.filter((hit) => hit.score >= best * KEYWORD_FLOOR);
        const words = index.wordsMatched(
          agentId,
          passage.text,
          near.map((hit) => hit.pageId),
        );
        for (const hit of near) {
          if (!eligible(hit.pageId)) continue;
          if (
            hit.scope !== scope &&
            (words.get(hit.pageId) ?? 0) < MIN_KEYWORD_WORDS
          )
            continue;
          // Shown on what comes up anyway, never a reason to come up: on
          // labelled turns, the pages it raised were never needed.
          reach(hit.pageId, hit.text);
        }
      }
    }
  lists.set(
    "graph",
    [...graph].sort((a, b) => b[1] - a[1]).map(([id]) => id),
  );

  // Salience: what is unfinished or recent in their own mind.
  const recentSince = new Date(request.now - RECENT_MS)
    .toISOString()
    .slice(0, 10);
  lists.set("salience", [
    ...new Set([
      ...(request.unanswered ?? [])
        .map(pageIdOf)
        .filter((id) => pageOf(id) && eligible(id)),
      ...[...personal.values()]
        .filter(
          (page) =>
            page.openThreads.length > 0 ||
            (notesByDate(page)[0]?.date ?? "") >= recentSince,
        )
        .sort(
          (a, b) =>
            (notesByDate(b)[0]?.date ?? "").localeCompare(
              notesByDate(a)[0]?.date ?? "",
            ) || b.openThreads.length - a.openThreads.length,
        )
        .map((page) => page.id),
    ]),
  ]);

  // News, and word sent to them, finds them whether or not anyone mentions it.
  lists.set(
    "news",
    [...world.pages.values()]
      .flatMap((page) =>
        page.history
          .filter(
            (line) =>
              (line.news || line.to?.includes(agentId)) &&
              line.date >= recentSince &&
              heardOf(page.id, line),
          )
          .map((line) => ({ id: page.id, date: line.date })),
      )
      .filter(({ id }) => eligible(id))
      .sort((a, b) => b.date.localeCompare(a.date))
      .map(({ id }) => id)
      .filter((id, at, ids) => ids.indexOf(id) === at)
      .slice(0, MAX_NEWS_PAGES),
  );

  // What happened to them: near the moment first, then what is easy to recall.
  const company = new Set(sources);
  const recalled = new Map<string, number>();
  for (const id of new Set([...storyWords.keys(), ...storyNear.keys()])) {
    const page = personal.get(id)!;
    const cosine = storyNear.get(id);
    const words = storyWords.get(id) ?? 0;
    const near =
      cosine === undefined
        ? words * STORY.wordsAlone
        : cosine + words * STORY.words;
    const theirs = [...page.touched, ...page.links].some((one) =>
      company.has(world.resolve(one) ?? one),
    );
    if (near < SEMANTIC_FLOOR) continue;
    recalled.set(
      id,
      near +
        (request.stories?.get(id) ?? 0) * STORY.activation +
        (theirs ? STORY.company : 0),
    );
  }
  lists.set(
    "story",
    [...recalled]
      .sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))
      .slice(0, STORY.count)
      .map(([id]) => id),
  );

  // Of what this moment brings up, what they know best comes easiest: never
  // something on its own, which is `People you know`'s job.
  const familiarity = request.familiarity ?? new Map<string, number>();
  lists.set(
    "familiarity",
    [...new Set([...lists.values()].flat())]
      .filter((id) => familiarity.has(id))
      .sort((a, b) => familiarity.get(b)! - familiarity.get(a)!),
  );

  const scores = new Map<string, number>();
  const signals = new Map<string, Signal[]>();
  for (const [signal, ids] of lists) {
    ids.forEach((id, rank) => {
      scores.set(
        id,
        (scores.get(id) ?? 0) + WEIGHTS[signal] / (RANK_CONSTANT + rank),
      );
      signals.set(id, [...(signals.get(id) ?? []), signal]);
    });
  }

  /**
   * Each reached passage, but name-and-summary ones, against the concerns. One
   * a keyword reached that has no vector to score it by (no query vectors this
   * turn, or not embedded yet) scores at the floor: below any passage near the
   * moment, still shown if nothing nearer is.
   */
  const scored = (id: string): ScoredPassage[] => {
    const opening = new Set(
      [personal.get(id), world.pages.get(id)].flatMap((page) =>
        page ? [[page.name, ...page.aliases, page.summary].join(" · ")] : [],
      ),
    );
    return [...(reached.get(id) ?? [])]
      .filter((text) => !opening.has(text))
      .map((text) => {
        const vector = index.vectorOf(text);
        const near = vector
          ? vectors.filter((query) => query.length === vector.length)
          : [];
        return {
          text,
          score: near.length
            ? Math.max(...near.map((query) => cosine(query, vector!)))
            : PASSAGE_FLOOR,
        };
      })
      .sort((a, b) => b.score - a.score);
  };

  return [...scores]
    .sort((a, b) => {
      const seedA = signals.get(a[0])!.includes("seed") ? 1 : 0;
      const seedB = signals.get(b[0])!.includes("seed") ? 1 : 0;
      return seedB - seedA || b[1] - a[1] || a[0].localeCompare(b[0]);
    })
    .map(([id, score]): Entity => {
      const own = personal.get(id);
      const canon = world.pages.get(id);
      const text = matched.get(id);
      const passages = scored(id);
      const groups =
        world.upgraded && canon?.kind === "person"
          ? [...world.memberships(canon)]
              .sort(([, a], [, b]) => LEVELS.indexOf(b) - LEVELS.indexOf(a))
              .map(([group]) => group)
              .filter(
                (group) =>
                  group !== agentId &&
                  DEPTHS.indexOf(knowledgeOf(group).depth) >= 2,
              )
          : [];
      return {
        id,
        ...(own ? { personal: own } : {}),
        ...(canon ? { world: canon } : {}),
        knowledge: knowledgeOf(id),
        signals: signals.get(id)!,
        score,
        ...(text ? { matched: text } : {}),
        ...(reached.has(id) ? { reached: [...reached.get(id)!] } : {}),
        ...(passages.length ? { passages } : {}),
        ...(recalled.has(id) ? { recalled: recalled.get(id)! } : {}),
        history: (canon?.history ?? [])
          .filter((line) => heardOf(id, line))
          .sort((a, b) => b.date.localeCompare(a.date)),
        ...(groups.length ? { groups } : {}),
      };
    });
}

/** The request one brain turn makes: shared with the evaluation. */
export function brainRequest(turn: {
  readonly agentId: string;
  readonly prompt: string;
  readonly task?: string;
  readonly here?: readonly string[];
  readonly awaiting?: readonly string[];
  readonly now: number;
}): RetrievalRequest {
  // Only the lines they perceived: a check-in and the closing reminder are
  // Kazusa's wording.
  const perceived = turn.prompt
    .split(/\r?\n/)
    .filter((line) => LINE.test(line))
    .join("\n");
  return {
    agentId: turn.agentId,
    stimulus: perceived,
    background: turn.task ?? "",
    seeds: [...sendersOf(turn.prompt), ...(turn.here ?? [])],
    contact: turn.here ?? [],
    unanswered: turn.awaiting ?? [],
    now: turn.now,
  };
}
