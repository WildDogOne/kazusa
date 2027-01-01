import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WorldModel } from "./knowledge.ts";
import {
  paragraphsOf,
  parsePage,
  type HistoryLine,
  type Page,
} from "./page.ts";
import { anyOf, mergeTiers, Speller, type SpelledQuery } from "./spelling.ts";

export const WORLD_SCOPE = "world";
/** One tokenizer for every keyword search, wiki and chats, so scores compare. */
export const FTS_TOKENIZER = "porter unicode61 remove_diacritics 2";
export const personalScope = (agentId: string): string => `agent:${agentId}`;

/** H: a dated `## History` line, which only some ever hear of. */
export type ChunkLayer = "L0" | "L1" | "L2" | "H";

export interface SearchHit {
  readonly scope: string;
  readonly pageId: string;
  readonly layer: ChunkLayer;
  readonly text: string;
  /** Higher is better; only comparable within one search. */
  readonly score: number;
  /** For `H`: its date, and whether it was public news. */
  readonly date?: string;
  readonly news?: boolean;
}

interface Known {
  readonly mtimeMs: number;
  readonly size: number;
  readonly hash: string;
  readonly page: Page;
}

/** Index files, not pages: `INDEX.md`, and older `<WORLD>_INDEX.md` listings. */
const isPage = (name: string): boolean =>
  name.endsWith(".md") && !/^(?:[A-Z_]+_)?INDEX\.md$/.test(name);

export { NAME_LIKE_WORDS, STOPWORDS } from "./words.ts";
import { NAME_LIKE_WORDS, STOPWORDS } from "./words.ts";

/** The words worth searching for in `text`, at most 24. */
export function searchWords(text: string): string[] {
  const words = new Set<string>();
  for (const [word] of text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    if (word.length >= 3 && !STOPWORDS.has(word) && !NAME_LIKE_WORDS.has(word))
      words.add(word);
    if (words.size >= 24) break;
  }
  return [...words];
}

/** The words worth searching for, as one FTS5 `OR` query. */
export function searchQuery(text: string): string | undefined {
  const words = searchWords(text);
  return words.length
    ? words.map((word) => `"${word}"`).join(" OR ")
    : undefined;
}

export function chunksOf(page: Page): Array<{
  layer: ChunkLayer;
  text: string;
  date?: string;
  news?: boolean;
}> {
  const open = (layer: ChunkLayer, text: string) => ({ layer, text });
  return [
    // Search text only: no L0 passage is ever rendered, so its join never
    // reaches a model (bench vectors are keyed by this exact text).
    open("L0", [page.name, ...page.aliases, page.summary].join(" · ")),
    ...(page.kind === "story" ? paragraphsOf(page.lead) : [page.lead])
      .filter(Boolean)
      .map((text) => open("L1", text)),
    // One bullet or paragraph at a time: long sections otherwise lose to any
    // short page that mentions the word once.
    // A part only the page's own character knows is never looked up.
    ...page.sections
      .filter((section) => !section.knownBy.length)
      .flatMap((section) =>
        section.text
          .split(/\n\s*\n|\n(?=[-*] )/)
          .map((part) => part.trim())
          .filter(Boolean)
          .map((part) => ({
            layer: "L2" as const,
            text: `${section.title}: ${part}`,
          })),
      ),
    ...page.openThreads.map((thread) => open("L2", thread)),
    ...(page.theyThinkOfMe ? [open("L1", page.theyThinkOfMe)] : []),
    ...page.notes.map((note) => open("L2", note.text)),
    ...page.history.map((line) => ({
      layer: "H" as const,
      text: line.text,
      date: line.date,
      news: line.news,
    })),
  ];
}

interface VectorRow {
  readonly hash: string;
  readonly vector: Uint8Array;
}

const vectorRows = (db: DatabaseSync, model: string): VectorRow[] =>
  db
    .prepare("SELECT hash, vector FROM vectors WHERE model = ?")
    .all(model) as unknown as VectorRow[];

