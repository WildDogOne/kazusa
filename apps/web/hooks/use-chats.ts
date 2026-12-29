"use client";

import { useMemo } from "react";
import useSWR, { useSWRConfig } from "swr";
import useSWRInfinite from "swr/infinite";
import { useTranslations } from "use-intl";
import {
  fetchChats,
  fetchMessages,
  manageChat,
  sendMessage,
} from "@/lib/source/chats/http";
import {
  sendPicture,
  shrinkPicture,
  uploadSentPicture,
} from "@/lib/source/chats/pictures";
import { useAccess } from "@/hooks/use-access";
import { useCharacters } from "@/hooks/use-characters";
import { chatTitle, selfIn } from "@/lib/source/chats/display";
import { revalidateObservedLists } from "@/lib/source/observe/cache";
import { messagesKeyGetter } from "@/lib/source/chats/pagination";
import { useSources } from "@/lib/source/provider";
import { applySceneEvent, syncSceneMembers } from "@/lib/live/scene-state";
import {
  appendCachedMessage,
  chatsKey,
  updateChatPreview,
} from "@/lib/source/chats/cache";
import type {
  ChatMessage,
  ChatType,
  ChatsResponse,
  ManageChatPayload,
  MessagesResponse,
} from "@kazusa/client";
import type { Chat, ChatInfo, MessageType } from "@/lib/source/chats/types";

export function sortChats<T extends ChatInfo>(chats: T[]) {
  return [...chats].sort(
    (a, b) => (b.lastMessage?.sequence ?? 0) - (a.lastMessage?.sequence ?? 0),
  );
}

/**
 * The player's raw chat list, shared with setup polling and SSE updates. Each
 * accepted read (SSE `chats` refetches it) gives open scenes their members.
 */
export function useChatsResource() {
  return useSWR<ChatsResponse, Error, ReturnType<typeof chatsKey>>(
    chatsKey(),
    fetchChats,
    { onSuccess: ({ chats }) => syncSceneMembers(chats) },
  );
}

/** The player's chats, newest first, titled for display. */
export function useChats() {
  const t = useTranslations("chats.display");
  const { player, operator } = useSources();
  const { data, error, isLoading, mutate } = useChatsResource();
  const { byId } = useCharacters();
  const chats = useMemo(() => {
    const nameIn = (chat: ChatInfo) => (id: string) =>
      byId.get(id)?.name ??
      (id === operator.id ? operator.name : undefined) ??
      chat.gone?.[id] ??
      id;
    const titleLabels = {
      justYou: t("justYou"),
      talkingAt: (place: string) => t("talkingAt", { place }),
      onTheWayTo: (place: string) => t("onTheWayTo", { place }),
    };
    // The console is the person's own; every other chat the character's.
    return sortChats(
      (data?.chats ?? []).map((chat) => ({
        ...chat,
        name: chatTitle(
          chat,
          selfIn(chat, player.id, operator.id),
          nameIn(chat),
          titleLabels,
        ),
      })),
    );
  }, [data, byId, player.id, operator.id, operator.name, t]);

  return {
    chats,
    error,
    isLoading,
    reload: mutate,
  };
}

export function useMessages(chatId: string | null) {
  return usePagedMessages(messagesKeyGetter(chatId), (id, before) =>
    fetchMessages({ chatId: id, before }),
  );
}

/** Pages of one chat's history, merged and deduplicated, oldest first. */
export function usePagedMessages<T extends MessagesResponse>(
  getKey: ReturnType<typeof messagesKeyGetter>,
  fetchPage: (chatId: string, before: number | null) => Promise<T>,
) {
  const { data, error, isLoading, size, setSize, isValidating, mutate } =
    useSWRInfinite<T, Error, ReturnType<typeof messagesKeyGetter>>(
      getKey,
      ([, id, before]) => fetchPage(id, before),
      {
        revalidateFirstPage: true,
        revalidateOnFocus: false,
        // The latest page seeds an open scene with what it hasn't seen. Here,
        // not in the fetcher: SWR stores the pages right after this, so a
        // scene opening meanwhile reads them from the cache instead.
        onSuccess: (pages) => {
          const chatId = getKey(0, null)?.[1];
          const latest = pages[0];
          if (chatId && latest)
            applySceneEvent(chatId, {
              type: "history",
              messages: latest.messages,
              at: Date.now(),
            });
        },
      },
    );

  const messages = useMemo(() => {
    const seen = new Map<string, ChatMessage>();
    for (const page of data ?? []) {
      for (const message of page.messages) seen.set(message.id, message);
    }
    return [...seen.values()].sort((a, b) => a.sequence - b.sequence);
  }, [data]);

  const lastPage = data?.[data.length - 1];
  const hasMore = Boolean(
    lastPage?.hasMore && lastPage.nextCursor !== undefined,
  );
  const isLoadingOlder =
    size > 0 && data !== undefined && typeof data[size - 1] === "undefined";

  return {
    messages,
    error,
    isLoading,
    isValidating,
    hasMore,
    isLoadingOlder,
    loadOlder: () => setSize(size + 1),
    mutate,
  };
}

