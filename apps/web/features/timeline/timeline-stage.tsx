"use client";

import type { TimelineKind } from "@kazusa/client";
import {
  ArrowUpIcon,
  BanIcon,
  ClockIcon,
  EyeIcon,
  HistoryIcon,
  ListFilterIcon,
  MessageSquareDashedIcon,
  MoonIcon,
  PencilLineIcon,
  PlayIcon,
  SunriseIcon,
  SunIcon,
  SunsetIcon,
  TimerResetIcon,
  UserCogIcon,
  UsersRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { useQueryStates } from "nuqs";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslations } from "use-intl";
import { useCharacters } from "@/hooks/use-characters";
import { useChats } from "@/hooks/use-chats";
import { useClockAnchor, useSimNow } from "@/hooks/use-clock";
import { usePlaces } from "@/hooks/use-location";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useObservedChats } from "@/hooks/use-observed-chats";
import { useTimeline } from "@/hooks/use-timeline";
import { usePageName } from "@/hooks/use-wiki";
import { useFormatters } from "@/lib/i18n/format";
import { groupByNearest } from "@/lib/state/grouping";
import { useWatchlist } from "@/lib/state/preferences-store";
import {
  buildChronicle,
  effectiveTimelineKinds,
  KIND_KEY,
  kindsForPreset,
  matchesEventQuery,
  presetOfKinds,
  TIMELINE_FACETS,
  TIMELINE_PRESETS,
  timelineKindsParam,
  type EventNameLookup,
  type TimelineFacetSpec,
  type TimelinePreset,
} from "@/lib/timeline/chronicle";
import type { DayPhase } from "@/lib/time/sim";
import { Button, IconButton } from "@/ui/button";
import { CheckList, CheckRow } from "@/ui/checkbox";
import { cx } from "@/ui/cx";
import { Drawer, DrawerPanel, DrawerTrigger } from "@/ui/drawer";
import { EmptySeats } from "@/ui/empty-seats";
import { SearchInput } from "@/ui/input";
import { Note } from "@/ui/note";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { createScrollAreaController, ScrollFeed } from "@/ui/scroll-log";
import { Segmented, SegmentedItem } from "@/ui/segmented";
import { Chronicle, ChronicleDay, ChroniclePhase } from "@/ui/timeline";
import { chatIcon } from "../entities/chat-meta";
import { BurstRow, EventRow, HeardRow } from "./event-row";
import { timelineFilterParsers } from "./search-params";
import { PaneListButton } from "@/ui/pane-nav";

export const PHASE_ICON: Record<DayPhase, ReactNode> = {
  Night: <MoonIcon aria-hidden />,
  Morning: <SunriseIcon aria-hidden />,
  Afternoon: <SunIcon aria-hidden />,
  Evening: <SunsetIcon aria-hidden />,
};

const KIND_ICONS: Record<TimelineKind, LucideIcon> = {
  "task.started": PlayIcon,
  "task.delayed": TimerResetIcon,
  "task.stopped": BanIcon,
  "message.spoken": chatIcon("huddle"),
  "message.texted": chatIcon("direct"),
  "chat.created": UsersRoundIcon,
  "chat.renamed": PencilLineIcon,
  "chat.members_changed": UserCogIcon,
  "clock.changed": ClockIcon,
  "attention.decided": MessageSquareDashedIcon,
  "location.noticed": EyeIcon,
  "memory.consolidated": MoonIcon,
};

