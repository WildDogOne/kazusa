"use client";

import { useCallback, useMemo } from "react";
import { useSWRConfig } from "swr";
import type { CharacterStatus, CharacterSummary } from "@kazusa/client";
import { useLiveStore } from "@/lib/live/state";
import {
  CHARACTERS_KEY,
  useSources,
  useCharactersResource,
} from "@/lib/source/provider";
import { WIKI_KEY } from "@/lib/source/wiki/http";

const EMPTY_CHARACTERS: readonly CharacterSummary[] = [];

/** One of the world's cast: a character, not an NPC. */
export function isCast(
  character: Pick<CharacterSummary, "kind"> | undefined,
): boolean {
  return character?.kind === "agent";
}

/** The cast by name. */
export function useCast(): readonly CharacterSummary[] {
  const { characters } = useCharacters();
  return useMemo(
    () =>
      characters
        .filter(isCast)
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    [characters],
  );
}

export function useCharacters() {
  const { resolved } = useSources();
  const resource = useCharactersResource();
  const characters = resource.data ?? EMPTY_CHARACTERS;
  const byId = useMemo(
    () => new Map(characters.map((character) => [character.id, character])),
    [characters],
  );
  return {
    characters,
    byId,
    isLoading: resource.isLoading,
    error: resource.error,
    source: resolved.characters,
  };
}

export function useCharacter(id: string | undefined) {
  const { data } = useCharactersResource();
  return id ? data?.find((character) => character.id === id) : undefined;
}

/** Per-id live subscription: a delta for one character re-renders one row. */
export function useCharacterStatus(
  id: string | undefined,
): CharacterStatus | undefined {
  return useLiveStore((state) => (id ? state.statuses.get(id) : undefined));
}

/**
 * Makes or deletes a character, then has everything they may show in read
 * again, keeping what it shows meanwhile: also when it fails, as it may have
 * stopped them. Done once the cast is there, to go to someone new. Not a page's
 * source: someone may be editing it.
 */
export function useCastChange() {
  const { mutate } = useSWRConfig();
  return useCallback(
    async <T>(change: () => Promise<T>): Promise<T> => {
      try {
        return await change();
      } finally {
        void mutate(
          (key) =>
            key !== CHARACTERS_KEY &&
            !(Array.isArray(key) && key[0] === WIKI_KEY && key[1] === "source"),
        );
        await mutate(CHARACTERS_KEY);
      }
    },
    [mutate],
  );
}
