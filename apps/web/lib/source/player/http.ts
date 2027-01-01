import {
  PlayedActivityResponseSchema,
  PlayResponseSchema,
  type PlayedActivityPayload,
  type PlayedActivityResponse,
  type PlayResponse,
} from "@kazusa/client";
import { buildUrl, postJson } from "../http";

/** Ends whoever's play of a character. */
export async function releaseCharacter(characterId: string): Promise<void> {
  await postJson<unknown>(buildUrl("/kazusa/player/release"), { characterId });
}

/** What the character you play is doing, or `null` for nothing. */
export async function setActivity(
  activity: PlayedActivityPayload["activity"],
): Promise<PlayedActivityResponse> {
  const data = await postJson<unknown>(buildUrl("/kazusa/player/activity"), {
    activity,
  } satisfies PlayedActivityPayload);
  return PlayedActivityResponseSchema.parse(data);
}

/** Play a character, or nobody (`null`) to watch. */
export async function playAs(
  characterId: string | null,
): Promise<PlayResponse> {
  const data = await postJson<unknown>(buildUrl("/kazusa/player"), {
    characterId,
  });
  return PlayResponseSchema.parse(data);
}
