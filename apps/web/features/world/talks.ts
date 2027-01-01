"use client";

import { useMemo } from "react";
import { useChats } from "@/hooks/use-chats";
import { useObservedChat, useObservedChats } from "@/hooks/use-observed-chats";
import { useSelfIn } from "@/hooks/use-self";
import { useRealtimeStore } from "@/lib/live/realtime-state";
import type { Chat, ChatInfo } from "@/lib/source/chats/types";
import { useDraftChat } from "@/lib/state/chat-draft";

export interface Talk {
  readonly chat: ChatInfo;
  /** Yours, so you can speak in it. */
  readonly mine: boolean;
  /** Everyone in it but you. */
  readonly others: readonly string[];
  /**
   * One person thinking aloud: a scene before anyone walks in. Someone who
   * turns to them joins this talk, so the lead-up stays part of it.
   */
  readonly alone: boolean;
}

/** A talk between at least two people: what the map and filters count. */
export const together = (talk: Talk): boolean => !talk.alone;

/**
 * Conversations held face to face right now, by the place they're at: yours,
 * and others' you may watch. A talk everyone else has left, or that has ended,
 * isn't happening. One person thinking aloud shows once they have said
 * something (or while they speak) for as long as they stay, after the talks
 * between people: leaving the place ends it. Busiest first in each place:
 * someone speaking, then yours, then the latest line.
 */
export function talksByPlace(
  mine: readonly ChatInfo[],
  observed: readonly ChatInfo[],
  selfOf: (chat: ChatInfo) => string,
  speaking: Readonly<Record<string, readonly unknown[]>>,
): ReadonlyMap<string, readonly Talk[]> {
  const mineIds = new Set(mine.map((c) => c.id));
  const byPlace = new Map<string, Talk[]>();
  const add = (chat: ChatInfo, own: boolean) => {
    if (chat.type !== "huddle" || !chat.placeId || chat.ended) return;
    const self = own ? selfOf(chat) : "";
    const others = chat.members.filter((m) => m !== self);
    const alone = own ? others.length === 0 : others.length === 1;
    if (others.length === 0 && !own) return;
    if (alone && !(speaking[chat.id]?.length ?? 0) && !chat.lastMessage) return;
    const list = byPlace.get(chat.placeId) ?? [];
    list.push({ chat, mine: own, others, alone });
    byPlace.set(chat.placeId, list);
  };
  for (const chat of mine) add(chat, true);
  for (const chat of observed) if (!mineIds.has(chat.id)) add(chat, false);
  const lively = (talk: Talk) =>
    (speaking[talk.chat.id]?.length ?? 0) > 0 ? 1 : 0;
  for (const list of byPlace.values())
    list.sort(
      (a, b) =>
        Number(a.alone) - Number(b.alone) ||
        lively(b) - lively(a) ||
        Number(b.mine) - Number(a.mine) ||
        (b.chat.lastMessage?.timestamp ?? -Infinity) -
          (a.chat.lastMessage?.timestamp ?? -Infinity),
    );
  return byPlace;
}

export function useTalks(): ReadonlyMap<string, readonly Talk[]> {
  const { chats } = useChats();
  const observed = useObservedChats();
  const selfOf = useSelfIn();
  const speaking = useRealtimeStore((state) => state.typingByChat);
  return useMemo(
    () => talksByPlace(chats, observed.chats, selfOf, speaking),
    [chats, observed.chats, selfOf, speaking],
  );
}

/** A talk by id: yours (a draft included), or one you may watch. */
export function useTalk(id: string | null): {
  own: Chat | null;
  observed: ChatInfo | null;
} {
  const { chats } = useChats();
  const draft = useDraftChat();
  const own =
    (id && chats.find((chat) => chat.id === id)) ||
    (id && draft?.id === id ? draft : null) ||
    null;
  const observed = useObservedChat(own ? null : id).chat ?? null;
  return { own, observed };
}

/**
 * Rooms as the sidebar lists them: where you stand first, then where someone is
 * speaking now, then where people talk (latest line first), then the fullest,
 * then by name.
 */
export function rankRooms<
  R extends {
    readonly placeId: string;
    readonly label: string;
    readonly members: readonly unknown[];
  },
>(
  rooms: readonly R[],
  talks: ReadonlyMap<string, readonly Talk[]>,
  here: string | undefined,
  speaking: Readonly<Record<string, readonly unknown[]>>,
): R[] {
  // Someone thinking aloud doesn't make a room lively.
  const between = (placeId: string) =>
    (talks.get(placeId) ?? []).filter(together);
  const lively = (placeId: string) =>
    between(placeId).some((talk) => (speaking[talk.chat.id]?.length ?? 0) > 0);
  const latest = (placeId: string) =>
    Math.max(
      -Infinity,
      ...between(placeId).map(
        // Nothing said yet: still above a room where nobody talks.
        (talk) => talk.chat.lastMessage?.timestamp ?? -Number.MAX_VALUE,
      ),
    );
  return [...rooms].sort(
    (a, b) =>
      Number(b.placeId === here) - Number(a.placeId === here) ||
      Number(lively(b.placeId)) - Number(lively(a.placeId)) ||
      latest(b.placeId) - latest(a.placeId) ||
      b.members.length - a.members.length ||
      a.label.localeCompare(b.label),
  );
}
