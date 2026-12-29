"use client";
import { useCharacters } from "./use-characters";

import { useCallback, useMemo } from "react";
import useSWR, { useSWRConfig } from "swr";
import useSWRInfinite from "swr/infinite";
import { useTranslations } from "use-intl";
import type {
  MessagesResponse,
  ObservedChat,
  ObservedChatsResponse,
} from "@kazusa/client";
import { usePagedMessages, sortChats } from "@/hooks/use-chats";
import { chatTitle } from "@/lib/source/chats/display";
import { messagesKeyGetter } from "@/lib/source/chats/pagination";
import { revalidateObservedLists } from "@/lib/source/observe/cache";
import {
  OBSERVED_MESSAGES_KEY,
  fetchObservedChat,
  fetchObservedHuddles,
  fetchObservedMessages,
  fetchObservedTexts,
  observedChatKey,
  observedHuddlesKey,
  observedTextsKeyGetter,
  textsFilterKey,
  type ObservedTextsFilter,
} from "@/lib/source/observe/http";
import { useSources } from "@/lib/source/provider";
import { syncSceneMembers } from "@/lib/live/scene-state";

/**
 * The stream keeps these lists current, so a component mounting later reads
 * what is cached rather than asking again.
 */
const KEPT_BY_STREAM = {
  revalidateOnFocus: false,
  revalidateIfStale: false,
} as const;

/** Chats titled for display, as the player reads them. */
function useTitled(chats: readonly ObservedChat[]): ObservedChat[] {
  const t = useTranslations("chats.display");
  const { player, operator } = useSources();
  const { byId: charactersById } = useCharacters();
  return useMemo(() => {
    // The operator talks to characters too, and isn't on the roster.
    const nameIn = (chat: ObservedChat) => (id: string) =>
      charactersById.get(id)?.name ??
      (id === operator.id ? operator.name : undefined) ??
      chat.gone?.[id] ??
      id;
    const titleLabels = {
      justYou: t("justYou"),
      talkingAt: (place: string) => t("talkingAt", { place }),
      onTheWayTo: (place: string) => t("onTheWayTo", { place }),
    };
    return chats.map((chat) => ({
      ...chat,
      name: chatTitle(chat, player.id, nameIn(chat), titleLabels),
    }));
  }, [chats, charactersById, player.id, operator.id, operator.name, t]);
}

/**
 * The one read path for chats the player isn't in. Reads nothing in the world
 * and changes nothing; when the Player lens comes, redaction belongs here.
 */
export function useCanObserve(): boolean {
  const { resolved } = useSources();
  return resolved.observe === "live";
}

/** Talks face to face going on now that the player isn't in. */
function useObservedHuddles() {
  const live = useCanObserve();
  return useSWR<ObservedChatsResponse, Error>(
    live ? observedHuddlesKey() : null,
    () => fetchObservedHuddles(),
    {
      ...KEPT_BY_STREAM,
      // Others' huddles: an ended one has nobody left in its scene.
      onSuccess: ({ chats }) => syncSceneMembers(chats),
    },
  );
}

const NO_CHATS: readonly ObservedChat[] = [];

/**
 * Others' text chats, newest first, a page at a time; `null` reads none. The
 * filter is applied by the server, so a page is full of matches.
 */
export function useObservedTexts(filter: ObservedTextsFilter | null) {
  const live = useCanObserve();
  const key = live && filter ? textsFilterKey(filter) : null;
  const { data, error, isLoading, isValidating, size, setSize, mutate } =
    useSWRInfinite<ObservedChatsResponse, Error>(
      observedTextsKeyGetter(key),
      ([, , filterKey, before]: readonly [
        string,
        string,
        string,
        string | null,
      ]) => fetchObservedTexts(filterKey, before),
      { ...KEPT_BY_STREAM, revalidateFirstPage: false },
    );
  const raw = useMemo(() => {
    if (!data) return NO_CHATS;
    // A chat a line moved up is in the first page; a page read before that
    // may still hold it.
    const seen = new Set<string>();
    return data
      .flatMap((page) => page.chats)
      .filter((chat) => !seen.has(chat.id) && Boolean(seen.add(chat.id)));
  }, [data]);
  const chats = useTitled(raw);
  const hasMore = Boolean(data?.at(-1)?.hasMore);
  const isLoadingMore =
    isValidating && Boolean(data) && size > (data?.length ?? 0);
  const loadMore = useCallback(() => {
    if (hasMore && !isLoadingMore) void setSize((current) => current + 1);
  }, [hasMore, isLoadingMore, setSize]);
  return {
    chats,
    error,
    isLoading,
    isLoadingMore,
    hasMore,
    loadMore,
    reload: mutate,
  };
}

/**
 * Chats the player isn't in that this tab keeps: the talks going on now and the
 * newest text chats (as many pages as were read), newest first, titled for
 * display. A talk that ended is read by id (`useObservedChat`).
 */
export function useObservedChats() {
  const available = useCanObserve();
  const { cache, mutate } = useSWRConfig();
  const huddles = useObservedHuddles();
  const texts = useObservedTexts({});
  const titledHuddles = useTitled(huddles.data?.chats ?? NO_CHATS);
  const chats = useMemo(
    () => sortChats([...texts.chats, ...titledHuddles]),
    [texts.chats, titledHuddles],
  );
  const reload = useCallback(
    () => revalidateObservedLists(cache, mutate),
    [cache, mutate],
  );
  return {
    chats,
    error: huddles.error ?? texts.error,
    isLoading: huddles.isLoading || texts.isLoading,
    reload,
    available,
  };
}

/**
 * One observed chat by id: from the lists this tab keeps, or read alone (a talk
 * that ended, an older text chat a link points at).
 */
export function useObservedChat(id: string | null | undefined) {
  const { chats, isLoading, available } = useObservedChats();
  const listed = id ? chats.find((candidate) => candidate.id === id) : null;
  const alone = useSWR<ObservedChatsResponse, Error>(
    available && id && !listed && !isLoading ? observedChatKey(id) : null,
    async () => {
      const chat = await fetchObservedChat(id as string);
      return { chats: chat ? [chat] : [] };
    },
    KEPT_BY_STREAM,
  );
  const [read] = useTitled(alone.data?.chats ?? NO_CHATS);
  // Still finding out: the lists, or its own read, haven't landed. A read
  // that failed hasn't said the chat is gone; SWR tries it again.
  const reading =
    available && Boolean(id) && !listed && (isLoading || !alone.data);
  return { available, chat: listed ?? read ?? null, isLoading: reading };
}

export function useObservedMessages(chatId: string | null) {
  return usePagedMessages<MessagesResponse>(
    messagesKeyGetter(chatId, OBSERVED_MESSAGES_KEY),
    (id, before) => fetchObservedMessages({ chatId: id, before }),
  );
}
