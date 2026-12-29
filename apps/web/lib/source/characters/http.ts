import {
  BrainAbortResponseSchema,
  type BrainAbortResponse,
  CharacterCreateResponseSchema,
  type CharacterCreatePayload,
  type CharacterCreateResponse,
  CharactersResponseSchema,
  type CharacterPastResponse,
  CharacterPastResponseSchema,
  type CharacterSummary,
  type WikiEditResult,
  WikiEditResultSchema,
} from "@kazusa/client";
import { buildUrl, request, postJson } from "../http";

export async function fetchCharacters(): Promise<CharacterSummary[]> {
  const data = await request<unknown>(buildUrl("/kazusa/characters"));
  return CharactersResponseSchema.parse(data).characters;
}

/** Stop current generation; delivered messages and pending input are retained. */
export async function abortCharacterBrain(
  agentId: string,
): Promise<BrainAbortResponse> {
  return BrainAbortResponseSchema.parse(
    await postJson<unknown>(buildUrl("/kazusa/brain/abort"), { agentId }),
  );
}

/** A new character: their page, their workspace, offstage in the cast. */
export async function createCharacter(
  payload: CharacterCreatePayload,
): Promise<CharacterCreateResponse> {
  const data = await postJson<unknown>(
    buildUrl("/kazusa/character/create"),
    payload,
  );
  return CharacterCreateResponseSchema.parse(data);
}

/** Deletes a character for good; what others remember of them stays. */
export async function deleteCharacter(id: string): Promise<WikiEditResult> {
  return WikiEditResultSchema.parse(
    await postJson<unknown>(buildUrl("/kazusa/character/delete"), { id }),
  );
}

/** Who knows a character, and whether anyone had this id before. */
export async function fetchCharacterPast(
  id: string,
): Promise<CharacterPastResponse> {
  return CharacterPastResponseSchema.parse(
    await request<unknown>(
      buildUrl(`/kazusa/character/past?id=${encodeURIComponent(id)}`),
    ),
  );
}