interface EmbeddedChunk {
  readonly story: boolean;
  readonly date?: string;
  readonly news?: boolean;
  readonly pageId: string;
  readonly layer: ChunkLayer;
  readonly text: string;
  readonly vector: Float32Array;
}

interface SearchOptions {
  readonly limit?: number;
  /** Their stories only, in place of everything else. */
  readonly stories?: boolean;
}

/** Remembered answers before they are all dropped (`MemoryIndex.memo`). */
const MEMO_LIMIT = 600;

const textHash = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

/**
 * `vector` at length 1 (a zero vector stays zero), so a dot product is the
 * cosine. Most providers send unit vectors already; a local model may not.
 * Scales in place unless `copy`; one already at length 1 comes back as is.
 */
export function unit(vector: Float32Array, copy = false): Float32Array {
  let length = 0;
  for (let i = 0; i < vector.length; i++) length += vector[i] * vector[i];
  if (!length || Math.abs(length - 1) < 1e-6) return vector;
  const scaled = copy ? Float32Array.from(vector) : vector;
  const scale = 1 / Math.sqrt(length);
  for (let i = 0; i < scaled.length; i++) scaled[i] *= scale;
  return scaled;
}

/** Cosine of two unit vectors (`unit`): 1.4x faster than `cosine`. */
export function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let left = 0;
  let right = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    left += a[i] * a[i];
    right += b[i] * b[i];
  }
  return left && right ? dot / Math.sqrt(left * right) : 0;
}

export interface MemoryIndexOptions {
  readonly worldDir: string;
  /** Where vectors persist, since they cost money to rebuild. */
  readonly vectorsPath?: string;
  /**
   * Vectors that came with the world, from its template (`shared/`), so a new
   * world's wiki needs no embedding. Read only; the world's own win.
   */
  readonly sharedVectorsPath?: string;
  readonly model?: string;
  readonly workspaceDir: (agentId: string) => string | undefined;
  /** How stale the world may be, so a busy cast doesn't rescan per turn. */
  readonly worldRefreshMs?: number;
  /**
   * Dated lines the world wrote since (`chronicle.ts`), by page id: kept apart
   * from the wiki's files, read into each page's history. A new `version`
   * rebuilds the world.
   */
  readonly chronicle?: () => {
    readonly version: number;
    readonly lines: ReadonlyMap<string, readonly HistoryLine[]>;
  };
  readonly now?: () => number;
}

/**
 * Parsed pages and keyword search over both wikis. Markdown stays the only
 * truth: this is rebuilt from the files, and a stat of the files before each
 * use is what brings a human edit into the next turn, with no watcher.
 */
export class MemoryIndex {
  private readonly db = new DatabaseSync(":memory:");
  private readonly files = new Map<string, Map<string, Known>>();
  /**
   * What each character's pages say of friends, for `register.ts`. Kept here
   * because every registration shares the index.
   */
  readonly onPages = new Map<
    string,
    {
      readonly friends: ReadonlyMap<string, boolean | "known">;
      readonly until: number;
    }
  >();
  /** Typo tolerance (`spelling.ts`), its lookups kept until a page changes. */
  private readonly speller = new Speller({
    count: (query, cap) =>
      (
        this.db
          .prepare(
            "SELECT count(*) AS n FROM (SELECT 1 FROM chunks WHERE chunks MATCH ? LIMIT ?)",
          )
          .get(query, cap) as { n: number }
      ).n,
    // Every wiki's words as written (not stemmed), by how many chunks have
    // each (`spelled`). Any scope: it is how the world spells things, not what
    // one knows.
    words: () => [...this.spelled].map(([term, texts]) => ({ term, texts })),
  });

  /**
   * How many chunks have each word, kept as pages come and go: counting them
   * again on every page write took ~185 ms on a 1,300-page world.
   */
  private readonly spelled = new Map<string, number>();