export function TimelineStage() {
  const t = useTranslations("timeline");
  const tTime = useTranslations("time");
  const tGrouping = useTranslations("characters.grouping");
  const fmt = useFormatters();
  const [params, setParams] = useQueryStates(timelineFilterParsers, {
    history: "replace",
  });
  const actorParam = params["tl.actors"];
  const kindParam = params["tl.kinds"];
  const watchOnly = params["tl.watch"];
  const query = params["tl.q"];

  const watchlist = useWatchlist();
  const { characters, byId } = useCharacters();
  const pageName = usePageName();
  const places = usePlaces();
  const { chats } = useChats();
  const observed = useObservedChats();
  const now = useSimNow();
  const anchor = useClockAnchor();
  const running = Boolean(anchor && anchor.clock.speed > 0);

  const actors = watchOnly ? watchlist : actorParam;
  const emptyWatchlist = watchOnly && watchlist.length === 0;
  const kinds = effectiveTimelineKinds(kindParam);
  const preset = presetOfKinds(kinds);
  const filters = useMemo(
    () => ({ actors, kinds, enabled: !emptyWatchlist }),
    [actors, kinds, emptyWatchlist],
  );
  const timeline = useTimeline(filters);

  const hasFilters =
    actorParam.length > 0 ||
    kindParam.length > 0 ||
    watchOnly ||
    query.trim().length > 0;

  const filterKey = `${watchOnly ? "1" : "0"}:${actors.join(",")}|${kinds.join(",")}`;
  const [scrollController] = useState(createScrollAreaController);
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey);
  const [atTop, setAtTop] = useState(true);
  const [seenSeq, setSeenSeq] = useState(0);
  // The newest event these filters opened with: only later ones come in as new.
  const [openedSeq, setOpenedSeq] = useState<number | null>(null);
  if (prevFilterKey !== filterKey) {
    setPrevFilterKey(filterKey);
    setAtTop(true);
    setSeenSeq(0);
    setOpenedSeq(null);
  }
  const firstFilterRef = useRef(true);
  useEffect(() => {
    if (firstFilterRef.current) {
      firstFilterRef.current = false;
      return;
    }
    scrollController.scrollToStart();
  }, [filterKey, scrollController]);

  const newest = timeline.events[0]?.seq ?? -Infinity;
  if (openedSeq === null && !timeline.isLoading && !timeline.isSwitching)
    setOpenedSeq(newest);
  const unpaused = useMemo(
    () =>
      atTop
        ? timeline.events
        : timeline.events.filter((event) => event.seq <= seenSeq),
    [atTop, timeline.events, seenSeq],
  );
  const pending = atTop ? 0 : timeline.events.length - unpaused.length;

  const chatTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of observed.chats) map.set(c.id, c.name);
    for (const c of chats) map.set(c.id, c.name);
    return map;
  }, [chats, observed.chats]);

  const names = useMemo<EventNameLookup>(
    () => ({
      characterName: (id) => byId.get(id)?.name ?? id,
      placeName: (id) => places?.byId.get(id)?.name ?? id,
      chatTitle: (id) => chatTitleMap.get(id) ?? id,
      kindLabel: (kind) => t(`kinds.${KIND_KEY[kind]}`),
      clockTerms: [t("search.clock"), t("search.speed")],
    }),
    [byId, places, chatTitleMap, t],
  );

  const filtered = useMemo(
    () =>
      query.trim()
        ? unpaused.filter((event) => matchesEventQuery(event, query, names))
        : unpaused,
    [unpaused, query, names],
  );

  // A search shows what it found, whoever said it.
  const searching = query.trim().length > 0;
  const { previousActors } = timeline;
  const following = useMemo(
    () =>
      searching ? undefined : new Set([...actors, ...(previousActors ?? [])]),
    [searching, actors, previousActors],
  );
  const rows = useMemo(
    () => buildChronicle(filtered, following),
    [filtered, following],
  );

  const handleScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      const el = event.currentTarget;
      const top = el.scrollTop <= 12;
      if (top !== atTop) {
        if (!top) setSeenSeq(newest);
        setAtTop(top);
      }
      const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (remaining < 320 && timeline.hasMore && !timeline.isLoadingMore) {
        void timeline.loadMore();
      }
    },
    [atTop, newest, timeline],
  );

  function setKinds(next: readonly TimelineKind[]) {
    if (next.length === 0) return false;
    void setParams({ "tl.kinds": timelineKindsParam(next) });
    return true;
  }

  const matchedGroup = useMemo(() => {
    if (watchOnly || actorParam.length <= 1) return null;
    const set = new Set(actorParam);
    const groups = groupByNearest(characters, pageName, tGrouping("noGroup"));
    return (
      groups.find(
        (g) =>
          g.members.length === actorParam.length &&
          g.members.every((m) => set.has(m.id)),
      )?.label ?? null
    );
  }, [watchOnly, actorParam, characters, pageName, tGrouping]);

  const followingLabel = watchOnly
    ? t("sidebar.favorites")
    : matchedGroup
      ? matchedGroup
      : actorParam.length === 1
        ? (byId.get(actorParam[0])?.name ?? actorParam[0])
        : actorParam.length > 1
          ? t("sidebar.followingMany", {
              name: byId.get(actorParam[0])?.name ?? actorParam[0],
              others: actorParam.length - 1,
            })
          : null;

  return (
    <section
      aria-label={t("stage.label")}
      className="@container/stage flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="flex flex-col gap-2.5 border-b border-ui-line px-5 py-3 max-md:px-3.5 @[60rem]/stage:flex-row @[60rem]/stage:items-center @[60rem]/stage:justify-between">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="shrink-0 text-[0.9375rem] leading-tight font-extrabold">
            {t("stage.title")}
          </h2>
          {running ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-ui-accent-tint px-2 py-0.5 text-[0.6875rem] font-extrabold text-ui-accent-ink">
              <span className="relative flex size-1.5">
                <span className="absolute inset-0 rounded-full bg-ui-accent motion-safe:animate-ui-ping" />
                <span className="relative size-1.5 rounded-full bg-ui-accent-ink" />
              </span>
              {t("stage.live")}
            </span>
          ) : anchor ? (
            <span className="inline-flex shrink-0 items-center rounded-full bg-ui-tint px-2 py-0.5 text-[0.6875rem] font-bold text-ui-soft">
              {tTime("paused")}
            </span>
          ) : null}
          {followingLabel ? (
            <span className="min-w-0 truncate rounded-full bg-ui-tint px-2.5 py-0.5 text-xs font-bold text-ui-ink">
              {followingLabel}
            </span>
          ) : null}
          <PaneListButton className="ms-auto" />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            aria-label={t("stage.searchEvents")}
            placeholder={t("stage.searchEvents")}
            value={query}
            onChange={(event) =>
              void setParams({ "tl.q": event.target.value || null })
            }
            className="h-9 min-w-36 flex-1 bg-ui-ground @[60rem]/stage:w-44 @[60rem]/stage:flex-none"
          />
          <Segmented<TimelinePreset>
            aria-label={t("stage.show")}
            className="@max-[48rem]/stage:order-last @max-[48rem]/stage:flex @max-[48rem]/stage:w-full"
            value={preset}
            onValueChange={(next) => {
              if (next) {
                void setParams({
                  "tl.kinds": timelineKindsParam(kindsForPreset(next)),
                });
              }
            }}
          >
            {TIMELINE_PRESETS.map((value) => (
              <SegmentedItem
                key={value}
                value={value}
                className="@max-[48rem]/stage:px-2 @max-[48rem]/stage:text-[0.8125rem] @max-[24rem]/stage:flex-auto @max-[24rem]/stage:px-1 @max-[24rem]/stage:tracking-tight"
              >
                {t(`presets.${value}`)}
              </SegmentedItem>
            ))}
          </Segmented>
          <KindFilterPopover
            effectiveKinds={kinds}
            isCustom={preset === null}
            onToggleSingle={(kind, checked) => {
              const next = checked
                ? [...new Set([...kinds, kind])]
                : kinds.filter((k) => k !== kind);
              return setKinds(next);
            }}
            onReplaceFacet={(facet, nextInFacet) => {
              const outside = kinds.filter((k) => !facet.kinds.includes(k));
              return setKinds([...outside, ...nextInFacet]);
            }}
          />
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col">
        {emptyWatchlist ? (
          <EmptyChronicle
            hasFilters={hasFilters}
            query={query}
            watchOnly={watchOnly}
            watchlistCount={watchlist.length}
            hasMore={false}
            isLoadingMore={false}
            onLoadMore={() => {}}
            onReset={() =>
              void setParams({
                "tl.actors": null,
                "tl.kinds": null,
                "tl.watch": null,
                "tl.q": null,
              })
            }
          />
        ) : timeline.isLoading ? (
          <TimelineSkeleton />
        ) : timeline.error && timeline.events.length === 0 ? (
          <div className="m-auto max-w-96 p-6">
            <Note>
              {t("errors.loadTimeline", { message: timeline.error.message })}
            </Note>
          </div>
        ) : rows.length === 0 ? (
          timeline.isSwitching ? null : (
            <EmptyChronicle
              hasFilters={hasFilters}
              query={query}
              watchOnly={watchOnly}
              watchlistCount={watchlist.length}
              hasMore={timeline.hasMore}
              error={timeline.error}
              isLoadingMore={timeline.isLoadingMore}
              onLoadMore={() => void timeline.loadMore()}
              onReset={() =>
                void setParams({
                  "tl.actors": null,
                  "tl.kinds": null,
                  "tl.watch": null,
                  "tl.q": null,
                })
              }
            />
          )
        ) : (
          <ScrollFeed
            label={t("stage.eventsLabel")}
            controller={scrollController}
            onScroll={handleScroll}
            overlay={
              pending > 0 ? (
                <div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center">
                  <Button
                    tone="soft"
                    size="sm"
                    icon={<ArrowUpIcon aria-hidden />}
                    className="pointer-events-auto ui-raised bg-ui-surface text-ui-ink shadow-ui hover:bg-ui-tint motion-safe:animate-ui-pop"
                    onClick={() => {
                      setSeenSeq(newest);
                      setAtTop(true);
                      scrollController.scrollToStart();
                    }}
                  >
                    {t("stage.newEvents", { count: pending })}
                  </Button>
                </div>
              ) : null
            }
          >
            <Chronicle
              label={t("stage.worldEventsLabel")}
              busy={timeline.isLoadingMore}
              className="mx-auto w-full max-w-4xl pt-2"
            >
              {rows.map((row) => {
                if (row.type === "day") {
                  return (
                    <ChronicleDay
                      key={row.key}
                      id={`timeline-day-${row.start}`}
                      label={fmt.dayLabel(row.start, now)}
                    />
                  );
                }
                if (row.type === "phase") {
                  return (
                    <ChroniclePhase
                      key={row.key}
                      icon={PHASE_ICON[row.phase]}
                      label={fmt.phase(row.phase)}
                    />
                  );
                }
                if (row.type === "burst") {
                  const isNew =
                    openedSeq !== null && row.events[0].seq > openedSeq;
                  return (
                    <BurstRow
                      key={row.key}
                      category={row.category}
                      label={row.label}
                      chatId={row.chatId}
                      events={row.events}
                      following={following}
                      enter={isNew}
                    />
                  );
                }
                if (row.type === "heard") {
                  return (
                    <HeardRow
                      key={row.key}
                      events={row.events}
                      enter={
                        openedSeq !== null && row.events[0].seq > openedSeq
                      }
                    />
                  );
                }
                const isNew = openedSeq !== null && row.event.seq > openedSeq;
                return (
                  <EventRow
                    key={row.key}
                    event={row.event}
                    enter={isNew}
                    live={isNew && running}
                  />
                );
              })}
            </Chronicle>

            <footer className="flex flex-col items-center gap-2 px-5 pt-6 pb-8 text-center">
              {timeline.error ? (
                <>
                  <p className="text-xs font-semibold text-ui-soft">
                    {t("errors.loadEarlier", {
                      message: timeline.error.message,
                    })}
                  </p>
                  <Button
                    tone="soft"
                    size="sm"
                    pending={timeline.isLoadingMore}
                    onClick={() => void timeline.loadMore()}
                  >
                    {t("actions.tryAgain")}
                  </Button>
                </>
              ) : timeline.hasMore ? (
                <Button
                  tone="soft"
                  size="sm"
                  pending={timeline.isLoadingMore}
                  onClick={() => void timeline.loadMore()}
                >
                  {t("actions.loadEarlier")}
                </Button>
              ) : (
                <p className="text-xs font-semibold text-ui-soft">
                  {t("stage.beginning")}
                </p>
              )}
            </footer>
          </ScrollFeed>
        )}
      </div>
    </section>
  );
}

