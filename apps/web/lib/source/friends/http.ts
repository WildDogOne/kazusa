import {
  FriendsResponseSchema,
  ManageFriendResponseSchema,
  type FriendsResponse,
  type ManageFriendPayload,
  type ManageFriendResponse,
  type StartingFriendsPayload,
} from "@kazusa/client";
import { buildUrl, postJson, request } from "../http";

const FRIENDS_KEY = "kazusa/friends";

export const friendsKey = (character: string) =>
  [FRIENDS_KEY, character] as const;

/** The lists of those named, or everyone's. */
export function isFriendsKey(of?: readonly string[]) {
  return (key: unknown): boolean =>
    Array.isArray(key) &&
    key[0] === FRIENDS_KEY &&
    (!of || of.includes(String(key[1])));
}

export async function fetchFriends(
  character: string,
): Promise<FriendsResponse> {
  return FriendsResponseSchema.parse(
    await request<unknown>(buildUrl("/kazusa/friends", { character })),
  );
}

/** Says whether two characters start as friends, as whoever runs the world. */
export async function setStartingFriends(
  payload: StartingFriendsPayload,
): Promise<void> {
  await postJson<unknown>(buildUrl("/kazusa/friends/start"), payload);
}

/** Asks, accepts, turns down or deletes, as whoever is played. */
export async function manageFriend(
  payload: ManageFriendPayload,
): Promise<ManageFriendResponse> {
  return ManageFriendResponseSchema.parse(
    await postJson<unknown>(buildUrl("/kazusa/friends/manage"), payload),
  );
}
