import type {
  Episode,
  EpisodeQuery,
  PageLink,
  RecallWeights,
} from "../messaging/episodes.ts";
import { pageIdOf } from "./familiarity.ts";
import type { MemoryIndex } from "./index.ts";
import {
  linkedPages,
  retrieve,
  searchConcerns,
  STORY,
  type Entity,
  type RetrievalRequest,
  type Signal,
} from "./retrieve.ts";

/**
 * What a character took in of their chats that answers a query, within `budget`
 * tokens (Messaging's `findEpisodes`, leaving out what the turn shows).
 */
export type ChatReader = (
  agentId: string,
  query: Omit<EpisodeQuery, "hidden">,
  options?: { readonly budget?: number },
) => readonly Episode[];

/**
 * How one recall reads (memory.md §7.2): the same graph, other settings.
 * Passive recall is cued by the moment, with a high bar, and older chats
 * fainter; active recall (`recall`) by what the character chose to look for,
 * with no fading: their chat history is theirs to scroll.
 */
export interface RecallMode {
  readonly episodes: {
    /** At most this many chunks, within `tokens`. */
    readonly count?: number;
    /** How a chunk ranks (`RECALL_WEIGHTS`), any of them. */
    readonly weights?: Partial<RecallWeights>;
    /** How much a chunk repeating what was chosen gives way (`findEpisodes`). */
    readonly diversity?: number;
    readonly tokens?: number;
    /** Only the last `hours`, older ones fainter. */
    readonly fade?: { readonly hours: number };
    /**
     * The lines before the moment (`Name: words`), as passive recall reads it
     * in its context.
     */
    readonly context?: readonly string[];
  };
  /**
   * Only entities a cue reached by one of these signals (active recall: what
   * the query names or matches, not who happens to be in front of them).
   */
  readonly signals?: readonly Signal[];
  /** At most this many entities. */
  readonly maxEntities?: number;
  /**
   * Pages the strongest recalled episodes name come up too (on by default; off
   * to measure without).
   */
  readonly episodePages?: boolean;
  /** What a named thing's own text brings to mind (on by default). */
  readonly associations?: boolean;
  /** A reached note searches the conversation it came from (default on). */
  readonly noteSources?: boolean;
  /**
   * The story they are after has a place among the entities (`STORY.sought`),
   * and brings what was said in it, as its page lists it (default off).
   */
  readonly storySources?: boolean;
}

/**
 * At most this many notes search the conversations they came from in one
 * recall: on the real pool more crowded out what the moment needed.
 */
const MAX_NOTE_SOURCES = 3;
/**
 * Only the strongest recalled episodes bring the pages they name: on the real
 * pool, the pages named in the 4th to 10th added 166 tokens a turn and 1% of
 * their parts were needed (8% needed or related), against 12% (38%) for what On
 * your mind showed anyway. A faint memory doesn't bring everything about the
 * people in it.
 */
const EPISODE_PAGES = 3;
const DAY_MS = 86_400_000;

/**
 * The notes the cues reached, best entity first, as cues for the chats: each
 * searches the conversation it came from, by the day it was written and who it
 * was heard from.
 */
function wikiCues(
  index: MemoryIndex,
  agentId: string,
  entities: readonly Entity[],
): PageLink[] {
  // A note says a visitor's name, and their messages the id they come by.
  const visitors = [...index.personal(agentId).values()].flatMap(
    ({ name, personId }) => (personId ? [{ name, personId }] : []),
  );
  const cues: PageLink[] = [];
  for (const entity of entities) {
    const notes = [
      ...(entity.personal?.notes ?? []),
      ...(entity.world?.notes ?? []),
    ];
    for (const text of entity.reached ?? []) {
      const note = notes.find((note) => note.text === text);
      const from = note ? Date.parse(`${note.date}T00:00:00Z`) : NaN;
      if (!note || Number.isNaN(from)) continue;
      const vector = index.vectorOf(text);
      const who = /^(?:told by|overheard) (.+)$/.exec(note.source)?.[1];
      cues.push({
        id: `${entity.id}#${cues.length}`,
        names: [],
        words: text,
        ...(vector ? { vectors: [vector] } : {}),
        source: {
          from,
          to: from + DAY_MS,
          ...(who
            ? {
                speakers: [
                  who,
                  `user:${who}`,
                  ...visitors.flatMap(({ name, personId }) =>
                    name === who ? personId : [],
                  ),
                ],
              }
            : {}),
        },
      });
    }
  }
  return cues;
}

