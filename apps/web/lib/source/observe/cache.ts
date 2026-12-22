import type {
  ChatMessage,
  ObservedChat,
  ObservedChatsResponse,
} from "@kazusa/client";
import { unstable_serialize, type Cache, type ScopedMutator } from "swr";
import { syncSceneMembers } from "../../live/scene-state";
import {
  OBSERVED_CHATS_KEY,
  fetchObservedChat,
  observedChatKey,
  observedHuddlesKey,
  parseTextsFilterKey,
  textsFilterOfCacheKey,
  TEXTS_CACHE_PREFIX,
} from "./http";

type Pages = ObservedChatsResponse[];

const HUDDLES = unstable_serialize(observedHuddlesKey());
/** A chat's kind, from the chat when known, else from its id. */
const isHuddle = (chatId: string, chat?: ObservedChat | null) =>
  chat ? chat.type === "huddle" : chatId.startsWith("huddle:");

function textsKeys(cache: Cache<unknown>): string[] {
  return [...cache.keys()].filter((key) => key.startsWith(TEXTS_CACHE_PREFIX));
}

const PATCH_RETRY_MS = 250;
const PATCH_TRIES = 40;

/**
 * Changes what a cached list or chat holds. SWR drops a read that a change
 * lands during, so one being read is changed once its read lands (every change
 * here can be applied twice); one that holds nothing is left to its read.
 */
function patch<T>(
  cache: Cache<unknown>,
  mutate: ScopedMutator,
  key: string,
  update: (current: T | undefined) => T | undefined,
  tries = PATCH_TRIES,
): void {
  const state = cache.get(key);
  if (state?.isValidating) {
    if (tries > 0)
      setTimeout(
        () => patch(cache, mutate, key, update, tries - 1),
        PATCH_RETRY_MS,
      );
    return;
  }
  if (state?.data === undefined) return;
  void mutate<T>(key, update, { revalidate: false });
}

/** The server's filter (`matchesObserved`), for a chat that just moved up. */
export function matchesTextsFilter(chat: ObservedChat, key: string): boolean {
  const filter = parseTextsFilterKey(key);
  if (filter.kind && chat.type !== filter.kind) return false;
  if (filter.member && !chat.members.includes(filter.member)) return false;
  if (filter.anyOf && !chat.members.some((id) => filter.anyOf?.includes(id)))
    return false;
  const needle = filter.query?.trim().toLowerCase();
  if (!needle) return true;
  return (
    chat.name.toLowerCase().includes(needle) ||
    Boolean(chat.lastMessage?.text.toLowerCase().includes(needle)) ||
    chat.members.some(
      (id) => id.toLowerCase().includes(needle) || filter.named?.includes(id),
    )
  );
}

function withLine(chat: ObservedChat, message: ChatMessage): ObservedChat {
  if ((chat.lastMessage?.sequence ?? 0) > message.sequence) return chat;
  return {
    ...chat,
    lastMessage: {
      text: message.text,
      timestamp: message.timestamp,
      sequence: message.sequence,
      senderId: message.senderId,
      senderName: message.senderName,
      ...(message.type ? { type: message.type } : {}),
    },
  };
}

/** What this tab holds of a chat, from any list or its own read. */
function cached(cache: Cache<unknown>, chatId: string): ObservedChat | null {
  const lists = [
    cache.get(HUDDLES)?.data as ObservedChatsResponse | undefined,
    cache.get(unstable_serialize(observedChatKey(chatId)))?.data as
      ObservedChatsResponse | undefined,
    ...textsKeys(cache).flatMap(
      (key) => (cache.get(key)?.data as Pages | undefined) ?? [],
    ),
  ];
  for (const list of lists) {
    const chat = list?.chats.find((candidate) => candidate.id === chatId);
    if (chat) return chat;
  }
  return null;
}

/**
 * Newest first: a chat with a new line leaves its page for the top of the
 * first. One the list didn't hold joins it there when it belongs; the cursors
 * the pages were read with still hold, since nothing moves down.
 */
function moveToTop(
  pages: Pages | undefined,
  chat: ObservedChat,
  belongs: boolean,
): Pages | undefined {
  if (!pages?.length) return pages;
  let found = false;
  const rest = pages.map((page) => {
    if (!page.chats.some((c) => c.id === chat.id)) return page;
    found = true;
    return { ...page, chats: page.chats.filter((c) => c.id !== chat.id) };
  });
  if (!found && !belongs) return pages;
  const [first, ...others] = rest;
  return [{ ...first, chats: [chat, ...first.chats] }, ...others];
}

/**
 * A chat as just read, keeping a newer line the stream brought while the read
 * was out: the read decides who is in it, its title and whether it ended.
 */
