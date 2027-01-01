import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FTS_TOKENIZER, searchWords } from "../memory/index.ts";
import {
  mergeTiers,
  type SpelledQuery,
  Speller,
  type Term,
} from "../memory/spelling.ts";
import {
  CHUNK_OVERLAP,
  EPISODE_TOKENS,
  EPISODE_SILENCE_MS,
  chunkLine,
  lineCost,
  mediumOf,
  type Medium,
} from "./chunks.ts";
import { heardAs } from "./conversations.ts";
import type { MessageCopy, MessageDelivery } from "./messaging.ts";

/** A message someone received, as "unreplied" names it. */
export type ReceivedMessage = Pick<
  MessageDelivery,
  "id" | "sender" | "senderName" | "timestamp"
>;

/** One participant's side of one chat, from the messages they received. */
export interface Conversation {
  /** Their latest message there (sim time), if they have spoken. */
  readonly lastSpokeAt: number | null;
  /** How many messages they received after it. */
  readonly unanswered: number;
  /** When the first of those arrived. */
  readonly waitingSince: number | null;
  /** Those messages, counted by sender. */
  readonly unansweredBy: Readonly<Record<string, number>>;
  /**
   * The newest of those sent at or after `from` that they have read, as their
   * read receipts say; none without `from`.
   */
  readonly lastRead?: ReceivedMessage;
}

/** A private chat since it was last quiet, as one of the two sees it. */
export interface TextExchange {
  /** Every message in it, theirs included. */
  readonly messages: number;
  /** From its first message to its latest (simulation time). */
  readonly minutes: number;
  /** Whether they have written in it: before that there is nothing to end. */
  readonly answered: boolean;
  /** Whether anyone else has, that they could see. */
  readonly heard: boolean;
}

/** A message as stored, with the real time it was first saved. */
export interface StoredMessage {
  readonly value: MessageDelivery;
  readonly createdAt: number;
}

/** One page of a chat's history, oldest first. */
export interface HistoryPage {
  readonly messages: readonly StoredMessage[];
  /** Older messages remain before the first. */
  readonly hasMore: boolean;
}

/** Which messages the timeline wants, newest first. */
export interface LogWindow {
  /** Sim time, exclusive. */
  readonly before?: number;
  /** Sim time, exclusive. */
  readonly after?: number;
  /** At least this many, when there are; more when several share a time. */
  readonly limit: number;
  /** Only messages one of these sent or received. */
  readonly actors?: readonly string[];
  /** No message one of these sent or received. */
  readonly without?: readonly string[];
  /** Only messages said in person, or only those sent in a text chat. */
  readonly said?: "spoken" | "texted";
}

/** A message a search found, with how well its words matched. */
export interface FoundMessage {
  readonly message: MessageDelivery;
  /** BM25, higher is better; comparable within one search only. */
  readonly score: number;
}

/** Lines a search leaves out, because the reader's turn already shows them. */
export interface Hidden {
  /** Message ids. */
  readonly ids: readonly string[];
}

/**
 * A saved stretch of one chat (messaging.md, chunks): the unit chunk keywords
 * and vectors score. Who reads it still sees only their own lines.
 */
export interface Chunk {
  readonly n: number;
  readonly chatId: string;
  /** Its first and last message's acceptance sequence, both included. */
  readonly firstSequence: number;
  readonly lastSequence: number;
  /** Sim times of its first and last line. */
  readonly firstAt: number;
  readonly lastAt: number;
  /** How many lines, the shared ones included. */
  readonly lines: number;
  readonly medium: Medium;
  /** A huddle's place, when it was known as the lines were said. */
  readonly place?: string;
  /** What closed it: a silence or the size cap; open while neither has. */
  readonly closed?: "silence" | "size";
  /** Its messages' ids, oldest first. */
  readonly ids: readonly string[];
  /** Everyone who heard any of it, frozen as each line was said. */
  readonly audience: readonly string[];
}

/** A chunk a search found, with how well it matched. */
export interface FoundChunk {
  readonly chunk: Chunk;
  /** BM25 or cosine, higher is better; comparable within one search only. */
  readonly score: number;
}

/** Which chunks a chunk search reads. */
export interface ChunkWithin {
  readonly limit: number;
  /** Only chunks whose last line is from this sim time on. */
  readonly since?: number;
  /**
   * Only chunks with a line the reader took in that the turn doesn't show,
   * checked before the limit (`findChunks`).
   */
  readonly hidden?: Hidden;
  /** Only chunks with no vector for this model yet (`findChunks`). */
  readonly withoutVector?: string;
}

/** Closed chunks still to embed with one model, in the order they closed. */
export interface PendingChunks {
  /** Distinct texts with no vector yet for the model. */
  readonly texts: readonly { readonly hash: string; readonly text: string }[];
  /** The checkpoint once these are done: the last close read. */
  readonly through: number;
}

/** How far a model's chunk vectors have got. */
export interface ChunkIndexState {
  /** Chunks closed so far, and the last close embedded. */
  readonly closed: number;
  readonly embeddedThrough: number;
  /** Real time the oldest chunk still to embed closed, if any. */
  readonly oldestPendingAt?: number;
}

/** What a search reads at most, and of what. */
export interface SearchWithin {
  readonly limit: number;
  /** Only messages from these senders. */
  readonly senders?: readonly string[];
  /** Only messages from this sim time on. */
  readonly since?: number;
  /** Left out before the limit. */
  readonly hidden?: Hidden;
  /** Only lines no closed chunk holds, left out before the limit. */
  readonly unchunked?: boolean;
}

/** The lines either side of one, as `around` reads them. */
export interface Neighbours {
  /** Newest first. */
  readonly before: readonly MessageDelivery[];
  /** Oldest first. */
  readonly after: readonly MessageDelivery[];
}

/**
 * The canonical message store. Every read is indexed: none lists every message,
 * so none grows with all of history.
 */