/**
 * `recall`: what the query names or matches, at most 5 entities, and the 4
 * chunks of their chats that match it best, each repeating little of those
 * before (characters say things again, and the copies crowded the top). Asked
 * what a moment needed (2026-12-01 live run, 31 moments, every top-5 chunk
 * labelled): the needed fact in 28 of 31 at about 1,150 tokens, against 28 at
 * 1,530 before; ranking by the topic (vector at 1, not 0.4) and the repeats
 * giving way put it in the top 3 for 26 against 22.
 */
export const ACTIVE_RECALL: RecallMode = {
  episodes: {
    count: 4,
    tokens: 2_000,
    weights: { text: 1 },
    diversity: 1,
  },
  signals: ["mention", "keyword", "semantic", "story"],
  maxEntities: 5,
  storySources: true,
};

/** What the cues were embedded as, in `searchConcerns`' order. */
export interface CueVectors {
  /** The key the vectors compare under. */
  readonly model: string;
  /** Each concern's words alone, for the wiki and the chats. */
  readonly plain: readonly (Float32Array | undefined)[];
  /** The moment in its context, with no words of its own: chats only. */
  readonly extra?: readonly Float32Array[];
}

/** What came to mind: wiki entities and chat episodes, best first. */
export interface Recollection {
  readonly entities: readonly Entity[];
  readonly episodes: readonly Episode[];
}

/** How near a story is to what they were after: one they named, nearest. */
const nearness = ({ signals, recalled }: Entity): number =>
  signals.includes("mention") ? Infinity : (recalled ?? 0);

/** The story of theirs nearest to what they were after, if one came up. */
export const nearestStory = (entities: readonly Entity[]): Entity | undefined =>
  entities
    .filter(({ personal }) => personal?.kind === "story")
    .reduce<Entity | undefined>(
      (best, one) => (best && nearness(best) >= nearness(one) ? best : one),
      undefined,
    );

const present = (
  vectors: readonly (Float32Array | undefined)[],
): Float32Array[] =>
  vectors.filter((vector): vector is Float32Array => Boolean(vector));

/**
 * One recall over a character's wiki and chats (memory.md §7.2), passive or
 * active by `mode`. The wiki ranks its pages (`retrieve`); the chats are
 * searched on the same concerns, each on its own, with who and what is in front
 * of them as seeds, the pages the concerns name followed to the chunks they
 * link to, and only what this character can see on every hop.
 */