function keepNewerLine(read: ObservedChat, held?: ObservedChat): ObservedChat {
  return held &&
    (held.lastMessage?.sequence ?? 0) > (read.lastMessage?.sequence ?? 0)
    ? { ...read, lastMessage: held.lastMessage }
    : read;
}

function replaceIn(
  list: ObservedChatsResponse | undefined,
  chat: ObservedChat,
  add: boolean,
): ObservedChatsResponse | undefined {
  if (!list) return list;
  if (list.chats.some((c) => c.id === chat.id))
    return {
      ...list,
      chats: list.chats.map((c) =>
        c.id === chat.id ? keepNewerLine(chat, c) : c,
      ),
    };
  return add ? { ...list, chats: [...list.chats, chat] } : list;
}

function removeFrom<T extends ObservedChatsResponse | undefined>(
  list: T,
  chatId: string,
): T {
  if (!list?.chats.some((c) => c.id === chatId)) return list;
  return { ...list, chats: list.chats.filter((c) => c.id !== chatId) };
}

/**
 * A line in a chat the player isn't in: each list holding it shows it first
 * with that line, and a chat new to a list is read once, by id, to join it.
 */
export async function applyObservedMessage(
  cache: Cache<unknown>,
  mutate: ScopedMutator,
  chatId: string,
  message: ChatMessage,
): Promise<void> {
  const held = cached(cache, chatId);
  const texts = textsKeys(cache);
  // Nothing to put it in: no list of its kind is kept.
  if (
    !held &&
    (isHuddle(chatId) ? !cache.get(HUDDLES)?.data : texts.length === 0)
  )
    return;
  const known = held ?? (await fetchObservedChat(chatId));
  if (!known) return;
  const chat = withLine(known, message);
  const own = unstable_serialize(observedChatKey(chatId));
  patch<ObservedChatsResponse>(cache, mutate, own, (current) =>
    replaceIn(current, chat, false),
  );
  if (isHuddle(chatId, chat)) {
    if (!chat.ended)
      patch<ObservedChatsResponse>(cache, mutate, HUDDLES, (current) =>
        replaceIn(current, chat, true),
      );
    return;
  }
  for (const key of texts)
    patch<Pages>(cache, mutate, key, (pages) =>
      moveToTop(
        pages,
        chat,
        matchesTextsFilter(chat, textsFilterOfCacheKey(key) ?? ""),
      ),
    );
}

/**
 * A chat was made, renamed, or joined or left: read it alone and put it right
 * wherever it's held. A talk that ended leaves the talks going on; one the
 * player is now in leaves every list.
 */
export async function applyObservedChange(
  cache: Cache<unknown>,
  mutate: ScopedMutator,
  chatId: string,
): Promise<void> {
  const own = unstable_serialize(observedChatKey(chatId));
  const held = cached(cache, chatId);
  const texts = textsKeys(cache);
  if (
    !held &&
    (isHuddle(chatId) ? !cache.get(HUDDLES)?.data : texts.length === 0)
  )
    return;
  const chat = await fetchObservedChat(chatId);
  if (chat) syncSceneMembers([chat]);
  patch<ObservedChatsResponse>(cache, mutate, own, (current) =>
    chat ? { chats: [keepNewerLine(chat, current?.chats[0])] } : { chats: [] },
  );
  if (isHuddle(chatId, chat ?? held)) {
    patch<ObservedChatsResponse>(cache, mutate, HUDDLES, (current) =>
      chat && !chat.ended
        ? replaceIn(current, chat, true)
        : removeFrom(current, chatId),
    );
    return;
  }
  for (const key of texts)
    patch<Pages>(cache, mutate, key, (pages) =>
      pages?.map((page) =>
        chat
          ? (replaceIn(page, chat, false) ?? page)
          : removeFrom(page, chatId),
      ),
    );
}

const isObserved = (kind: "texts" | "id") => (key: unknown) =>
  Array.isArray(key) && key[0] === OBSERVED_CHATS_KEY && key[1] === kind;

/**
 * Read every list again, and every chat read alone: after a reconnect, or a
 * change of the player's. A list of pages reuses the pages it holds without
 * asking (`revalidateFirstPage: false`), so they are cleared first; it shows
 * what it had until the new read lands.
 */
export async function revalidateObservedLists(
  cache: Cache<unknown>,
  mutate: ScopedMutator,
): Promise<unknown> {
  await mutate(isObserved("texts"), undefined, { revalidate: false });
  return Promise.all([
    mutate(HUDDLES),
    // What a view shows stays shown while it is read again.
    mutate(isObserved("id")),
    ...textsKeys(cache).map((key) => mutate(key)),
  ]);
}
