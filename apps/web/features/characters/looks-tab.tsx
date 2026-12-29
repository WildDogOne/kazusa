"use client";

import type { CharacterSummary } from "@kazusa/client";
import { Looks, placedFrame } from "@kazusa/pages";
import { useQueryStates } from "nuqs";
import { useTranslations } from "use-intl";
import { usePortraits } from "@/hooks/use-scene";
import { useWornOutfit } from "@/hooks/use-stats";
import { useWikiCharacter } from "@/hooks/use-wiki-editor";
import { shortName } from "@/lib/format";
import { Note } from "@/ui/note";
import { LooksEditor } from "./looks-editor";
import { charactersParsers } from "./search-params";

/**
 * Every way they can be drawn and the stickers they send, by outfit. Pressing a
 * portrait tries it on: the figure beside the book changes until you leave.
 */
export function LooksTab({
  character,
  editing = false,
  onClose,
}: {
  character: CharacterSummary;
  /** Opened to be changed, by whoever runs the world. */
  editing?: boolean;
  onClose?: () => void;
}) {
  const t = useTranslations("characters.looks");
  const { data, error, isLoading, mutate } = useWikiCharacter(character.id);
  const { data: set } = usePortraits(character.id);
  const frames = new Map(
    (set?.portraits ?? []).map((p) => [
      p.name,
      placedFrame(p.placement, set?.size, set?.eyeline),
    ]),
  );
  const [{ "chars.look": look }, setParams] = useQueryStates(charactersParsers);
  const worn = useWornOutfit(character.id);
  const called = shortName(character);
  if (isLoading) return <Note>{t("loading", { name: called })}</Note>;
  if (error || !data) return <Note>{t("readError")}</Note>;
  if (editing)
    return (
      <LooksEditor
        character={data}
        onChanged={() => mutate()}
        onClose={() => onClose?.()}
      />
    );
  if (!data.portraits.length && !data.stickers.length)
    return <Note>{t("empty", { name: called })}</Note>;

  return (
    <Looks
      name={character.name}
      looks={data.portraits.map((picture) => ({
        ...picture,
        frame: frames.get(picture.name),
      }))}
      stickers={data.stickers}
      outfits={data.outfits}
      worn={worn ?? null}
      tried={look}
      onTry={(next) =>
        void setParams({ "chars.look": next }, { history: "replace" })
      }
    />
  );
}
