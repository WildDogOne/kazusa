import { castOf, createConsole } from "../console.ts";
import { existsSync, readFileSync } from "node:fs";
import type { Acquaintance } from "../voices/moment.ts";
import type { ServerResponse } from "node:http";
import { homedir } from "node:os";
import path from "node:path";
import {
  CUSTOM_PROVIDER_IDS,
  WikiDeletePayloadSchema,
  WikiIdSchema,
  WikiKindSchema,
  WikiPageFormSavePayloadSchema,
  WikiSavePayloadSchema,
  type WikiEditResult,
  type WikiKind,
  type WikiMember,
  type WikiPageForm,
  type WikiReachResponse,
  type WikiSavePayload,
  type WikiLintResponse,
  type WikiListItem,
  type WikiListResponse,
  type WikiPage,
  type WikiPageResponse,
} from "@kazusa/client";
import { listAgentIds } from "openclaw/plugin-sdk/agent-scope-runtime";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { z } from "zod";
import { namesOf } from "../context-engine/decision-context.ts";
import { currentConfig } from "../current-config.ts";
import { sharedDir } from "../shared-dir.ts";
import {
  createRouteRegistrar,
  readJsonBody,
  TEXT_BODY_BYTES,
  refuseSystemAgent,
  sendJson,
} from "../http/helpers.ts";
import type { Clock } from "../clock/clock.ts";
import { pluginSkillLoader } from "../context-engine/skill-loader.ts";
import { resolveStateDir } from "../state-dir.ts";
import { chronicleStore } from "./chronicle.ts";
import type { WorldModel } from "./knowledge.ts";
import { createSkillText, describeTool } from "../skill-text.ts";
import { createOwnLife, type OwnLife } from "./own-life.ts";
import {
  embedPending,
  embedQueries,
  openAiEmbedder,
  type Embedder,
} from "./embeddings.ts";
import { modelsConfig } from "../models/config.ts";
import { customKey } from "../providers/custom.ts";
import { modelSelection } from "../models/selection.ts";
import {
  configuredChoice,
  registerEmbeddingModels,
} from "./embedding-models.ts";
import { MemoryIndex } from "./index.ts";
import { DEPTHS } from "./knowledge.ts";
import { ledgerRenderer } from "../context-engine/context-engine.ts";
import type { Episode, EpisodeQuery } from "../messaging/episodes.ts";
import { lintMap } from "../location/world.ts";
import {
  renameCards,
  renamedText,
  orRestore,
  unlinkPage,
} from "../location/pages.ts";
import type { PlaceEdits } from "../location/register.ts";
import { readFrontmatter } from "../markdown/frontmatter.ts";
import {
  auditWorld,
  workspacesBeside,
  workspacesIn,
  type WorldAudit,
} from "./audit.ts";
import { lintPersonal, lintWorld, type LintFinding } from "./lint.ts";
import { composePage, splitPage, withMembership } from "./form.ts";
import {
  pageKind,
  parsePage,
  plainLinks,
  type Certainty,
  type HistoryLine,
  type Page,
  type PageKind,
} from "./page.ts";
import {
  entityName,
  renderEntity,
  renderOnYourMind,
  recallEntry,
  renderRoster,
} from "./render.ts";
import {
  ACTIVE_RECALL,
  nearestStory,
  recollect,
  type ChatReader,
} from "./recollect.ts";
import {
  mentionsIn,
  retrieve,
  searchConcerns,
  type RetrievalRequest,
} from "./retrieve.ts";
import {
  applyOperation,
  newPage,
  withField,
  withNote,
  linesMeant,
  planDays,
  plansOn,
  threadsOf,
  withoutPlan,
  withoutThread,
  withThread,
  withPlan,
} from "./writes.ts";
import { MEMORY_CONFIG } from "./config.ts";
import {
  deleteSource,
  readSource,
  saveSource,
  SourceConflict,
} from "./source.ts";
import {
  createFamiliarity,
  pageIdOf,
  type FamiliarityRecord,
  type FamiliarityService,
} from "./familiarity.ts";
import { START, withStart } from "../wiki-layout.ts";
import type { StartingFriends } from "../messaging/friends.ts";
import { wentOverADay } from "../world/saves.ts";
import { writeStart } from "../world/starts.ts";

export interface MemoryPrefetch {
  /** `On your mind`, empty when nothing came up. */
  readonly onYourMind: string;
  /** Earlier episodes of their chats that come to mind, best first. */
  readonly episodes?: readonly Episode[];
  /** `People you know`. */
  readonly roster: string;
  readonly ids: readonly string[];
}

export interface RememberedPlace {
  readonly id: string;
  readonly byName: boolean;
}

/** `learned` of a page they have had since before the world began. */
const ALWAYS_KNOWN = "always known";
/**
 * How long what someone's pages say of friends is kept. Reading them walks the
 * folder, and a friends list asks about the whole cast (v8: up to 470 ms).
 */
const ON_PAGES_TTL_MS = 60_000;
/** How long a started query embedding waits to be used. */
const QUERY_VECTOR_TTL_MS = 120_000;
/** At most this many recent query embeddings are kept. */
const QUERY_VECTOR_LIMIT = 256;

interface QueryVectorCache {
  readonly entries: Map<
    string,
    {
      readonly at: number;
      readonly vector: Promise<Float32Array | undefined>;
      /** Started by `warm`, and not yet read by a turn. */
      unused: boolean;
    }
  >;
  /** Embeddings `warm` started. */
  warmed: number;
  /** Turns that found theirs started or done. */
  hits: number;
  /** Turns that had to start their own. */
  misses: number;
  /** Warmed embeddings no turn read before they left. */
  wasted: number;
}

const QUERY_VECTORS = Symbol.for("kazusa.queryVectors");

/** The process's query embeddings, shared by every registration. */
function queryVectorCache(): QueryVectorCache {
  const holder = globalThis as { [QUERY_VECTORS]?: QueryVectorCache };
  return (holder[QUERY_VECTORS] ??= {
    entries: new Map(),
    warmed: 0,
    hits: 0,
    misses: 0,
    wasted: 0,
  });
}

/** Forget every query embedding and count, as at process start. */
export function resetQueryVectors(): void {
  const cache = queryVectorCache();
  cache.entries.clear();
  cache.warmed = cache.hits = cache.misses = cache.wasted = 0;
}

/** How many query embeddings are kept, and how often warming paid off. */
export function queryVectorStats(): Omit<QueryVectorCache, "entries"> & {
  readonly entries: number;
} {
  const { entries, ...counts } = queryVectorCache();
  return { ...counts, entries: entries.size };
}

/**
 * One embedding per model and text, shared for two minutes: a turn reuses what
 * Perception started at handoff. The texts not kept yet are embedded together,
 * in one request (`embed`). Expired and least recent entries leave; a failed
 * one leaves at once, so the next asks again.
 */
export function queryVectorsFor(
  embedder: Pick<Embedder, "model"> & { readonly vectors?: string },
  texts: readonly string[],
  warming: boolean,
  embed: (
    texts: readonly string[],
  ) => Promise<ReadonlyArray<Float32Array | undefined>>,
): Promise<Array<Float32Array | undefined>> {
  const cache = queryVectorCache();
  const now = Date.now();
  for (const [key, entry] of cache.entries) {
    if (now - entry.at < QUERY_VECTOR_TTL_MS) break;
    if (entry.unused) cache.wasted += 1;
    cache.entries.delete(key);
  }
  // By the key its vectors are kept under: two endpoints can share a model
  // name and not their vectors.
  const keyOf = (text: string) =>
    `${embedder.vectors ?? embedder.model}\u0000${text}`;
  const vectors = new Map<string, Promise<Float32Array | undefined>>();
  const missing: string[] = [];
  for (const text of new Set(texts)) {
    const found = cache.entries.get(keyOf(text));
    if (!found) {
      missing.push(text);
      continue;
    }
    if (!warming) {
      if (found.unused) cache.hits += 1;
      found.unused = false;
    }
    vectors.set(text, found.vector);
  }
  if (missing.length) {
    if (warming) cache.warmed += missing.length;
    else cache.misses += missing.length;
    const batch = embed(missing).catch(() => []);
    missing.forEach((text, i) => {
      const key = keyOf(text);
      const vector = batch.then((embedded) => embedded[i]);
      const entry = { at: now, vector, unused: warming };
      cache.entries.set(key, entry);
      vectors.set(text, vector);
      void vector.then((value) => {
        if (!value && cache.entries.get(key) === entry)
          cache.entries.delete(key);
      });
    });
  }
  while (cache.entries.size > QUERY_VECTOR_LIMIT) {
    const [oldest, first] = cache.entries.entries().next().value!;
    if (first.unused) cache.wasted += 1;
    cache.entries.delete(oldest);
  }
  return Promise.all(texts.map((text) => vectors.get(text)!));
}