export interface MessageStore {
  /** One message by its stable id, as last saved. */
  lookup(id: string): Promise<MessageDelivery | undefined>;
  /**
   * Saves a new message, with who received it, or a known one's delivery
   * progress. The message's chat, audience, sender, time and sequence never
   * change after the first save. `assertCurrent` runs before the write, so a
   * retired owner's write is refused.
   */
  register(
    id: string,
    delivery: MessageDelivery,
    opts?: {
      readonly assertCurrent?: () => void;
      /** A huddle's place, kept with the chunk the message joins. */
      readonly placeId?: string;
    },
  ): Promise<void>;
  /** The highest acceptance sequence so far; 0 before the first message. */
  lastSequence(): number;
  /** The next `limit` messages accepted after this sequence, oldest first. */
  since(sequence: number, limit: number): MessageDelivery[];
  /** Messages some copy of which is unfinished, in acceptance order. */
  unsettled(): MessageDelivery[];
  /**
   * One participant's side of a chat: when they last spoke there and what they
   * received after. With `from`, those received messages from that sim time on,
   * for "unreplied".
   */
  conversation(
    participant: string,
    chatId: string,
    from?: number,
  ): Conversation;
  /**
   * The chat's messages as `participant` received them, their own included,
   * back from the latest to the last silence longer than `gapMs`; none when
   * they received nothing there.
   */
  exchange(
    participant: string,
    chatId: string,
    gapMs: number,
  ): TextExchange | undefined;
  /**
   * How many times `participant` wrote in the chat since anyone else did there;
   * messages no more than `gapMs` apart are one time.
   */
  unansweredBursts(participant: string, chatId: string, gapMs: number): number;
  /**
   * Whether `listener` received anything `speaker` said after sim time `after`,
   * in any chat: in person included.
   */
  spokeTo(speaker: string, listener: string, after: number): boolean;
  /**
   * The newest `limit` messages of a chat before sequence `before`: only those
   * `participant` received, when given.
   */
  page(
    chatId: string,
    options: {
      readonly participant?: string;
      readonly before?: number;
      readonly limit: number;
    },
  ): HistoryPage;
  /** The chat's latest message, if it has any. */
  latest(chatId: string, participant?: string): StoredMessage | undefined;
  /** Everyone who received any message in the chat. */
  audienceOf(chatId: string): string[];
  /** Messages for the timeline, newest first. */
  log(window: LogWindow): MessageDelivery[];
  /** When `sender` sent voice messages, from sim time `since` on. */
  voicedAt(sender: string, since: number): number[];
  /** How many messages `sender` sent in the chat, from sim time `since` on. */
  sentSince(sender: string, chatId: string, since: number): number;
  /** How many messages the chat has, up to and including `sequence`. */
  linesUpTo(chatId: string, sequence: number): number;
  /**
   * The chats whose id starts with `prefix` in which both `participant` and
   * someone else sent or received a message from sim time `since` on, the one
   * with their latest message first.
   */
  sharedSince(participant: string, since: number, prefix: string): string[];
  /** Everyone else who heard any of a chunk `participant` heard some of. */
  companyOf(participant: string): string[];
  /** The name `sender` last spoke under. */
  lastName(sender: string): string | undefined;
  /**
   * The visitor who wrote to `participant` under `name` last, or whose id it is
   * (`guest:<id>`), by the name they last used.
   */
  visitorNamed(
    participant: string,
    name: string,
  ): { readonly id: string; readonly name: string } | undefined;
  /** Whether both received one same message in the chat from `since` on. */
  together(
    participants: readonly [string, string],
    chatId: string,
    since: number,
  ): boolean;
  /**
   * The agent's messages in the chat from the oldest one of theirs still unread
   * on, oldest first; none when everything there is read.
   */
  unreadFrom(agentId: string, chatId: string): MessageDelivery[];
  /**
   * `text`'s search words, each with what it may have meant in what was said
   * (`spelling.ts`), for `find` and `findChunks`.
   */
  spell(text: string): SpelledQuery;
  /**
   * What `participant` took in whose words, as they heard them, match the FTS5
   * query `match`, best first, from `senders` when given and from `since` on:
   * only messages they received and have read, so a search never reaches past
   * their audience or Perception. `hidden` lines are left out before the
   * limit.
   */
  find(
    participant: string,
    match: string | SpelledQuery,
    within: SearchWithin,
  ): FoundMessage[];
  /** What `participant` took in from these senders, newest first. */
  sentBy(
    participant: string,
    senders: readonly string[],
    within: Omit<SearchWithin, "senders">,
  ): MessageDelivery[];
  /**
   * What `participant` took in of `message`'s chat just before and after it, up
   * to `limit` each side.
   */
  around(
    participant: string,
    message: Pick<MessageDelivery, "id" | "chatId" | "sequence">,
    limit: number,
  ): Neighbours;
  /**
   * Closes the open chunks whose chat has been quiet past its silence by sim
   * time `now`; how many it closed.
   */
  closeQuiet(now: number): number;
  /** The chat's newest closed chunk: the chat tail reads what follows it. */
  lastClosed(chatId: string): Chunk | undefined;
  /** The closed chunk of the same chat that began before this one. */
  chunkBefore(
    chunk: Pick<Chunk, "chatId" | "firstSequence">,
  ): Chunk | undefined;
  /**
   * Which conversation of its chat a chunk is part of: the same number for
   * every chunk the size cap cut from one, however long it ran.
   */
  conversationOf(chunk: Pick<Chunk, "chatId" | "firstSequence">): number;
  /** The closed chunk of the same chat that began after this one. */
  chunkAfter(chunk: Pick<Chunk, "chatId" | "firstSequence">): Chunk | undefined;
  /**
   * The newest closed chunk holding this message, if one does; with `open`, the
   * open one too.
   */
  chunkHolding(
    message: Pick<MessageDelivery, "chatId" | "sequence">,
    options?: { readonly open?: boolean },
  ): Chunk | undefined;
  /** Every chunk with any of this stretch of a chat, the open one too. */
  chunksOver(stretch: {
    readonly chatId: string;
    readonly from: number;
    readonly to: number;
  }): Chunk[];
  /**
   * Closed chunks `participant` heard whose text matches the FTS5 query
   * `match`, best first. A chunk counts only when they took in (received and
   * read) at least half its lines: one they joined late or left early would
   * rank by words they never heard.
   */
  findChunks(
    participant: string,
    match: string | SpelledQuery,
    within: ChunkWithin,
  ): FoundChunk[];
  /**
   * Closed chunks `participant` heard (half the lines, as `findChunks`) with a
   * vector for `model`, nearest to each of `vectors` first: one list per
   * vector.
   */
  nearestChunks(
    participant: string,
    model: string,
    vectors: readonly Float32Array[],
    within: ChunkWithin,
  ): FoundChunk[][];
  /**
   * How many closed chunks `participant` took in (half the lines, as
   * `findChunks`) from `since` on, embedded or not.
   */
  chunksHeard(participant: string, within: Pick<ChunkWithin, "since">): number;
  /**
   * The chunks still open that `participant` took in half of (as `findChunks`),
   * last said in from `since` on: conversations still going, newest first.
   */
  openChunks(participant: string, within: Pick<ChunkWithin, "since">): Chunk[];
  /** What `participant` took in of a chunk, oldest first. */
  chunkLines(participant: string, chunk: Chunk): MessageDelivery[];
  /** The next closed chunks to embed with `model`, after its checkpoint. */
  pendingChunks(model: string, limit: number): PendingChunks;
  /**
   * Chunks closed after close number `after` (`closed_seq`), in the order they
   * closed, each with its close number.
   */
  closedSince(
    after: number,
    limit: number,
  ): { readonly seq: number; readonly chunk: Chunk }[];
  /** The newest close number so far; 0 before any. */
  lastCloseSeq(): number;
  /** Saves vectors for `model` and moves its checkpoint, in one write. */
  addChunkVectors(
    model: string,
    vectors: readonly {
      readonly hash: string;
      readonly vector: Float32Array;
    }[],
    through: number,
  ): void;
  chunkIndexState(model: string): ChunkIndexState;
}

/**
 * Every agent copy is written, published and, for a recipient, notified. A
 * message read back from the database after that says so itself (`settled`):
 * its copies no longer carry the ledger ids that showed it.
 */
export function isDeliverySettled(delivery: MessageDelivery): boolean {
  return (
    delivery.settled === true ||
    delivery.copies.every(
      (copy) =>
        Boolean(copy.messageId) &&
        Boolean(copy.published) &&
        (copy.role === "assistant" || Boolean(copy.notified)),
    )
  );
}

/** Recipient copies whose reader has not been shown the message yet. */
function unreadBy(delivery: MessageDelivery): string[] {
  return delivery.copies
    .filter((copy) => copy.role === "user" && copy.readAt === undefined)
    .map((copy) => copy.agentId);
}

/**
 * A character's own address for a chat, as `chatSummary` gives it: the other
 * member of a direct chat, or the chat's id. A copy at any other address keeps
 * it explicitly.
 */
function copyAddress(
  agentId: string,
  chatId: string,
  audience: readonly string[],
): string | undefined {
  if (!chatId.startsWith("direct:")) return `agent:${agentId}:chat:${chatId}`;
  const others = audience.filter((member) => member !== agentId);
  return others.length === 1
    ? `agent:${agentId}:chat:direct:${others[0]}`
    : undefined;
}

/** A delivered copy as stored: who, which side, and when they read it. */
interface SlimCopy {
  readonly agentId: string;
  readonly role: MessageCopy["role"];
  readonly readAt?: number;
  /** Only when it isn't the address `copyAddress` gives. */
  readonly sessionKey?: string;
}

/** What a row keeps in JSON: everything its columns don't already hold. */
interface Body {
  readonly audience: readonly string[];
  readonly params: MessageDelivery["params"];
  readonly copies: readonly (MessageCopy | SlimCopy)[];
  readonly byPlayer?: true;
}

/**
 * A message's JSON, slimmed once it is delivered: a delivered copy keeps who it
 * was for, which side they were on and when they read it. Its ledger ids and
 * progress flags were only ever needed to finish delivering it.
 */
function encode(delivery: MessageDelivery): { body: string; settled: boolean } {
  const settled = isDeliverySettled(delivery);
  const copies = settled
    ? delivery.copies.map((copy): SlimCopy => {
        const derived = copyAddress(
          copy.agentId,
          delivery.chatId,
          delivery.audience,
        );
        return {
          agentId: copy.agentId,
          role: copy.role,
          ...(copy.readAt === undefined ? {} : { readAt: copy.readAt }),
          ...(copy.sessionKey === derived
            ? {}
            : { sessionKey: copy.sessionKey }),
        };
      })
    : delivery.copies;
  const body: Body = {
    audience: delivery.audience,
    params: delivery.params,
    copies,
    ...(delivery.byPlayer ? { byPlayer: true as const } : {}),
  };
  return { body: JSON.stringify(body), settled };
}

/** A stored message row. */
interface MessageRow {
  readonly n: number;
  readonly id: string;
  readonly sequence: number;
  readonly chat_id: string;
  readonly sender: string;
  readonly sender_name: string;
  readonly timestamp: number;
  readonly created_at: number;
  readonly settled: number;
  readonly body: string;
}

/**
 * A stored row back as a message. A delivered copy is rebuilt as delivered:
 * published, notified when it was received, at its address.
 */
function decode(row: MessageRow): MessageDelivery {
  const body = JSON.parse(row.body) as Body;
  const settled = row.settled === 1;
  const copies = settled
    ? (body.copies as SlimCopy[]).map(
        ({ agentId, role, readAt, sessionKey }): MessageCopy => ({
          agentId,
          sessionKey:
            sessionKey ??
            copyAddress(agentId, row.chat_id, body.audience) ??
            "",
          role,
          published: true,
          ...(role === "user" ? { notified: true } : {}),
          ...(readAt === undefined ? {} : { readAt }),
        }),
      )
    : (body.copies as MessageCopy[]);
  return {
    id: row.id,
    sequence: row.sequence,
    sender: row.sender,
    senderName: row.sender_name,
    chatId: row.chat_id,
    audience: body.audience,
    params: body.params,
    timestamp: row.timestamp,
    copies,
    ...(body.byPlayer ? { byPlayer: true as const } : {}),
    ...(settled ? { settled: true as const } : {}),
  };
}