  private countWords(page: Page, by: 1 | -1): void {
    for (const { text } of chunksOf(page))
      for (const word of new Set(
        text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [],
      )) {
        if (word.length < 3) continue;
        const n = (this.spelled.get(word) ?? 0) + by;
        if (n > 0) this.spelled.set(word, n);
        else this.spelled.delete(word);
      }
  }
  private worldModel?: WorldModel;
  private worldCheckedAt = 0;
  private chronicleVersion = -1;
  /**
   * Bumps on any chunk written or removed, in any scope: BM25 reads the whole
   * table's statistics and the speller every wiki's words, so a search or a
   * word match is the same only while this stands.
   */
  private generation = 0;
  /** Bumps per scope on a chunk of it written or removed. */
  private readonly scopeGenerations = new Map<string, number>();
  /** Bumps when the loaded vectors change. */
  private vectorGeneration = 0;
  /**
   * Answers kept while nothing they read has changed (keyed with the
   * generations they read): under a burst the same texts are searched again and
   * again, by one character turn after turn and, for the world's passages, by
   * everyone (perf: 44% of the main thread was retrieval).
   */
  private readonly memo = new Map<string, unknown>();
  private readonly embeddedByScope = new Map<
    string,
    { readonly key: string; readonly chunks: EmbeddedChunk[] }
  >();

  private remembered<T>(key: string, make: () => T): T {
    if (this.memo.has(key)) return this.memo.get(key) as T;
    const value = make();
    // Old generations' keys never come back: drop them all now and then.
    if (this.memo.size >= MEMO_LIMIT) this.memo.clear();
    this.memo.set(key, value);
    return value;
  }

  private scopeGeneration(scope: string): number {
    return this.scopeGenerations.get(scope) ?? 0;
  }

  private changed(scope: string): void {
    this.generation += 1;
    this.scopeGenerations.set(scope, this.scopeGeneration(scope) + 1);
  }
  private readonly vectors: DatabaseSync;
  /** The current model's vectors by chunk text hash. */
  private readonly vectorByHash = new Map<string, Float32Array>();
  private readonly options: MemoryIndexOptions;
  /** Which model's vectors are loaded and written. */
  private model = "";

  constructor(options: MemoryIndexOptions) {
    this.options = options;
    if (options.vectorsPath)
      mkdirSync(path.dirname(options.vectorsPath), { recursive: true });
    this.vectors = new DatabaseSync(options.vectorsPath ?? ":memory:");
    // A batch is one transaction (`addVectors`): with WAL its commit appends
    // instead of rewriting the journal, and NORMAL skips the fsync per commit.
    this.vectors.exec(
      "PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;",
    );
    this.vectors.exec(
      "CREATE TABLE IF NOT EXISTS vectors (hash TEXT, model TEXT, vector BLOB, PRIMARY KEY (hash, model))",
    );
    this.useVectors(options.model ?? "");
    this.db.exec(
      `CREATE VIRTUAL TABLE chunks USING fts5(scope UNINDEXED, page UNINDEXED, layer UNINDEXED, date UNINDEXED, news UNINDEXED, story UNINDEXED, text, tokenize = '${FTS_TOKENIZER}')`,
    );
  }

