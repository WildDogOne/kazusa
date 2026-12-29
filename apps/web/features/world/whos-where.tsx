"use client";

import type { CharacterSummary } from "@kazusa/client";
import { MapPinIcon } from "lucide-react";
import { parseAsStringLiteral, useQueryStates } from "nuqs";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useCharacters } from "@/hooks/use-characters";
import { usePlayer } from "@/hooks/use-location";
import { useSelection } from "@/hooks/use-selection";
import { useRealtimeStore } from "@/lib/live/realtime-state";
import { matchesQuery } from "@/lib/state/grouping";
import { useWatchlist } from "@/lib/state/preferences-store";
import { Button } from "@/ui/button";
import { EmptySeats } from "@/ui/empty-seats";
import { SearchInput } from "@/ui/input";
import { ListPane, ListPaneScroll } from "@/ui/list";
import { Note } from "@/ui/note";
import { Segmented, SegmentedItem } from "@/ui/segmented";
import { PLACE_PREFIX, useWorldNow, worldParsers } from "./world-state";
import { conversationParsers } from "../chats/open";
import { askToShowOnMap } from "./map/show-on-map";
import { PlacePeople } from "./place-people";
import { rankRooms, type Talk, together, useTalks } from "./talks";

const SHOWS = ["all", "talking", "favorites"] as const;
type Show = (typeof SHOWS)[number];

interface Place {
  readonly key: string;
  readonly placeId?: string;
  readonly title: string;
  readonly here: boolean;
  readonly people: readonly CharacterSummary[];
  readonly talks: readonly Talk[];
}

/**
 * Who is where, place by place, laid out as the room is: each talk a group of
 * the people in it, its latest line opening it, then everyone else there. Where
 * you stand comes first, then where someone is speaking, then the liveliest,
 * then whoever is on the way, then the quiet places. Talking narrows it to
 * talks, Favorites to the people you follow (and whoever they're talking with);
 * search finds people, places and what was last said.
 */