/** A stored row with when it was first saved. */
const stored = (row: MessageRow): StoredMessage => ({
  value: decode(row),
  createdAt: row.created_at,
});

/**
 * The schema (version 2). Index rows name a message by its row number `n` and a
 * chat by its number in `chats`, not by their long ids: most of the file is
 * index rows, one per recipient.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS chats (
  n INTEGER PRIMARY KEY,
  chat_id TEXT NOT NULL UNIQUE
) STRICT;
CREATE TABLE IF NOT EXISTS messages (
  n INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  sequence INTEGER NOT NULL,
  chat INTEGER NOT NULL,
  sender TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  settled INTEGER NOT NULL,
  body TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS messages_by_sequence ON messages (sequence);
CREATE INDEX IF NOT EXISTS messages_by_chat ON messages (chat, sequence);
CREATE INDEX IF NOT EXISTS messages_by_time ON messages (timestamp);
CREATE INDEX IF NOT EXISTS messages_by_sender ON messages (sender, timestamp);
CREATE TABLE IF NOT EXISTS received (
  participant TEXT NOT NULL,
  chat INTEGER NOT NULL,
  sequence INTEGER NOT NULL,
  n INTEGER NOT NULL,
  own INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  PRIMARY KEY (participant, chat, sequence, n)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS received_own
  ON received (participant, chat, sequence) WHERE own = 1;
CREATE INDEX IF NOT EXISTS received_by_chat ON received (chat, participant);
CREATE TABLE IF NOT EXISTS unread (
  agent_id TEXT NOT NULL,
  chat INTEGER NOT NULL,
  sequence INTEGER NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (agent_id, chat, sequence, n)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS unread_by_message ON unread (n);
CREATE TABLE IF NOT EXISTS unsettled (
  n INTEGER PRIMARY KEY
) STRICT;
`;

/**
 * Search over what was said (version 3): FTS5 over each message's words as its
 * listeners heard them (`heard_as`), with the wiki's tokenizer. The view is its
 * external content, so the words are stored once, in `messages`. A message's
 * words never change after its first save, so a trigger on insert keeps it
 * current, in the same transaction as the message.
 */
const SEARCH = `
CREATE VIEW IF NOT EXISTS message_words AS
  SELECT n, heard_as(body) AS words FROM messages;
CREATE VIRTUAL TABLE IF NOT EXISTS message_text USING fts5(
  words, content = 'message_words', content_rowid = 'n',
  tokenize = '${FTS_TOKENIZER}'
);
CREATE TRIGGER IF NOT EXISTS message_text_insert AFTER INSERT ON messages
BEGIN
  INSERT INTO message_text (rowid, words) VALUES (new.n, heard_as(new.body));
END;
`;

/**
 * The words said as spelled, not stemmed, for typo tolerance (`spelling.ts`):
 * `message_text`'s vocabulary is Porter stems, and "dancng" is one typo from
 * "dancing" but two from "danc". Contentless, without positions: only its
 * vocabulary is read.
 */
const SPELLINGS = `
CREATE VIRTUAL TABLE IF NOT EXISTS message_spellings USING fts5(
  words, content = '', detail = none,
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS message_spellings_insert AFTER INSERT ON messages
BEGIN
  INSERT INTO message_spellings (rowid, words) VALUES (new.n, heard_as(new.body));
END;
`;

/**
 * Saved episode chunks (version 4, messaging.md): each chat cut as it is said
 * into stretches of about `EPISODE_TOKENS`, at a silence or the size cap, with
 * the cap's chunks sharing `CHUNK_OVERLAP` lines with the next. A chunk is
 * final once closed: only then is its text indexed (`chunk_text`) and embedded
 * (`chunk_vectors`, by text hash and model, so a rebuild costs nothing to embed
 * again). `closed_seq` numbers closes in order, the embedder's checkpoint
 * (`chunk_progress`). `chunk_audience` lists who heard any of each chunk, for
 * an indexed read of a reader's own.
 */
const CHUNKS = `
CREATE TABLE IF NOT EXISTS chunks (
  n INTEGER PRIMARY KEY,
  chat INTEGER NOT NULL,
  first_sequence INTEGER NOT NULL,
  last_sequence INTEGER NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  lines INTEGER NOT NULL,
  tokens INTEGER NOT NULL,
  medium TEXT NOT NULL,
  place TEXT,
  closed TEXT,
  closed_seq INTEGER,
  closed_at INTEGER,
  hash TEXT,
  ids TEXT NOT NULL,
  audience TEXT NOT NULL,
  words TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS chunks_by_chat ON chunks (chat, last_sequence)
  WHERE closed IS NOT NULL;
CREATE INDEX IF NOT EXISTS chunks_ended ON chunks (chat, first_sequence)
  WHERE closed IS NOT NULL AND closed <> 'size';
CREATE UNIQUE INDEX IF NOT EXISTS chunks_open ON chunks (chat)
  WHERE closed IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS chunks_by_close ON chunks (closed_seq)
  WHERE closed_seq IS NOT NULL;
CREATE TABLE IF NOT EXISTS chunk_audience (
  participant TEXT NOT NULL,
  chunk INTEGER NOT NULL,
  PRIMARY KEY (participant, chunk)
) STRICT, WITHOUT ROWID;
CREATE VIRTUAL TABLE IF NOT EXISTS chunk_text USING fts5(
  words, content = '', tokenize = '${FTS_TOKENIZER}'
);
CREATE TABLE IF NOT EXISTS chunk_vectors (
  hash TEXT NOT NULL,
  model TEXT NOT NULL,
  vector BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (hash, model)
) STRICT;
CREATE TABLE IF NOT EXISTS chunk_progress (
  model TEXT PRIMARY KEY,
  through INTEGER NOT NULL
) STRICT;
`;

const VERSION = 4;

const DATABASES = Symbol.for("kazusa.messageDatabases");

/** Cosine similarity; 0 when either is all zeros or they differ in size. */
function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}

/** How much of the file is mapped into memory; past it, reads are copied. */
const MAPPED_BYTES = 2 ** 31;

export interface MessageDatabaseOptions {
  /** The database file, or `:memory:`. */
  readonly path: string;
  /** Real time, for when a message was first saved. */
  readonly now?: () => number;
  /** The silences that close a chunk (`EPISODE_SILENCE_MS` by default). */
  readonly silence?: { readonly inPerson: number; readonly text: number };
}

/**
 * Kazusa's own message database: every message once, keyed by its stable id,
 * with indexes for each question Messaging asks, so no read passes over every
 * message ever sent. OpenClaw's keyed stores can't be indexed by anything but
 * their key.
 *
 * `node:sqlite` is synchronous: each call holds the main thread for the
 * microseconds an indexed read or one message's write takes. One connection per
 * file for the whole process, however many times the plugin registers.
 */
export function openMessageDatabase(
  options: MessageDatabaseOptions,
): MessageStore {
  if (options.path === ":memory:") return createStore(options);
  const holder = globalThis as { [DATABASES]?: Map<string, MessageStore> };
  const open = (holder[DATABASES] ??= new Map<string, MessageStore>());
  let store = open.get(options.path);
  if (!store) {
    mkdirSync(path.dirname(options.path), { recursive: true });
    store = createStore(options);
    open.set(options.path, store);
  }
  return store;
}

/**
 * Opens the file, creates its schema, prepares every statement once, and
 * returns the store over them. Use `openMessageDatabase`, which keeps one per
 * file.
 */
