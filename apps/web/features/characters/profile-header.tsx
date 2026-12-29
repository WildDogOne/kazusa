"use client";

import type { CharacterSummary } from "@kazusa/client";
import {
  CastNav as PageTurner,
  placeInCast,
  type InfoboxPicture,
} from "@kazusa/pages";
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useQueryStates } from "nuqs";
import { useTranslations } from "use-intl";
import { useCharacters } from "@/hooks/use-characters";
import { usePortraits } from "@/hooks/use-scene";
import { entityRefParser } from "@/lib/state/entity-ref";
import { Button, IconButton } from "@/ui/button";
import { wikiParsers } from "../wiki/search-params";
import { useCastBook } from "./cast";
import { charactersParsers } from "./search-params";

/**
 * Back to the cast, the selection going with it, so the details panel doesn't
 * keep them beside a cast that is about everyone.
 */
function leaveProfile() {
  return {
    character: null,
    "wiki.part": null,
    "wiki.edit": null,
    "wiki.raw": null,
    "chars.look": null,
    sel: null,
  } as const;
}

/** Turning a page keeps the tab, to read the same part of the next person. */
function turnTo(id: string) {
  return {
    character: id,
    "wiki.edit": null,
    "wiki.raw": null,
    "chars.look": null,
  } as const;
}

/** Back to the cast, and the previous and next person in it. */
export function CastNav({
  id,
  onBack,
}: {
  id: string;
  onBack?: (leave: () => void) => void;
}) {
  const t = useTranslations("pages.cast");
  const { order } = useCastBook();
  const [, setParams] = useQueryStates({
    ...charactersParsers,
    "wiki.part": wikiParsers["wiki.part"],
    "wiki.edit": wikiParsers["wiki.edit"],
    "wiki.raw": wikiParsers["wiki.raw"],
    sel: entityRefParser,
  });
  const place = placeInCast(order, id);
  const { byId } = useCharacters();
  const prev = place?.prev ? byId.get(place.prev) : undefined;
  const next = place?.next ? byId.get(place.next) : undefined;

  return (
    <PageTurner
      index={place?.index ?? 0}
      total={place?.total ?? 0}
      onTurn={(way) => {
        const to = way === "previous" ? prev : next;
        if (to) void setParams(turnTo(to.id));
      }}
      back={
        <Button
          tone="ghost"
          size="sm"
          icon={<ArrowLeftIcon aria-hidden className="rtl:-scale-x-100" />}
          className="-ms-3"
          title={t("backTitle")}
          onClick={() => {
            const leave = () => void setParams(leaveProfile());
            if (onBack) onBack(leave);
            else leave();
          }}
        >
          {t("back")}
        </Button>
      }
      previous={
        <IconButton
          label={prev ? t("previousName", { name: prev.name }) : t("previous")}
          tone="ghost"
          size="sm"
          disabled={!prev}
          onClick={() => prev && void setParams(turnTo(prev.id))}
        >
          <ChevronLeftIcon aria-hidden className="rtl:-scale-x-100" />
        </IconButton>
      }
      next={
        <IconButton
          label={next ? t("nextName", { name: next.name }) : t("next")}
          tone="ghost"
          size="sm"
          disabled={!next}
          onClick={() => next && void setParams(turnTo(next.id))}
        >
          <ChevronRightIcon aria-hidden className="rtl:-scale-x-100" />
        </IconButton>
      }
    />
  );
}

/** Their profile picture, or on their Looks the portrait being tried on. */
export function useProfilePicture(character: CharacterSummary | undefined): {
  picture: InfoboxPicture | undefined;
  look: string | undefined;
} {
  const [{ "chars.look": chosen, "wiki.part": part }] = useQueryStates({
    ...charactersParsers,
    "wiki.part": wikiParsers["wiki.part"],
  });
  const look = part === "looks" ? chosen : null;
  const { data } = usePortraits(character && look ? character.id : undefined);
  if (!character) return { picture: undefined, look: undefined };
  const tried = look ? data?.portraits.find((p) => p.name === look) : undefined;
  if (tried)
    return {
      picture: { src: tried.url },
      look: tried.outfit ? `${tried.outfit} · ${tried.mood}` : tried.mood,
    };
  const src = character.avatarUrl;
  return { picture: src ? { src } : undefined, look: undefined };
}