  /** Rescans one root; true when anything changed. */
  private sync(scope: string, root: string): boolean {
    const known = this.files.get(scope) ?? new Map<string, Known>();
    this.files.set(scope, known);
    const present = new Set<string>();
    let changed = false;
    const walk = (directory: string): void => {
      let entries;
      try {
        entries = readdirSync(directory, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const filename = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          walk(filename);
          continue;
        }
        if (!entry.isFile() || !isPage(entry.name)) continue;
        const relative = path.relative(root, filename);
        present.add(relative);
        let stat;
        try {
          stat = statSync(filename);
        } catch {
          continue;
        }
        const before = known.get(relative);
        if (before?.mtimeMs === stat.mtimeMs && before.size === stat.size)
          continue;
        const raw = readFileSync(filename, "utf8");
        const hash = createHash("sha256").update(raw).digest("hex");
        const page =
          before?.hash === hash ? before.page : parsePage(raw, relative);
        known.set(relative, {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          hash,
          page,
        });
        if (before?.hash === hash) continue;
        changed = true;
        this.speller.forget();
        if (before) {
          this.remove(scope, before.page.id);
          this.countWords(before.page, -1);
        }
        this.insert(scope, page);
        this.countWords(page, 1);
      }
    };
    walk(root);
    for (const [relative, gone] of known) {
      if (present.has(relative)) continue;
      known.delete(relative);
      this.remove(scope, gone.page.id);
      this.countWords(gone.page, -1);
      changed = true;
      this.speller.forget();
    }
    return changed;
  }

  private remove(scope: string, pageId: string): void {
    this.changed(scope);
    this.db
      .prepare("DELETE FROM chunks WHERE scope = ? AND page = ?")
      .run(scope, pageId);
  }

  private insert(scope: string, page: Page): void {
    this.changed(scope);
    const statement = this.db.prepare(
      "INSERT INTO chunks (scope, page, layer, date, news, story, text) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    for (const chunk of chunksOf(page)) {
      statement.run(
        scope,
        page.id,
        chunk.layer,
        chunk.date ?? "",
        chunk.news ? 1 : 0,
        page.kind === "story" ? 1 : 0,
        chunk.text,
      );
    }
  }

  /** The world as of now; rebuilt only when a world file changed. */
  world(): WorldModel {
    const now = this.options.now?.() ?? Date.now();
    if (
      !this.worldModel ||
      now - this.worldCheckedAt >= (this.options.worldRefreshMs ?? 1_000)
    ) {
      this.worldCheckedAt = now;
      const chronicle = this.options.chronicle?.();
      const synced = this.sync(WORLD_SCOPE, this.options.worldDir);
      if (
        synced ||
        !this.worldModel ||
        (chronicle && chronicle.version !== this.chronicleVersion)
      ) {
        this.chronicleVersion = chronicle?.version ?? -1;
        this.worldModel = new WorldModel(
          [...this.files.get(WORLD_SCOPE)!.values()].map(({ page }) => {
            const more = chronicle?.lines.get(page.id);
            return more?.length
              ? { ...page, history: [...page.history, ...more] }
              : page;
          }),
        );
      }
    }
    return this.worldModel;
  }

  /** The next `world()` reads the files: they were just written. */
  invalidateWorld(): void {
    this.worldCheckedAt = 0;
  }

  /** One character's own pages by id, fresh from disk. */
  personal(agentId: string): ReadonlyMap<string, Page> {
    const scope = personalScope(agentId);
    const workspace = this.options.workspaceDir(agentId);
    if (workspace) this.sync(scope, path.join(workspace, "wiki"));
    const pages = new Map<string, Page>();
    for (const { page } of this.files.get(scope)?.values() ?? [])
      pages.set(page.id, page);
    return pages;
  }

  /**
   * `text`'s search words, each with what it may have meant (`spelling.ts`): a
   * typo of a word the wiki has, two words it ran together, or one it split.
   */
  spell(text: string): SpelledQuery {
    return this.speller.spell(text, searchWords(text));
  }

  /**
   * BM25 over the world and this character's pages only, typo tolerant: a match
   * through another spelling counts less than an exact one. Their stories are
   * searched apart, so that neither fills the other's `limit`.
   */
  search(
    agentId: string,
    text: string,
    { limit = 200, stories = false }: SearchOptions = {},
  ): SearchHit[] {
    return this.remembered(
      `search\u0000${this.generation}\u0000${agentId}\u0000${limit}\u0000${stories}\u0000${text}`,
      () => this.searchNow(agentId, text, limit, stories),
    );
  }