export function useChatActions() {
  const { player } = useSources();
  const { canPlay } = useAccess();
  const { cache, mutate } = useSWRConfig();

  async function send(
    chat: Chat,
    text: string,
    requestId: string,
    type?: MessageType,
  ) {
    if (!canPlay) {
      throw new Error("You do not have permission to send messages.");
    }
    return sendMessage(
      chat.draft
        ? {
            requestId,
            text,
            members: chat.members.filter((id) => id !== player.id),
            ...(chat.title ? { title: chat.title } : {}),

            // Face to face: it joins or starts a huddle where you stand.
            ...(chat.type === "huddle"
              ? { aloud: true, ...(type === "action" ? { type } : {}) }
              : {}),
          }
        : {
            requestId,
            text,
            sessionKey: chat.sessionKey,
            ...(type === "action" ? { type } : {}),
          },
    );
  }

  /**
   * A picture into a text chat: shrunk and uploaded, then described by the
   * picture model before it lands. `caption` only helps describe it.
   */
  async function sendPictureTo(
    chat: Chat,
    file: Blob,
    requestId: string,
    caption?: string,
  ) {
    if (!canPlay) {
      throw new Error("You do not have permission to send pictures.");
    }
    const picture = await uploadSentPicture(await shrinkPicture(file));
    return sendPicture({
      requestId,
      picture,
      ...(caption ? { caption } : {}),
      ...(chat.draft
        ? {
            members: chat.members.filter((id) => id !== player.id),
            ...(chat.title ? { title: chat.title } : {}),
          }
        : { sessionKey: chat.sessionKey }),
    });
  }

  function commitSentMessage(chatId: string, message: ChatMessage) {
    applySceneEvent(chatId, { type: "message", message, at: Date.now() });
    void appendCachedMessage(mutate, chatId, message);
    void mutate(
      chatsKey(),
      (current?: ChatsResponse) => updateChatPreview(current, chatId, message),
      { revalidate: false },
    );
  }

  /**
   * A chat not sent yet, written as `self`: the one played, or the person in
   * their console with the system agent.
   */
  function createChat(
    input: {
      type: ChatType;
      name: string;
      members: string[];
      placeId?: string;
      title?: string;
    },
    self: string = player.id,
  ): Chat {
    return {
      ...input,
      id: `draft:${crypto.randomUUID()}`,
      sessionKey: "",
      members: [...new Set([self, ...input.members])],
      draft: true,
    };
  }

  /**
   * Renames a group or changes who is in it. Leaving drops it from the player's
   * chats (it is read-only under Other chats from then on).
   */
  async function manage(payload: ManageChatPayload) {
    if (!canPlay) {
      throw new Error("You do not have permission to manage chats.");
    }
    const response = await manageChat(payload);
    const left = !response.chat.members.includes(player.id);
    await mutate(
      chatsKey(),
      (current?: ChatsResponse) =>
        current && {
          ...current,
          chats: left
            ? current.chats.filter((chat) => chat.id !== response.chat.id)
            : current.chats.map((chat) =>
                chat.id === response.chat.id ? response.chat : chat,
              ),
        },
      { revalidate: true },
    );
    // Leaving or joining moves it between the player's chats and Other chats.
    if (left || payload.action === "join")
      await revalidateObservedLists(cache, mutate);
    return response.chat;
  }

  /**
   * Calls people standing where you are over to your conversation in person: an
   * action said aloud to them, which brings in anyone not already talking with
   * someone else.
   */
  async function callOver(chat: Chat, members: string[], text: string) {
    if (!canPlay) {
      throw new Error("You do not have permission to call people over.");
    }
    const response = await sendMessage({
      requestId: crypto.randomUUID(),
      text,
      type: "action",
      aloud: true,
      members,
    });
    commitSentMessage(response.chatId, response.message);
    await mutate(chatsKey());
    if (response.chatId !== chat.id)
      await revalidateObservedLists(cache, mutate);
    return response;
  }

  async function refreshChats() {
    await mutate(chatsKey());
  }
  return {
    player,
    send,
    sendPicture: sendPictureTo,
    commitSentMessage,
    createChat,
    manage,
    callOver,
    refreshChats,
  };
}
