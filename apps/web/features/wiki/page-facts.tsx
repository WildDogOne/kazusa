"use client";

import type {
  PlacesResponse,
  WikiKind,
  WikiPage,
  WikiReachResponse,
} from "@kazusa/client";
import {
  PageDetails as Details,
  PageFacts as Facts,
  useWayWords,
  type DetailId,
} from "@kazusa/pages";
import { useMemo, type MouseEvent } from "react";
import { BookUserIcon, HistoryIcon, MapIcon } from "lucide-react";
import { parseAsString, useQueryStates } from "nuqs";
import { useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import { isCast, useCastChange, useCharacters } from "@/hooks/use-characters";
import { usePlaces } from "@/hooks/use-location";
import { connectionsOf, placeName, planesOf } from "@kazusa/pages/map";
import { usePlacesResource } from "@/lib/source/provider";
import { removePicture, uploadPicture } from "@/lib/source/wiki/editor";
import { entityRefParser } from "@/lib/state/entity-ref";
import { Avatar } from "@/ui/avatar";
import { Button } from "@/ui/button";
import { CharacterAvatar } from "../characters/character-avatar";
import { useProfilePicture } from "../characters/profile-header";
import { timelineParsers, timelinePatch } from "../timeline/search-params";
import { PLACE_PREFIX, worldParsers } from "../world/world-state";
import { askToShowOnMap } from "../world/map/show-on-map";
import { wikiPatch } from "./open";
import { PictureOverlay } from "./pictures";
import { knownThrough, useLevelWord, useMembershipWord } from "./reach";
import { wikiParsers } from "./search-params";

/** A set's picture to show it by: its plain daytime one, else its first. */
export function backdropPreview(
  backdrops: PlacesResponse["backdrops"] | undefined,
  set: string | undefined,
): string | undefined {
  const files = set ? backdrops?.[set]?.files : undefined;
  if (!files?.length) return undefined;
  return (
    files.find((file) => !file.state && file.time === "day") ??
    files.find((file) => !file.state) ??
    files[0]
  ).url;
}

/** The box beside a page, from what this world knows of it now. */
export function PageFacts({
  page,
  fallback,
  reach,
  className,
}: {
  page?: WikiPage | undefined;
  fallback?: { id: string; name: string; kind?: WikiKind | undefined };
  reach?: WikiReachResponse | undefined;
  className?: string;
}) {
  const t = useTranslations("wiki");
  const tPictures = useTranslations("pages.pictures");
  const wayWords = useWayWords();
  const levelWord = useLevelWord();
  const membershipWord = useMembershipWord();
  const places = usePlaces();
  const { data: placesData } = usePlacesResource();
  const { byId } = useCharacters();
  const { canManage } = useAccess();
  const changeCast = useCastChange();
  const [params, setParams] = useQueryStates({
    ...wikiParsers,
    "tl.actors": timelineParsers["tl.actors"],
    "tl.watch": timelineParsers["tl.watch"],
    "world.in": worldParsers["world.in"],
    "world.talk": parseAsString,
    "world.as": parseAsString,
    sel: entityRefParser,
    view: parseAsString,
  });
  const jumpTo = (
    event: MouseEvent<HTMLAnchorElement>,
    sectionId: DetailId,
  ) => {
    if (!params["wiki.part"] || params["wiki.part"] === "page") return;
    event.preventDefault();
    void setParams({ "wiki.part": null }, { history: "replace" });
    let tries = 0;
    const scrollWhenMounted = () => {
      const target = document.getElementById(sectionId);
      if (target) {
        window.history.replaceState(null, "", `#${sectionId}`);
        target.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      if (++tries < 20) requestAnimationFrame(scrollWhenMounted);
    };
    requestAnimationFrame(scrollWhenMounted);
  };
  const id = page?.id ?? fallback?.id ?? "";
  const name = page?.name ?? fallback?.name ?? "";
  const kind = page?.kind ?? fallback?.kind;
  const place = page?.place ? places?.byId.get(id) : undefined;
  const person = kind === "person" ? byId.get(id) : undefined;
  const cast = isCast(person) ? person : undefined;
  const tried = useProfilePicture(cast);
  const placePicture = place
    ? backdropPreview(placesData?.backdrops, place.backdrop)
    : undefined;
  const picture = cast
    ? tried.picture
    : placePicture
      ? { src: placePicture }
      : undefined;
  const caption = cast ? tried.look : undefined;
  const changesPicture =
    canManage && (params["wiki.part"] ?? "page") === "page" ? cast : undefined;
  const inside = place && places ? (places.children.get(id) ?? []) : [];
  const routes = place && places ? connectionsOf(places, id) : [];
  const planes = useMemo(
    () => (places ? planesOf(places) : undefined),
    [places],
  );
  const hasMultiplePlanes = useMemo(
    () => (planes ? new Set(planes.values()).size > 1 : false),
    [planes],
  );
  const plane = place && planes ? planes.get(id) : undefined;
  const members = page?.group ? (reach?.members ?? []) : [];
  const groups =
    page?.in ?? (cast?.groups ?? []).map((ref) => ({ ref, level: undefined }));
  const knownBy = page ? knownThrough(page) : [];
  const everyone = knownBy.find(({ ref }) => ref.toLowerCase() === "everyone");

  return (
    <Facts
      name={name}
      person={kind === "person"}
      picture={picture}
      caption={caption}
      overPicture={
        changesPicture ? (
          <PictureOverlay
            key={id}
            what={tPictures("profilePicture", { name })}
            missing={!changesPicture.avatarUrl}
            onReplace={(file) =>
              changeCast(async () => {
                await uploadPicture({ kind: "avatar", owner: id }, file);
              })
            }
            onRemove={() =>
              changeCast(() => removePicture({ kind: "avatar", owner: id }))
            }
          />
        ) : undefined
      }
      actions={
        cast?.kind === "agent" || place ? (
          <>
            {cast?.kind === "agent" ? (
              <>
                <Button
                  tone="soft"
                  size="sm"
                  icon={<HistoryIcon aria-hidden />}
                  onClick={() =>
                    void setParams({
                      ...wikiPatch(null),
                      ...timelinePatch([cast.id]),
                    })
                  }
                >
                  {t("facts.timelineAction")}
                </Button>
                <Button
                  tone="soft"
                  size="sm"
                  icon={<BookUserIcon aria-hidden />}
                  onClick={() =>
                    void setParams(wikiPatch(null, { agent: cast.id }))
                  }
                >
                  {t("facts.theirWikiAction")}
                </Button>
              </>
            ) : null}
            {place ? (
              <Button
                tone="soft"
                size="sm"
                icon={<MapIcon aria-hidden />}
                onClick={() => {
                  void setParams({
                    ...wikiPatch(null),
                    view: "world",
                    "world.in": `${PLACE_PREFIX}${place.id}`,
                    "world.talk": null,
                    "world.as": null,
                    sel: { kind: "place", id: place.id },
                  });
                  askToShowOnMap();
                }}
              >
                {t("facts.onTheMapAction")}
              </Button>
            ) : null}
          </>
        ) : undefined
      }
      aliases={page?.aliases ?? cast?.aliases}
      home={page?.home}
      inside={
        place?.parent
          ? {
              id: place.parent,
              note:
                place.entryMinutes > 0
                  ? wayWords({ by: "walk", minutes: place.entryMinutes })
                  : undefined,
            }
          : undefined
      }
      plane={hasMultiplePlanes ? plane : undefined}
      counts={{
        "places-inside": inside.length,
        "ways-to": routes.length,
        members: members.length,
      }}
      groups={groups.map(({ ref, level }) => ({
        id: ref,
        note: level && membershipWord(level),
      }))}
      everyone={everyone && levelWord(everyone.level)}
      knownBy={knownBy
        .filter((group) => group !== everyone)
        .map(({ ref, level }) => ({ id: ref, note: levelWord(level) }))}
      onJump={jumpTo}
      className={className}
    />
  );
}

/** The lists under a page, from what this world knows of it now. */
export function PageDetails({
  page,
  reach,
}: {
  page: WikiPage;
  reach?: WikiReachResponse | undefined;
}) {
  const membershipWord = useMembershipWord();
  const wayWords = useWayWords();
  const places = usePlaces();
  const { byId } = useCharacters();
  const known = page.place ? places : undefined;
  const byName = (a: string, b: string) =>
    known ? placeName(known, a).localeCompare(placeName(known, b)) : 0;
  return (
    <Details
      inside={(known?.children.get(page.id) ?? [])
        .toSorted(byName)
        .map((id) => {
          const child = known?.byId.get(id);
          return {
            id,
            note:
              child && child.entryMinutes > 0
                ? wayWords({ by: "walk", minutes: child.entryMinutes })
                : undefined,
            text: child?.summary,
          };
        })}
      ways={(known?.byId.has(page.id) ? connectionsOf(known, page.id) : [])
        .toSorted((a, b) => byName(a.to, b.to))
        .map((route) => ({
          id: route.to,
          note: route.ways.map(wayWords).join(" · "),
          text: route.note,
        }))}
      members={(page.group ? (reach?.members ?? []) : []).map((member) => {
        const who = byId.get(member.id);
        return {
          id: member.id,
          note: member.level && membershipWord(member.level),
          face: who ? (
            <CharacterAvatar
              id={who.id}
              name={who.name}
              avatarUrl={who.avatarUrl}
              kind={who.kind}
              size="xs"
              decorative
            />
          ) : (
            <Avatar name={member.name} size="xs" decorative />
          ),
        };
      })}
    />
  );
}
