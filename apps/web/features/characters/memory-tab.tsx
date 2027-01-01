"use client";

import type { CharacterSummary } from "@kazusa/client";
import { Prose } from "@kazusa/pages";
import { BookOpenIcon } from "lucide-react";
import { parseAsString, useQueryStates } from "nuqs";
import { useTranslations } from "use-intl";
import { useWikiCharacter } from "@/hooks/use-wiki-editor";
import { useWikiList } from "@/hooks/use-wiki";
import { shortName } from "@/lib/format";
import { useFormatters } from "@/lib/i18n/format";
import { Button } from "@/ui/button";
import { Note } from "@/ui/note";
import { wikiParsers } from "../wiki/search-params";
import { wikiPatch } from "../wiki/open";
import { MemoryEditor } from "./memory-editor";

/**
 * What they carry from day to day, as their sleep last wrote it, and the wiki
 * of their own that holds the rest.
 */
export function MemoryTab({
  character,
  editing = false,
  onClose,
}: {
  character: CharacterSummary;
  editing?: boolean;
  onClose?: () => void;
}) {
  const t = useTranslations("characters.memory");
  const fmt = useFormatters();
  const { data, error, isLoading, mutate } = useWikiCharacter(character.id);
  const { data: own } = useWikiList(character.id);
  const [, setParams] = useQueryStates({
    view: parseAsString,
    ...wikiParsers,
  });
  const called = shortName(character);
  const pages = own?.pages ?? [];
  const people = pages.filter((p) => p.kind === "person").length;
  const days = pages.filter((p) => p.kind === "day").length;
  const stories = pages.filter((p) => p.kind === "story").length;
  const concepts = pages.length - people - days - stories;
  const counts = [
    people ? t("counts.characters", { count: people }) : null,
    concepts ? t("counts.concepts", { count: concepts }) : null,
    stories ? t("counts.stories", { count: stories }) : null,
    days ? t("counts.days", { count: days }) : null,
  ].filter((part): part is string => part !== null);

  return (
    <div className="flex flex-col gap-8">
      <section
        aria-label={t("keptInMindLabel")}
        className="flex max-w-160 flex-col gap-3"
      >
        <div className="flex flex-col gap-0.5">
          <h3 className="text-[0.9375rem] font-extrabold">
            {t("keptInMindTitle", { name: called })}
          </h3>
          <p className="text-[0.8125rem] text-ui-soft">
            {t("keptInMindDescription")}
          </p>
        </div>
        {isLoading ? (
          <Note>{t("reading")}</Note>
        ) : error || !data ? (
          <Note>{t("readError")}</Note>
        ) : editing ? (
          <MemoryEditor
            id={character.id}
            memory={data.memory}
            onSaved={() => mutate()}
            onClose={() => onClose?.()}
          />
        ) : data.memory.text.trim() ? (
          <Prose text={data.memory.text} />
        ) : (
          <Note>{t("empty", { name: called })}</Note>
        )}
      </section>

      <section
        aria-label={t("wikiLabel", { name: called })}
        className="flex max-w-160 flex-col gap-3 border-t border-ui-line pt-4"
      >
        <div className="flex flex-col gap-0.5">
          <h3 className="text-[0.9375rem] font-extrabold">
            {t("wikiTitle", { name: called })}
          </h3>
          <p className="text-[0.8125rem] text-ui-soft">
            {counts.length
              ? t("wikiDescriptionWithCounts", { summary: fmt.list(counts) })
              : t("wikiDescriptionEmpty")}
          </p>
        </div>
        <Button
          tone="soft"
          size="sm"
          className="self-start"
          icon={<BookOpenIcon aria-hidden />}
          onClick={() =>
            void setParams(wikiPatch(null, { agent: character.id }))
          }
        >
          {t("openWiki", { name: called })}
        </Button>
      </section>
    </div>
  );
}
