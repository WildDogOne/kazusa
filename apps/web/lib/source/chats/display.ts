import type { ChatMessage } from "@kazusa/client";
import { type EntityRef } from "../../state/entity-ref";
import { formatTalkTitle, type TalkTitleLabels } from "./talk-title";
import type { ChatInfo } from "./types";

type NameOf = (id: string) => string;

/** "Airi, Natsu, Yoshimi +2". */
export function listNames(names: readonly string[], max = 3): string {
  const shown = names.slice(0, max);
  const rest = names.length - shown.length;
  return rest > 0 ? `${shown.join(", ")} +${rest}` : shown.join(", ");
}

/**
 * Who "you" are in a chat: the person themselves in their console with the
 * system agent, and the character they play everywhere else.
 */
export function selfIn(
  chat: { readonly members: readonly string[] },
  player: string,
  operator: string,
): string {
  return operator && chat.members.includes(operator) ? operator : player;
}

/**
 * The player's own direct chat: one other voice, so it needs no names. A direct
 * chat between two others, read from outside, has two.
 */
export function isOneOnOne(chat: ChatInfo, userId: string): boolean {
  return (
    chat.type === "direct" &&
    chat.members.filter((id) => id !== userId).length <= 1
  );
}

export interface ChatTitleLabels extends TalkTitleLabels {
  readonly justYou: string;
}

/**
 * The server titles an untitled chat by the first other member's id (a direct
 * chat always, a huddle usually), so those are named from their members.
 */
export function chatTitle(
  chat: ChatInfo,
  userId: string,
  nameOf: NameOf,
  labels: ChatTitleLabels,
): string {
  const others = chat.members.filter((id) => id !== userId);
  if (chat.name && !chat.members.includes(chat.name)) {
    return chat.type === "huddle"
      ? formatTalkTitle(chat.name, labels)
      : chat.name;
  }
  if (chat.type === "direct" && others.length > 1)
    return others.map(nameOf).join(" & ");
  if (chat.type === "direct") return others[0] ? nameOf(others[0]) : chat.name;
  return listNames(others.map(nameOf)) || labels.justYou;
}

/**
 * What the inspector shows for an open chat: the partner of a direct chat (or
 * of a talk in person not started yet), otherwise the chat itself (members, and
 * a huddle's place), a draft group included.
 */
export function chatSubject(chat: ChatInfo, userId: string): EntityRef | null {
  const others = chat.members.filter((id) => id !== userId);
  if (isOneOnOne(chat, userId) || (chat.draft && others.length === 1)) {
    if (!others[0]) return null;
    // Someone deleted has nothing to show but the chat.
    if (!chat.gone?.[others[0]]) return { kind: "character", id: others[0] };
  }
  return { kind: "chat", id: chat.id };
}

/**
 * Opens a chat and points the inspector at its subject in one URL change, so
 * the inspector never shows the previous selection beside the new chat.
 */
export function openChatPatch(
  chat: ChatInfo,
  userId: string,
): { view: string; "chats.id": string; sel?: EntityRef } {
  const subject = chatSubject(chat, userId);
  return {
    view: "chats",
    "chats.id": chat.id,
    ...(subject ? { sel: subject } : {}),
  };
}

/**
 * An action is stored in third person without its subject ("leans back. She
 * sips her tea."); the UI supplies the name. Tolerates a model that wraps it in
 * roleplay asterisks or names itself anyway, so the subject never doubles.
 * `rest` keeps its separator: " leans back", "'s tea goes cold".
 */
export function actionLine(
  name: string,
  text: string,
  senderName?: string,
): { subject: string; rest: string } {
  const body = text.replace(/\*+/g, "").trim();
  const lower = body.toLowerCase();
  // A compact label can differ from the name already written in the action.
  const names = senderName ? [senderName, name] : [name];
  const named = names
    .flatMap((one) => [one, ...one.split(" ")])
    .find(
      (part) =>
        part.length > 0 &&
        lower.startsWith(part.toLowerCase()) &&
        !/[\p{L}\p{N}]/u.test(body.charAt(part.length)),
    );
  return named
    ? { subject: body.slice(0, named.length), rest: body.slice(named.length) }
    : { subject: name, rest: ` ${body}` };
}