  private searchNow(
    agentId: string,
    text: string,
    limit: number,
    stories: boolean,
  ): SearchHit[] {
    const { tiers } = this.spell(text);
    if (!tiers.length) return [];
    const statement = this.db.prepare(
      "SELECT rowid AS id, scope, page, layer, date, news, text, bm25(chunks) AS rank FROM chunks WHERE chunks MATCH ? AND scope IN (?, ?) AND story = ? ORDER BY rank LIMIT ?",
    );
    type Row = {
      id: number;
      scope: string;
      page: string;
      layer: ChunkLayer;
      date: string;
      news: number;
      text: string;
      rank: number;
    };
    const merged = mergeTiers(
      tiers.map(({ match, weight }) => ({
        weight,
        rows: statement.all(
          match,
          stories ? personalScope(agentId) : WORLD_SCOPE,
          personalScope(agentId),
          stories ? 1 : 0,
          limit,
        ) as Row[],
      })),
      (row) => row.id,
      (row) => -row.rank,
    );
    return merged.slice(0, limit).map(({ row, score }) => ({
      scope: row.scope,
      pageId: row.page,
      layer: row.layer,
      text: row.text,
      score,
      ...(row.date ? { date: row.date, news: row.news === 1 } : {}),
    }));
  }

  /**
   * How many of the words worth searching for in `text` each page matches, by
   * FTS's own stemming, a word counting through any spelling it may have meant:
   * one shared word is chance, two are a subject.
   */
  wordsMatched(
    agentId: string,
    text: string,
    pageIds: readonly string[],
  ): Map<string, number> {
    return new Map(
      this.remembered(
        `words\u0000${this.generation}\u0000${agentId}\u0000${pageIds.join("\u0001")}\u0000${text}`,
        () => this.wordsMatchedNow(agentId, text, pageIds),
      ),
    );
  }

  private wordsMatchedNow(
    agentId: string,
    text: string,
    pageIds: readonly string[],
  ): Map<string, number> {
    const counts = new Map<string, number>(pageIds.map((id) => [id, 0]));
    if (!pageIds.length) return counts;
    const statement = this.db.prepare(
      `SELECT DISTINCT page FROM chunks WHERE chunks MATCH ? AND scope IN (?, ?) AND page IN (${pageIds.map(() => "?").join(", ")})`,
    );
    for (const word of this.spell(text).words) {
      const rows = statement.all(
        anyOf(word),
        WORLD_SCOPE,
        personalScope(agentId),
        ...pageIds,
      ) as Array<{ page: string }>;
      for (const { page } of rows)
        counts.set(page, (counts.get(page) ?? 0) + 1);
    }
    return counts;
  }

  /**
   * Switches to another model's vectors. Each model's stay stored, so going
   * back to one costs nothing; a new one starts empty and fills in as pages are
   * embedded. The same model loads again when the world's shipped vectors
   * changed (a world update).
   */
  useVectors(model: string): void {
    const shipped = this.shippedStamp();
    if (
      model === this.model &&
      this.vectorByHash.size > 0 &&
      shipped === this.shipped
    )
      return;
    this.model = model;
    this.shipped = shipped;
    this.vectorGeneration += 1;
    this.vectorByHash.clear();
    const install = (rows: ReadonlyArray<VectorRow>): void => {
      for (const row of rows)
        this.vectorByHash.set(
          row.hash,
          unit(new Float32Array(row.vector.slice().buffer)),
        );
    };
    install(this.loadSharedVectors(model));
    install(vectorRows(this.vectors, model));
  }

  /** Which shipped vectors file the loaded ones came from. */
  private shipped = "";

  private shippedStamp(): string {
    const file = this.options.sharedVectorsPath;
    if (!file) return "";
    try {
      const { mtimeMs, size } = statSync(file);
      return `${mtimeMs}:${size}`;
    } catch {
      return "";
    }
  }