export function WhosWhere({ onNavigated }: { onNavigated?: () => void }) {
  const t = useTranslations("world.whosWhere");
  const { rooms, travelers, unplaced, isLoading, error } = useWorldNow();
  const [params, setParams] = useQueryStates({
    "world.in": worldParsers["world.in"],
    "world.show": parseAsStringLiteral(SHOWS),
    "world.talk": conversationParsers["world.talk"],
    "world.as": conversationParsers["world.as"],
    "world.watch": conversationParsers["world.watch"],
  });
  const show: Show = params["world.show"] ?? "all";
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const talks = useTalks();
  const speaking = useRealtimeStore((state) => state.typingByChat);
  const player = usePlayer();
  const { byId } = useCharacters();
  const [selection, select] = useSelection();
  const selectedId = selection?.kind === "character" ? selection.id : null;
  // Someone thinking aloud shows in their place, but isn't a talk to count,
  // filter by or lead with.
  const talkCount = [...talks.values()].reduce(
    (n, list) => n + list.filter(together).length,
    0,
  );
  const talking = show === "talking";
  const favorite = new Set(useWatchlist());
  const favorites = show === "favorites";

  const keepPerson = (c: CharacterSummary) =>
    (!favorites || favorite.has(c.id)) && (!q || matchesQuery(c, q));
  const keepTalk = (talk: Talk) =>
    (!favorites || talk.chat.members.some((m) => favorite.has(m))) &&
    (!q ||
      talk.chat.lastMessage?.text.toLowerCase().includes(q) ||
      talk.chat.members.some((m) => {
        const c = byId.get(m);
        return c ? matchesQuery(c, q) : false;
      }));

  const ranked = rankRooms(rooms, talks, player.placeId, speaking).map(
    (room): Place => {
      const placeMatch = Boolean(q) && room.label.toLowerCase().includes(q);
      const here = (talks.get(room.placeId) ?? []).filter((t) =>
        placeMatch
          ? !favorites || t.chat.members.some((m) => favorite.has(m))
          : keepTalk(t),
      );
      // A talk that's kept keeps all its people (a favorite's company too);
      // the rest are kept on their own.
      const inKept = new Set(here.flatMap((t) => t.chat.members));
      return {
        key: room.placeId,
        placeId: room.placeId,
        title: room.label,
        here: room.placeId === player.placeId,
        talks: talking ? here.filter(together) : here,
        people: room.members.filter(
          (c) =>
            inKept.has(c.id) ||
            (placeMatch ? !favorites || favorite.has(c.id) : keepPerson(c)),
        ),
      };
    },
  );
  // Where you are and where people talk lead; then those on their way, who
  // are going somewhere; then places where people only stand.
  const lively = (p: Place) =>
    p.here || (talks.get(p.placeId ?? "") ?? []).some(together);
  const places: Place[] = [
    ...ranked.filter(lively),
    ...(talking
      ? []
      : [
          {
            key: "traveling",
            title: t("groups.traveling"),
            here: false,
            talks: [],
            people: travelers.filter(keepPerson),
          },
        ]),
    ...ranked.filter((p) => !lively(p)),
    ...(talking
      ? []
      : [
          {
            key: "unplaced",
            title: t("groups.unplaced"),
            here: false,
            talks: [],
            people: unplaced.filter(keepPerson),
          },
        ]),
  ].filter((p) => (talking ? p.talks.some(together) : p.people.length > 0));

  const pick = (c: CharacterSummary) => {
    void select({ kind: "character", id: c.id });
    onNavigated?.();
  };
  const openPlace = (placeId: string) => {
    void select({ kind: "place", id: placeId });
    void setParams({
      "world.in": `${PLACE_PREFIX}${placeId}`,
      "world.talk": null,
      "world.as": null,
      "world.watch": null,
    });
    askToShowOnMap();
  };

  return (
    <ListPane
      head={
        <SearchInput
          aria-label={t("searchLabel")}
          placeholder={t("searchPlaceholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      }
    >
      <Segmented<Show>
        aria-label={t("filter.label")}
        stretch
        value={show}
        onValueChange={(next) =>
          next && void setParams({ "world.show": next === "all" ? null : next })
        }
        className="mb-3"
      >
        <SegmentedItem value="all">{t("filter.all")}</SegmentedItem>
        <SegmentedItem value="talking">
          {t("filter.talking")}
          {talkCount ? (
            <span className="ms-1.5 text-xs tabular-nums opacity-70">
              {talkCount}
            </span>
          ) : null}
        </SegmentedItem>
        <SegmentedItem value="favorites">{t("filter.favorites")}</SegmentedItem>
      </Segmented>
      <ListPaneScroll>
        {error || isLoading ? (
          <Note inset="list">{error ? t("error") : t("loading")}</Note>
        ) : places.length === 0 ? (
          q ? (
            <Note inset="list">{t("empty.noMatches", { query })}</Note>
          ) : talking ? (
            <EmptySeats
              title={t("empty.allQuietTitle")}
              action={
                <Button
                  tone="soft"
                  size="sm"
                  onClick={() => void setParams({ "world.show": null })}
                >
                  {t("empty.seeEveryone")}
                </Button>
              }
            >
              {t("empty.allQuietDescription")}
            </EmptySeats>
          ) : favorites ? (
            favorite.size ? (
              <EmptySeats title={t("empty.noFavoritesAroundTitle")}>
                {t("empty.noFavoritesAroundDescription")}
              </EmptySeats>
            ) : (
              <EmptySeats title={t("empty.noFavoritesYetTitle")}>
                {t("empty.noFavoritesYetDescription")}
              </EmptySeats>
            )
          ) : (
            <Note inset="list">{t("empty.nobodyActive")}</Note>
          )
        ) : (
          places.map((place) => (
            <section
              key={place.key}
              aria-label={place.title}
              className="flex flex-col gap-1"
            >
              <PlaceHeading
                place={place}
                onOpen={
                  place.placeId
                    ? () => openPlace(place.placeId as string)
                    : undefined
                }
              />
              <PlacePeople
                people={place.people}
                talks={place.talks}
                talkingOnly={talking}
                selectedId={selectedId}
                onPick={pick}
              />
            </section>
          ))
        )}
      </ListPaneScroll>
    </ListPane>
  );
}

/**
 * A place's name and how many are there; it opens the place on the map. A pin
 * marks where you are.
 */
function PlaceHeading({
  place,
  onOpen,
}: {
  place: Place;
  onOpen?: () => void;
}) {
  const t = useTranslations("world.whosWhere");
  const inner = (
    <>
      {place.here ? (
        <MapPinIcon
          aria-label={t("youAreHere")}
          className="size-3.5 shrink-0 self-center text-ui-accent-ink"
        />
      ) : null}
      <span className="truncate">{place.title}</span>
      <span className="ms-auto shrink-0 text-xs font-bold text-ui-soft tabular-nums">
        {place.people.length}
      </span>
    </>
  );
  const className =
    "flex w-full min-w-0 items-baseline gap-1.5 rounded-[0.625rem] px-3 py-0.5 text-start text-sm font-extrabold";
  return onOpen ? (
    <h2>
      <button
        type="button"
        onClick={onOpen}
        className={`${className} hover:text-ui-primary focus-visible:outline-2 focus-visible:outline-ui-primary`}
      >
        {inner}
      </button>
    </h2>
  ) : (
    <h2 className={className}>{inner}</h2>
  );
}