function KindFilterPopover({
  effectiveKinds,
  isCustom,
  onToggleSingle,
  onReplaceFacet,
}: {
  effectiveKinds: readonly TimelineKind[];
  isCustom: boolean;
  onToggleSingle: (kind: TimelineKind, checked: boolean) => boolean;
  onReplaceFacet: (
    facet: TimelineFacetSpec,
    nextInFacet: readonly TimelineKind[],
  ) => boolean;
}) {
  const t = useTranslations("timeline");
  const tUi = useTranslations("ui");
  const phone = useMediaQuery("(max-width: 767px)");
  const trigger = (
    <IconButton
      label={t("filters.eventTypes")}
      title={t("filters.filterEventTypes")}
      tone={isCustom ? "primary" : "soft"}
      size="md"
      className={cx(isCustom && "inset-ring-2 inset-ring-ui-primary")}
    />
  );
  const content = (
    <div className="flex flex-col">
      {TIMELINE_FACETS.map((facet) => {
        const facetLabel = t(`facets.${facet.id}`);
        if (facet.kinds.length === 1) {
          const kind = facet.kinds[0];
          const Icon = KIND_ICONS[kind];
          const checked = effectiveKinds.includes(kind);
          return (
            <CheckRow
              key={facet.id}
              checked={checked}
              disabled={checked && effectiveKinds.length === 1}
              icon={<Icon />}
              label={facetLabel}
              className="min-h-8 py-1"
              onCheckedChange={(next, details) => {
                if (!onToggleSingle(kind, next === true)) {
                  details.cancel();
                }
              }}
            />
          );
        }

        const inFacet = facet.kinds.filter((k) => effectiveKinds.includes(k));

        return (
          <CheckList<TimelineKind>
            key={facet.id}
            label={facetLabel}
            allValues={[...facet.kinds]}
            value={[...inFacet]}
            className="gap-0"
            onValueChange={(next, details) => {
              if (!onReplaceFacet(facet, next)) {
                details.cancel();
              }
            }}
          >
            <CheckRow
              parent
              disabled={
                inFacet.length > 0 && inFacet.length === effectiveKinds.length
              }
              label={facetLabel}
              className="min-h-8 py-1"
            />
            <div className="flex flex-col ps-5">
              {facet.kinds.map((kind) => {
                const Icon = KIND_ICONS[kind];
                const checked = effectiveKinds.includes(kind);
                return (
                  <CheckRow
                    key={kind}
                    value={kind}
                    disabled={checked && effectiveKinds.length === 1}
                    icon={<Icon />}
                    label={t(`kinds.${KIND_KEY[kind]}`)}
                    className="min-h-7.5 py-0.5 text-[0.8125rem]"
                  />
                );
              })}
            </div>
          </CheckList>
        );
      })}
    </div>
  );

  if (phone) {
    return (
      <Drawer side="bottom">
        <DrawerTrigger render={trigger}>
          <ListFilterIcon aria-hidden />
        </DrawerTrigger>
        <DrawerPanel title={t("filters.eventTypes")} handle={tUi("close")} fit>
          <div className="overflow-y-auto px-3 pt-3 pb-1">{content}</div>
        </DrawerPanel>
      </Drawer>
    );
  }

  return (
    <Popover>
      <PopoverTrigger render={trigger}>
        <ListFilterIcon aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        aria-label={t("filters.eventTypes")}
        className="max-h-[min(36rem,var(--available-height,80dvh))] w-[min(17rem,calc(100vw-2rem))] gap-1 overflow-y-auto p-2.5"
      >
        {content}
      </PopoverContent>
    </Popover>
  );
}

