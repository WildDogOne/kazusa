"use client";

import { useMemo } from "react";
import useSWR from "swr";
import useSWRInfinite from "swr/infinite";
import type {
  TimelineKind,
  TimelineQuery,
  TimelineResponse,
} from "@kazusa/client";
import { mergeNewestFirst } from "@/lib/live/journal";
import { useLiveStore } from "@/lib/live/state";
import { fetchTimeline } from "@/lib/source/timeline/http";
import {
  matchesTimelineQuery,
  TIMELINE_PAGE_SIZE,
} from "@/lib/source/timeline/query";
import { useSources } from "@/lib/source/provider";

export interface TimelineFilters {
  readonly actors?: readonly string[];
  readonly kinds?: readonly TimelineKind[];
  readonly chats?: readonly string[];
  readonly enabled?: boolean;
}

function toQuery(filters: TimelineFilters): TimelineQuery {
  return {
    actors: filters.actors?.length ? [...filters.actors] : undefined,
    kinds: filters.kinds?.length ? [...filters.kinds] : undefined,
    chats: filters.chats?.length ? [...filters.chats] : undefined,
  };
}

/** A page, and the filters it was asked with. */
type TimelinePage = TimelineResponse & { readonly asked: TimelineQuery };

function useTail(query: TimelineQuery, enabled = true) {
  const tail = useLiveStore((state) => state.journalTail);
  return useMemo(
    () =>
      enabled ? tail.filter((event) => matchesTimelineQuery(event, query)) : [],
    [enabled, tail, query],
  );
}

/** History pages (`before`, newest-first) merged with the live tail. */
export function useTimeline(filters: TimelineFilters) {
  const { resolved } = useSources();
  const source = resolved.timeline;
  const enabled = filters.enabled ?? true;
  const query = useMemo(() => toQuery(filters), [filters]);

  const {
    data: pages,
    error,
    isLoading,
    size,
    setSize,
    isValidating,
  } = useSWRInfinite<TimelinePage, Error>(
    (index: number, previous: TimelinePage | null) => {
      if (source === "unavailable" || !enabled) return null;
      if (index === 0) return ["kazusa/timeline", query, null] as const;
      if (!previous?.hasMore || previous.nextCursor === undefined) return null;
      return ["kazusa/timeline", query, previous.nextCursor] as const;
    },
    async ([, pageQuery, before]: readonly [
      string,
      TimelineQuery,
      number | null,
    ]) => ({
      ...(await fetchTimeline({
        ...pageQuery,
        before: typeof before === "number" ? before : undefined,
        limit: TIMELINE_PAGE_SIZE,
      })),
      asked: pageQuery,
    }),
    {
      revalidateOnFocus: false,
      revalidateFirstPage: false,
      keepPreviousData: true,
    },
  );

  // While other filters load, the last ones' pages stay up; once they have
  // failed, those pages would pass for theirs.
  const loaded = pages?.[0]?.asked;
  const data =
    error && JSON.stringify(loaded) !== JSON.stringify(query)
      ? undefined
      : pages;

  const tail = useTail(query, enabled);
  const history = useMemo(
    () => (enabled ? (data?.flatMap((page) => page.events) ?? []) : []),
    [enabled, data],
  );
  // The live tail (seeded with the latest 200) only adds what is newer than
  // the pages loaded: older ones come with "Load earlier", or the feed opens
  // with four pages' rows.
  const events = useMemo(() => {
    if (!enabled) return [];
    const oldest = history.at(-1)?.seq;
    const live =
      oldest === undefined
        ? tail.slice(-TIMELINE_PAGE_SIZE)
        : tail.filter((event) => event.seq >= oldest);
    return mergeNewestFirst(live, history);
  }, [enabled, tail, history]);
  const lastPage = data?.[data.length - 1];
  const hasMore =
    enabled && Boolean(lastPage?.hasMore && lastPage.nextCursor !== undefined);
  const isLoadingMore = enabled && isValidating && size > (data?.length ?? 0);
  const initialLoading = enabled && isLoading && data === undefined;
  const isSwitching = enabled && isLoading && data !== undefined;

  return {
    events,
    error,
    isLoading: initialLoading,
    isSwitching,
    /** Whose events are still up while other filters load. */
    previousActors: isSwitching ? loaded?.actors : undefined,
    hasMore,
    isLoadingMore,
    // After a failure, the page that failed again, not one more besides.
    loadMore: () => setSize(error ? size : size + 1),
    source,
  };
}

/** The few latest events for one actor (inspector "Recent"). */
export function useRecentEvents(
  actorId: string,
  limit: number,
  kinds: readonly TimelineKind[],
) {
  const { resolved } = useSources();
  const source = resolved.timeline;
  const query = useMemo(
    () =>
      toQuery({
        actors: [actorId],
        kinds,
      }),
    [actorId, kinds],
  );
  const { data, isLoading } = useSWR(
    source === "unavailable"
      ? null
      : (["kazusa/timeline/recent", query, limit] as const),
    () => fetchTimeline({ ...query, limit }),
    { revalidateOnFocus: false },
  );
  const tail = useTail(query);
  const events = useMemo(
    () => mergeNewestFirst(tail, data?.events ?? []).slice(0, limit),
    [tail, data, limit],
  );
  return { events, isLoading, source };
}