/** The vectors that came back. */
const present = (
  vectors: ReadonlyArray<Float32Array | undefined>,
): Float32Array[] =>
  vectors.filter((vector): vector is Float32Array => Boolean(vector));

/** What passive recall brings back, and from what. */
export interface EpisodeWithin {
  /** At most this many episodes within `tokens`. */
  readonly count: number;
  readonly tokens: number;
  /** From the last `hours`, older ones fainter. */
  readonly hours: number;
  /**
   * The lines before the stimulus (`Name: text`): the moment in its context is
   * searched by vector too, alongside the stimulus alone.
   */
  readonly context?: readonly string[];
  /**
   * The brain whose turn this is, when not theirs (the console wearing them):
   * what that turn shows is left out.
   */
  readonly brain?: string;
}

/** An embedder and the key its vectors are kept under (`vectors`). */
export type ChunkEmbedder = Embedder & { readonly vectors: string };

/** Who or what `about` names, in a character's own wiki. */
interface Subject {
  readonly id: string;
  readonly kind: PageKind;
  readonly name: string;
  /** Their page on it, if they have one. */
  readonly page?: Page;
  /** Nobody has a page on it, theirs or the world's: writing makes one. */
  readonly unknown: boolean;
  /** Someone whose id is not their page's: a visitor's `guest:<id>`. */
  readonly personId?: string;
}

export interface MemoryService {
  /**
   * Deletes a page of the world's wiki, and the links to it in every wiki.
   * Returns the other pages that changed.
   */
  readonly removePage: (id: string) => readonly string[];
  /** Whether `agentId`'s own wiki has a page on `other`. */
  readonly hasPageOn: (agentId: string, other: string) => boolean;
  /** Public display name for a wiki link; never returns page contents. */
  readonly pageName: (reference: string) => string | undefined;
  /** The names a character answers to, from their World Wiki page. */
  readonly callNames: (id: string) => string[];
  /**
   * Two people as one of them knows the other: both world pages in brief, and
   * their own page about them. For judging how close they are.
   */
  readonly acquaintance: (agentId: string, otherId: string) => Acquaintance;
  /**
   * Starts the embedding `prefetch` will want for this request, without
   * waiting: Perception calls it as it hands a brain its messages, so the
   * turn's first build finds the embedding started or done.
   */
  readonly warm: (request: RetrievalRequest) => void;
  readonly prefetch: (
    request: RetrievalRequest,
    options?: {
      readonly maxTokens?: number;
      readonly rosterLimit?: number;
      /**
       * A turn they take, not a look at what it would be: what comes to mind in
       * it has come to mind.
       */
      readonly turn?: boolean;
      /** Already shown this turn (who is here): not listed again. */
      readonly exclude?: readonly string[];
      /**
       * Earlier episodes come to mind too (passive recall): from the last
       * `hours`, older ones fainter, within `tokens`.
       */
      readonly episodes?: EpisodeWithin;
    },
  ) => Promise<MemoryPrefetch>;
  /**
   * The chosen embedding model, with the key its vectors are kept under, or
   * none: what saved chat chunks embed with.
   */
  readonly embedder: () => Promise<ChunkEmbedder | undefined>;
  /** Embeds the world wiki's passages that have no vector, without waiting. */
  readonly fillIn: () => void;
  /** They did something with these at `at`: familiarity (`familiarity.ts`). */
  readonly use: FamiliarityService["use"];
  /** How familiar each person and place is to them now, by page id. */
  readonly familiarity: (
    agentId: string,
    now: number,
  ) => Promise<ReadonlyMap<string, number>>;
  /** What a look back reads and writes of their own wiki. */
  readonly life: OwnLife;
  /** Who starts as friends, by the pages two characters have on each other. */
  readonly startingFriends: StartingFriends;
  /** World events at this place since they last saw it, in the world's words. */
  readonly placeChanges: (
    agentId: string,
    placeId: string,
    now: number,
  ) => readonly string[];
  /** They took the place in: stamps their card and notes what changed. */
  readonly visited: (agentId: string, placeId: string, now: number) => void;
  /**
   * Their own places this text brings up: `byName` when it names one (a name or
   * alias in it), not just shares a word with its page.
   */
  readonly places: (
    agentId: string,
    text: string,
    now: number,
  ) => readonly RememberedPlace[];
  /** Whole entities, one string each, for the decision context. */
  readonly recollections: (
    request: RetrievalRequest,
    limit: number,
  ) => readonly string[];
  readonly lint: (agentId?: string) => readonly LintFinding[];
  readonly audit: () => WorldAudit;
  readonly explain: (agentId: string, pageId?: string) => unknown;
  /** The world's pages as of now, the chronicle's lines in their history. */
  readonly world: () => WorldModel;
}

/** Where the chronicle is kept (`chronicle.ts`). */
export const chronicleFile = (): string =>
  path.join(
    resolveStateDir(process.env, homedir()),
    "kazusa",
    "chronicle.json",
  );

const INDEX_CELL = Symbol.for("kazusa.memory");
type Cells = Map<string, MemoryIndex>;

/** One index per world per process: every registration shares it. */
function sharedIndex(
  api: OpenClawPluginApi,
  worldDir: string,
  model: string,
): MemoryIndex {
  const holder = globalThis as unknown as Record<symbol, Cells | undefined>;
  const cells: Cells = holder[INDEX_CELL] ?? new Map<string, MemoryIndex>();
  holder[INDEX_CELL] = cells;
  let index = cells.get(worldDir);
  if (!index) {
    index = new MemoryIndex({
      worldDir,
      model,
      vectorsPath: path.join(
        resolveStateDir(process.env, homedir()),
        "kazusa",
        "memory-vectors.sqlite",
      ),
      // Beside the wiki in `shared/`: the template's, so a clone has them.
      sharedVectorsPath: path.join(
        path.dirname(worldDir),
        "memory-vectors.sqlite",
      ),
      workspaceDir: (agentId) =>
        api.runtime.agent.resolveAgentWorkspaceDir(currentConfig(api), agentId),
      chronicle: () => {
        const store = chronicleStore(chronicleFile());
        const lines = store.lines();
        return { version: store.version, lines };
      },
    });
    cells.set(worldDir, index);
  }
  return index;
}

const EMBEDDING_CELL = Symbol.for("kazusa.memory.embedding");
interface Embedding {
  running: boolean;
  /** The world asked for since the run began. */
  again: boolean;
  /** Characters whose own wiki was asked for since the run began. */
  readonly waiting: Set<string>;
}

/** Whether a background embed runs for this index, in this process. */
function embeddingOf(index: MemoryIndex): Embedding {
  const holder = globalThis as unknown as Record<
    symbol,
    WeakMap<MemoryIndex, Embedding> | undefined
  >;
  const states = holder[EMBEDDING_CELL] ?? new WeakMap();
  holder[EMBEDDING_CELL] = states;
  const state = states.get(index) ?? {
    running: false,
    again: false,
    waiting: new Set<string>(),
  };
  states.set(index, state);
  return state;
}

/** A rough estimate is enough here: entities are dropped whole, never cut. */
const estimate = (text: string): number => Math.ceil(text.length / 4);

const CERTAINTIES = ["sure", "think so", "suspect", "doubt it"] as const;
const SOURCE = /^(seen it|read it|my guess|(told by|overheard) .+)$/;
const SLUG = (name: string): string =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "");
/**
 * Names each character was shown their closest pages for (`knownOrNew`), so
 * `new` only makes a page after they have seen them. In memory: after a restart
 * they are shown once more.
 */
const ASKED = Symbol.for("kazusa.memory.asked");
function asked(agentId: string): Set<string> {
  const scope = globalThis as { [ASKED]?: Map<string, Set<string>> };
  const all = (scope[ASKED] ??= new Map<string, Set<string>>());
  const mine = all.get(agentId) ?? new Set<string>();
  all.set(agentId, mine);
  return mine;
}