function EmptyChronicle({
  hasFilters,
  query,
  watchOnly,
  watchlistCount,
  hasMore,
  error,
  isLoadingMore,
  onLoadMore,
  onReset,
}: {
  hasFilters: boolean;
  query: string;
  watchOnly: boolean;
  watchlistCount: number;
  hasMore: boolean;
  error?: Error;
  isLoadingMore: boolean;
  onLoadMore: () => void;
  onReset: () => void;
}) {
  const t = useTranslations("timeline");

  if (watchOnly && watchlistCount === 0) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <EmptySeats title={t("empty.noFavoritesTitle")}>
          {t("empty.noFavoritesBody")}
        </EmptySeats>
      </div>
    );
  }
  if (query.trim()) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <EmptySeats
          title={t("empty.noSearchMatchesTitle", { query: query.trim() })}
          action={
            <div className="flex flex-wrap justify-center gap-2 pt-1">
              {hasMore || error ? (
                <Button
                  tone="soft"
                  size="sm"
                  pending={isLoadingMore}
                  onClick={onLoadMore}
                >
                  {error ? t("actions.tryAgain") : t("actions.searchEarlier")}
                </Button>
              ) : null}
              <Button tone="primary" size="sm" onClick={onReset}>
                {t("actions.showEverything")}
              </Button>
            </div>
          }
        >
          {error
            ? t("errors.loadEarlier", { message: error.message })
            : t("empty.noSearchMatchesBody")}
        </EmptySeats>
      </div>
    );
  }
  if (hasFilters) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <EmptySeats
          title={t("empty.noFilterMatchesTitle")}
          action={
            <Button tone="soft" size="sm" onClick={onReset}>
              {t("actions.showEverything")}
            </Button>
          }
        >
          {t("empty.noFilterMatchesBody")}
        </EmptySeats>
      </div>
    );
  }
  return (
    <div className="m-auto flex max-w-84 flex-col items-center gap-3 p-8 text-center">
      <span className="grid size-14 place-items-center rounded-[1.25rem] bg-ui-tint text-ui-primary motion-safe:animate-ui-bob [&_svg]:size-6">
        <HistoryIcon aria-hidden />
      </span>
      <h2 className="text-lg font-extrabold">
        {t("empty.nothingRecordedTitle")}
      </h2>
      <p className="text-sm text-pretty text-ui-soft">
        {t("empty.nothingRecordedBody")}
      </p>
    </div>
  );
}

function TimelineSkeleton() {
  return (
    <div
      className="mx-auto flex w-full max-w-4xl flex-col gap-3 p-5"
      aria-busy="true"
    >
      {Array.from({ length: 8 }).map((_, index) => (
        <div key={index} className="flex items-center gap-3">
          <span className="h-3 w-10 rounded-full bg-ui-tint motion-safe:animate-ui-pulse" />
          <span className="size-6 shrink-0 rounded-full bg-ui-tint motion-safe:animate-ui-pulse" />
          <span className="h-4 flex-1 rounded-full bg-ui-tint motion-safe:animate-ui-pulse" />
        </div>
      ))}
    </div>
  );
}
