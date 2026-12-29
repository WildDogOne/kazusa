import { create } from "zustand";
import type { Chat, TypingStreamEvent } from "@kazusa/client";

export type ConnectionStatus = "connecting" | "open" | "error";
export interface Typist {
  readonly senderId: string;
  readonly senderName: string;
  readonly mode: TypingStreamEvent["mode"];
  /** It is a voice message they are composing. */
  readonly recording?: boolean;
  readonly expiresAt?: number;
  /** The line being said aloud, and when (a scene opened mid-line shows it). */
  readonly speech?: TypingStreamEvent["speech"];
}

export interface RealtimeState {
  readonly status: ConnectionStatus;
  readonly typingByChat: Readonly<Record<string, readonly Typist[]>>;
  readonly unreadByChat: Readonly<Record<string, number>>;
  readonly activeChat: string | null;
}

export const useRealtimeStore = create<RealtimeState>()(() => ({
  status: "connecting",
  typingByChat: {},
  unreadByChat: {},
  activeChat: null,
}));

export function setStatus(status: ConnectionStatus): void {
  useRealtimeStore.setState({ status });
}

/**
 * Badges outlast the page: per player, how many lines each chat has unread and
 * the newest line seen in it are kept in the browser, so a reload, a restart of
 * the world or texts that came while the page was shut still show.
 */
interface SavedUnread {
  readonly unread: Record<string, number>;
  readonly seen: Record<string, number>;
}
let savedKey: string | null = null;
let seenByChat: Record<string, number> = {};
let latestByChat: Record<string, number> = {};
/** Nothing saved yet: what is there now counts as seen, not as unread. */
let baseline = false;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function numbers(value: unknown): Record<string, number> {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number",
    ),
  );
}

function save(): void {
  if (!savedKey) return;
  const saved: SavedUnread = {
    unread: { ...useRealtimeStore.getState().unreadByChat },
    seen: seenByChat,
  };
  try {
    storage()?.setItem(savedKey, JSON.stringify(saved));
  } catch {
    // A full or refused store only costs the badges after a reload.
  }
}

/** The badges saved for this player, read again when the stream (re)opens. */
export function loadUnread(playerId: string): void {
  savedKey = `kazusa.unread.${playerId}`;
  let saved: unknown;
  try {
    saved = JSON.parse(storage()?.getItem(savedKey) ?? "null");
  } catch {
    saved = null;
  }
  const record =
    typeof saved === "object" && saved !== null
      ? (saved as Partial<Record<keyof SavedUnread, unknown>>)
      : null;
  baseline = record === null;
  seenByChat = numbers(record?.seen);
  latestByChat = {};
  useRealtimeStore.setState({ unreadByChat: numbers(record?.unread) });
}

/** On screen and looked at: a chat open in a hidden tab reads nothing. */
function reading(chatId: string, activeChat: string | null): boolean {
  return (
    activeChat === chatId &&
    (typeof document === "undefined" || document.visibilityState === "visible")
  );
}

function markSeen(chatId: string): void {
  const latest = latestByChat[chatId];
  if (latest !== undefined && latest > (seenByChat[chatId] ?? -Infinity))
    seenByChat = { ...seenByChat, [chatId]: latest };
}

function withoutUnread(
  unreadByChat: Readonly<Record<string, number>>,
  chatId: string,
): Readonly<Record<string, number>> {
  if (!unreadByChat[chatId]) return unreadByChat;
  const rest = { ...unreadByChat };
  delete rest[chatId];
  return rest;
}

export function setActiveChat(activeChat: string | null): void {
  useRealtimeStore.setState((state) => {
    if (!activeChat || !reading(activeChat, activeChat)) return { activeChat };
    markSeen(activeChat);
    return {
      activeChat,
      unreadByChat: withoutUnread(state.unreadByChat, activeChat),
    };
  });
  save();
}

/** The tab shown again: the chat open in it is read now. */
export function seeActiveChat(): void {
  const { activeChat, unreadByChat } = useRealtimeStore.getState();
  if (!activeChat || !reading(activeChat, activeChat)) return;
  markSeen(activeChat);
  const next = withoutUnread(unreadByChat, activeChat);
  if (next !== unreadByChat) useRealtimeStore.setState({ unreadByChat: next });
  save();
}

