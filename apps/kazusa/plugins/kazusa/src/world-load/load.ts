import type { DatabaseSync } from "node:sqlite";

/** How far back the world's load looks. */
export const LOAD_WINDOW_MS = 5 * 60_000;
/** At most this many of the newest messages are read: enough for any window. */
const NEWEST = 5_000;

/** One conversation's share of the window. */
export interface ChatLoad {
  /** `direct`, `group` or `huddle`: the chat id's own prefix. */
  readonly kind: string;
  /** Characters who heard or said its lines (the played one not counted). */
  readonly characters: number;
  /** Lines said in it. */
  readonly lines: number;
}

/**
 * What the world asked of its characters over the last `LOAD_WINDOW_MS`, as
 * plain numbers: no names, no text. Each character who hears a line perceives
 * it and may answer, so the model load follows `audience`, not lines alone; a
 * big huddle is the costliest shape there is.
 */
export interface WorldLoad {
  readonly window_s: number;
  /** Lines said, by anyone, per minute. */
  readonly lines_per_min: number;
  /** Lines said by characters (not the player), per minute. */
  readonly character_lines_per_min: number;
  /** Line deliveries to characters per minute: lines x listening characters. */
  readonly audience_per_min: number;
  /** Characters who said or heard anything. */
  readonly characters_active: number;
  /** Characters who said something. */
  readonly characters_speaking: number;
  /** Chats with any line, and of them huddles (said aloud, face to face). */
  readonly chats_active: number;
  readonly huddles_active: number;
  /** Characters in the biggest huddle, and in the biggest chat of any kind. */
  readonly largest_huddle: number;
  readonly largest_chat: number;
  /** Brain runs under way now, and how many are in a model call. */
  readonly runs_now: number;
  readonly thinking_now: number;
  /** The busiest chats, by audience. */
  readonly chats: readonly ChatLoad[];
}

export interface WorldLoadInput {
  readonly db: DatabaseSync;
  readonly now: number;
  /** A character the world runs, not the console and not the one played. */
  readonly isCharacter: (id: string) => boolean;
  readonly runs: { readonly runs: number; readonly thinking: number };
  readonly windowMs?: number;
}

const kindOf = (chatId: string): string => chatId.split(":", 1)[0] ?? "?";

export function worldLoad({
  db,
  now,
  isCharacter,
  runs,
  windowMs = LOAD_WINDOW_MS,
}: WorldLoadInput): WorldLoad {
  const since = now - windowMs;
  const floor = `(SELECT COALESCE(MAX(n), 0) - ${NEWEST} FROM messages)`;
  const lines = db
    .prepare(
      `SELECT c.chat_id AS chat, m.sender AS sender FROM messages m
       JOIN chats c ON c.n = m.chat
       WHERE m.n > ${floor} AND m.created_at > ?`,
    )
    .all(since) as { chat: string; sender: string }[];
  const heard = db
    .prepare(
      `SELECT c.chat_id AS chat, r.participant AS participant FROM received r
       JOIN messages m ON m.n = r.n
       JOIN chats c ON c.n = r.chat
       WHERE m.n > ${floor} AND m.created_at > ? AND r.own = 0`,
    )
    .all(since) as { chat: string; participant: string }[];

  const perMin = 60_000 / windowMs;
  const chats = new Map<string, { lines: number; characters: Set<string> }>();
  const chat = (id: string) => {
    let entry = chats.get(id);
    if (!entry) chats.set(id, (entry = { lines: 0, characters: new Set() }));
    return entry;
  };
  const speaking = new Set<string>();
  const active = new Set<string>();
  let characterLines = 0;
  for (const line of lines) {
    chat(line.chat).lines++;
    if (isCharacter(line.sender)) {
      characterLines++;
      speaking.add(line.sender);
      active.add(line.sender);
      chat(line.chat).characters.add(line.sender);
    }
  }
  let audience = 0;
  for (const row of heard) {
    if (!isCharacter(row.participant)) continue;
    audience++;
    active.add(row.participant);
    chat(row.chat).characters.add(row.participant);
  }

  const loads = [...chats].map(([id, entry]) => ({
    kind: kindOf(id),
    characters: entry.characters.size,
    lines: entry.lines,
  }));
  const huddles = loads.filter((load) => load.kind === "huddle");
  const most = (list: readonly ChatLoad[]) =>
    list.reduce((max, load) => Math.max(max, load.characters), 0);
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    window_s: Math.round(windowMs / 1000),
    lines_per_min: round(lines.length * perMin),
    character_lines_per_min: round(characterLines * perMin),
    audience_per_min: round(audience * perMin),
    characters_active: active.size,
    characters_speaking: speaking.size,
    chats_active: loads.filter((load) => load.lines > 0).length,
    huddles_active: huddles.filter((load) => load.lines > 0).length,
    largest_huddle: most(huddles),
    largest_chat: most(loads),
    runs_now: runs.runs,
    thinking_now: runs.thinking,
    chats: loads
      .filter((load) => load.lines > 0)
      .sort((a, b) => b.characters * b.lines - a.characters * a.lines)
      .slice(0, 5),
  };
}