export function recollect(
  index: MemoryIndex,
  chats: ChatReader | undefined,
  request: RetrievalRequest,
  vectors: CueVectors | undefined,
  mode: RecallMode,
): Recollection {
  const { agentId } = request;
  const concerns = searchConcerns(request);
  const plain = present(vectors?.plain ?? []);
  /** The wiki, with what came to mind from the chats as one more cue. */
  const wiki = (recalled: readonly Episode[]): Entity[] => {
    const ranked = retrieve(index, {
      ...request,
      ...(plain.length ? { queryVectors: plain } : {}),
      ...(mode.associations === false ? { associations: false } : {}),
      ...(recalled.length && mode.episodePages !== false
        ? {
            recalled: recalled
              .slice(0, EPISODE_PAGES)
              .map((episode) =>
                episode.lines.map((line) => line.text).join("\n"),
              ),
          }
        : {}),
    });
    const signals = mode.signals;
    const found = ranked.filter(
      (entity) =>
        !signals || entity.signals.some((signal) => signals.includes(signal)),
    );
    const kept = found.slice(0, mode.maxEntities ?? Infinity);
    // Whoever and whatever an event names ranks above the event itself.
    const story =
      mode.storySources && kept.length ? nearestStory(found) : undefined;
    return !story || kept.includes(story) || nearness(story) < STORY.sought
      ? kept
      : [...kept.slice(0, -1), story];
  };
  if (!chats) return { entities: wiki([]), episodes: [] };
  // The notes the wiki reached search the conversations they came from
  //. Other passages searching the chats by their words and vectors
  // found more on the engineered set and cost precision on the real pool.
  const notes = mode.noteSources !== false;
  const first = notes || mode.storySources ? wiki([]) : [];
  const cues: PageLink[] = [
    ...(notes ? wikiCues(index, agentId, first) : []).slice(
      0,
      MAX_NOTE_SOURCES,
    ),
    // So they tell it by what was said, not only by how they remember it.
    ...(mode.storySources ? first : []).flatMap(({ id, personal }) =>
      personal?.kind === "story" && personal.said.length
        ? [{ id, names: [], said: personal.said }]
        : [],
    ),
  ];

  const searched = concerns.map((concern) => concern.text);
  const seeds = new Set((request.seeds ?? []).map(pageIdOf));
  // Only pages they can see: a name or alias of a page they don't know
  // never searches their chats, and its passages never rank them.
  const pages = linkedPages(index, request, searched.join("\n"), seeds);
  // The last line perceived: who is speaking to them, and where. Active
  // recall has no one in front of it: the people its query names instead.
  const last = [
    ...request.stimulus.matchAll(
      /^\s*-\s*\[[^\]`]*`((?:user:)?[^`]+)`[^\]]*\]\s*\(chat:([^)]+)\)/gm,
    ),
  ].at(-1);
  const speakers = mode.episodes.fade
    ? last
      ? [last[1]]
      : []
    : pages
        .filter(
          (page) =>
            (
              index.world().pages.get(page.id) ??
              index.personal(agentId).get(page.id)
            )?.kind === "person",
        )
        .flatMap((page) => [page.id, `user:${page.id}`, `guest:${page.id}`]);
  const context = mode.episodes.context?.length
    ? [...mode.episodes.context, concerns[0]?.named ?? ""].join("\n")
    : undefined;
  // The model with whatever came back: a page's or a note's vectors search
  // the chats even when the stimulus has none of its own.
  const chatVectors: EpisodeQuery["vectors"] | undefined = vectors
    ? {
        model: vectors.model,
        byText: vectors.plain,
        ...(vectors.extra?.length ? { extra: vectors.extra } : {}),
      }
    : undefined;
  const fade = mode.episodes.fade;
  const episodes = chats(
    agentId,
    {
      texts: searched,
      ...(context ? { context } : {}),
      ...(speakers.length ? { speakers } : {}),
      ...(fade && last ? { chatId: last[2] } : {}),
      ...(pages.length || cues.length ? { pages: [...pages, ...cues] } : {}),
      ...(fade
        ? {
            recency: {
              now: request.now,
              since: request.now - fade.hours * 3_600_000,
            },
          }
        : {}),
      ...(chatVectors ? { vectors: chatVectors } : {}),
      ...(mode.episodes.count === undefined &&
      mode.episodes.weights === undefined &&
      mode.episodes.diversity === undefined
        ? {}
        : {
            limits: {
              ...(mode.episodes.count === undefined
                ? {}
                : { maxEpisodes: mode.episodes.count }),
              ...(mode.episodes.weights
                ? { weights: mode.episodes.weights }
                : {}),
              ...(mode.episodes.diversity === undefined
                ? {}
                : { diversity: mode.episodes.diversity }),
            },
          }),
    },
    mode.episodes.tokens === undefined
      ? undefined
      : { budget: mode.episodes.tokens },
  );
  return { entities: wiki(episodes), episodes };
}