export function receiveMessage(
  chatId: string,
  incoming: boolean,
  sequence?: number,
): void {
  if (sequence !== undefined && sequence > (latestByChat[chatId] ?? -Infinity))
    latestByChat = { ...latestByChat, [chatId]: sequence };
  useRealtimeStore.setState((state) => {
    if (!incoming || reading(chatId, state.activeChat)) {
      markSeen(chatId);
      return state;
    }
    return {
      unreadByChat: {
        ...state.unreadByChat,
        [chatId]: (state.unreadByChat[chatId] ?? 0) + 1,
      },
    };
  });
  save();
}

/**
 * The chat list as the world has it, against what was seen: a chat whose newest
 * line is someone else's and came after the last one seen is unread (at least
 * one line; how many came while away isn't known). A newest line of the
 * player's own, said elsewhere, counts as seen.
 */
export function reconcileUnread(
  chats: readonly Pick<Chat, "id" | "lastMessage">[],
  selfIds: readonly string[],
): void {
  useRealtimeStore.setState((state) => {
    let unreadByChat = state.unreadByChat;
    for (const chat of chats) {
      const last = chat.lastMessage;
      if (!last) continue;
      if (last.sequence > (latestByChat[chat.id] ?? -Infinity))
        latestByChat = { ...latestByChat, [chat.id]: last.sequence };
      if (last.sequence <= (seenByChat[chat.id] ?? -Infinity)) continue;
      const own =
        last.senderId === undefined || selfIds.includes(last.senderId);
      if (baseline || own || reading(chat.id, state.activeChat)) {
        markSeen(chat.id);
        unreadByChat = withoutUnread(unreadByChat, chat.id);
      } else if (!unreadByChat[chat.id]) {
        unreadByChat = { ...unreadByChat, [chat.id]: 1 };
      }
    }
    baseline = false;
    return unreadByChat === state.unreadByChat ? state : { unreadByChat };
  });
  save();
}

export function clearTyping(): void {
  useRealtimeStore.setState((state) =>
    Object.keys(state.typingByChat).length ? { typingByChat: {} } : state,
  );
}

export function clearTypist(chatId: string, senderId: string): void {
  useRealtimeStore.setState((state) => {
    const list = state.typingByChat[chatId];
    if (!list?.some((t) => t.senderId === senderId)) return state;
    const typingByChat = { ...state.typingByChat };
    const retained = list.filter((t) => t.senderId !== senderId);
    if (retained.length) typingByChat[chatId] = retained;
    else delete typingByChat[chatId];
    return { typingByChat };
  });
}

export function applyTyping(event: TypingStreamEvent): void {
  if (!event.isTyping) {
    clearTypist(event.chatId, event.senderId);
    return;
  }
  useRealtimeStore.setState((state) => ({
    typingByChat: {
      ...state.typingByChat,
      [event.chatId]: [
        ...(state.typingByChat[event.chatId] ?? []).filter(
          (t) => t.senderId !== event.senderId,
        ),
        {
          senderId: event.senderId,
          senderName: event.senderName,
          mode: event.mode,
          ...(event.recording ? { recording: true } : {}),
          expiresAt: event.expiresAt,
          ...(event.speech ? { speech: event.speech } : {}),
        },
      ],
    },
  }));
}

export function retainMembers(
  chats: readonly Pick<Chat, "id" | "members">[],
): void {
  useRealtimeStore.setState((state) => {
    const typingByChat = { ...state.typingByChat };
    let changed = false;
    for (const chat of chats) {
      const list = typingByChat[chat.id];
      if (!list) continue;
      const retained = list.filter((t) => chat.members.includes(t.senderId));
      if (retained.length !== list.length) {
        if (retained.length) typingByChat[chat.id] = retained;
        else delete typingByChat[chat.id];
        changed = true;
      }
    }
    return changed ? { typingByChat } : state;
  });
}

export function expireTyping(now: number): void {
  useRealtimeStore.setState((state) => {
    const typingByChat = { ...state.typingByChat };
    let changed = false;
    for (const [id, list] of Object.entries(typingByChat)) {
      const alive = list.filter(
        (t) => t.expiresAt === undefined || t.expiresAt > now,
      );
      if (alive.length === list.length) continue;
      changed = true;
      if (alive.length) typingByChat[id] = alive;
      else delete typingByChat[id];
    }
    return changed ? { typingByChat } : state;
  });
}

const NO_TYPISTS: readonly Typist[] = [];
export function useTyping(chatId: string): readonly Typist[] {
  return useRealtimeStore((state) => state.typingByChat[chatId] ?? NO_TYPISTS);
}
