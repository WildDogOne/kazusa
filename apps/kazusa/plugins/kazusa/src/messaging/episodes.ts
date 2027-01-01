import { lineCost as cost } from "./chunks.ts";
import { heardAs } from "./conversations.ts";
import type {
  Chunk,
  FoundChunk,
  Hidden,
  MessageStore,
} from "./message-database.ts";
import type { ChatLine, MessageDelivery } from "./messaging.ts";
import type { Said } from "../memory/said.ts";

/** About how much one search returns, all its episodes together. */
export const EPISODES_TOKENS = 1_500;

/** How far down the ranking a diverse pick looks. */
const DIVERSE_POOL = 40;
const SHORT_WORD = 3;

/** A chunk's content words, for how much two chunks repeat each other. */
function chunkWords(lines: readonly MessageDelivery[]): Set<string> {
  return new Set(
    lines.flatMap((line) =>
      (
        heardAs(line.params)
          .toLowerCase()
          .match(/[\p{L}\p{N}']+/gu) ?? []
      ).filter((word) => word.length >= SHORT_WORD),
    ),
  );
}

/** Word overlap of two chunks: shared words over all their words. */
function similarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared / (a.size + b.size - shared || 1);
}

/**
 * How much each cue counts toward a chunk coming to mind (memory.md §7.2), one
 * score for every chunk the reader took in: fitted on the real pool, where what
 * a moment needs is labelled line by line, then rounded and checked again.
 *
 * - `text`, `context`: per deviation the chunk's vector stands above the reader's
 *   mean cosine for what was said, and for the moment in its context (the lines
 *   before it): their own curve, so the register of their chats sets the bar.
 * - `words`, `contextWords`: BM25 for those words over the chunk's text, as a
 *   share of the best chunk's: a word spread over a conversation counts.
 * - `age`: per `ln(1 + hours)` since it was said. Fainter, never gone.
 * - `sameChat`: said where the moment is.
 * - `speaker`: one of `speakers` said something in it, the newest of those
 *   counting most (`1 / (1 + rank)`): what the person in front of them said to
 *   them lately.
 * - `open`: a conversation still going in another chat, in passive recall:
 *   whatever else they are in the middle of.
 * - `link`, `source`: a page the moment names links to it (§5), or a note the
 *   wiki brought up came from it (§6).
 */
export interface RecallWeights {
  readonly text: number;
  readonly context: number;
  readonly words: number;
  readonly contextWords: number;
  readonly age: number;
  readonly sameChat: number;
  readonly speaker: number;
  readonly open: number;
  readonly link: number;
  readonly source: number;
}

export const RECALL_WEIGHTS: RecallWeights = {
  text: 0.4,
  context: 0.4,
  words: 2.5,
  contextWords: 2,
  age: -0.4,
  sameChat: 1,
  speaker: 2,
  open: 3,
  link: 1.5,
  source: 1,
};

/**
 * A chunk comes to mind only above this score: something about it must outweigh
 * its age. In a world of any size the count and the budget cut long before this
 * (35 ordinary moments showed as much at 0 as at 1.5); in a new one, with a
 * handful of chunks, no vector stands out far from their mean, and a higher
 * floor cut what they needed.
 */
export const RECALL_FLOOR = 0;

/**
 * Links (memory.md §7.2). A page the moment names reaches the chunks that name
 * it too, or whose vector stands out for it among everything the reader heard
 * (this many deviations above their mean cosine to the page): the old
 * lighthouse reaches what was said about Cape Ise.
 */
export const LINK_SPREADS = 1.5;
/**
 * Chunks one named page links at most: those that name it first, then those
 * near it by vector, each the most relevant to the query first.
 */
const LINKS_PER_PAGE = 2;
/**
 * A page linked to more than this share of what the reader heard in the window
 * (a cafeteria they eat in daily, a friend in every chat) says nothing about
 * any one chunk of it: it links none.
 */
const HUB_SHARE = 0.2;
/** And a page with this many links or fewer is never a hub. */
const HUB_FLOOR = 3;
/** Lines each text's words read in conversations still going. */
const OPEN_CANDIDATES = 40;

/** Someone or something a search names: its id, and what it is called. */
export interface SearchEntity {
  readonly id: string;
  readonly names: readonly string[];
}

/**
 * A wiki page the moment names, as recall follows it to the reader's chats
 * (memory.md §7.2). Only a page the reader can see, with the vectors of only
 * the passages they can read: the wiki's eligibility decides this hop, and the
 * chat store's who heard what decides the next.
 */
export interface PageLink {
  readonly id: string;
  /** What it is called: its name and aliases, the reader's and the world's. */
  readonly names: readonly string[];
  /**
   * Whether words name it, as the wiki reads a name (a first name only
   * capitalized, a short one only as written); without it any phrase match.
   */
  readonly mentions?: (text: string) => boolean;
  /** The vectors of the passages the reader can read. */
  readonly vectors?: readonly Float32Array[];
  /** Its own words: a note's, for its `source` when there is no vector. */
  readonly words?: string;
  /**
   * Where a note came from (§6): only a chunk said between `from` and `to` (sim
   * time) with a line by one of `speakers`, when given; the one nearest the
   * note by vector, or by its words.
   */
  readonly source?: {
    readonly from: number;
    readonly to: number;
    readonly speakers?: readonly string[];
  };
  /**
   * What was said that a page comes from, as it lists it: the chunks that hold
   * it, at most `LINKS_PER_PAGE`, the most relevant to the query first.
   */
  readonly said?: readonly Said[];
}

/** One stretch of one chat, as the character took it in. */
export interface Episode {
  readonly chatId: string;
  /** How strongly it came to mind: its best chunk's score. */
  readonly score: number;
  /** Oldest first, each at the character's own address for the chat. */
  readonly lines: readonly ChatLine[];
}

/** The character's address for a message's chat, as their copy has it. */
function addressOf(message: MessageDelivery, agentId: string): string {
  return (
    message.copies.find((copy) => copy.agentId === agentId)?.sessionKey ||
    `agent:${agentId}:chat:${message.chatId}`
  );
}

/** The cost of the lines as they'd be rendered. */
const costOf = (lines: readonly MessageDelivery[]): number =>
  lines.reduce((sum, line) => sum + cost(line), 0);

/** A list's mean score and spread: the reader's curve for one query. */
const curveOf = (
  hits: readonly { readonly score: number }[],
): { readonly mean: number; readonly spread: number } | undefined => {
  if (hits.length < 2) return undefined;
  const mean = hits.reduce((sum, hit) => sum + hit.score, 0) / hits.length;
  const spread = Math.sqrt(
    hits.reduce((sum, hit) => sum + (hit.score - mean) ** 2, 0) / hits.length,
  );
  return { mean, spread };
};

/** What a search for episodes asks. */
export interface EpisodeQuery {
  /**
   * What to answer, each searched on its own (what was just said, what they are
   * doing, their plans): a chunk counts by the one it matches best.
   */
  readonly texts: readonly string[];
  /**
   * The moment in its context: the lines before it and what was said. Its words
   * search too (`contextWords`): what the moment refers back to is often named
   * a line or two before it.
   */
  readonly context?: string;
  /** Who is speaking to them now, or whom the search names (`speaker`). */
  readonly speakers?: readonly string[];
  /** The chat the moment is in (`sameChat`). */
  readonly chatId?: string;
  /**
   * Wiki pages the texts name, each followed to the chunks it links to
   * (`PageLink`).
   */
  readonly pages?: readonly PageLink[];
  /** What the turn already shows. */
  readonly hidden?: Hidden;
  /**
   * Passive recall: only chunks said from `since` on, older ones fainter by
   * their age at `now` (`age`). Without it, the whole history and no fading.
   */
  readonly recency?: {
    readonly now: number;
    readonly since: number;
  };
  /**
   * The texts' embeddings with `model`, in their order (one may be missing),
   * and `extra` ones with no words of their own (the moment in its context).
   * Without them, words only.
   */
  readonly vectors?: {
    readonly model: string;
    readonly byText: readonly (Float32Array | undefined)[];
    readonly extra?: readonly Float32Array[];
  };
  /** At most this many chunks; and, for measuring, other settings. */
  readonly limits?: {
    /**
     * At most this many chunks. Chunks of one conversation show together as one
     * episode, but each takes its own slot.
     */
    readonly maxEpisodes?: number;
    /**
     * How much a chunk that repeats what was already chosen gives way (0 none):
     * its score less this share of the scores' spread for each unit of word
     * overlap with the closest chosen chunk.
     */
    readonly diversity?: number;
    /** `RECALL_FLOOR`. */
    readonly floor?: number;
    /** `RECALL_WEIGHTS`, any of them. */
    readonly weights?: Partial<RecallWeights>;
    /** `LINK_SPREADS`, `LINKS_PER_PAGE`, `HUB_SHARE`. */
    readonly linkSpreads?: number;
    readonly linksPerPage?: number;
    readonly hubShare?: number;
    /** Chunks that name a page before those near it by vector (default). */
    readonly namesFirst?: boolean;
  };
}

/** A name matched as a name, not a word: each words a phrase FTS5 can take. */
const phrasesOf = (entities: readonly SearchEntity[]): string | undefined => {
  const phrases = [
    ...new Set(
      entities.flatMap((entity) =>
        [...entity.names, entity.id]
          .map((name) => name.replace(/[^\p{L}\p{N}]+/gu, " ").trim())
          .filter(Boolean),
      ),
    ),
  ];
  return phrases.length
    ? phrases.map((phrase) => `"${phrase}"`).join(" OR ")
    : undefined;
};

/** A candidate chunk, its score, and what raised it. */
export interface RankedChunk {
  readonly chunk: Chunk;
  readonly score: number;
  readonly cues: Readonly<Cues>;
}

/** What one chunk brings to its score. */
export interface Cues {
  readonly chunk: Chunk;
  readonly open?: true;
  text?: number;
  context?: number;
  words?: number;
  contextWords?: number;
  link?: true;
  source?: true;
}

/**
 * What a character took in of their chats that answers `texts`, as episodes,
 * best first (memory.md §7.2).
 *
 * Every chunk they took in (half its lines, received and read) from `since` on
 * is a candidate, the closed ones and those still open in their other chats,
 * and each gets one score: a weighted sum of how it stands out for the moment
 * by vector and by words, how old it is, whether it is from this chat, whether
 * the person speaking said something in it, whether it is still going, and
 * whether a page the moment names links to it or a note came from it
 * (`RECALL_WEIGHTS`). Returns every candidate above the floor with its score
 * and cues, best first; `findEpisodes` picks from them. A chunk the turn
 * already shows half of or more (`hidden`) is no candidate.
 */
export function rankChunks(
  store: MessageStore,
  agentId: string,
  query: EpisodeQuery,
): RankedChunk[] {
  const hidden = new Set(query.hidden?.ids);
  const since = query.recency?.since;
  const limits = query.limits ?? {};
  const weights = { ...RECALL_WEIGHTS, ...limits.weights };
  const within = since === undefined ? {} : { since };
  const all = { ...within, limit: Number.MAX_SAFE_INTEGER };
  const hiddenIds = query.hidden ? { hidden: query.hidden } : {};

  /** What they took in of a chunk, read once. */
  const linesOf = new Map<number, MessageDelivery[]>();
  const heardLines = (chunk: Chunk): MessageDelivery[] => {
    let lines = linesOf.get(chunk.n);
    if (!lines)
      linesOf.set(chunk.n, (lines = store.chunkLines(agentId, chunk)));
    return lines;
  };
  /**
   * A chunk the turn shows half of or more: what it adds the tail already says,
   * and as the best match it would set every bar.
   */
  const shownMostly = (chunk: Chunk): boolean => {
    if (!hidden.size || !chunk.ids.some((id) => hidden.has(id))) return false;
    const lines = heardLines(chunk);
    return (
      lines.filter((line) => hidden.has(line.id)).length * 2 >= lines.length
    );
  };

  const cues = new Map<number, Cues>();
  const cuesOf = (chunk: Chunk, open?: true): Cues => {
    let found = cues.get(chunk.n);
    if (!found)
      cues.set(chunk.n, (found = { chunk, ...(open ? { open } : {}) }));
    return found;
  };
  const best = (
    found: Cues,
    key: "text" | "context" | "words" | "contextWords",
    value: number,
  ): void => {
    found[key] = Math.max(found[key] ?? -Infinity, value);
  };

  // By vector: every closed chunk they heard, on their own curve for each
  // text and for the moment in its context.
  const textVectors = query.vectors?.byText ?? [];
  const asked: Array<{ key: "text" | "context"; vector: Float32Array }> = [
    ...textVectors.flatMap((vector) =>
      vector ? [{ key: "text" as const, vector }] : [],
    ),
    ...(query.vectors?.extra ?? []).map((vector) => ({
      key: "context" as const,
      vector,
    })),
  ];
  const pages = query.pages ?? [];
  const pageVectors = pages.map((page) =>
    query.vectors ? (page.vectors ?? []) : [],
  );
  const nearest =
    query.vectors && (asked.length || pageVectors.some((list) => list.length))
      ? store.nearestChunks(
          agentId,
          query.vectors.model,
          [...asked.map(({ vector }) => vector), ...pageVectors.flat()],
          all,
        )
      : [];
  nearest.slice(0, asked.length).forEach((hits, i) => {
    const near = hits.filter((hit) => !shownMostly(hit.chunk));
    const curve = curveOf(near);
    if (!curve) return;
    for (const hit of near)
      best(
        cuesOf(hit.chunk),
        asked[i].key,
        (hit.score - curve.mean) / (curve.spread || 1),
      );
  });

  // By words: each text's, and the context's, BM25 as a share of the best
  // chunk's for those words.
  const byWords = (text: string, key: "words" | "contextWords"): void => {
    const words = store.spell(text);
    if (!words.tiers.length) return;
    const hits = store
      .findChunks(agentId, words, { ...all, ...hiddenIds })
      .filter((hit) => !shownMostly(hit.chunk));
    const top = hits[0]?.score ?? 0;
    if (top <= 0) return;
    for (const hit of hits)
      best(cuesOf(hit.chunk), key, Math.max(0, hit.score) / top);
  };
  for (const text of query.texts) byWords(text, "words");
  // A conversation still going has no text of its own to search yet: its
  // lines' words, as a share of the best such line.
  for (const text of query.texts) {
    const words = store.spell(text);
    if (!words.tiers.length) continue;
    const hits = store.find(agentId, words, {
      limit: OPEN_CANDIDATES,
      ...within,
      ...hiddenIds,
      unchunked: true,
    });
    const top = hits[0]?.score ?? 0;
    if (top <= 0) continue;
    for (const hit of hits) {
      const chunk = store.chunkHolding(hit.message, { open: true });
      // A match is on a line they took in, and only lines they took in show:
      // a conversation they walked in on late still comes back, as far as
      // they heard it (a closed chunk's words are all its lines', so those
      // need half: `findChunks`).
      if (chunk && !chunk.closed && !shownMostly(chunk))
        best(cuesOf(chunk, true), "words", Math.max(0, hit.score) / top);
    }
  }
  if (query.context)
    byWords(
      // Who said each line is no word of it.
      query.context.replace(/^[^:\n]*: /gm, ""),
      "contextWords",
    );

  // Passive recall: whatever they are in the middle of in their other chats.
  const now = query.recency?.now;
  if (now !== undefined)
    for (const chunk of store.openChunks(agentId, within))
      if (chunk.chatId !== query.chatId && !shownMostly(chunk))
        cuesOf(chunk, true);

  // Links: each page the texts name, to the chunks they heard that name it
  // or that stand out for it by vector. A hub page links none.
  if (pages.length) {
    let at = asked.length;
    // Of every chunk they took in in the window, embedded or not.
    const hub = Math.max(
      HUB_FLOOR,
      store.chunksHeard(agentId, within) * (limits.hubShare ?? HUB_SHARE),
    );
    /** How the chunk stands out for what was asked, at its best. */
    const standing = (chunk: Chunk): number => {
      const found = cues.get(chunk.n);
      return Math.max(found?.text ?? -Infinity, found?.context ?? -Infinity);
    };
    /**
     * The chunk a note came from: said that day, with a line by its source when
     * it names one, nearest the note by vector, else by its words.
     */
    const sourceOf = (
      page: PageLink,
      source: NonNullable<PageLink["source"]>,
      lists: readonly FoundChunk[][],
    ): Chunk | undefined => {
      const said = (line: MessageDelivery): boolean =>
        line.timestamp >= source.from && line.timestamp < source.to;
      // Told by someone: a line of theirs that day. Otherwise any line then.
      const then = (chunk: Chunk): boolean =>
        heardLines(chunk).some(
          (line) =>
            said(line) &&
            (!source.speakers?.length || source.speakers.includes(line.sender)),
        );
      const nearestTo = new Map<number, FoundChunk>();
      for (const hits of lists)
        for (const hit of hits)
          if (
            !shownMostly(hit.chunk) &&
            (nearestTo.get(hit.chunk.n)?.score ?? -Infinity) < hit.score
          )
            nearestTo.set(hit.chunk.n, hit);
      const byVector = [...nearestTo.values()].sort(
        (a, b) => b.score - a.score,
      );
      const spelled = page.words ? store.spell(page.words) : undefined;
      const words = spelled?.tiers.length ? spelled : undefined;
      // The nearest by vector that was said then; when none was (its
      // conversation not embedded yet), by the note's words.
      return (
        byVector.find((hit) => then(hit.chunk))?.chunk ??
        (words
          ? // Every match: the source's day and speaker are checked after.
            store
              .findChunks(agentId, words, { ...all, ...hiddenIds })
              .find((hit) => !shownMostly(hit.chunk) && then(hit.chunk))?.chunk
          : undefined)
      );
    };
    pages.forEach((page, p) => {
      const lists = nearest.slice(at, (at += pageVectors[p].length));
      if (page.said) {
        const holding = new Map<number, Chunk>();
        for (const stretch of page.said)
          for (const chunk of store.chunksOver(stretch))
            if (
              chunk.lastAt >= (since ?? -Infinity) &&
              heardLines(chunk).length &&
              !shownMostly(chunk)
            )
              holding.set(chunk.n, chunk);
        /** By vector and by words: a new world has no vectors yet. */
        const bearing = (chunk: Chunk): number =>
          Math.max(0, standing(chunk)) + (cues.get(chunk.n)?.words ?? 0);
        for (const chunk of [...holding.values()]
          .sort((a, b) => bearing(b) - bearing(a) || a.firstAt - b.firstAt)
          .slice(0, limits.linksPerPage ?? LINKS_PER_PAGE))
          cuesOf(chunk).source = true;
        return;
      }
      if (page.source) {
        const chunk = sourceOf(page, page.source, lists);
        if (chunk) cuesOf(chunk).source = true;
        return;
      }
      const linked = new Map<number, Chunk>();
      const byName = new Set<number>();
      for (const hits of lists) {
        // What the turn shows sets no bar.
        const near = hits.filter((hit) => !shownMostly(hit.chunk));
        const curve = curveOf(near);
        if (!curve) continue;
        for (const hit of near)
          // Above, not at: with no spread at all, nothing stands out.
          if (
            hit.score >
            curve.mean + (limits.linkSpreads ?? LINK_SPREADS) * curve.spread
          )
            linked.set(hit.chunk.n, hit.chunk);
      }
      // By name: the index finds the words, the page's own reading of a name
      // confirms them on the lines they read, until the page proves a hub.
      const names = phrasesOf([{ id: "", names: page.names }]);
      const named = names
        ? store
            .findChunks(agentId, names, { ...all, ...hiddenIds })
            .filter((hit) => !shownMostly(hit.chunk))
        : [];
      for (const { chunk } of named) {
        if (linked.size > hub) break;
        if (
          !page.mentions ||
          page.mentions(
            heardLines(chunk)
              .map((line) => heardAs(line.params))
              .join("\n"),
          )
        ) {
          linked.set(chunk.n, chunk);
          byName.add(chunk.n);
        }
      }
      if (linked.size > hub) return;
      for (const chunk of [...linked.values()]
        .sort(
          (a, b) =>
            (limits.namesFirst === false
              ? 0
              : Number(byName.has(b.n)) - Number(byName.has(a.n))) ||
            standing(b) - standing(a) ||
            b.lastAt - a.lastAt,
        )
        .slice(0, limits.linksPerPage ?? LINKS_PER_PAGE))
        cuesOf(chunk).link = true;
    });
  }

  // Who is speaking: the chunks they said something in, newest first.
  const speakers = new Set(query.speakers ?? []);
  const spokenIn = new Map<number, number>();
  if (speakers.size)
    [...cues.values()]
      .filter(({ chunk }) =>
        heardLines(chunk).some((line) => speakers.has(line.sender)),
      )
      .sort((a, b) => b.chunk.lastAt - a.chunk.lastAt)
      .forEach(({ chunk }, rank) => spokenIn.set(chunk.n, rank));

  const scoreOf = (found: Cues): number => {
    const { chunk } = found;
    const rank = spokenIn.get(chunk.n);
    return (
      weights.text * (found.text ?? 0) +
      weights.context * (found.context ?? 0) +
      weights.words * (found.words ?? 0) +
      weights.contextWords * (found.contextWords ?? 0) +
      (now === undefined
        ? 0
        : weights.age *
          Math.log1p(Math.max(0, now - chunk.lastAt) / 3_600_000)) +
      (query.chatId !== undefined && chunk.chatId === query.chatId
        ? weights.sameChat
        : 0) +
      (rank === undefined ? 0 : weights.speaker / (1 + rank)) +
      (found.open && now !== undefined && chunk.chatId !== query.chatId
        ? weights.open
        : 0) +
      (found.link ? weights.link : 0) +
      (found.source ? weights.source : 0)
    );
  };
  // Talk to an empty room is their own text read back, the loop that sets a
  // voice: it never comes to mind as a conversation.
  const alone = (chunk: Chunk): boolean =>
    chunk.chatId.startsWith("huddle:") &&
    chunk.audience.every((id) => id === agentId);
  return [...cues.values()]
    .filter(({ chunk }) => !alone(chunk))
    .map((found) => ({
      chunk: found.chunk,
      score: scoreOf(found),
      cues: found,
    }))
    .filter(({ score }) => score > (limits.floor ?? RECALL_FLOOR))
    .sort((a, b) => b.score - a.score || b.chunk.lastAt - a.chunk.lastAt);
}

/**
 * What a character took in of their chats that answers `texts`, as episodes,
 * best first: `rankChunks`, then the best until `maxEpisodes` chunks or about
 * `budget`, a chunk that repeats those chosen giving way by `diversity`. Chunks
 * of one conversation show together as one episode, each taking its own slot,
 * and the episode scores as its best chunk.
 */
export function findEpisodes(
  store: MessageStore,
  agentId: string,
  query: EpisodeQuery,
  budget = EPISODES_TOKENS,
): Episode[] {
  const hidden = new Set(query.hidden?.ids);
  const since = query.recency?.since;
  const limits = query.limits ?? {};
  const linesOf = new Map<number, MessageDelivery[]>();
  const heardLines = (chunk: Chunk): MessageDelivery[] => {
    let lines = linesOf.get(chunk.n);
    if (!lines)
      linesOf.set(chunk.n, (lines = store.chunkLines(agentId, chunk)));
    return lines;
  };
  const ranked = rankChunks(store, agentId, query);

  // Best first, what doesn't fit skipped for what does, each chunk taking a
  // slot. Chunks the size cap cut from one conversation show together as one
  // episode: a silence starts another conversation.
  const outside = (line: MessageDelivery): boolean =>
    hidden.has(line.id) || (since !== undefined && line.timestamp < since);
  const windows: Array<{
    conversation: number;
    chatId: string;
    lines: MessageDelivery[];
    score: number;
  }> = [];
  const held = new Set<string>();
  const maxChunks = limits.maxEpisodes ?? Infinity;
  const diversity = limits.diversity ?? 0;
  // Repeats of one scene give way to what else bears on it (`diversity`):
  // characters say the same things again, and the copies crowd the top.
  const pool = (diversity ? ranked.slice(0, DIVERSE_POOL) : ranked).map(
    (entry) => ({
      ...entry,
      words: diversity ? chunkWords(heardLines(entry.chunk)) : undefined,
    }),
  );
  const spread =
    pool.length > 1 ? pool[0].score - pool[pool.length - 1].score : 1;
  const chosen: Array<ReadonlySet<string>> = [];
  let used = 0;
  let chunks = 0;
  while (pool.length && chunks < maxChunks) {
    let at = 0;
    if (diversity && chosen.length) {
      let best = -Infinity;
      pool.forEach((entry, i) => {
        const overlap = Math.max(
          ...chosen.map((words) => similarity(entry.words!, words)),
        );
        const value = entry.score - diversity * overlap * spread;
        if (value > best) {
          best = value;
          at = i;
        }
      });
    }
    const [{ chunk, score, words }] = pool.splice(at, 1);
    const lines = heardLines(chunk).filter(
      (line) => !outside(line) && !held.has(line.id),
    );
    if (!lines.length) continue;
    const extra = costOf(lines);
    if (used + extra > budget) continue;
    used += extra;
    chunks++;
    if (words) chosen.push(words);
    for (const line of lines) held.add(line.id);
    const key = store.conversationOf(chunk);
    const next = windows.find(
      (window) => window.chatId === chunk.chatId && window.conversation === key,
    );
    if (next) {
      next.lines.push(...lines);
      // Repeats giving way can take a conversation's weaker chunk first.
      next.score = Math.max(next.score, score);
    } else
      windows.push({ conversation: key, chatId: chunk.chatId, lines, score });
  }
  return windows
    .sort((a, b) => b.score - a.score)
    .map((window) => ({
      chatId: window.chatId,
      score: window.score,
      lines: window.lines
        .sort((a, b) => a.sequence - b.sequence)
        .map((line) => ({
          id: line.id,
          sessionKey: addressOf(line, agentId),
          sender: line.sender,
          senderName: line.senderName,
          timestamp: line.timestamp,
          text: heardAs(line.params),
        })),
    }));
}
