"use client";

import { useCallback, useSyncExternalStore } from "react";
import useSWR, { useSWRConfig } from "swr";
import { useTranslations } from "use-intl";
import {
  wornOutfit,
  type StatCatalog,
  type StatSetPayload,
  type StatsResponse,
} from "@kazusa/client";
import { useAccess } from "@/hooks/use-access";
import { KazusaApiError } from "@/lib/source/http";
import { useSources } from "@/lib/source/provider";
import { liveStats } from "@/lib/source/stats/sync";
import {
  STATS_KEY,
  fetchStats,
  afterStatCatalog,
  afterStatSet,
  saveStatCatalog,
  setStat,
  type AfterStatWrite,
} from "@/lib/source/stats/http";

/**
 * The world's states and what each stands at. One snapshot, kept current by SSE
 * `stats`; changing anything needs `manage`.
 */
export function useStats() {
  const t = useTranslations("hooks.stats");
  const { resolved } = useSources();
  const { canManage } = useAccess();
  const enabled = resolved.stats === "live";
  const { data, error, mutate } = useSWR<StatsResponse, Error>(
    enabled ? STATS_KEY : null,
    fetchStats,
    { revalidateOnFocus: false },
  );

  const { cache } = useSWRConfig();
  /**
   * Everything read again, and over when it is in the cache: through the
   * stream's sync when there is one, since a read of SWR's own is dropped by
   * the stream's next patch. With no stream it is read here and put in the
   * cache: SWR's own revalidation keeps the old data and says nothing when the
   * read fails, and this must throw then.
   */
  const whole = useCallback(async (): Promise<void> => {
    const live = liveStats.whole();
    if (live) return live;
    await mutate(await fetchStats(), { revalidate: false });
  }, [mutate]);
  /**
   * Puts a write's response into the snapshot. `before` is the snapshot as the
   * request went out: a response that arrives after the stream has changed the
   * same thing is left out, and everything is read again if the two differ.
   */
  const settle = useCallback(
    async <T>(
      request: () => Promise<T>,
      after: (
        before: StatsResponse | undefined,
        current: StatsResponse | undefined,
        response: T,
      ) => AfterStatWrite,
    ): Promise<void> => {
      const before = cache.get(STATS_KEY)?.data as StatsResponse | undefined;
      const response = await request();
      let reread = false;
      await mutate(
        (current) => {
          const result = after(before, current, response);
          reread = result.reread;
          return result.data;
        },
        { revalidate: false },
      );
      if (reread) void whole().catch(() => {});
    },
    [cache, mutate, whole],
  );

  /**
   * Throws with the server's reason, so the control can stay as it was. Only
   * what the write changed is taken from its response: the stream may have
   * brought newer of everything else by the time it arrives.
   */
  const set = useCallback(
    (payload: StatSetPayload): Promise<void> =>
      settle(
        () => setStat(payload),
        (before, current, response) =>
          afterStatSet(before, current, response, payload),
      ),
    [settle],
  );
  /**
   * `base` is the `revision` of the snapshot the change was made from. When the
   * states have changed since, nothing is saved, they are read again, and this
   * throws saying so.
   */
  const saveCatalog = useCallback(
    async (catalog: StatCatalog, base: string): Promise<void> => {
      try {
        await settle(() => saveStatCatalog(catalog, base), afterStatCatalog);
      } catch (error) {
        if (!(error instanceof KazusaApiError) || error.status !== 409)
          throw error;
        try {
          await whole();
        } catch {
          throw new Error(t("conflictReload"), { cause: error });
        }
        throw new Error(t("conflictUpdated"), { cause: error });
      }
    },
    [settle, t, whole],
  );

  /** What is shown may be out of date, and nothing is trying to mend it. */
  const stale = useSyncExternalStore(
    liveStats.watch,
    liveStats.stale,
    () => false,
  );

  return {
    enabled,
    canManage,
    data,
    error,
    set,
    saveCatalog,
    stale,
    /** Reads everything again; throws when it could not be read. */
    refresh: whole,
  };
}

/** The outfit word a character wears, or nothing in their usual clothes. */
export function useWornOutfit(characterId: string): string | undefined {
  const { data } = useStats();
  return data
    ? wornOutfit(data.outfits[characterId], data.records[characterId])
    : undefined;
}