export interface MessagePreviewLabels {
  readonly sticker: string;
  readonly picture: string;
  readonly voice: string;
  readonly you: (text: string) => string;
  readonly sender: (name: string, text: string) => string;
}

/** The chat list's one-line preview: who said it when that isn't obvious. */
export function messagePreview(
  message: Pick<ChatMessage, "text" | "type"> &
    Partial<Pick<ChatMessage, "senderId" | "senderName">>,
  chat: ChatInfo,
  userId: string,
  nameOf: NameOf,
  labels: MessagePreviewLabels,
): string {
  if (!message.senderId) return message.text;
  const name = nameOf(message.senderId) || message.senderName || "";
  if (message.type === "action") {
    // Third person even for the player: "You leans back" would not parse.
    const line = actionLine(name, message.text);
    return line.subject + line.rest;
  }
  // A sticker's or picture's text describes it; a preview just says what it is.
  const text =
    message.type === "sticker"
      ? labels.sticker
      : message.type === "picture"
        ? labels.picture
        : // Nor what a voice message says: that is for whoever plays it.
          message.type === "voice"
          ? labels.voice
          : message.text;
  if (message.senderId === userId) return labels.you(text);
  if (isOneOnOne(chat, userId)) return text;
  return labels.sender(name, text);
}

/**
 * Where something of the player's stands: sent, or taken in by every character
 * it reached (read in a text chat, observed face to face).
 */
export interface Receipt {
  readonly read: boolean;
  /** Who has taken it in so far, first first. */
  readonly readers: readonly string[];
  /** How many characters it reached. */
  readonly total: number;
  /** When the last of them took it in (sim time), once all have. */
  readonly readAt?: number;
}

/** Undefined where there are no receipts: said only to people. */
export function messageReceipt(
  message: Pick<ChatMessage, "receipts">,
): Receipt | undefined {
  const receipts = message.receipts;
  if (!receipts?.length) return undefined;
  const read = receipts
    .flatMap((receipt) =>
      receipt.readAt === undefined ? [] : [{ ...receipt, at: receipt.readAt }],
    )
    .sort((a, b) => a.at - b.at);
  const all = read.length === receipts.length;
  return {
    read: all,
    readers: read.map((receipt) => receipt.id),
    total: receipts.length,
    ...(all ? { readAt: read.at(-1)?.at } : {}),
  };
}

export interface ReceiptLabels {
  readonly sent: string;
  readonly notObservedYet: string;
  readonly readAt: (time: string) => string;
  readonly observedByAt: (names: string, time: string) => string;
  readonly readByEveryoneAt: (time: string) => string;
  readonly observedByEveryoneAt: (time: string) => string;
  readonly readBySome: (names: string, read: number, total: number) => string;
  readonly observedBySome: (
    names: string,
    read: number,
    total: number,
  ) => string;
}

/**
 * "Read 14:32", "Read by Airi · 1 of 3" or "Sent"; face to face, "Observed by
 * Airi 14:32", "Observed by everyone 14:32" or "Not observed yet".
 */
export function receiptLabel(
  receipt: Receipt,
  nameOf: NameOf,
  formatTime: (at: number) => string,
  inPerson: boolean,
  labels: ReceiptLabels,
): string {
  const names = listNames(receipt.readers.map(nameOf));
  if (receipt.read && receipt.readAt !== undefined) {
    const at = formatTime(receipt.readAt);
    if (receipt.total > 1)
      return inPerson
        ? labels.observedByEveryoneAt(at)
        : labels.readByEveryoneAt(at);
    return inPerson ? labels.observedByAt(names, at) : labels.readAt(at);
  }
  if (!receipt.readers.length)
    return inPerson ? labels.notObservedYet : labels.sent;
  return inPerson
    ? labels.observedBySome(names, receipt.readers.length, receipt.total)
    : labels.readBySome(names, receipt.readers.length, receipt.total);
}