export function registerMemory(
  api: OpenClawPluginApi,
  deps: {
    readonly clock: Pick<Clock, "time">;
    /** Location registers later; it edits place pages so the map holds. */
    readonly places?: { current?: PlaceEdits };
    /**
     * What a character took in of their chats (Messaging), leaving out what the
     * turn shows, within `budget` tokens.
     */
    readonly episodes?: (
      agentId: string,
      query: Omit<EpisodeQuery, "hidden">,
      options?: { readonly budget?: number; readonly brain?: string },
    ) => readonly Episode[];
    /** The visitor from another platform a character means by a name or id. */
    readonly visitor?: (
      agentId: string,
      name: string,
    ) => { readonly id: string; readonly name: string } | undefined;
    /** Runs it once models can be called (`models/ready.ts`). Absent: now. */
    readonly onceModelsReady?: (run: () => void) => void;
  },
): MemoryService {
  const config = MEMORY_CONFIG.parse(
    (api.pluginConfig as { memory?: unknown } | undefined)?.memory ?? {},
  );
  const worldDir = config.wikiDir ?? sharedDir("wiki");
  const index = sharedIndex(
    api,
    worldDir,
    configuredChoice(config.embedding).vectors,
  );
  const nameOf = (id: string): string | undefined =>
    index.world().pages.get(id)?.name;
  const { onPages } = index;

  /**
   * What `agentId`'s pages say of being friends with each person they are on:
   * their `friends`, else "known" for who they have always known.
   */
  const friendsOnPages = (
    agentId: string,
  ): ReadonlyMap<string, boolean | "known"> => {
    const kept = onPages.get(agentId);
    if (kept && Date.now() < kept.until) return kept.friends;
    const friends = new Map<string, boolean | "known">();
    for (const page of index.personal(agentId).values()) {
      if (page.friends !== undefined) friends.set(page.id, page.friends);
      else if (page.learned === ALWAYS_KNOWN) friends.set(page.id, "known");
    }
    onPages.set(agentId, { friends, until: Date.now() + ON_PAGES_TTL_MS });
    return friends;
  };
  const familiarity = createFamiliarity(
    api.runtime.state.openKeyedStore<FamiliarityRecord>({
      namespace: "familiarity",
      retention: "retained",
    }),
    config.familiarity,
  );
  const familiarTo = (agentId: string, now: number) =>
    familiarity.scores(agentId, now, index.personal(agentId).values());
  const warn = (message: string): void => {
    api.logger.warn(message);
  };
  const storiesOf = (agentId: string, now: number) =>
    familiarity.stories(agentId, now, index.personal(agentId).values());
  /** Those of these pages that are their stories came to mind at `now`. */
  const cameToMind = (
    agentId: string,
    ids: readonly string[],
    now: number,
  ): void => {
    const pages = index.personal(agentId);
    const stories = ids.filter((id) => pages.get(id)?.kind === "story");
    if (stories.length)
      void familiarity.use(agentId, stories, now).catch((error: unknown) => {
        warn(
          `Memory: could not count what ${agentId} recalled: ${String(error)}`,
        );
      });
  };

  const models = registerEmbeddingModels(api, {
    selection: modelSelection(api),
    configured: configuredChoice(config.embedding),
    config: modelsConfig(api.pluginConfig),
    useVectors: (vectors) => index.useVectors(vectors),
    progress: () => {
      index.world(); // loads the world wiki if no turn has yet
      return index.embeddingProgress();
    },
    fillIn: () => embedInBackground(),
  });
  /** The chosen model, asked for per use: a key or a switch applies at once. */
  const currentEmbedder = async (): Promise<ChunkEmbedder | undefined> => {
    const choice = await models.current().catch((error: unknown) => {
      warn(`Memory: keywords only, no embedding choice: ${String(error)}`);
      return undefined;
    });
    if (!choice || !models.usable(choice)) return undefined;
    index.useVectors(choice.vectors);
    return {
      ...openAiEmbedder({
        baseUrl: choice.baseUrl,
        model: choice.model,
        apiKey: async () =>
          CUSTOM_PROVIDER_IDS.includes(choice.provider)
            ? customKey(choice.provider, choice.baseUrl)
            : (
                await api.runtime.modelAuth.resolveApiKeyForProvider({
                  provider: choice.provider,
                })
              ).apiKey,
      }),
      vectors: choice.vectors,
    };
  };
  /**
   * The texts' query embeddings, in order, and the key they compare under:
   * those not kept yet in one request (`queryVectorsFor`); none without a
   * model.
   */
  const queryVectors = async (
    texts: readonly string[],
    warming = false,
  ): Promise<
    | {
        readonly model: string;
        readonly vectors: ReadonlyArray<Float32Array | undefined>;
      }
    | undefined
  > => {
    const embedder = await currentEmbedder();
    if (!embedder) return undefined;
    return {
      model: embedder.vectors,
      vectors: await queryVectorsFor(embedder, texts, warming, (missing) =>
        embedQueries(embedder, missing, warn),
      ),
    };
  };
  /**
   * One background embed per world at a time, however many registrations share
   * its index; a turn never waits for it. Without a character, the world wiki:
   * at start, after a key is saved and on a switch of model, so the first turns
   * don't find it unembedded. What is asked for while one runs (a new key,
   * characters' own wikis) runs next, all in one; before the models are ready,
   * once they are.
   */
  function embedInBackground(agentId?: string): void {
    const state = embeddingOf(index);
    if (agentId) state.waiting.add(agentId);
    else state.again = true;
    if (state.running) return;
    const start = (): void => {
      // Asked for several times before the models were ready: once does.
      if (!state.running && (state.again || state.waiting.size))
        embedAsked(state);
    };
    if (deps.onceModelsReady) deps.onceModelsReady(start);
    else start();
  }
  function embedAsked(state: Embedding): void {
    const agentIds = [...state.waiting];
    state.waiting.clear();
    state.again = false;
    state.running = true;
    void currentEmbedder()
      .then((embedder) => {
        if (embedder) {
          index.world(); // loads the world wiki if no turn has yet
          // Asked for during an earlier run: as their wikis are now.
          for (const id of agentIds) index.personal(id);
        }
        return embedder;
      })
      .then((embedder) => embedder && embedPending(index, embedder, agentIds))
      .catch((error: unknown) => {
        warn(`Memory: embedding failed: ${String(error)}`);
      })
      .finally(() => {
        state.running = false;
        if (state.again || state.waiting.size) embedAsked(state);
      });
  }
  /**
   * The query texts a turn embeds, in one request: each concern's words alone,
   * for the wiki and the chats (memory.md §7.2); then `more`.
   */
  const queryTexts = (
    concerns: ReturnType<typeof searchConcerns>,
    more: readonly string[] = [],
  ): string[] => [...concerns.map((concern) => concern.text), ...more];
  /** The request with its concerns' vectors for the wiki: their words alone. */
  const withVector = async (
    request: RetrievalRequest,
  ): Promise<RetrievalRequest> => {
    const embedded = await queryVectors(
      searchConcerns(request).map((concern) => concern.text),
    );
    const found = present(embedded?.vectors ?? []);
    return found.length ? { ...request, queryVectors: found } : request;
  };

  const changesSince = (
    agentId: string,
    placeId: string,
    now: number,
  ): readonly HistoryLine[] => {
    const history = index.world().pages.get(placeId)?.history ?? [];
    const seen = index.personal(agentId).get(placeId)?.seen;
    const today = new Date(now).toISOString().slice(0, 10);
    return history.filter(
      (line) => line.date <= today && (!seen || line.date > seen),
    );
  };

  const workspaceOf = (agentId: string): string =>
    api.runtime.agent.resolveAgentWorkspaceDir(currentConfig(api), agentId);
  const skills = pluginSkillLoader(api);
  const text = createSkillText(skills);
  /** The page of theirs called exactly `name`, by any name it goes by. */
  const ownPageNamed = (pages: Iterable<Page>, name: string) => {
    const wanted = name.trim().toLowerCase();
    for (const page of pages)
      if (
        [page.name, page.id, ...page.aliases].some(
          (one) => one.toLowerCase() === wanted,
        )
      )
        return page;
    return undefined;
  };
  /** Whose memories are kept as they started, or can't be any more. */
  const startKept = new Set<string>();
  /**
   * Copies their memories as they are before playing first changes any, so how
   * they started can be published. Too late for one who went over a day, or has
   * stories, already.
   */
  const keepStart = (agentId: string): void => {
    if (startKept.has(agentId)) return;
    const workspace = workspaceOf(agentId);
    const lived = [START, "wiki/days", "wiki/stories"].some((folder) =>
      existsSync(path.join(workspace, folder)),
    );
    if (!lived && !wentOverADay(process.cwd(), agentId)) writeStart(workspace);
    startKept.add(agentId);
  };
  /** A write to their memories that playing makes, not they themselves. */
  const writeOwn: (
    agentId: string,
    ...write: Parameters<typeof applyOperation>
  ) => void = (agentId, ...write) => {
    keepStart(agentId);
    applyOperation(...write);
  };
  /** Who or what a character means by `about`, among what they know. */
  const subjectOf = (agentId: string, about: string): Subject => {
    const world = index.world();
    const personal = index.personal(agentId);
    // A page called exactly this comes first, then a visitor by that name: a
    // character's name inside theirs must not make them that character. A name
    // on a visitor's page may be another visitor's by now.
    const exact = ownPageNamed(personal.values(), about);
    const open = exact
      ? exact.personId !== undefined && exact.id !== about.trim()
      : !world.resolve(about);
    const visitor = open
      ? deps.visitor?.(agentId, about.replace(/`/g, "").trim())
      : undefined;
    const id =
      (visitor && pageIdOf(visitor.id)) ??
      exact?.id ??
      mentionsIn(about, personal.values(), "write")[0] ??
      world.resolve(about) ??
      mentionsIn(about, world.pages.values(), "write")[0] ??
      SLUG(about);
    if (!id) throw new Error("about needs a name.");
    const page = personal.get(id);
    return {
      id,
      kind:
        page?.kind ??
        world.pages.get(id)?.kind ??
        (visitor ? "person" : "concept"),
      name: world.pages.get(id)?.name ?? page?.name ?? visitor?.name ?? about,
      ...(page ? { page } : {}),
      ...(visitor ? { personId: visitor.id } : {}),
      unknown: !page && !world.pages.has(id) && !visitor,
    };
  };
  /**
   * What `recall` would bring up for a name, as lines: the pages a character is
   * shown before one is made for a name nothing answers to.
   */
  const similarTo = async (
    agentId: string,
    about: string,
  ): Promise<string | undefined> => {
    const found = retrieve(
      index,
      await withVector({ agentId, stimulus: about, now: deps.clock.time() }),
    )
      .filter(
        (entity) =>
          (entity.personal ?? entity.world)?.kind !== "day" &&
          entity.signals.some(
            (s) => s === "mention" || s === "keyword" || s === "semantic",
          ),
      )
      .slice(0, 3);
    if (!found.length) return undefined;
    return found
      .map((entity) => {
        const page = entity.personal ?? entity.world;
        return `- ${page?.name ?? entity.id} (\`${entity.id}\`): ${plainLinks(page?.summary ?? "", (id) => nameOf(id) ?? id)}`.trimEnd();
      })
      .join("\n");
  };
  /**
   * Before a page is made for a name nothing answers to: the pages they have
   * that come closest, said once, so a friend called by first name is not
   * written down as a stranger. Nothing when the name is known, nothing comes
   * close, or they say it is `new` having seen them: models send `new` with a
   * first try, so by itself it proves nothing.
   */
  const knownOrNew = async (
    agentId: string,
    subject: Subject,
    about: string,
    isNew: boolean | undefined,
  ): Promise<string | undefined> => {
    if (!subject.unknown) return undefined;
    const seen = asked(agentId);
    if (isNew && seen.has(subject.id)) return undefined;
    const pages = await similarTo(agentId, about).catch(() => undefined);
    if (!pages) return undefined;
    seen.add(subject.id);
    return text(
      "kazusa-results#page-unknown",
      { name: about, pages },
      { agentId, workspaceDir: workspaceOf(agentId) },
    );
  };

  /**
   * Everyone with a workspace: the registered cast, and one still on disk.
   * Registering comes last, and applies only once its run has ended, so a cast
   * still on disk has to count, or a check passes with nobody to check.
   */
  const castIds = (): { ids: string[]; systemAgent?: string } => {
    const live = currentConfig(api);
    const systemAgent = live.agents?.defaults?.systemAgent?.agentId;
    // The console's workspace is outside `workspaces/`: anyone in the cast's
    // is beside everyone else's, and before the first is registered, the
    // world's own `workspaces/` (where character creation writes).
    const anchor = castOf(live)[0];
    const onDisk = anchor
      ? workspacesBeside(workspaceOf(anchor))
      : workspacesIn(path.resolve("workspaces"));
    return {
      ids: [
        ...new Set([...Object.keys(live.agents?.entries ?? {}), ...onDisk]),
      ],
      systemAgent,
    };
  };

  /** Today's plans from MEMORY.md, which a query falls back to with no words. */
  const plansFor = (agentId: string, now: number): string[] => {
    const memory = path.join(workspaceOf(agentId), "MEMORY.md");
    return plansOn(
      existsSync(memory) ? readFileSync(memory, "utf8") : "",
      new Date(now).toISOString().slice(0, 10),
    );
  };

  /**
   * Their chats as recall reads them; a failure is logged and recalls nothing,
   * so the wiki still comes to mind.
   */
  const chatsOf =
    (agentId: string, brain?: string): ChatReader =>
    (who, query, options) => {
      if (!deps.episodes) return [];
      try {
        return deps.episodes(who, query, {
          ...options,
          ...(brain ? { brain } : {}),
        });
      } catch (error) {
        warn(`Memory: could not recall ${agentId}'s chats: ${String(error)}`);
        return [];
      }
    };

  /** Deletes a page of the world's wiki, or of a character's own. */
  /** Nobody sees the pages kept as someone started (`START`). */
  const isShown = (file: string) => !file.includes(`/${START}/`);
  const removePage = (input: {
    readonly id: string;
    readonly agent?: string;
    readonly base?: string | null;
  }): string[] => {
    const personal = input.agent
      ? path.join(workspaceOf(input.agent), "wiki")
      : undefined;
    const root = personal ?? worldDir;
    const gone = deleteSource(root, input);
    onPages.clear();
    try {
      return orRestore(path.join(root, gone.path), gone.text, () => {
        index.invalidateWorld();
        // Their links to a page the world has too lead there now.
        if (personal && index.world().pages.has(input.id)) return [];
        return unlinkPage({
          world: worldDir,
          wikis: personal
            ? [personal]
            : [
                worldDir,
                // Not in a deleted character's own, which goes with them.
                ...listAgentIds(currentConfig(api))
                  .filter((agent) => agent !== input.id)
                  .flatMap((agent) => withStart(workspaceOf(agent)))
                  .map((folder) => path.join(folder, "wiki")),
              ],
          page: parsePage(gone.text, gone.path),
          cwd: process.cwd(),
        })
          .map((edit) => edit.path)
          .filter(isShown);
      });
    } finally {
      index.invalidateWorld();
    }
  };

  const service: MemoryService = {
    removePage: (id) =>
      readSource(worldDir, id).exists ? removePage({ id }) : [],
    hasPageOn: (agentId, other) =>
      readSource(path.join(workspaceOf(agentId), "wiki"), other).exists,
    world: () => index.world(),
    warm: (request) => {
      const planned = {
        ...request,
        plans: plansFor(request.agentId, request.now),
      };
      void queryVectors(queryTexts(searchConcerns(planned)), true).catch(
        (error: unknown) => {
          warn(`Memory: could not start an embedding early: ${String(error)}`);
        },
      );
    },
    prefetch: async (request, options) => {
      const planned = {
        ...request,
        plans: plansFor(request.agentId, request.now),
      };
      // What the turn searches by vector, in one request (none of it again
      // if warm asked already): each concern (`queryTexts`), and for the
      // chats the moment in its context: the lines before it, then what was
      // said, with who said each line, as chunks embed.
      const concerns = searchConcerns(planned);
      const spoken = concerns.map((concern) => concern.named);
      const context = options?.episodes?.context?.length
        ? [[...options.episodes.context, spoken[0] ?? ""].join("\n")]
        : [];
      const [embedded, familiar, stories] = await Promise.all([
        queryVectors(queryTexts(concerns, context)),
        familiarTo(request.agentId, request.now),
        storiesOf(request.agentId, request.now),
      ]);
      const count = concerns.length;
      // Earlier episodes, alongside the wiki and on the same concerns.
      const within = options?.episodes;
      const { entities, episodes } = recollect(
        index,
        within ? chatsOf(request.agentId, within.brain) : undefined,
        { ...planned, familiarity: familiar, stories: stories.ease },
        embedded
          ? {
              model: embedded.model,
              plain: embedded.vectors.slice(0, count),
              extra: present(embedded.vectors.slice(count)),
            }
          : undefined,
        {
          episodes: within
            ? {
                count: within.count,
                tokens: within.tokens,
                fade: { hours: within.hours },
                ...(within.context?.length ? { context: within.context } : {}),
              }
            : {},
        },
      );
      embedInBackground(request.agentId);
      // What bears on the moment, not everything they know of each.
      const { text: onYourMind, ids } = renderOnYourMind(entities, {
        maxTokens: options?.maxTokens ?? config.maxTokens,
        estimate,
        nameOf,
        focus: { now: request.now },
        whole: stories.whole,
        // How much more of each they know, and that `recall` brings it back.
        more: (entity, words) =>
          text.maybe(
            "kazusa-deliveries#mind-entry-more",
            { words, name: entityName(entity) },
            { agentId: request.agentId },
          ),
      });
      if (options?.turn) cameToMind(request.agentId, ids, request.now);
      return {
        onYourMind,
        ...(episodes.length ? { episodes } : {}),
        ids,
        // Nobody twice: not who is On your mind or in front of them.
        roster: renderRoster(
          index.personal(request.agentId).values(),
          options?.rosterLimit ?? config.rosterLimit,
          nameOf,
          familiar,
          new Set([...ids, ...(options?.exclude ?? [])]),
        ),
      };
    },
    pageName: (reference) => {
      const world = index.world();
      const id = world.resolve(reference);
      return id ? world.pages.get(id)?.name : undefined;
    },
    callNames: (id) => namesOf(id, index.world().pages.get(id)),
    acquaintance: (agentId, otherId) => {
      const brief = (id: string, page: Page | undefined, about = true) => ({
        name: page?.name ?? id,
        ...(page?.summary ? { summary: page.summary } : {}),
        ...(page?.relation ? { relation: page.relation } : {}),
        ...(page?.in.length ? { groups: page.in.map(({ ref }) => ref) } : {}),
        ...(about && page?.lead ? { about: page.lead.slice(0, 500) } : {}),
      });
      const world = index.world();
      const yours = index.personal(agentId).get(otherId);
      const { depth } = world.depth(agentId, otherId, Boolean(yours));
      // Of someone only heard of, the summary, as in the prompt (`render.ts`).
      const familiar = DEPTHS.indexOf(depth) >= DEPTHS.indexOf("familiar");
      return {
        you: brief(agentId, world.pages.get(agentId)),
        them: brief(otherId, world.pages.get(otherId), familiar),
        ...(yours ? { yours: brief(otherId, yours) } : {}),
      };
    },
    embedder: currentEmbedder,
    fillIn: () => embedInBackground(),
    use: familiarity.use,
    familiarity: familiarTo,
    life: createOwnLife({
      index,
      workspaceOf,
      write: writeOwn,
      slug: SLUG,
      embed: embedInBackground,
      now: () => deps.clock.time(),
      warn,
    }),
    startingFriends: {
      are: (a, b) => {
        const said = [friendsOnPages(a).get(b), friendsOnPages(b).get(a)];
        if (said.includes(false)) return false;
        return said.includes(true) || said.every((one) => one === "known");
      },
      set: (a, b, friends) => {
        const pages = [
          [a, b],
          [b, a],
        ].flatMap(([agentId, other]) =>
          // How they started too, which is what gets published.
          withStart(workspaceOf(agentId)).flatMap((folder) => {
            const root = path.join(folder, "wiki");
            const page = readSource(root, other, "person");
            return page.exists ? [path.join(root, page.path)] : [];
          }),
        );
        if (!pages.length) throw new Error("They don't know each other.");
        onPages.clear();
        for (const file of pages)
          applyOperation(file, (raw = "") =>
            withField(raw, "friends", String(friends)),
          );
      },
    },
    placeChanges: (agentId, placeId, now) =>
      changesSince(agentId, placeId, now).map((line) => line.text),
    visited: (agentId, placeId, now) => {
      const workspace = api.runtime.agent.resolveAgentWorkspaceDir(
        currentConfig(api),
        agentId,
      );
      const changes = changesSince(agentId, placeId, now);
      const date = new Date(now).toISOString().slice(0, 10);
      applyOperation(
        path.join(
          workspace,
          "wiki",
          readSource(path.join(workspace, "wiki"), placeId, "concept").path,
        ),
        (raw) => {
          let next = withField(
            raw ?? newPage(nameOf(placeId) ?? placeId, "been there"),
            "seen",
            date,
          );
          for (const line of changes) {
            next = withNote(next, {
              date,
              source: "seen it",
              certainty: "sure",
              text: line.text,
            });
          }
          return next;
        },
      );
    },
    places: (agentId, text, now) =>
      retrieve(index, { agentId, stimulus: text, now })
        .filter(
          (entity) =>
            Boolean(entity.world?.place ?? entity.personal?.place) &&
            entity.signals.some((s) => s === "mention" || s === "keyword"),
        )
        .map((entity) => ({
          id: entity.id,
          byName: entity.signals.includes("mention"),
        })),
    recollections: (request, limit) =>
      retrieve(index, request)
        .filter((entity) => entity.signals.some((s) => s !== "salience"))
        .slice(0, limit)
        .map((entity) => renderEntity(entity, nameOf)),
    audit: () => {
      const { ids, systemAgent } = castIds();
      return auditWorld(
        index.world(),
        ids,
        (agentId) => index.personal(agentId),
        systemAgent,
      );
    },
    lint: (agentId) => {
      const world = index.world();
      if (agentId)
        return lintPersonal(agentId, index.personal(agentId).values(), world);
      // The characters' own pages: ARONA's notes make nothing known in play.
      const { ids, systemAgent } = castIds();
      const held = new Set<string>();
      for (const id of ids.filter((id) => id !== systemAgent))
        for (const pageId of index.personal(id).keys()) held.add(pageId);
      return [
        ...lintWorld(world, held),
        ...lintMap(config.wikiDir ?? sharedDir("wiki")),
      ];
    },
    explain: (agentId, pageId) => {
      const world = index.world();
      const personal = index.personal(agentId);
      if (pageId) return world.depth(agentId, pageId, personal.has(pageId));
      const footprint = world.footprint(agentId, new Set(personal.keys()));
      return {
        counts: Object.fromEntries(
          Object.entries(footprint).map(([depth, ids]) => [depth, ids.length]),
        ),
        footprint,
        personalPages: personal.size,
      };
    },
  };

  const systemConsole = createConsole(api);
  /** Who calls: the console remembers as who it wears. */
  const toolAgent = (context: { agentId?: string }): string => {
    if (!context.agentId) throw new Error("No character is calling this.");
    return systemConsole.speaksAs(context.agentId);
  };
  const simDate = (): string =>
    new Date(deps.clock.time()).toISOString().slice(0, 10);
  const plain = (text: string) => ({
    content: [{ type: "text" as const, text }],
    details: {},
  });

  // Their wording is the `kazusa-tools` skill's.
  const worded = <P>(name: string, parameters: P, agentId?: string) =>
    describeTool(text, { name, parameters }, {}, agentId ? { agentId } : {});

  api.registerTool((context) => ({
    ...worded(
      "recall",
      {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
        additionalProperties: false,
      },
      context.agentId,
    ),
    catalogMode: "direct-only",
    label: "Recall",
    async execute(_id: string, input: unknown) {
      const agentId = toolAgent(context);
      const { query } = z.object({ query: z.string().min(1) }).parse(input);
      // The same recall as what comes to mind by itself, cued by what they
      // chose to look for: one embedding for the wiki and the chats, a
      // timed-out one not asked again; no fading, as they can scroll back.
      const now = deps.clock.time();
      const [embedded, stories] = await Promise.all([
        queryVectors([query]),
        storiesOf(agentId, now),
      ]);
      const request = {
        agentId,
        stimulus: query,
        now,
        stories: stories.ease,
      };
      const { entities: found, episodes } = recollect(
        index,
        chatsOf(agentId),
        request,
        embedded
          ? {
              model: embedded.model,
              plain: embedded.vectors,
            }
          : undefined,
        ACTIVE_RECALL,
      );
      embedInBackground(agentId);
      cameToMind(
        agentId,
        found.map((entity) => entity.id),
        now,
      );
      const said = (ref: string, values: Record<string, string> = {}) =>
        text(`kazusa-results#${ref}`, values, { agentId });
      const render = ledgerRenderer((section) =>
        text(`kazusa-deliveries#${section}`, {}, { agentId }),
      );
      const sought = nearestStory(found);
      // What was said first, then what they know: each entry whole when
      // they named it, as the story nearest to it is, else its opening and how
      // to ask for the rest.
      const parts = [
        ...(episodes.length
          ? [
              said("recall-chats"),
              ...episodes.map((episode) => render(episode.lines)),
            ]
          : []),
        ...found.map((entity) => {
          const entry = recallEntry(
            entity,
            nameOf,
            query,
            (words) =>
              text.maybe(
                "kazusa-deliveries#mind-entry-more",
                { words, name: entityName(entity) },
                { agentId },
              ),
            entity === sought,
          );
          return `${said(entity.personal ? "recall-yours" : "recall-everyone")} ${entry}`;
        }),
      ];
      return plain(parts.length ? parts.join("\n") : said("recall-nothing"));
    },
  }));

  api.registerTool((context) => ({
    ...worded(
      "remember",
      {
        type: "object",
        properties: {
          about: { type: "string" },
          note: { type: "string" },
          source: { type: "string" },
          certainty: { type: "string", enum: [...CERTAINTIES] },
          on: { type: "string" },
          open: { type: "boolean" },
          settled: { type: "string" },
          new: { type: "boolean" },
        },
        required: ["about", "note"],
        additionalProperties: false,
      },
      context.agentId,
    ),
    catalogMode: "direct-only",
    label: "Remember",
    async execute(_id: string, input: unknown) {
      const agentId = toolAgent(context);
      const args = z
        .object({
          about: z.string().min(1),
          note: z.string().min(1),
          source: z.string().default("seen it"),
          certainty: z.enum(CERTAINTIES).default("sure"),
          on: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          open: z.boolean().optional(),
          settled: z.string().optional(),
          new: z.boolean().optional(),
        })
        .parse(input);
      const workspace = api.runtime.agent.resolveAgentWorkspaceDir(
        currentConfig(api),
        agentId,
      );
      // What is done is crossed off where it was written down: their plans,
      // and what they kept open with whom it is about. Nothing else did, and
      // live, Nonomi had Sensei's birthday parfait with them at lunch, found
      // it still promised "this afternoon" and went to have it again
      // (2027-01-02).
      const memoryFile = path.join(workspace, "MEMORY.md");
      const settled = args.settled?.trim();
      const settles = (threads: readonly string[]) => {
        if (!settled) return undefined;
        const raw = existsSync(memoryFile)
          ? readFileSync(memoryFile, "utf8")
          : "";
        const plans = planDays(raw).flatMap((date) =>
          plansOn(raw, date).map((plan) => ({ date, plan })),
        );
        // A plan for a later day only when none up to today is meant.
        const meantOf = (some: typeof plans) => {
          const meant = linesMeant(
            some.map(({ plan }) => plan),
            settled,
          );
          return some.filter(({ plan }) => meant.includes(plan));
        };
        const today = simDate();
        const due = meantOf(plans.filter(({ date }) => date <= today));
        const plan = due.length
          ? due
          : meantOf(plans.filter(({ date }) => date > today));
        const thread = linesMeant(threads, settled);
        const list = (lines: readonly string[]) =>
          [...new Set(lines)].map((line) => `- ${line}`).join("\n");
        if (plan.length > 1 || thread.length > 1)
          throw new Error(
            `Nothing noted yet: "${settled}" could be more than one of these. Say which in \`settled\`, in its own words:\n${list([...thread, ...plan.map((one) => one.plan)])}`,
          );
        const open = [...threads, ...plans.map((one) => one.plan)];
        if (!plan.length && !thread.length && open.length)
          throw new Error(
            `Nothing noted yet: nothing open is "${settled}". Leave \`settled\` out, or name one of these in its own words:\n${list(open)}`,
          );
        return { plan: plan[0], thread: thread[0] };
      };
      const crossOffPlan = (found: ReturnType<typeof settles>) => {
        const plan = found?.plan;
        if (plan)
          writeOwn(agentId, memoryFile, (raw) =>
            withoutPlan(raw ?? "", plan.date, plan.plan),
          );
      };
      const crossedOff = (found: ReturnType<typeof settles>): string => {
        const lines = [
          ...new Set(
            [found?.thread, found?.plan?.plan].filter(
              (line): line is string => line !== undefined,
            ),
          ),
        ];
        return lines.length
          ? ` Settled, so crossed off: ${lines.map((line) => `"${line}"`).join(" and ")}. If part of that still stands, note that part again.`
          : "";
      };
      if (["me", "myself"].includes(args.about.trim().toLowerCase())) {
        if (settled) {
          const found = settles([]);
          crossOffPlan(found);
          return plain(crossedOff(found).trim() || "No plans were open.");
        }
        writeOwn(agentId, memoryFile, (raw) =>
          withPlan(raw ?? "", args.on ?? simDate(), args.note),
        );
        return plain("Noted in your plans.");
      }
      if (!SOURCE.test(args.source))
        throw new Error(
          "source must be `seen it`, `told by <id>`, `overheard <id>`, `read it` or `my guess`.",
        );
      const world = index.world();
      const person = args.source.match(/^(?:told by|overheard) (.+)$/)?.[1];
      const teller =
        person &&
        (world.resolve(person) ??
          deps.visitor?.(agentId, person.replace(/`/g, "").trim())?.name);
      if (person && !teller)
        throw new Error(`You don't know anyone called ${person}.`);
      const source = teller ? args.source.replace(person, teller) : args.source;
      const subject = subjectOf(agentId, args.about);
      const { id, kind, name, personId } = subject;
      const first = await knownOrNew(agentId, subject, args.about, args.new);
      if (first) return plain(first);
      // Where their page on it is, or would go.
      const file = path.join(
        workspace,
        "wiki",
        readSource(path.join(workspace, "wiki"), id, kind).path,
      );
      const certainty: Certainty = args.certainty;
      const found = settles(
        existsSync(file) ? threadsOf(readFileSync(file, "utf8")) : [],
      );
      crossOffPlan(found);
      writeOwn(agentId, file, (raw) => {
        const page = raw ?? newPage(name, source, personId);
        const left = found?.thread ? withoutThread(page, found.thread) : page;
        const noted = withNote(left, {
          date: simDate(),
          source,
          certainty,
          text: args.note,
        });
        // Still to settle with them: shown whenever they are in front of them.
        return args.open ? withThread(noted, args.note) : noted;
      });
      return plain(
        (args.open
          ? `Noted, about ${name}, and kept open until it's settled.`
          : `Noted, about ${name}.`) + crossedOff(found),
      );
    },
  }));

  // Administrative: allowlisted for the system agent only (`openclaw.json`).
  const textResult = (value: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 1) }],
    details: value,
  });
  api.registerTool({
    name: "wiki_lint",
    label: "Wiki Lint",
    description:
      "Problems in the World Wiki, or in one character's personal wiki when `agent` is given.",
    parameters: {
      type: "object",
      properties: { agent: { type: "string" } },
      additionalProperties: false,
    },
    async execute(_id: string, input: unknown) {
      const { agent } = z.object({ agent: z.string().optional() }).parse(input);
      return textResult(service.lint(agent));
    },
  });
  api.registerTool({
    name: "world_audit",
    label: "World Audit",
    description:
      "Counts for the whole world, plus what lint can't see: characters with no relationships, separate social groups, and how the map divides.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async execute() {
      return textResult(service.audit());
    },
  });
  api.registerTool({
    name: "memory_preview",
    label: "Memory Preview",
    description:
      "What a character would have come to mind if they read `text` now, with no model call. Use it to check that someone knows what they should and no more.",
    parameters: {
      type: "object",
      properties: { agent: { type: "string" }, text: { type: "string" } },
      required: ["agent", "text"],
      additionalProperties: false,
    },
    async execute(_id: string, input: unknown) {
      const { agent, text } = z
        .object({ agent: z.string(), text: z.string() })
        .parse(input);
      const { onYourMind, ids } = await service.prefetch({
        agentId: agent,
        stimulus: text,
        seeds: [],
        now: Date.now(),
      });
      return textResult({ onYourMind, ids });
    },
  });
  api.registerTool({
    name: "knowledge_explain",
    label: "Knowledge Explain",
    description:
      "How deeply a character knows a World Wiki page and why; with no `page`, everything they know by depth.",
    parameters: {
      type: "object",
      properties: { agent: { type: "string" }, page: { type: "string" } },
      required: ["agent"],
      additionalProperties: false,
    },
    async execute(_id: string, input: unknown) {
      const { agent, page } = z
        .object({ agent: z.string(), page: z.string().optional() })
        .parse(input);
      return textResult(service.explain(agent, page));
    },
  });

  const route = createRouteRegistrar(api);
  const params = (req: { url?: string }): URLSearchParams =>
    new URL(req.url ?? "/", "http://localhost").searchParams;
  const listItem = (page: Page): WikiListItem => ({
    id: page.id,
    kind: page.kind,
    name: page.name,
    ...(page.shortName ? { shortName: page.shortName } : {}),
    aliases: [...page.aliases],
    summary: page.summary,
    ...(page.parent ? { parent: page.parent } : {}),
    ...(page.place ? { place: true } : {}),
    ...(page.group ? { group: true } : {}),
  });
  /**
   * Who knows a page, as the Wiki shows it: in a world not yet upgraded, its
   * older `groups` and `renown` said the new way, so nothing looks empty.
   */
  const whoKnows = (
    page: Page,
  ): Pick<WikiPage, "known" | "in" | "everyone"> => {
    const copy = (list: Page["known"]) =>
      list.map(({ ref, level }) => ({ ref, level }));
    if (index.world().upgraded)
      return {
        ...(page.known.length ? { known: copy(page.known) } : {}),
        ...(page.in.length ? { in: copy(page.in) } : {}),
        ...(page.everyone ? { everyone: page.everyone } : {}),
      };
    const older = page.legacyGroups.filter(
      ({ ref }) => ref.toLowerCase() !== "everyone",
    );
    const member = (level: string) =>
      page.kind === "person" && level !== "heard of";
    const everyone =
      page.legacyGroups.find(({ ref }) => ref.toLowerCase() === "everyone")
        ?.level ??
      (page.renown === "famous"
        ? "knows"
        : page.renown === "known"
          ? "heard of"
          : undefined);
    return {
      known: copy(older.filter(({ level }) => !member(level))),
      in: copy(older.filter(({ level }) => member(level))),
      ...(everyone ? { everyone } : {}),
    };
  };
  const fullPage = (page: Page): WikiPage => ({
    ...listItem(page),
    lead: page.lead,
    sections: page.sections.map((section) => ({
      ...section,
      knownBy: [...section.knownBy],
    })),
    notes: page.notes.map((note) => ({ ...note })),
    history: page.history.map((line) => ({ ...line })),
    openThreads: [...page.openThreads],
    ...(page.theyThinkOfMe ? { theyThinkOfMe: page.theyThinkOfMe } : {}),
    ...(page.relation ? { relation: page.relation } : {}),
    ...whoKnows(page),
    ...(page.home ? { home: page.home } : {}),
    place: page.place,
    group: page.group,
    ...(page.seen ? { seen: page.seen } : {}),
  });
  route("wiki", "GET", async (req, res, viewer) => {
    const agent = params(req).get("agent");
    refuseSystemAgent(currentConfig(api), viewer, agent);
    const pages = agent
      ? index.personal(agent).values()
      : index.world().pages.values();
    sendJson(res, 200, {
      pages: [...pages].map(listItem),
      upgraded: index.world().upgraded,
    } satisfies WikiListResponse);
  });
  route("wiki/page", "GET", async (req, res, viewer) => {
    const query = params(req);
    const id = query.get("id");
    if (!id) {
      sendJson(res, 400, { error: "Missing required id query parameter." });
      return;
    }
    const agent = query.get("agent");
    refuseSystemAgent(currentConfig(api), viewer, agent);
    const world = index.world().pages.get(id);
    const personal = agent ? index.personal(agent).get(id) : undefined;
    sendJson(res, 200, {
      ...(world ? { world: fullPage(world) } : {}),
      ...(personal ? { personal: fullPage(personal) } : {}),
      ...(agent && world
        ? { knowledge: index.world().depth(agent, id, Boolean(personal)) }
        : {}),
    } satisfies WikiPageResponse);
  });
  route("wiki/reach", "GET", async (req, res) => {
    const id = params(req).get("id");
    if (!id) {
      sendJson(res, 400, { error: "Missing required id query parameter." });
      return;
    }
    const world = index.world();
    const config = currentConfig(api);
    const system = config.agents?.defaults?.systemAgent?.agentId;
    const reach: WikiReachResponse = {
      well: [],
      knows: [],
      heard: [],
      none: 0,
      members: [],
      notes: [],
    };
    const cast = new Set(listAgentIds(config));
    for (const member of world.members(id)) {
      if (!cast.has(member) || member === system) continue;
      const memberPage = world.pages.get(member);
      const level = memberPage
        ? world.memberships(memberPage).get(id)
        : undefined;
      reach.members.push({
        id: member,
        name: memberPage?.name ?? member,
        ...(level ? { level } : {}),
      });
    }
    for (const agent of listAgentIds(config)) {
      if (agent === system || agent === id) continue;
      const agentName = world.pages.get(agent)?.name ?? agent;
      const personalPage = index.personal(agent).get(id);
      const { depth, why, through } = world.depth(
        agent,
        id,
        Boolean(personalPage),
      );
      const person = {
        id: agent,
        name: agentName,
        ...(depth !== "none" ? { why } : {}),
        ...(through ? { through } : {}),
      };
      if (depth === "intimate") reach.well.push(person);
      else if (depth === "familiar") reach.knows.push(person);
      else if (depth === "heard of") reach.heard.push(person);
      else reach.none += 1;
      if (
        personalPage &&
        (personalPage.summary.trim() ||
          personalPage.lead.trim() ||
          personalPage.relation?.trim() ||
          personalPage.openThreads.length ||
          personalPage.notes.length)
      ) {
        reach.notes?.push({
          id: agent,
          name: agentName,
          summary: personalPage.summary,
          lead: personalPage.lead,
          ...(personalPage.relation ? { relation: personalPage.relation } : {}),
          ...(personalPage.openThreads.length
            ? { openThreads: [...personalPage.openThreads] }
            : {}),
          ...(personalPage.notes.length
            ? {
                notes: personalPage.notes.map(({ date, text }) => ({
                  date,
                  text,
                })),
              }
            : {}),
        });
      }
    }
    for (const list of [
      reach.well,
      reach.knows,
      reach.heard,
      reach.members,
      reach.notes ?? [],
    ])
      list.sort((a, b) => a.name.localeCompare(b.name));
    sendJson(res, 200, reach);
  });
  /** The world's wiki, or one character's; never a path the request names. */
  const wikiRoot = (agent: string | null | undefined): string => {
    if (!agent) return worldDir;
    if (!listAgentIds(currentConfig(api)).includes(agent))
      throw new Error(`No character called ${agent}.`);
    return path.join(workspaceOf(agent), "wiki");
  };
  // Editing by hand: the Markdown is the page, so the next turn reads it.
  route("wiki/source", "GET", async (req, res, viewer) => {
    const query = params(req);
    const id = WikiSavePayloadSchema.shape.id.parse(query.get("id"));
    const kind = WikiKindSchema.optional().parse(
      query.get("kind") ?? undefined,
    );
    const agent = query.get("agent");
    refuseSystemAgent(currentConfig(api), viewer, agent);
    // A new page of theirs goes where the world keeps the same thing.
    const fallback = kind ?? index.world().pages.get(id)?.kind;
    sendJson(res, 200, readSource(wikiRoot(agent), id, fallback));
  });
  const PLACE_ID_FIELD = z.object({ place_id: z.string().optional() });
  const placeIdIn = (text: string): string | undefined => {
    try {
      return readFrontmatter(text, PLACE_ID_FIELD).data.place_id;
    } catch {
      return undefined;
    }
  };
  const conflict = (res: ServerResponse, error: unknown): void => {
    if (!(error instanceof SourceConflict)) throw error;
    sendJson(res, 409, { error: error.message, current: error.current });
  };
  /** Writes a page by hand, as the raw editor and the form both do. */
  const savePage = async (
    payload: WikiSavePayload,
  ): Promise<ReturnType<typeof saveSource>> => {
    const kind = payload.kind ?? index.world().pages.get(payload.id)?.kind;
    const root = wikiRoot(payload.agent);
    {
      // A world place saved under a new `place_id` is renamed, so whatever
      // names it, and whoever is there, follows instead of losing it.
      const current = readSource(root, payload.id, kind);
      const from = current.exists ? placeIdIn(current.text) : undefined;
      const to = placeIdIn(payload.text);
      const places = deps.places?.current;
      if (
        !payload.agent &&
        places &&
        from !== undefined &&
        to !== undefined &&
        from !== to
      ) {
        if (payload.base !== undefined && payload.base !== current.hash)
          throw new SourceConflict(current);
        await places.rename(from, to);
        index.invalidateWorld();
        return saveSource(root, {
          id: to,
          kind: "concept",
          text: renamedText(payload.text, { [from]: to }),
        });
      }
      // A world place saved as no place any more comes off the map the way
      // a removed one does, its page kept: what was in it moves up, homes and
      // people there go to its area, routes to it go.
      if (!payload.agent && places && from !== undefined && to === undefined) {
        if (payload.base !== undefined && payload.base !== current.hash)
          throw new SourceConflict(current);
        await places.remove(from, path.join(root, current.path), payload.text);
        index.invalidateWorld();
        return readSource(root, payload.id, kind);
      }
      const saved = saveSource(root, {
        id: payload.id,
        text: payload.text,
        ...(kind ? { kind } : {}),
        ...(payload.base !== undefined ? { base: payload.base } : {}),
      });
      index.invalidateWorld();
      onPages.clear();
      return saved;
    }
  };
  route("wiki/save", "POST", async (req, res) => {
    const payload = WikiSavePayloadSchema.parse(
      await readJsonBody(req, TEXT_BODY_BYTES),
    );
    try {
      sendJson(res, 200, await savePage(payload));
    } catch (error) {
      conflict(res, error);
    }
  });
  /** A page's kind: what was asked, else where it lives. */
  const kindOf = (root: string, id: string, asked?: WikiKind): PageKind =>
    asked ?? pageKind(readSource(root, id).path.split("/").join(path.sep));
  route("wiki/form", "GET", async (req, res) => {
    const query = params(req);
    const id = WikiIdSchema.safeParse(query.get("id")).data;
    if (!id) {
      sendJson(res, 400, { error: "Say which page, by its id." });
      return;
    }
    const agent = query.get("agent") ?? undefined;
    const asked = WikiKindSchema.safeParse(query.get("kind") ?? undefined);
    const root = wikiRoot(agent);
    const kind = kindOf(root, id, asked.success ? asked.data : undefined);
    const source = readSource(root, id, kind);
    sendJson(res, 200, {
      id,
      kind,
      exists: source.exists,
      hash: source.hash,
      ...splitPage(source.text, { id, kind, personal: agent !== undefined }),
      ...(agent || kind !== "concept" ? {} : { members: membersOf(id) }),
    } satisfies WikiPageForm);
  });
  /** The characters in a group, from their pages' `in`. */
  const membersOf = (id: string): WikiMember[] => {
    const world = index.world();
    return [...world.pages.values()]
      .filter((page) => page.kind === "person")
      .flatMap((page) => {
        // As the model reads it: the group by any name, the closer of two.
        const level = world.memberships(page).get(id);
        return level ? [{ id: page.id, name: page.name, level }] : [];
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  };
  type WikiMemberPick = {
    readonly id: string;
    readonly level: "heard of" | "knows" | "close";
  };
  /** Writes who is in a group onto each character whose place in it changed. */
  const saveMembers = (id: string, wanted: readonly WikiMemberPick[]) => {
    const world = index.world();
    const group = world.pages.get(id);
    const names = [id, ...(group ? [group.name, ...group.aliases] : [])];
    const before = new Map(
      membersOf(id).map(({ id: who, level }) => [who, level]),
    );
    const after = new Map(wanted.map(({ id: who, level }) => [who, level]));
    for (const who of new Set([...before.keys(), ...after.keys()])) {
      if (before.get(who) === after.get(who)) continue;
      const current = readSource(worldDir, who, "person");
      if (!current.exists) continue;
      saveSource(worldDir, {
        id: who,
        kind: "person",
        base: current.hash,
        text: withMembership(current.text, id, names, after.get(who)),
      });
    }
    index.invalidateWorld();
  };
  route("wiki/form/save", "POST", async (req, res) => {
    const payload = WikiPageFormSavePayloadSchema.parse(
      await readJsonBody(req, TEXT_BODY_BYTES),
    );
    const root = wikiRoot(payload.agent);
    const kind = kindOf(root, payload.id, payload.kind);
    const source = readSource(root, payload.id, kind);
    const NAME = z.object({ name: z.string().optional() });
    const nameIn = (text: string): string | undefined => {
      try {
        return readFrontmatter(text, NAME).data.name;
      } catch {
        return undefined;
      }
    };
    try {
      const saved = await savePage({
        id: payload.id,
        ...(payload.agent ? { agent: payload.agent } : {}),
        kind,
        base: payload.base,
        text: composePage(source.text, payload, payload.moveOther === true, {
          id: payload.id,
          kind,
          personal: payload.agent !== undefined,
        }),
      });
      if (!payload.agent && payload.members)
        saveMembers(saved.id, payload.members);
      // A place called something new: characters' cards for it follow.
      const after = source.exists ? readSource(root, saved.id, kind) : source;
      const name = nameIn(after.text);
      if (
        !payload.agent &&
        source.exists &&
        placeIdIn(after.text) !== undefined &&
        name !== undefined &&
        name !== nameIn(source.text)
      ) {
        renameCards({
          workspaces: listAgentIds(currentConfig(api))
            .map(workspaceOf)
            .flatMap(withStart),
          id: placeIdIn(after.text)!,
          name,
          cwd: process.cwd(),
        });
        index.invalidateWorld();
      }
      sendJson(res, 200, saved);
    } catch (error) {
      conflict(res, error);
    }
  });
  route("wiki/delete", "POST", async (req, res) => {
    const payload = WikiDeletePayloadSchema.parse(await readJsonBody(req));
    const root = wikiRoot(payload.agent);
    const page = payload.agent
      ? undefined
      : index.world().pages.get(payload.id);
    try {
      const current = readSource(root, payload.id);
      if (
        !current.exists ||
        (payload.base !== undefined && payload.base !== current.hash)
      )
        throw new SourceConflict(current);
      if (
        page?.kind === "person" &&
        listAgentIds(currentConfig(api)).includes(payload.id)
      ) {
        sendJson(res, 400, {
          error: `${page.name} is a character in this world. Delete the character, not only their page.`,
        });
        return;
      }
      const places = deps.places?.current;
      const placeId =
        payload.agent || !current.exists ? undefined : placeIdIn(current.text);
      if (placeId !== undefined && places) {
        const { changed, relocated } = await places.remove(
          placeId,
          path.join(root, current.path),
        );
        index.invalidateWorld();
        sendJson(res, 200, {
          id: payload.id,
          changed: changed.filter(isShown),
          relocated: [...relocated],
        } satisfies WikiEditResult);
        return;
      }
      sendJson(res, 200, {
        id: payload.id,
        changed: removePage(payload),
        relocated: [],
      } satisfies WikiEditResult);
    } catch (error) {
      conflict(res, error);
    }
  });
  // Characters are part of the wiki: one list, so the count is the whole.
  route("wiki/lint", "GET", async (_req, res) => {
    const config = currentConfig(api);
    const systemAgent = config.agents?.defaults?.systemAgent?.agentId;
    sendJson(res, 200, {
      findings: [
        ...service.lint(),
        ...listAgentIds(config)
          .filter((agent) => agent !== systemAgent)
          .flatMap((agent) =>
            service.lint(agent).map((finding) => ({ ...finding, agent })),
          ),
      ],
    } satisfies WikiLintResponse);
  });

  return service;
}
