"use client";

import { useCallback, useMemo } from "react";
import useSWR, { useSWRConfig } from "swr";
import type {
  CharacterSummary,
  MemoryRunsResponse,
  WikiDeletePayload,
  WikiEditResult,
  WikiKind,
  WikiLintResponse,
  WikiListItem,
  WikiListResponse,
  WikiPageResponse,
  WikiSavePayload,
  WikiSourceResponse,
} from "@kazusa/client";
import {
  deleteWikiPage,
  fetchMemoryRuns,
  fetchWikiLint,
  fetchWikiList,
  fetchWikiPage,
  fetchWikiSource,
  saveWikiSource,
  WIKI_KEY,
} from "@/lib/source/wiki/http";
import { useAccess } from "@/hooks/use-access";
import { useCastChange } from "@/hooks/use-characters";
import { deleteCharacter } from "@/lib/source/characters/http";
import { isFriendsKey } from "@/lib/source/friends/http";
import { CHARACTERS_KEY, useSources } from "@/lib/source/provider";

/** Wiki reads. Only live: Markdown on the server is the one truth. */
function useWikiKey(parts: readonly unknown[], ready = true) {
  const { resolved } = useSources();
  return resolved.wiki === "live" && ready
    ? ([WIKI_KEY, ...parts] as const)
    : null;
}

export function useWikiList(agent?: string) {
  return useSWR<WikiListResponse>(useWikiKey(["list", agent ?? ""]), () =>
    fetchWikiList(agent),
  );
}

/** Indexes World Wiki pages by alias, name, and id (ids win on collision). */
export function usePageLookup(): (ref: string) => WikiListItem | undefined {
  const { data: list } = useWikiList();
  const index = useMemo(() => {
    const byRef = new Map<string, WikiListItem>();
    const pages = list?.pages ?? [];
    for (const page of pages) {
      for (const ref of [page.name, ...page.aliases])
        byRef.set(ref.toLowerCase(), page);
    }
    // Ids last, so an id always means its own page, as the server reads it.
    for (const page of pages) byRef.set(page.id.toLowerCase(), page);
    return byRef;
  }, [list]);
  return useCallback((ref: string) => index.get(ref.toLowerCase()), [index]);
}

/**
 * A page's name from how something refers to it: its id, name or an alias, as a
 * character's groups are written ("after_school_sweets_club" reads
 * "After-School Sweets Club"). Without the page, the words with their
 * separators as spaces.
 */
export function usePageName(): (ref: string) => string {
  const lookup = usePageLookup();
  return useCallback(
    (ref: string) => {
      const page = lookup(ref);
      if (page) return page.name;
      const words = ref.replace(/[_-]+/g, " ").trim();
      return words.charAt(0).toUpperCase() + words.slice(1);
    },
    [lookup],
  );
}

export function useWikiPage(id: string | undefined, agent?: string) {
  return useSWR<WikiPageResponse>(
    useWikiKey(["page", id, agent ?? ""], Boolean(id)),
    () => fetchWikiPage(id ?? "", agent),
  );
}

/** Every wiki's problems, the characters' own included. */
export function useWikiLint() {
  return useSWR<WikiLintResponse>(useWikiKey(["lint"]), () => fetchWikiLint());
}

export function useMemoryRuns(agent: string | undefined) {
  return useSWR<MemoryRunsResponse>(
    useWikiKey(["runs", agent], Boolean(agent)),
    () => fetchMemoryRuns(agent ?? ""),
  );
}

/**
 * A page's Markdown for editing. Read once: refreshing under someone typing
 * would move the version their save is checked against.
 */
export function useWikiSource(
  id: string | undefined,
  agent?: string,
  kind?: WikiKind,
) {
  return useSWR<WikiSourceResponse>(
    useWikiKey(["source", id, agent ?? "", kind ?? ""], Boolean(id)),
    () => fetchWikiSource(id ?? "", agent, kind),
    {
      revalidateOnMount: true,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  );
}

/** Every wiki read (pages, lists, problems) reloads after a write. */
function useWikiWrite<Payload, Result>(
  write: (payload: Payload) => Promise<Result>,
) {
  const { mutate } = useSWRConfig();
  const { canManage } = useAccess();

  return useCallback(
    async (payload: Payload): Promise<Result> => {
      if (!canManage) {
        throw new Error("You do not have permission to edit the wiki.");
      }
      const result = await write(payload);
      // Without data: even `undefined` would empty every list meanwhile.
      void mutate(
        (key) =>
          Array.isArray(key) && key[0] === WIKI_KEY && key[1] !== "source",
      );
      // A page can say they have always known someone, which makes friends.
      void mutate(isFriendsKey());
      return result;
    },
    [canManage, mutate, write],
  );
}

export function useSaveWikiPage() {
  return useWikiWrite<WikiSavePayload, WikiSourceResponse>(saveWikiSource);
}

/** Takes a page off its list at once: reading a long list again takes a while. */
function useUnlist() {
  const { mutate } = useSWRConfig();
  return useCallback(
    (id: string, agent = "") =>
      mutate<WikiListResponse>(
        [WIKI_KEY, "list", agent],
        (list) =>
          list && { ...list, pages: list.pages.filter((p) => p.id !== id) },
        { revalidate: false },
      ),
    [mutate],
  );
}

export function useDeleteWikiPage() {
  const unlist = useUnlist();
  return useWikiWrite<WikiDeletePayload, WikiEditResult>(
    useCallback(
      async (payload) => {
        const result = await deleteWikiPage(payload);
        await unlist(payload.id, payload.agent);
        return result;
      },
      [unlist],
    ),
  );
}

/** Deletes a character, their page in the world's wiki included. */
export function useDeleteCharacter() {
  const { mutate } = useSWRConfig();
  const change = useCastChange();
  const unlist = useUnlist();
  return useCallback(
    (id: string): Promise<WikiEditResult> =>
      change(async () => {
        const result = await deleteCharacter(id);
        await unlist(id);
        await mutate<readonly CharacterSummary[]>(
          CHARACTERS_KEY,
          (cast) => cast?.filter((one) => one.id !== id),
          { revalidate: false },
        );
        return result;
      }),
    [change, mutate, unlist],
  );
}
