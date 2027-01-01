"use client";

import type {
  FriendsResponse,
  ManageFriendPayload,
  StartingFriendsPayload,
} from "@kazusa/client";
import { useCallback } from "react";
import useSWR, { useSWRConfig } from "swr";
import { useCharacters } from "@/hooks/use-characters";
import {
  fetchFriends,
  friendsKey,
  isFriendsKey,
  manageFriend,
  setStartingFriends,
} from "@/lib/source/friends/http";
import { useSources } from "@/lib/source/provider";

/** How the one you play stands with someone, as far as friends go. */
export type Friendship = "friends" | "incoming" | "outgoing" | "none";

/** Someone's friends and open requests, kept current by the event stream. */
export function useFriends(character: string | undefined) {
  const { resolved } = useSources();
  return useSWR<FriendsResponse, Error>(
    character && resolved.chats === "live" ? friendsKey(character) : null,
    () => fetchFriends(character ?? ""),
    { revalidateOnFocus: false },
  );
}

/**
 * How the one you play stands with others. Undefined while it loads, and for
 * anyone texting takes no friendship with: playing nobody, or the console.
 */
export function useFriendship(): (other: string) => Friendship | undefined {
  const { player } = useSources();
  const { byId } = useCharacters();
  const plays = byId.get(player.id)?.kind === "agent";
  const { data } = useFriends(plays ? player.id : undefined);
  return useCallback(
    (other) => {
      if (!data || other === player.id || byId.get(other)?.kind !== "agent")
        return undefined;
      if (data.friends.includes(other)) return "friends";
      if (data.incoming.includes(other)) return "incoming";
      return data.outgoing.includes(other) ? "outgoing" : "none";
    },
    [data, byId, player.id],
  );
}

export function useSetStartingFriends() {
  const { mutate } = useSWRConfig();
  return useCallback(
    async (payload: StartingFriendsPayload) => {
      await setStartingFriends(payload);
      await mutate(isFriendsKey(payload.pair));
    },
    [mutate],
  );
}

export function useManageFriend() {
  const { mutate } = useSWRConfig();
  const { player } = useSources();
  return useCallback(
    async (payload: ManageFriendPayload) => {
      const { change } = await manageFriend(payload);
      await mutate(isFriendsKey([player.id, payload.who]));
      return change;
    },
    [mutate, player.id],
  );
}
