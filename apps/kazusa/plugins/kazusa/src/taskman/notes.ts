import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { cachedStore, type StateStore } from "../state.ts";

/**
 * What a brain turn ends on: a line to themselves about what just happened, in
 * place of `NO_REPLY`. Kept with the activity it happened in and shown under
 * it, so what they did can be told when they move on; then it goes with that
 * activity's log row, and the prompt sees it no more.
 */
export interface TurnNote {
  /** The run that wrote it: a retried run replaces its own note. */
  readonly runId: string;
  /** Sim time. */
  readonly at: number;
  readonly text: string;
}

/** Their notes in the activity they are in now. */
export interface ActivityNotes {
  readonly taskId: string;
  readonly notes: readonly TurnNote[];
}

export type NotesStore = StateStore<ActivityNotes>;

/** A note longer than this is cut: it is a line, not a diary. */
const NOTE_CHARS = 400;

/** The bare word that says a turn ended with nothing to note. */
const SILENT = /\bNO_REPLY\b/g;

export function openNotesStore(api: OpenClawPluginApi): NotesStore {
  return cachedStore(
    "turn-notes",
    api.runtime.state.openKeyedStore<ActivityNotes>({
      namespace: "turn-notes",
      retention: "retained",
    }),
  );
}

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .filter(
            (block): block is { type: "text"; text: string } =>
              typeof block === "object" &&
              block !== null &&
              (block as { type?: unknown }).type === "text" &&
              typeof (block as { text?: unknown }).text === "string",
          )
          .map((block) => block.text)
          .join("\n")
      : "";

/**
 * Speech written into the closing text instead of said with a tool: a face or
 * sticker tag, a tool's name with its arguments, or the model's own control
 * tokens. What they meant to say was never said, and it isn't a note.
 */
