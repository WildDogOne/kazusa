import type { BrainCall } from "@kazusa/client";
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

/** The speech part of `TYPED_CALL`: what `unsaidSpeech` hands back as unsaid. */
const SPEECH_MARKUP =
  /\[(?:face|sticker)\s*=|`(?:speak|send_message)`|\b(?:speak|send_message)[({]|<\|?[\w"]*\|>/u;

/**
 * A tool call written into the closing text instead of made: a face or sticker
 * tag, a tool's name with its arguments, or the model's own control tokens.
 * What they meant to say or do never happened, and it isn't a note.
 */
const TYPED_CALL =
  /\[(?:face|sticker)\s*=|`(?:speak|send_message)`|\b(?:speak|send_message|start_task|delay_task)[({]|"(?:speak|send_message|start_task|delay_task)"\s*:|<\|?[\w"]*\|>/u;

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
  return text ? withoutSilent(text).replace(/\s+/g, " ") : undefined;
}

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

/** Tools that do send word to someone away. */
const SENDING = new Set(["send_message", "create_group"]);

/**
 * Speech that says they sent word: "I sent it", "I'll text her now", "I've
 * informed them", an acted-out "_sending the data burst_", a bare "Sent!".
 * Live: Arona told Sensei she sent the Foreclosure Task Force the fuel news,
 * "_I press the icon, sending the data burst toward Abydos_ There! Sent!", and
 * never called `send_message`.
 */
const CLAIMS_SENT = [
  /\bI(?:'ve|'ll|'m| have| will| am| just| already)?\s+(?:just\s+|already\s+|now\s+)?(?:sent|send(?:ing)?|texted|text(?:ing)?|messaged|messaging|emailed|forwarded|notified|informed|transmitted|let\s+(?:them|her|him|everyone)\s+know)\b/iu,
  /\*[^*]*\b(?:sends?|sending|sent|texts?|texting|transmit(?:s|ting|ted)?|transmission)\b[^*]*\*/iu,
  /(?:^|[\s.!?✧♩~])(?:message\s+)?sent\s*[!.✧♩~]/iu,
  // Announced or passive, as Plana put it: "Sending the direct DM to the
  // Abydos Principal now", "The message has been dispatched".
  /\b(?:message|dm|text|transmission|report|word|data|packets?|confirmation|notice)s?\s+(?:has|have|was|were|is|are)\s+(?:been\s+|now\s+|successfully\s+)*(?:sent|dispatched|delivered|routed|transmitted|forwarded)\b/iu,
  /\b(?:sending|dispatching|transmitting|forwarding)\s+(?:the|a|an|our|my|this|that)\s+(?:[\w-]+\s+){0,3}(?:message|dm|text|transmission|report|notice|confirmation)\b/iu,
  /\bdispatched\b/iu,
];

/** The run's last stretch, since its last prompt: its tool calls. */
function callsInRun(
  messages: readonly unknown[],
): { readonly name: string; readonly arguments: unknown }[] {
  let calls: { name: string; arguments: unknown }[] = [];
  for (const message of messages) {
    if (typeof message !== "object" || message === null) continue;
    const { role, content } = message as { role?: unknown; content?: unknown };
    if (role === "user") calls = [];
    if (role !== "assistant" || !Array.isArray(content)) continue;
    for (const block of content as unknown[]) {
      if (typeof block !== "object" || block === null) continue;
      const call = block as {
        type?: unknown;
        name?: unknown;
        arguments?: unknown;
      };
      if (call.type === "toolCall" && typeof call.name === "string")
        calls.push({ name: call.name, arguments: call.arguments });
    }
  }
  return calls;
}

/**
 * What they said aloud that claims they sent someone word, when the run sent
 * nothing (no `send_message`, no `create_group`): handed back once, so they
 * send it for real or let it go.
 */
export function claimedSend(messages: readonly unknown[]): string | undefined {
  const calls = callsInRun(messages);
  if (calls.some((call) => SENDING.has(call.name))) return undefined;
  for (const call of calls) {
    if (call.name !== "speak") continue;
    const text = (call.arguments as { text?: unknown } | undefined)?.text;
    if (
      typeof text === "string" &&
      CLAIMS_SENT.some((claim) => claim.test(text))
    )
      return text;
  }
  return undefined;
}

/** Whether a run ended on a tool call it typed out and never made. */
export const endedOnTypedCall = (messages: readonly unknown[]): boolean =>
  TYPED_CALL.test(closingText(messages) ?? "");

/** Text without the word that only tells the host there's nothing to send. */
export const withoutSilent = (text: string): string =>
  text.replace(SILENT, "").trim();

/** What a run's closing text was; nothing when it wrote none. */
export function closingOf(text: string): BrainCall["closing"] {
  if (!text.trim()) return undefined;
  if (TYPED_CALL.test(text)) return "typed";
  return /[\p{L}\p{N}]/u.test(withoutSilent(text)) ? "note" : "silent";
}

/**
 * The note a run's messages end on: the text of its last assistant message,
 * without `NO_REPLY`, cut to a line's length. None when that is empty or is
 * speech that was never said.
 */
export function noteOf(messages: readonly unknown[]): string | undefined {
  const note = closingText(messages);
  // `"NO_REPLY"` in quotes leaves only the quotes: nothing to note.
  if (!note || !/[\p{L}\p{N}]/u.test(note) || TYPED_CALL.test(note))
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