function createStore({
  path: file,
  now = Date.now,
  silence: silences = EPISODE_SILENCE_MS,
}: MessageDatabaseOptions): MessageStore {
  const db = new DatabaseSync(file);
  // Recall searches this file on the main thread on every turn. SQLite's own
  // cache is 2 MB, so a world days old copied most pages in again for each
  // search. Mapped, they are read where the system already holds them: 2 to 4
  // times faster on a 593 MB file.
  db.exec(
    `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA mmap_size = ${MAPPED_BYTES};`,
  );

  /**
   * Runs `run` as one write: all of it commits, or, if it throws, none of it.
   * `IMMEDIATE` takes the write lock up front, so nothing can change in between
   * its reads and its writes.
   */
  function transaction<T>(run: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  db.exec(SCHEMA);
  // Every connection that writes needs it: the trigger calls it.
  db.function("heard_as", { deterministic: true }, (body) =>
    heardAs((JSON.parse(String(body)) as Body).params),
  );
  // A new search table indexes the messages already there, once.
  transaction(() => {
    const fresh = !db
      .prepare("SELECT 1 FROM sqlite_master WHERE name = 'message_text'")
      .get();
    db.exec(SEARCH);
    if (fresh)
      db.exec("INSERT INTO message_text (message_text) VALUES ('rebuild')");
    const unspelled = !db
      .prepare("SELECT 1 FROM sqlite_master WHERE name = 'message_spellings'")
      .get();
    db.exec(SPELLINGS);
    if (unspelled)
      db.exec(
        "INSERT INTO message_spellings (rowid, words) SELECT n, words FROM message_words",
      );
  });

  // The chunk schema; its rows are cut (or cut again) below, with a marker.
  db.exec(CHUNKS);

  // Typo tolerance (`spelling.ts`) over every word said, as spelled. New
  // lines come all the time: a minute's staleness only misses a new word.
  db.exec(
    "CREATE VIRTUAL TABLE temp.message_terms USING fts5vocab(main, message_spellings, 'row')",
  );
  const said = db.prepare(
    "SELECT count(*) AS n FROM (SELECT 1 FROM message_text WHERE message_text MATCH ? LIMIT ?)",
  );
  const terms = db.prepare(
    "SELECT term, doc AS texts FROM temp.message_terms WHERE length(term) >= 3",
  );
  const speller = new Speller(
    {
      count: (query, cap) => (said.get(query, cap) as { n: number }).n,
      words: () => terms.all() as unknown as Term[],
    },
    { ttlMs: 60_000 },
  );
  /** Each tier's rows (`spelling.ts`), merged by row. */
  const tiered = <R extends { n: number; rank: number }>(
    match: string | SpelledQuery,
    run: (match: string) => R[],
  ): Array<{ row: R; score: number }> =>
    mergeTiers(
      (typeof match === "string" ? [{ match, weight: 1 }] : match.tiers).map(
        ({ match, weight }) => ({ weight, rows: run(match) }),
      ),
      (row) => row.n,
      (row) => -row.rank,
    );

  const MESSAGE = "m.*, c.chat_id";
  const FROM = "messages m JOIN chats c ON c.n = m.chat";
  const CHAT = "JOIN chats c ON c.n = m.chat";
  const chatNumber = db.prepare("SELECT n FROM chats WHERE chat_id = ?");
  const addChat = db.prepare(
    "INSERT INTO chats (chat_id) VALUES (?) RETURNING n",
  );
  const find = db.prepare(`SELECT ${MESSAGE} FROM ${FROM} WHERE m.id = ?`);
  const insert = db.prepare(
    `INSERT INTO messages
       (id, sequence, chat, sender, sender_name, timestamp, created_at, settled, body)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING n`,
  );
  const update = db.prepare(
    "UPDATE messages SET settled = ?, body = ? WHERE n = ?",
  );
  const receive = db.prepare(
    "INSERT OR IGNORE INTO received (participant, chat, sequence, n, own, timestamp) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const forgetUnread = db.prepare("DELETE FROM unread WHERE n = ?");
  const markUnread = db.prepare(
    "INSERT OR IGNORE INTO unread (agent_id, chat, sequence, n) VALUES (?, ?, ?, ?)",
  );
  const forgetUnsettled = db.prepare("DELETE FROM unsettled WHERE n = ?");
  const markUnsettled = db.prepare(
    "INSERT OR IGNORE INTO unsettled (n) VALUES (?)",
  );
  const maxSequence = db.prepare(
    "SELECT coalesce(max(sequence), 0) AS n FROM messages",
  );
  const accepted = db.prepare(
    `SELECT ${MESSAGE} FROM ${FROM}
     WHERE m.sequence > ? ORDER BY m.sequence, m.id LIMIT ?`,
  );
  const unfinished = db.prepare(
    `SELECT ${MESSAGE} FROM unsettled u JOIN messages m ON m.n = u.n ${CHAT}
     ORDER BY m.sequence, m.id`,
  );
  const spokenTo = db.prepare(
    `SELECT 1 FROM messages m
     WHERE m.sender = ? AND m.timestamp > ?
       AND EXISTS (
         SELECT 1 FROM received r
         WHERE r.participant = ? AND r.chat = m.chat
           AND r.sequence = m.sequence AND r.n = m.n)
     LIMIT 1`,
  );
  const lastOwn = db.prepare(
    `SELECT sequence, timestamp FROM received
     WHERE participant = ? AND chat = ? AND own = 1
     ORDER BY sequence DESC LIMIT 1`,
  );
  const after = db.prepare(
    `SELECT count(*) AS unanswered,
       (SELECT timestamp FROM received
        WHERE participant = ?1 AND chat = ?2 AND sequence > ?3
        ORDER BY sequence LIMIT 1) AS waitingSince
     FROM received WHERE participant = ?1 AND chat = ?2 AND sequence > ?3`,
  );
  const afterBy = db.prepare(
    `SELECT m.sender AS sender, count(*) AS n
     FROM received r JOIN messages m ON m.n = r.n
     WHERE r.participant = ? AND r.chat = ? AND r.sequence > ?
     GROUP BY m.sender`,
  );
  const backwards = db.prepare(
    `SELECT own, timestamp FROM received
     WHERE participant = ? AND chat = ?
     ORDER BY sequence DESC`,
  );
  // An unread copy has an `unread` row; any other they received is read.
  const lastRead = db.prepare(
    `SELECT m.id, m.sender, m.sender_name AS senderName, r.timestamp
     FROM received r JOIN messages m ON m.n = r.n
     WHERE r.participant = ? AND r.chat = ? AND r.sequence > ?
       AND r.timestamp >= ?
       AND NOT EXISTS (
         SELECT 1 FROM unread u
         WHERE u.agent_id = r.participant AND u.chat = r.chat
           AND u.sequence = r.sequence AND u.n = r.n)
     ORDER BY r.sequence DESC LIMIT 1`,
  );
  const chatPage = db.prepare(
    `SELECT ${MESSAGE} FROM ${FROM}
     WHERE m.chat = ? AND m.sequence < ?
     ORDER BY m.sequence DESC, m.id DESC LIMIT ?`,
  );
  const receivedPage = db.prepare(
    `SELECT ${MESSAGE} FROM received r JOIN messages m ON m.n = r.n ${CHAT}
     WHERE r.participant = ? AND r.chat = ? AND r.sequence < ?
     ORDER BY r.sequence DESC, m.id DESC LIMIT ?`,
  );
  const audience = db.prepare(
    "SELECT DISTINCT participant FROM received WHERE chat = ? ORDER BY participant",
  );
  const voiced = db.prepare(
    "SELECT timestamp FROM messages WHERE sender = ? AND timestamp >= ? AND json_extract(body, '$.params.type') = 'voice'",
  );
  // `+chat`: by sender and time, never through everything in the chat.
  const sentIn = db.prepare(
    "SELECT count(*) AS n FROM messages WHERE sender = ? AND timestamp >= ? AND +chat = ?",
  );
  const upTo = db.prepare(
    "SELECT count(*) AS n FROM messages WHERE chat = ? AND sequence <= ?",
  );
  // Someone else is looked for once a chat, not once a message.
  const shared = db.prepare(
    `SELECT c.chat_id FROM
       (SELECT chat, max(sequence) AS last FROM received
        WHERE participant = :who AND timestamp >= :since GROUP BY chat) r
     JOIN chats c ON c.n = r.chat
     WHERE substr(c.chat_id, 1, length(:prefix)) = :prefix
       AND EXISTS (SELECT 1 FROM received o
                   WHERE o.chat = r.chat AND o.timestamp >= :since
                     AND (o.participant < :who OR o.participant > :who))
     ORDER BY r.last DESC`,
  );
  const bothReceived = db.prepare(
    `SELECT 1 FROM received r
     JOIN received o ON o.participant = ? AND o.chat = r.chat
       AND o.sequence = r.sequence AND o.n = r.n
     WHERE r.participant = ? AND r.chat = ? AND r.timestamp >= ? LIMIT 1`,
  );
  const oldestUnread = db.prepare(
    "SELECT min(sequence) AS n FROM unread WHERE agent_id = ? AND chat = ?",
  );
  const receivedFrom = db.prepare(
    `SELECT ${MESSAGE} FROM received r JOIN messages m ON m.n = r.n ${CHAT}
     WHERE r.participant = ? AND r.chat = ? AND r.sequence >= ?
     ORDER BY r.sequence, m.id`,
  );

  // Read: received, with no `unread` row. Checked in each query, before it
  // ranks or limits, so nothing they never took in can crowd out what they did.
  const READ = `JOIN received r ON r.participant = :who AND r.chat = m.chat
       AND r.sequence = m.sequence AND r.n = m.n
     WHERE NOT EXISTS (
       SELECT 1 FROM unread u WHERE u.agent_id = :who AND u.chat = m.chat
         AND u.sequence = m.sequence AND u.n = m.n)`;
  // Not what the reader's turn shows (`Hidden`), before any limit.
  const SHOWN = `AND m.id NOT IN (SELECT value FROM json_each(:hideIds))`;
  const hide = (hidden?: Hidden) => ({
    hideIds: JSON.stringify(hidden?.ids ?? []),
  });
  const matching = db.prepare(
    `SELECT ${MESSAGE}, bm25(message_text) AS rank
     FROM message_text JOIN messages m ON m.n = message_text.rowid ${CHAT}
     ${READ} AND message_text MATCH :match
       AND (:senders IS NULL
         OR m.sender IN (SELECT value FROM json_each(:senders)))
       ${SHOWN}
       AND m.timestamp >= :since
       AND (:unchunked = 0 OR NOT EXISTS (
         SELECT 1 FROM chunks k WHERE k.chat = m.chat
           AND k.closed IS NOT NULL AND k.last_sequence >= m.sequence
           AND k.first_sequence <= m.sequence))
     ORDER BY rank LIMIT :limit`,
  );
  const fromSenders = db.prepare(
    `SELECT ${MESSAGE} FROM ${FROM} ${READ}
       AND m.sender IN (SELECT value FROM json_each(:senders))
       ${SHOWN}
       AND m.timestamp >= :since
     ORDER BY m.timestamp DESC, m.sequence DESC LIMIT :limit`,
  );
  const earlier = db.prepare(
    `SELECT ${MESSAGE} FROM ${FROM} ${READ}
       AND m.chat = :chat AND (m.sequence, m.id) < (:sequence, :id)
     ORDER BY m.sequence DESC, m.id DESC LIMIT :limit`,
  );
  const later = db.prepare(
    `SELECT ${MESSAGE} FROM ${FROM} ${READ}
       AND m.chat = :chat AND (m.sequence, m.id) > (:sequence, :id)
     ORDER BY m.sequence, m.id LIMIT :limit`,
  );

  // Chunks: each new message joins its chat's open chunk, or closes it and
  // starts the next (`chunkMessage`).
  const CHUNK = "k.*, c.chat_id";
  const openChunk = db.prepare(
    `SELECT ${CHUNK} FROM chunks k JOIN chats c ON c.n = k.chat
     WHERE k.chat = ? AND k.closed IS NULL`,
  );
  const addChunk = db.prepare(
    `INSERT INTO chunks (chat, first_sequence, last_sequence, first_at, last_at,
       lines, tokens, medium, place, ids, audience, words)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING n`,
  );
  const growChunk = db.prepare(
    `UPDATE chunks SET last_sequence = ?, last_at = ?, lines = ?, tokens = ?,
       place = coalesce(place, ?), ids = ?, audience = ?, words = ?
     WHERE n = ?`,
  );
  const closeChunk = db.prepare(
    `UPDATE chunks SET closed = ?, closed_at = ?, hash = ?,
       closed_seq = (SELECT coalesce(max(closed_seq), 0) + 1 FROM chunks
                     WHERE closed_seq IS NOT NULL)
     WHERE n = ?`,
  );
  const indexChunk = db.prepare(
    "INSERT INTO chunk_text (rowid, words) VALUES (?, ?)",
  );
  const hearChunk = db.prepare(
    "INSERT OR IGNORE INTO chunk_audience (participant, chunk) VALUES (?, ?)",
  );
  const quietChunks = db.prepare(
    `SELECT n, words, ids FROM chunks WHERE closed IS NULL
       AND last_at < :now - (CASE medium WHEN 'in person' THEN :inPerson
                             ELSE :text END)`,
  );
  const closedBefore = db.prepare(
    `SELECT ${CHUNK} FROM chunks k JOIN chats c ON c.n = k.chat
     WHERE k.chat = ? AND k.closed IS NOT NULL AND k.first_sequence < ?
     ORDER BY k.first_sequence DESC LIMIT 1`,
  );
  // Where the conversation before this chunk's ended. `chunks_ended` holds only
  // such ends: a chat that never falls quiet is one conversation of thousands
  // of chunks, and none of them is stepped over.
  const endedBefore = db.prepare(
    `SELECT first_sequence AS sequence FROM chunks
     WHERE chat = ? AND closed IS NOT NULL AND closed <> 'size'
       AND first_sequence < ?
     ORDER BY first_sequence DESC LIMIT 1`,
  );
  const closedNext = db.prepare(
    `SELECT ${CHUNK} FROM chunks k JOIN chats c ON c.n = k.chat
     WHERE k.chat = ? AND k.closed IS NOT NULL AND k.first_sequence > ?
     ORDER BY k.first_sequence LIMIT 1`,
  );
  const newestClosed = db.prepare(
    `SELECT ${CHUNK} FROM chunks k JOIN chats c ON c.n = k.chat
     WHERE k.chat = ? AND k.closed IS NOT NULL
     ORDER BY k.last_sequence DESC LIMIT 1`,
  );
  // Closed and open apart: each has its own index, and an OR would use neither.
  const [holding, openHolding] = ["IS NOT NULL", "IS NULL"].map((closed) =>
    db.prepare(
      `SELECT ${CHUNK} FROM chunks k JOIN chats c ON c.n = k.chat
       WHERE k.chat = :chat AND k.closed ${closed}
         AND k.last_sequence >= :sequence AND k.first_sequence <= :sequence
       ORDER BY k.last_sequence DESC LIMIT 1`,
    ),
  );
  // The first that ends at or after `to` holds it, and so may the next few, by
  // the lines they share: later ones are never read.
  const closedOver = db.prepare(
    `SELECT ${CHUNK} FROM chunks k JOIN chats c ON c.n = k.chat
     WHERE k.chat = :chat AND k.closed IS NOT NULL
       AND k.last_sequence BETWEEN :from AND ifnull(
         (SELECT max(last_sequence) FROM (
            SELECT last_sequence FROM chunks
            WHERE chat = :chat AND closed IS NOT NULL AND last_sequence >= :to
            ORDER BY last_sequence LIMIT ${CHUNK_OVERLAP + 1})),
         :to)
       AND k.first_sequence <= :to
     ORDER BY k.last_sequence`,
  );
  const openOver = db.prepare(
    `SELECT ${CHUNK} FROM chunks k JOIN chats c ON c.n = k.chat
     WHERE k.chat = :chat AND k.closed IS NULL
       AND k.last_sequence >= :from AND k.first_sequence <= :to`,
  );
  // Took in at least half its lines: received, with no `unread` row.
  const HALF = `2 * (SELECT count(*) FROM received r
       WHERE r.participant = :who AND r.chat = k.chat
         AND r.sequence BETWEEN k.first_sequence AND k.last_sequence
         AND NOT EXISTS (
           SELECT 1 FROM unread u WHERE u.agent_id = :who AND u.chat = r.chat
             AND u.sequence = r.sequence AND u.n = r.n)) >= k.lines`;
  const matchingChunks = db.prepare(
    `SELECT ${CHUNK}, bm25(chunk_text) AS rank
     FROM chunk_text JOIN chunks k ON k.n = chunk_text.rowid
       JOIN chats c ON c.n = k.chat
       JOIN chunk_audience a ON a.participant = :who AND a.chunk = k.n
     WHERE chunk_text MATCH :match AND k.last_at >= :since AND ${HALF}
       AND EXISTS (
         SELECT 1 FROM received r JOIN messages m ON m.n = r.n
         WHERE r.participant = :who AND r.chat = k.chat
           AND r.sequence BETWEEN k.first_sequence AND k.last_sequence
           AND m.id NOT IN (SELECT value FROM json_each(:hideIds))
           AND NOT EXISTS (
             SELECT 1 FROM unread u WHERE u.agent_id = :who
               AND u.chat = r.chat AND u.sequence = r.sequence
               AND u.n = r.n))
       AND (:noVector IS NULL OR NOT EXISTS (
         SELECT 1 FROM chunk_vectors v
         WHERE v.hash = k.hash AND v.model = :noVector))
     ORDER BY rank LIMIT :limit`,
  );
  const company = db.prepare(
    `SELECT DISTINCT o.value AS id FROM chunk_audience a
       JOIN chunks k ON k.n = a.chunk, json_each(k.audience) o
     WHERE a.participant = ?1 AND o.value <> ?1`,
  );
  const named = db.prepare(
    `SELECT sender_name AS name FROM messages
     WHERE sender = ? ORDER BY timestamp DESC LIMIT 1`,
  );
  // An id is only ever that visitor, whatever another calls themself.
  // From one visitor to the next by index: reading all their messages for a
  // name took 110 ms of the main thread (41,000 messages, 2026-12-28).
  const visitorsCalled = db.prepare(
    `WITH RECURSIVE visitor(id) AS (
       SELECT min(sender) FROM messages
         WHERE sender >= 'guest:' AND sender < 'guest;'
       UNION ALL
       SELECT (SELECT min(sender) FROM messages
         WHERE sender > visitor.id AND sender < 'guest;')
       FROM visitor WHERE visitor.id IS NOT NULL)
     SELECT m.sender AS id, m.sender_name AS name
     FROM visitor JOIN messages m ON m.n = (
       SELECT n FROM messages WHERE sender = visitor.id
       ORDER BY timestamp DESC LIMIT 1)
     WHERE m.sender = :name
       OR (m.sender_name = :name COLLATE NOCASE AND :name NOT LIKE 'guest:%')`,
  );
  const heardThemLast = db.prepare(
    `SELECT m.n FROM messages m CROSS JOIN received r
     WHERE m.sender = :id AND r.participant = :who AND r.chat = m.chat
       AND r.sequence = m.sequence AND r.n = m.n
     ORDER BY m.timestamp DESC LIMIT 1`,
  );
  const vectorsHeard = db.prepare(
    `SELECT ${CHUNK}, v.vector FROM chunk_audience a
       JOIN chunks k ON k.n = a.chunk JOIN chats c ON c.n = k.chat
       JOIN chunk_vectors v ON v.hash = k.hash AND v.model = :model
     WHERE a.participant = :who AND k.last_at >= :since AND ${HALF}`,
  );
  const countHeard = db.prepare(
    `SELECT count(*) AS n FROM chunk_audience a JOIN chunks k ON k.n = a.chunk
     WHERE a.participant = :who AND k.closed IS NOT NULL
       AND k.last_at >= :since AND ${HALF}`,
  );
  const openHeard = db.prepare(
    `SELECT ${CHUNK} FROM chunks k JOIN chats c ON c.n = k.chat
     WHERE k.closed IS NULL AND k.last_at >= :since AND ${HALF}
     ORDER BY k.last_at DESC`,
  );
  const linesOfChunk = db.prepare(
    `SELECT ${MESSAGE} FROM ${FROM} ${READ}
       AND m.chat = :chat AND m.sequence BETWEEN :first AND :last
     ORDER BY m.sequence, m.id`,
  );
  const checkpoint = db.prepare(
    "SELECT through FROM chunk_progress WHERE model = ?",
  );
  const setCheckpoint = db.prepare(
    `INSERT INTO chunk_progress (model, through) VALUES (?, ?)
     ON CONFLICT (model) DO UPDATE SET through = excluded.through`,
  );
  const closedAfter = db.prepare(
    `SELECT k.closed_seq, k.hash, k.words, v.hash AS done
     FROM chunks k LEFT JOIN chunk_vectors v ON v.hash = k.hash AND v.model = ?
     WHERE k.closed_seq > ? ORDER BY k.closed_seq LIMIT ?`,
  );
  const addVector = db.prepare(
    `INSERT OR IGNORE INTO chunk_vectors (hash, model, vector, created_at)
     VALUES (?, ?, ?, ?)`,
  );
  const closedSinceRows = db.prepare(
    `SELECT ${CHUNK}, k.closed_seq AS seq FROM chunks k JOIN chats c ON c.n = k.chat
     WHERE k.closed_seq > ? ORDER BY k.closed_seq LIMIT ?`,
  );
  const lastClose = db.prepare(
    `SELECT coalesce(max(closed_seq), 0) AS n FROM chunks
     WHERE closed_seq IS NOT NULL`,
  );
  const oldestPending = db.prepare(
    `SELECT closed_at FROM chunks WHERE closed_seq > ?
     ORDER BY closed_seq LIMIT 1`,
  );

  /** A stored chunk row. */
  interface ChunkRow {
    readonly n: number;
    readonly chat: number;
    readonly chat_id: string;
    readonly first_sequence: number;
    readonly last_sequence: number;
    readonly first_at: number;
    readonly last_at: number;
    readonly lines: number;
    readonly tokens: number;
    readonly medium: string;
    readonly place: string | null;
    readonly closed: string | null;
    readonly ids: string;
    readonly audience: string;
    readonly words: string;
  }
  const chunkOf = (row: ChunkRow): Chunk => ({
    n: row.n,
    chatId: row.chat_id,
    firstSequence: row.first_sequence,
    lastSequence: row.last_sequence,
    firstAt: row.first_at,
    lastAt: row.last_at,
    lines: row.lines,
    medium: row.medium as Medium,
    ...(row.place ? { place: row.place } : {}),
    ...(row.closed ? { closed: row.closed as "silence" | "size" } : {}),
    ids: JSON.parse(row.ids) as string[],
    audience: JSON.parse(row.audience) as string[],
  });

  /**
   * Inside a transaction: final, so its text is indexed and can embed. The
   * index holds what was said, each message's words as heard, without who said
   * it: a name in a query would otherwise match every chunk that person speaks
   * in. Names stay in the text that embeds.
   */
  function close(
    chunk: { readonly n: number; readonly words: string; readonly ids: string },
    why: "silence" | "size",
  ): void {
    closeChunk.run(
      why,
      now(),
      createHash("sha256").update(chunk.words).digest("hex"),
      chunk.n,
    );
    indexChunk.run(
      chunk.n,
      (JSON.parse(chunk.ids) as string[])
        .map((id) => find.get(id) as MessageRow | undefined)
        .filter((row): row is MessageRow => row !== undefined)
        .map((row) => heardAs(decode(row).params))
        .join("\n"),
    );
  }

  /** Inside a transaction: a chunk of these lines, oldest first. */
  function startChunk(
    chat: number,
    lines: readonly MessageDelivery[],
    place: string | undefined,
  ): void {
    const audience = [...new Set(lines.flatMap((line) => line.audience))];
    const n = (
      addChunk.get(
        chat,
        lines[0].sequence,
        lines.at(-1)!.sequence,
        lines[0].timestamp,
        lines.at(-1)!.timestamp,
        lines.length,
        lines.reduce((sum, line) => sum + lineCost(line), 0),
        mediumOf(lines[0].chatId),
        place ?? null,
        JSON.stringify(lines.map((line) => line.id)),
        JSON.stringify(audience.sort()),
        lines.map(chunkLine).join("\n"),
      ) as { n: number }
    ).n;
    for (const participant of audience) hearChunk.run(participant, n);
  }

  /**
   * Inside a transaction: a new message joins its chat's open chunk. A silence
   * since its last line closes that chunk first, and so does this line taking
   * it past the size cap; a chunk the cap closed hands its last `CHUNK_OVERLAP`
   * lines on to the next.
   */
  function chunkMessage(
    chat: number,
    delivery: MessageDelivery,
    place: string | undefined,
  ): void {
    const open = openChunk.get(chat) as ChunkRow | undefined;
    if (!open) return startChunk(chat, [delivery], place);
    const silence =
      open.medium === "in person" ? silences.inPerson : silences.text;
    if (delivery.timestamp - open.last_at > silence) {
      close(open, "silence");
      return startChunk(chat, [delivery], place);
    }
    const cost = lineCost(delivery);
    const ids = JSON.parse(open.ids) as string[];
    if (open.tokens + cost > EPISODE_TOKENS) {
      close(open, "size");
      // Up to `CHUNK_OVERLAP` of its last lines, as many as fit with this one
      // under the cap.
      const shared: MessageDelivery[] = [];
      let tokens = cost;
      for (const id of ids.slice(-CHUNK_OVERLAP).reverse()) {
        const row = find.get(id) as MessageRow | undefined;
        if (!row) continue;
        const line = decode(row);
        if (tokens + lineCost(line) > EPISODE_TOKENS) break;
        tokens += lineCost(line);
        shared.unshift(line);
      }
      return startChunk(chat, [...shared, delivery], place);
    }
    const audience = new Set(JSON.parse(open.audience) as string[]);
    for (const participant of delivery.audience)
      if (!audience.has(participant)) {
        audience.add(participant);
        hearChunk.run(participant, open.n);
      }
    growChunk.run(
      delivery.sequence,
      delivery.timestamp,
      open.lines + 1,
      open.tokens + cost,
      place ?? null,
      JSON.stringify([...ids, delivery.id]),
      JSON.stringify([...audience].sort()),
      `${open.words}\n${chunkLine(delivery)}`,
      open.n,
    );
  }

  /** Closes what has been quiet past its silence by `at`. */
  function closeQuiet(at: number): number {
    const quiet = quietChunks.all({
      now: at,
      inPerson: silences.inPerson,
      text: silences.text,
    }) as Array<{ n: number; words: string; ids: string }>;
    if (quiet.length)
      transaction(() => {
        for (const chunk of quiet) close(chunk, "silence");
      });
    return quiet.length;
  }

  /** A chat's number, if any message has been saved in it. */
  const numberOf = (chatId: string): number | undefined =>
    (chatNumber.get(chatId) as { n: number } | undefined)?.n;

  /** Inside a transaction: a new message and who received it, or progress. */
  function save(
    id: string,
    delivery: MessageDelivery,
    createdAt: number,
    place?: string,
  ): void {
    const { body, settled } = encode(delivery);
    const existing = find.get(id) as MessageRow | undefined;
    let n = existing?.n;
    const chat =
      numberOf(delivery.chatId) ??
      (addChat.get(delivery.chatId) as { n: number }).n;
    if (n !== undefined) update.run(settled ? 1 : 0, body, n);
    else {
      n = (
        insert.get(
          id,
          delivery.sequence,
          chat,
          delivery.sender,
          delivery.senderName,
          delivery.timestamp,
          createdAt,
          settled ? 1 : 0,
          body,
        ) as { n: number }
      ).n;
      for (const participant of new Set(delivery.audience))
        receive.run(
          participant,
          chat,
          delivery.sequence,
          n,
          participant === delivery.sender ? 1 : 0,
          delivery.timestamp,
        );
      chunkMessage(chat, delivery, place);
    }
    forgetUnread.run(n);
    for (const agentId of unreadBy(delivery))
      markUnread.run(agentId, chat, delivery.sequence, n);
    if (settled) forgetUnsettled.run(n);
    else markUnsettled.run(n);
  }

  // Chunks are cut from the messages, in order, with the schema and a marker
  // in one write: a database without the marker (new, or stopped mid-cut), or
  // whose chunks are gone while messages remain, is cut again from scratch,
  // its derived indexes and checkpoints cleared first. Vectors stay, kept by
  // text hash. Places were never saved with messages, so these have none.
  const built = db
    .prepare("SELECT 1 FROM chunk_progress WHERE model = '@built'")
    .get();
  const lost =
    !db.prepare("SELECT 1 FROM chunks LIMIT 1").get() &&
    db.prepare("SELECT 1 FROM messages LIMIT 1").get();
  if (!built || lost)
    transaction(() => {
      db.exec(`DELETE FROM chunks; DELETE FROM chunk_audience;
        DELETE FROM chunk_progress;
        INSERT INTO chunk_text (chunk_text) VALUES ('delete-all');`);
      for (const row of db
        .prepare(
          `SELECT ${MESSAGE} FROM ${FROM} ORDER BY m.chat, m.sequence, m.id`,
        )
        .iterate() as Iterable<MessageRow>)
        chunkMessage(
          (row as MessageRow & { chat: number }).chat,
          decode(row),
          undefined,
        );
      db.exec(
        "INSERT INTO chunk_progress (model, through) VALUES ('@built', 1)",
      );
    });

  db.exec(`PRAGMA user_version = ${VERSION}`);

  /** As OpenClaw's stores do: a failure rejects rather than throws. */
  function settle<T>(run: () => T): Promise<T> {
    try {
      return Promise.resolve(run());
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  /**
   * The newest `limit` messages of a chat before sequence `before`, oldest
   * first, reading one more to know whether older ones remain. With a
   * participant, only what they received, read from `received`, so messages
   * they never saw cannot hide an older page across a leave and rejoin.
   */
  function page(
    chatId: string,
    {
      participant,
      before,
      limit,
    }: {
      readonly participant?: string;
      readonly before?: number;
      readonly limit: number;
    },
  ): HistoryPage {
    const chat = numberOf(chatId);
    if (chat === undefined) return { messages: [], hasMore: false };
    const below = before ?? Number.MAX_SAFE_INTEGER;
    const rows = (participant === undefined
      ? chatPage.all(chat, below, limit + 1)
      : receivedPage.all(
          participant,
          chat,
          below,
          limit + 1,
        )) as unknown as MessageRow[];
    return {
      messages: rows.slice(0, limit).reverse().map(stored),
      hasMore: rows.length > limit,
    };
  }

  /** The timeline's window: newest first, ties at the edge kept. */
  function log({
    before,
    after,
    limit,
    actors,
    without,
    said,
  }: LogWindow): MessageDelivery[] {
    const range = [
      before === undefined ? "" : "AND m.timestamp < :before",
      after === undefined ? "" : "AND m.timestamp > :after",
    ].join(" ");
    // A received row carries its message's time, so the window bounds which
    // of someone's rows are looked up in `messages`: all of them were, on
    // every turn (22,000 for one character three days into v8).
    const received = [
      before === undefined ? "" : "AND r.timestamp < :before",
      after === undefined ? "" : "AND r.timestamp > :after",
    ].join(" ");
    const who = actors
      ? `AND (m.sender IN (SELECT value FROM json_each(:actors))
          OR m.n IN (SELECT r.n FROM received r
                     WHERE r.participant IN (SELECT value FROM json_each(:actors))
                     ${received}))`
      : "";
    const notWho = without?.length
      ? `AND m.sender NOT IN (SELECT value FROM json_each(:without))
         AND m.n NOT IN (SELECT r.n FROM received r
                         WHERE r.participant IN (SELECT value FROM json_each(:without))
                         ${received})`
      : "";
    // `+` keeps the time index: by chat, it sorts every spoken line first.
    const how = said
      ? `AND +m.chat ${said === "spoken" ? "IN" : "NOT IN"}
         (SELECT n FROM chats WHERE chat_id GLOB 'huddle:*')`
      : "";
    const params = {
      ...(before === undefined ? {} : { before }),
      ...(after === undefined ? {} : { after }),
      ...(actors ? { actors: JSON.stringify(actors) } : {}),
      ...(without?.length ? { without: JSON.stringify(without) } : {}),
    };
    const newest = db
      .prepare(
        `SELECT m.timestamp FROM messages m WHERE 1 ${range} ${who} ${notWho} ${how}
         ORDER BY m.timestamp DESC LIMIT 1 OFFSET :skip`,
      )
      .get({ ...params, skip: Math.max(0, limit - 1) }) as
      { timestamp: number } | undefined;
    // Fewer than `limit` in the window: all of them.
    const floor = newest
      ? `AND m.timestamp >= ${Math.floor(newest.timestamp)}`
      : "";
    return (
      db
        .prepare(
          `SELECT ${MESSAGE} FROM ${FROM} WHERE 1 ${range} ${who} ${notWho} ${how} ${floor}
           ORDER BY m.timestamp DESC, m.sequence DESC`,
        )
        .all(params) as unknown as MessageRow[]
    ).map(decode);
  }

  return {
    lookup: (key) =>
      settle(() => {
        const row = find.get(key) as MessageRow | undefined;
        return row ? decode(row) : undefined;
      }),
    // The owner check, then the message and its indexes in one transaction.
    register: (key, value, opts) =>
      settle(() => {
        opts?.assertCurrent?.();
        transaction(() => {
          save(key, value, now(), opts?.placeId);
        });
      }),
    lastSequence: () => (maxSequence.get() as { n: number }).n,
    since: (sequence, limit) =>
      (accepted.all(sequence, limit) as unknown as MessageRow[]).map(decode),
    unsettled: () => (unfinished.all() as unknown as MessageRow[]).map(decode),
    // Their last line in the chat, then everything they received after it:
    // three index reads, however long the chat.
    exchange(participant, chatId, gapMs) {
      const chat = numberOf(chatId);
      if (chat === undefined) return undefined;
      let latest: number | undefined;
      let first = 0;
      let messages = 0;
      let answered = false;
      let heard = false;
      for (const row of backwards.iterate(participant, chat)) {
        const { own, timestamp } = row as { own: number; timestamp: number };
        if (latest === undefined) latest = timestamp;
        else if (first - timestamp > gapMs) break;
        first = timestamp;
        messages += 1;
        answered ||= own === 1;
        heard ||= own !== 1;
      }
      return latest === undefined
        ? undefined
        : {
            messages,
            minutes: Math.round((latest - first) / 60_000),
            answered,
            heard,
          };
    },
    unansweredBursts(participant, chatId, gapMs) {
      const chat = numberOf(chatId);
      if (chat === undefined) return 0;
      let bursts = 0;
      let later: number | undefined;
      for (const row of backwards.iterate(participant, chat)) {
        const { own, timestamp } = row as { own: number; timestamp: number };
        if (own !== 1) break;
        if (later === undefined || later - timestamp > gapMs) bursts += 1;
        later = timestamp;
      }
      return bursts;
    },
    spokeTo(speaker, listener, after) {
      return spokenTo.get(speaker, after, listener) !== undefined;
    },
    conversation(participant, chatId, from) {
      const chat = numberOf(chatId);
      const own =
        chat === undefined
          ? undefined
          : (lastOwn.get(participant, chat) as
              { sequence: number; timestamp: number } | undefined);
      const since = own?.sequence ?? Number.MIN_SAFE_INTEGER;
      const tail =
        chat === undefined
          ? { unanswered: 0, waitingSince: null }
          : (after.get(participant, chat, since) as {
              unanswered: number;
              waitingSince: number | null;
            });
      const read =
        from === undefined || chat === undefined
          ? undefined
          : (lastRead.get(participant, chat, since, from) as
              ReceivedMessage | undefined);
      const by =
        chat === undefined
          ? []
          : (afterBy.all(participant, chat, since) as unknown as {
              sender: string;
              n: number;
            }[]);
      return {
        lastSpokeAt: own?.timestamp ?? null,
        unanswered: tail.unanswered,
        waitingSince: tail.waitingSince,
        unansweredBy: Object.fromEntries(by.map((row) => [row.sender, row.n])),
        ...(read ? { lastRead: read } : {}),
      };
    },
    page,
    // A page of one, newest.
    latest: (chatId, participant) =>
      page(chatId, {
        ...(participant === undefined ? {} : { participant }),
        limit: 1,
      }).messages[0],
    audienceOf: (chatId) => {
      const chat = numberOf(chatId);
      return chat === undefined
        ? []
        : (audience.all(chat) as unknown as { participant: string }[]).map(
            (row) => row.participant,
          );
    },
    log,
    voicedAt: (sender, since) =>
      (voiced.all(sender, since) as unknown as { timestamp: number }[]).map(
        (row) => row.timestamp,
      ),
    sentSince: (sender, chatId, since) => {
      const chat = numberOf(chatId);
      return chat === undefined
        ? 0
        : (sentIn.get(sender, since, chat) as unknown as { n: number }).n;
    },
    linesUpTo: (chatId, sequence) => {
      const chat = numberOf(chatId);
      return chat === undefined
        ? 0
        : (upTo.get(chat, sequence) as unknown as { n: number }).n;
    },
    sharedSince: (participant, since, prefix) =>
      (
        shared.all({ who: participant, since, prefix }) as unknown as {
          chat_id: string;
        }[]
      ).map((row) => row.chat_id),
    companyOf: (participant) =>
      (company.all(participant) as unknown as { id: string }[]).map(
        (row) => row.id,
      ),
    lastName: (sender) =>
      (named.get(sender) as { name: string } | undefined)?.name,
    visitorNamed: (participant, name) =>
      (visitorsCalled.all({ name }) as { id: string; name: string }[])
        .flatMap((visitor) => {
          const heard = heardThemLast.get({ id: visitor.id, who: participant });
          return heard ? [{ visitor, n: heard.n as number }] : [];
        })
        .sort((a, b) => b.n - a.n)[0]?.visitor,
    together([one, other], chatId, since) {
      const chat = numberOf(chatId);
      return (
        chat !== undefined &&
        bothReceived.get(other, one, chat, since) !== undefined
      );
    },
    // Their oldest unread message in the chat, from `unread`, then every
    // message they received from there on: read receipts need the read ones in
    // between to know how far a shown message reaches.
    unreadFrom(agentId, chatId) {
      const chat = numberOf(chatId);
      if (chat === undefined) return [];
      const { n } = oldestUnread.get(agentId, chat) as { n: number | null };
      if (n === null) return [];
      return (
        receivedFrom.all(agentId, chat, n) as unknown as MessageRow[]
      ).map(decode);
    },
    spell: (text) => speller.spell(text, searchWords(text)),
    find: (participant, match, { limit, senders, since, hidden, unchunked }) =>
      tiered(
        match,
        (one) =>
          matching.all({
            who: participant,
            match: one,
            limit,
            senders: senders ? JSON.stringify(senders) : null,
            since: since ?? Number.MIN_SAFE_INTEGER,
            unchunked: unchunked ? 1 : 0,
            ...hide(hidden),
          }) as unknown as Array<MessageRow & { rank: number }>,
      )
        .slice(0, limit)
        .map(({ row, score }) => ({ message: decode(row), score })),
    sentBy: (participant, senders, { limit, since, hidden }) =>
      senders.length
        ? (
            fromSenders.all({
              who: participant,
              senders: JSON.stringify(senders),
              limit,
              since: since ?? Number.MIN_SAFE_INTEGER,
              ...hide(hidden),
            }) as unknown as MessageRow[]
          ).map(decode)
        : [],
    closeQuiet,
    lastClosed: (chatId) => {
      const chat = numberOf(chatId);
      const row =
        chat === undefined
          ? undefined
          : (newestClosed.get(chat) as ChunkRow | undefined);
      return row ? chunkOf(row) : undefined;
    },
    chunkBefore: ({ chatId, firstSequence }) => {
      const chat = numberOf(chatId);
      const row =
        chat === undefined
          ? undefined
          : (closedBefore.get(chat, firstSequence) as ChunkRow | undefined);
      return row ? chunkOf(row) : undefined;
    },
    conversationOf: ({ chatId, firstSequence }) => {
      const chat = numberOf(chatId);
      const ended =
        chat === undefined
          ? undefined
          : (endedBefore.get(chat, firstSequence) as
              { sequence: number } | undefined);
      return ended?.sequence ?? -1;
    },
    chunkAfter: ({ chatId, firstSequence }) => {
      const chat = numberOf(chatId);
      const row =
        chat === undefined
          ? undefined
          : (closedNext.get(chat, firstSequence) as ChunkRow | undefined);
      return row ? chunkOf(row) : undefined;
    },
    chunkHolding: ({ chatId, sequence }, options) => {
      const chat = numberOf(chatId);
      if (chat === undefined) return undefined;
      // A chat's open chunk is its newest.
      const row = ((options?.open && openHolding.get({ chat, sequence })) ||
        holding.get({ chat, sequence })) as ChunkRow | undefined;
      return row ? chunkOf(row) : undefined;
    },
    chunksOver({ chatId, from, to }) {
      const chat = numberOf(chatId);
      if (chat === undefined) return [];
      return [closedOver, openOver].flatMap((over) =>
        (over.all({ chat, from, to }) as unknown as ChunkRow[]).map(chunkOf),
      );
    },
    findChunks: (participant, match, { limit, since, hidden, withoutVector }) =>
      tiered(
        match,
        (one) =>
          matchingChunks.all({
            who: participant,
            match: one,
            limit,
            since: since ?? Number.MIN_SAFE_INTEGER,
            noVector: withoutVector ?? null,
            ...hide(hidden),
          }) as unknown as Array<ChunkRow & { rank: number }>,
      )
        .slice(0, limit)
        .map(({ row, score }) => ({ chunk: chunkOf(row), score })),
    // Brute force over the chunks they heard: a few thousand at most.
    nearestChunks(participant, model, vectors, { limit, since }) {
      if (!vectors.length) return [];
      const rows = vectorsHeard.all({
        who: participant,
        model,
        since: since ?? Number.MIN_SAFE_INTEGER,
      }) as unknown as Array<ChunkRow & { vector: Uint8Array }>;
      const heard = rows.map((row) => ({
        chunk: chunkOf(row),
        vector: new Float32Array(
          row.vector.buffer,
          row.vector.byteOffset,
          row.vector.byteLength / 4,
        ),
      }));
      return vectors.map((query) =>
        heard
          .map(({ chunk, vector }) => ({ chunk, score: cosine(query, vector) }))
          .sort((a, b) => b.score - a.score)
          .slice(0, limit),
      );
    },
    chunksHeard: (participant, { since }) =>
      (
        countHeard.get({
          who: participant,
          since: since ?? Number.MIN_SAFE_INTEGER,
        }) as { n: number }
      ).n,
    openChunks: (participant, { since }) =>
      (
        openHeard.all({
          who: participant,
          since: since ?? Number.MIN_SAFE_INTEGER,
        }) as unknown as ChunkRow[]
      ).map(chunkOf),
    chunkLines: (participant, chunk) => {
      const chat = numberOf(chunk.chatId);
      if (chat === undefined) return [];
      return (
        linesOfChunk.all({
          who: participant,
          chat,
          first: chunk.firstSequence,
          last: chunk.lastSequence,
        }) as unknown as MessageRow[]
      ).map(decode);
    },
    closedSince: (after, limit) =>
      (
        closedSinceRows.all(after, limit) as unknown as (ChunkRow & {
          seq: number;
        })[]
      ).map((row) => ({ seq: row.seq, chunk: chunkOf(row) })),
    lastCloseSeq: () => (lastClose.get() as { n: number }).n,
    pendingChunks(model, limit) {
      const from =
        (checkpoint.get(model) as { through: number } | undefined)?.through ??
        0;
      const rows = closedAfter.all(model, from, limit) as Array<{
        closed_seq: number;
        hash: string;
        words: string;
        done: string | null;
      }>;
      const texts = new Map<string, string>();
      for (const row of rows)
        if (row.done === null) texts.set(row.hash, row.words);
      return {
        texts: [...texts].map(([hash, text]) => ({ hash, text })),
        through: rows.at(-1)?.closed_seq ?? from,
      };
    },
    addChunkVectors(model, vectors, through) {
      transaction(() => {
        const at = now();
        for (const { hash, vector } of vectors)
          addVector.run(
            hash,
            model,
            new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength),
            at,
          );
        setCheckpoint.run(model, through);
      });
    },
    chunkIndexState(model) {
      const embeddedThrough =
        (checkpoint.get(model) as { through: number } | undefined)?.through ??
        0;
      const pending = oldestPending.get(embeddedThrough) as
        { closed_at: number } | undefined;
      return {
        closed: (lastClose.get() as { n: number }).n,
        embeddedThrough,
        ...(pending ? { oldestPendingAt: pending.closed_at } : {}),
      };
    },
    around(participant, { id, chatId, sequence }, limit) {
      const chat = numberOf(chatId);
      if (chat === undefined) return { before: [], after: [] };
      const at = { who: participant, chat, sequence, id, limit };
      return {
        before: (earlier.all(at) as unknown as MessageRow[]).map(decode),
        after: (later.all(at) as unknown as MessageRow[]).map(decode),
      };
    },
  };
}