const SPEECH_MARKUP =
  /\[(?:face|sticker)\s*=|`(?:speak|send_message)`|\b(?:speak|send_message)[({]|<\|?[\w"]*\|>/u;

/** The text of a run's last assistant message, as written. */
function lastAssistantText(messages: readonly unknown[]): string {
  const last = [...messages]
    .reverse()
    .find(
      (message) =>
        typeof message === "object" &&
        message !== null &&
        (message as { role?: unknown }).role === "assistant",
    ) as { content?: unknown } | undefined;
  return last ? textOf(last.content) : "";
}

/** The text of a run's last assistant message, without `NO_REPLY`. */
function closingText(messages: readonly unknown[]): string | undefined {
  const text = lastAssistantText(messages);
  return text
    ? text.replace(SILENT, "").replace(/\s+/g, " ").trim()
    : undefined;
}

/** Whether a run ended on speech that was written out but never said. */
export const endedOnUnsaidSpeech = (messages: readonly unknown[]): boolean =>
  unsaidSpeech(messages) !== undefined;

/** Tools whose string arguments are things said. */
const SAYING = new Set(["speak", "send_message"]);

/** Every string in a tool call's arguments, however deep. */
const stringsOf = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(stringsOf)
      : typeof value === "object" && value !== null
        ? Object.values(value).flatMap(stringsOf)
        : [];

/** What the run said with `speak` or `send_message`, since its last prompt. */
function saidInRun(messages: readonly unknown[]): string[] {
  const said: string[] = [];
  for (const message of messages) {
    if (typeof message !== "object" || message === null) continue;
    const { role, content } = message as { role?: unknown; content?: unknown };
    if (role === "user") said.length = 0;
    if (role !== "assistant" || !Array.isArray(content)) continue;
    for (const block of content as unknown[]) {
      if (typeof block !== "object" || block === null) continue;
      const call = block as {
        type?: unknown;
        name?: unknown;
        arguments?: unknown;
      };
      if (
        call.type === "toolCall" &&
        typeof call.name === "string" &&
        SAYING.has(call.name)
      )
        said.push(...stringsOf(call.arguments));
    }
  }
  return said;
}

/**
 * The words of speech, without faces, tool syntax or who it went to: what stays
 * the same when a line is said, then written out again.
 */
const wordsOf = (text: string): string[] =>
  text
    .replace(/\bto\s*:\s*\[[^\]]*\]/gu, " ")
    .replace(/<\|[^|]*\|>/gu, " ")
    .replace(/\[[^\]]*\]/gu, " ")
    .replace(/\b(?:speak|send_message|text)\b\s*:?/gu, " ")
    .toLowerCase()
    .match(/[\p{L}\p{N}']+/gu) ?? [];

/** Share of the closing text's words already said: above it, a repeat. */
const REPEAT_SHARE = 0.8;

/**
 * The speech a run wrote out instead of saying, if it ended on that. Even when
 * `NO_REPLY` follows it: the model writes that after speech it means to have
 * said (live: "[face=happy] Waaah! A star stamp! ☆ … NO_REPLY" to Sensei).
 * Handed back once, they can still choose to say nothing. Not when it repeats
 * what the run already said with a tool: Gemma 4 echoes its `speak` in the
 * closing text, and handed back, that line was said twice (live: Arona).
 */
export function unsaidSpeech(messages: readonly unknown[]): string | undefined {
  const text = closingText(messages);
  if (!text || !SPEECH_MARKUP.test(text)) return undefined;
  const words = wordsOf(text);
  const said = new Set(saidInRun(messages).flatMap(wordsOf));
  const repeated = words.filter((word) => said.has(word)).length;
  return words.length && repeated / words.length >= REPEAT_SHARE
    ? undefined
    : text;
}

/**
 * The note a run's messages end on: the text of its last assistant message,
 * without `NO_REPLY`, cut to a line's length. None when that is empty or is
 * speech that was never said.
 */
export function noteOf(messages: readonly unknown[]): string | undefined {
  const note = closingText(messages);
  // `"NO_REPLY"` in quotes leaves only the quotes: nothing to note.
  if (!note || !/[\p{L}\p{N}]/u.test(note) || SPEECH_MARKUP.test(note))
    return undefined;
  return note.length > NOTE_CHARS
    ? `${note.slice(0, NOTE_CHARS - 1).trimEnd()}…`
    : note;
}

/**
 * Keeps a note with the activity `taskId`: another activity's notes go, since
 * they went with its log row when it ended; the same run's note is replaced.
 */
export async function keepNote(
  store: NotesStore,
  agentId: string,
  taskId: string,
  note: TurnNote,
): Promise<void> {
  const kept = await store.lookup(agentId);
  const notes = kept?.taskId === taskId ? kept.notes : [];
  await store.register(agentId, {
    taskId,
    notes: [...notes.filter((old) => old.runId !== note.runId), note],
  });
}

/** The run's note gone: its retry ended with nothing to note. */
export async function dropNote(
  store: NotesStore,
  agentId: string,
  runId: string,
): Promise<void> {
  const kept = await store.lookup(agentId);
  if (!kept?.notes.some((note) => note.runId === runId)) return;
  await store.register(agentId, {
    ...kept,
    notes: kept.notes.filter((note) => note.runId !== runId),
  });
}

/** Their notes in the activity `taskId`, oldest first. */
export async function notesOf(
  store: NotesStore,
  agentId: string,
  taskId: string,
): Promise<readonly TurnNote[]> {
  const kept = await store.lookup(agentId);
  return kept?.taskId === taskId ? kept.notes : [];
}

/**
 * The notes that fit in `maxTokens`, oldest first: the first, which says how it
 * started, then the newest; a gap between them is left unsaid.
 */
export function notesWithin<T extends { readonly text: string }>(
  notes: readonly T[],
  maxTokens: number,
  cost: (note: T) => number,
): T[] {
  if (!notes.length) return [];
  const [first, ...rest] = notes;
  let room = maxTokens - cost(first);
  if (room < 0)
    return [notes[notes.length - 1]].filter((n) => cost(n) <= maxTokens);
  const newest: T[] = [];
  for (const note of [...rest].reverse()) {
    const size = cost(note);
    if (size > room) break;
    newest.unshift(note);
    room -= size;
  }
  return [first, ...newest];
}
