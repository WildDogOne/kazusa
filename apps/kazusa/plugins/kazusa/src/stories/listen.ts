import { namesThem } from "../context-engine/decision-context.ts";
import { mediumOf } from "../messaging/chunks.ts";
import { heardAs } from "../messaging/conversations.ts";
import type { MessageStore } from "../messaging/message-database.ts";
import type { MessageDelivery } from "../messaging/messaging.ts";
import type { StateStore } from "../state.ts";
import type { Line } from "./stories.ts";

/**
 * What everyone said, saw and heard since they last looked back (memory.md
 * §7.8). The chats themselves are in the message store: all that is kept is how
 * far each character has looked back, and the rest is read again after a
 * restart.
 */

/** How far someone has looked back, by acceptance sequence. */
export interface Mark {
  readonly through: number;
  /** For everyone's: when the last pass was (sim). */
  readonly at?: number;
}
/** The mark that nobody has anything waiting before. */
const EVERYONE = "*";

export interface Heard {
  /** Lines nobody looked back on yet, by whose they are, oldest first. */
  readonly waiting: Map<string, Line[]>;
  /** How far each has looked back. */
  readonly marks: Map<string, number>;
  /** The last message read, once the marks are loaded. */
  read?: number;
}
export const nothingHeard = (): Heard => ({
  waiting: new Map(),
  marks: new Map(),
});

export interface ListenDeps {
  readonly heard: Heard;
  readonly marks: StateStore<Mark>;
  readonly messages: Pick<
    MessageStore,
    "since" | "lastSequence" | "chunkHolding" | "chunkLines"
  >;
  /** Whose stories are kept, now. */
  readonly characters: () => ReadonlySet<string>;
  readonly nameOf: (id: string) => string;
  /** Every name they answer to. */
  readonly namesOf: (id: string) => readonly string[];
  readonly placeName: (id: string) => string;
  /** Sim time. */
  readonly now: () => number;
}

/** Messages read at a time, so no pass holds the main thread for long. */
const BATCH = 200;
/** What was said this recently (sim) may not have been read yet. */
const SETTLE_MS = 10 * 60_000;
/**
 * With this switched off for longer (sim), begin again; and what someone still
 * couldn't look back on after it is let go, or it would wait forever.
 */
const STALE_MS = 48 * 3_600_000;
/** A line's words at most: enough to follow, and nobody fills a look alone. */
const LINE_CHARS = 220;
const NAME_CHARS = 40;
/** A chat this big is a public square, not a talk they are part of. */
const CROWD = 20;

const flat = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * A message as a line for each of `listeners` who said it or took it in, but
 * for those it passed by in a crowd. What all of them share is worked out
 * once.
 */
function linesOf(
  deps: ListenDeps,
  message: MessageDelivery,
  listeners: readonly string[],
): { readonly agentId: string; readonly line: Line }[] {
  const { sender, chatId, audience } = message;
  const words = flat(heardAs(message.params));
  if (!words || !listeners.length) return [];
  const unread = new Set(
    message.copies
      .filter((copy) => copy.role === "user" && copy.readAt === undefined)
      .map((copy) => copy.agentId),
  );
  const medium = mediumOf(chatId);
  const crowd = medium === "text" && audience.length > CROWD;
  const who = listeners.filter(
    (id) =>
      id === sender ||
      (!unread.has(id) && (!crowd || namesThem(words, deps.namesOf(id)))),
  );
  if (!who.length) return [];
  const speaker = `${flat(message.senderName).slice(0, NAME_CHARS)}${sender.startsWith("guest:") ? " (visitor)" : ""}`;
  const said = words.slice(0, LINE_CHARS);
  const held =
    medium === "in person"
      ? deps.messages.chunkHolding(message, { open: true })?.place
      : undefined;
  const place = held ? { placeId: held, place: deps.placeName(held) } : {};
  const members = crowd
    ? []
    : audience
        .filter((id) => !id.startsWith("guest:"))
        .map((id) => ({ id, name: deps.nameOf(id) }));
  return who.map((agentId) => ({
    agentId,
    line: {
      sequence: message.sequence,
      chatId,
      at: message.timestamp,
      own: agentId === sender,
      sender,
      senderName: message.senderName,
      text: `${agentId === sender ? "ME" : speaker}: ${said}`,
      medium,
      crowd,
      ...place,
      company: members.filter(({ id }) => id !== agentId),
    },
  }));
}

/**
 * Reads what was said since the last pass. Each message is read once, whoever
 * heard it. The first pass begins at the present, and so does one after days
 * with this switched off.
 */
export async function listen(deps: ListenDeps): Promise<void> {
  const { heard, marks, messages } = deps;
  const now = deps.now();
  if (heard.read === undefined) {
    const kept = await marks.entries();
    // Another registration of the plugin may have been first.
    if (heard.read !== undefined) return;
    for (const { key, value } of kept) heard.marks.set(key, value.through);
    const everyone = kept.find(({ key }) => key === EVERYONE)?.value;
    heard.read =
      everyone && (everyone.at ?? now) >= now - STALE_MS
        ? everyone.through
        : messages.lastSequence();
  }
  const characters = deps.characters();
  for (const id of heard.waiting.keys())
    if (!characters.has(id)) heard.waiting.delete(id);
  for (const message of messages.since(heard.read, BATCH)) {
    if (message.timestamp > now - SETTLE_MS) break;
    heard.read = message.sequence;
    const listeners = [
      ...new Set([message.sender, ...message.audience]),
    ].filter(
      (id) =>
        characters.has(id) && message.sequence > (heard.marks.get(id) ?? 0),
    );
    for (const { agentId, line } of linesOf(deps, message, listeners)) {
      const lines = heard.waiting.get(agentId) ?? [];
      lines.push(line);
      while (lines[0].at < line.at - STALE_MS) lines.shift();
      heard.waiting.set(agentId, lines);
    }
  }
  // Where reading begins after a restart: before the oldest line that waits.
  const through = Math.min(
    heard.read,
    ...[...heard.waiting.values()].map(([line]) => line.sequence - 1),
  );
  await marks.register(EVERYONE, { through, at: now });
}

/** They looked back on all that was said until here. */
export async function lookedThrough(
  { heard, marks }: Pick<ListenDeps, "heard" | "marks">,
  agentId: string,
  through: number,
): Promise<void> {
  heard.marks.set(agentId, through);
  const left = (heard.waiting.get(agentId) ?? []).filter(
    ({ sequence }) => sequence > through,
  );
  if (left.length) heard.waiting.set(agentId, left);
  else heard.waiting.delete(agentId);
  await marks.register(agentId, { through });
}