  /**
   * The world's shipped vectors for `model`, opened only to read them: a world
   * update replaces the file, which Windows refuses while it is open. All or
   * none: a file that can't be read, or whose vectors aren't all one size,
   * leaves the world to embed its wiki itself.
   */
  private loadSharedVectors(model: string): VectorRow[] {
    const file = this.options.sharedVectorsPath;
    if (!file || !existsSync(file)) return [];
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const rows = vectorRows(db, model);
      const size = rows[0]?.vector.byteLength ?? 0;
      return rows.every(
        (row) =>
          typeof row.hash === "string" &&
          row.vector instanceof Uint8Array &&
          row.vector.byteLength === size &&
          size > 0 &&
          size % 4 === 0,
      )
        ? rows
        : [];
    } catch {
      return [];
    } finally {
      db?.close();
    }
  }

  /** Bumps when any wiki's passages change: a run's snapshot is then stale. */
  get chunkGeneration(): number {
    return this.generation;
  }

  /**
   * Passages of every loaded wiki, and how many have the current model's
   * vector.
   */
  embeddingProgress(): { embedded: number; total: number } {
    const hashes = new Set<string>();
    for (const files of this.files.values())
      for (const { page } of files.values())
        for (const chunk of chunksOf(page)) hashes.add(textHash(chunk.text));
    let embedded = 0;
    for (const hash of hashes) if (this.vectorByHash.has(hash)) embedded += 1;
    return { embedded, total: hashes.size };
  }

  /** Chunk texts of these scopes that have no vector yet. */
  unembedded(scopes: readonly string[], limit: number): string[] {
    const pending = new Set<string>();
    for (const scope of scopes) {
      for (const { page } of this.files.get(scope)?.values() ?? []) {
        for (const chunk of chunksOf(page)) {
          if (!this.vectorByHash.has(textHash(chunk.text)))
            pending.add(chunk.text);
          if (pending.size >= limit) return [...pending];
        }
      }
    }
    return [...pending];
  }

  /** Which model's vectors are loaded: `useVectors`'s last. */
  get vectorsModel(): string {
    return this.model;
  }

  /**
   * Stores a batch in one transaction: a commit per row held the main thread
   * 0.6-1.3 s per 96 vectors, long enough for turns' query embeddings to time
   * out; one commit takes about 5 ms. Stored as sent, used at unit length. Kept
   * under `model`, the one they were embedded with: once another is loaded,
   * they are only stored.
   */
  addVectors(
    entries: ReadonlyArray<readonly [string, readonly number[]]>,
    model = this.model,
  ): void {
    if (!entries.length) return;
    const statement = this.vectors.prepare(
      "INSERT OR REPLACE INTO vectors (hash, model, vector) VALUES (?, ?, ?)",
    );
    const rows = entries.map(([text, values]) => ({
      hash: textHash(text),
      sent: Float32Array.from(values),
    }));
    this.vectors.exec("BEGIN");
    try {
      for (const { hash, sent } of rows)
        statement.run(hash, model, new Uint8Array(sent.buffer));
      this.vectors.exec("COMMIT");
    } catch (error) {
      // SQLite may have rolled back already (a full disk): the first error is
      // the one to report.
      try {
        this.vectors.exec("ROLLBACK");
      } catch {
        // No transaction left to roll back.
      }
      throw error;
    }
    if (model !== this.model) return;
    this.vectorGeneration += 1;
    for (const { hash, sent } of rows) this.vectorByHash.set(hash, unit(sent));
  }

  private embedded(scope: string): EmbeddedChunk[] {
    const key = `${this.scopeGeneration(scope)}:${this.vectorGeneration}`;
    const kept = this.embeddedByScope.get(scope);
    if (kept?.key === key) return kept.chunks;
    const chunks = this.embeddedNow(scope);
    this.embeddedByScope.set(scope, { key, chunks });
    return chunks;
  }

  private embeddedNow(scope: string): EmbeddedChunk[] {
    const chunks: EmbeddedChunk[] = [];
    for (const { page } of this.files.get(scope)?.values() ?? []) {
      for (const chunk of chunksOf(page)) {
        const vector = this.vectorByHash.get(textHash(chunk.text));
        if (vector)
          chunks.push({
            story: page.kind === "story",
            pageId: page.id,
            layer: chunk.layer,
            text: chunk.text,
            vector,
            ...(chunk.date ? { date: chunk.date, news: chunk.news } : {}),
          });
      }
    }
    return chunks;
  }

  /**
   * One page's passages, in the world and in this character's own wiki, each
   * with its vector once embedded: what a recall that follows the page to their
   * chats compares (memory.md §7.2). Who may read which passage is the caller's
   * to decide, as for `nearest`.
   */
  passages(
    agentId: string,
    pageId: string,
  ): Array<SearchHit & { readonly vector?: Float32Array }> {
    const found: Array<SearchHit & { readonly vector?: Float32Array }> = [];
    for (const scope of [WORLD_SCOPE, personalScope(agentId)]) {
      const page = [...(this.files.get(scope)?.values() ?? [])].find(
        (known) => known.page.id === pageId,
      )?.page;
      if (!page) continue;
      for (const chunk of chunksOf(page)) {
        const vector = this.vectorByHash.get(textHash(chunk.text));
        found.push({
          scope,
          pageId,
          layer: chunk.layer,
          text: chunk.text,
          score: 1,
          ...(vector ? { vector } : {}),
          ...(chunk.date ? { date: chunk.date, news: chunk.news } : {}),
        });
      }
    }
    return found;
  }

  /** A passage's vector with the current model, once embedded. */
  vectorOf(text: string): Float32Array | undefined {
    return this.vectorByHash.get(textHash(text));
  }

  /**
   * Cosine over the world and this character's pages only, best first; their
   * stories apart, as for `search`.
   */
  nearest(
    agentId: string,
    query: Float32Array,
    { limit = 200, stories = false }: SearchOptions = {},
  ): SearchHit[] {
    const toward = unit(query, true);
    if (stories)
      return this.scored(personalScope(agentId), toward, true).slice(0, limit);
    // The world's half is the same for everyone: kept per query vector while
    // the world's chunks and vectors stand. Merging the two sorted halves,
    // the world's first on a tie, is the stable sort of world-then-own.
    const queryKey = createHash("sha1")
      .update(new Uint8Array(query.buffer, query.byteOffset, query.byteLength))
      .digest("hex");
    const world = this.remembered(
      `nearest\u0000${this.scopeGeneration(WORLD_SCOPE)}\u0000${this.vectorGeneration}\u0000${limit}\u0000${queryKey}`,
      () => this.scored(WORLD_SCOPE, toward).slice(0, limit),
    );
    const own = this.scored(personalScope(agentId), toward);
    const hits: SearchHit[] = [];
    let w = 0;
    let o = 0;
    while (hits.length < limit && (w < world.length || o < own.length)) {
      if (
        o >= own.length ||
        (w < world.length && world[w].score >= own[o].score)
      )
        hits.push(world[w++]);
      else hits.push(own[o++]);
    }
    return hits;
  }

  /** One scope's passages by cosine to the unit `query`, best first (stable). */
  private scored(
    scope: string,
    query: Float32Array,
    stories = false,
  ): SearchHit[] {
    const hits: SearchHit[] = [];
    for (const chunk of this.embedded(scope)) {
      if (chunk.story !== stories || chunk.vector.length !== query.length)
        continue;
      hits.push({
        scope,
        pageId: chunk.pageId,
        layer: chunk.layer,
        text: chunk.text,
        score: dot(query, chunk.vector),
        ...(chunk.date ? { date: chunk.date, news: chunk.news } : {}),
      });
    }
    return hits.sort((a, b) => b.score - a.score);
  }
}
