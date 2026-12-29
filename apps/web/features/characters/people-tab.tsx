"use client";

import {
  statValue,
  statWord,
  type CharacterSummary,
  type StatDefinition,
} from "@kazusa/client";
import {
  AcquaintanceCard,
  ACQUAINTANCES,
  Opinion,
  Opinions,
  PeopleSection,
} from "@kazusa/pages";
import { ArrowRightIcon } from "lucide-react";
import { useQueryStates } from "nuqs";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { useCharacters } from "@/hooks/use-characters";
import { useStats } from "@/hooks/use-stats";
import { usePageLookup, useWikiList, useWikiPage } from "@/hooks/use-wiki";
import { acquaintances, type Acquaintance } from "@/lib/characters/cast-book";
import { shortName } from "@/lib/format";
import { Avatar } from "@/ui/avatar";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";
import { Note } from "@/ui/note";
import { wikiParsers } from "../wiki/search-params";
import { WhoKnows } from "../wiki/who-knows";
import { CharacterAvatar } from "./character-avatar";
import { charactersParsers, profilePatch } from "./search-params";

/**
 * Who they know, each in their own words, then who knows them. Opening someone
 * sets the two views side by side: what each makes of the other, and what each
 * guesses the other thinks, which is where people are most often wrong.
 */
export function PeopleTab({ character }: { character: CharacterSummary }) {
  const t = useTranslations("characters.people");
  const tPages = useTranslations("pages");
  const isAgent = character.kind === "agent";
  const own = useWikiList(isAgent ? character.id : undefined);
  const { data: list, isLoading } = own;
  const { characters, byId } = useCharacters();
  const { data: stats } = useStats();
  const [open, setOpen] = useState<string | null>(null);
  const called = shortName(character);

  const pairStats = useMemo(
    () => (stats?.catalog ?? []).filter((stat) => stat.on === "pair"),
    [stats],
  );
  const people = useMemo(
    () =>
      acquaintances({
        self: character.id,
        pages: isAgent ? (list?.pages ?? []) : [],
        simulated: new Set(
          characters.filter((c) => c.kind === "agent").map((c) => c.id),
        ),
        toward: stats?.records[character.id]?.toward ?? {},
      }),
    [character.id, isAgent, list, characters, stats],
  );

  return (
    <div className="flex flex-col gap-8">
      {isAgent ? (
        <PeopleSection
          title={tPages("whoKnows", { name: called })}
          count={people.length}
        >
          {isLoading ? (
            <Note>{t("readingNotes", { name: called })}</Note>
          ) : own.error ? (
            <Note>{t("readWikiError", { name: called })}</Note>
          ) : people.length === 0 ? (
            <Note>{t("empty", { name: called })}</Note>
          ) : (
            <ul className={ACQUAINTANCES}>
              {people.map((one) => (
                <li
                  key={one.id}
                  className={cx(open === one.id && "col-span-full")}
                >
                  <Acquaintance
                    self={character}
                    one={one}
                    other={byId.get(one.id)}
                    stats={pairStats}
                    open={open === one.id}
                    onToggle={() => setOpen(open === one.id ? null : one.id)}
                  />
                </li>
              ))}
            </ul>
          )}
        </PeopleSection>
      ) : null}
      <WhoKnows id={character.id} />
    </div>
  );
}

function Face({
  id,
  name,
  other,
  size = "md",
}: {
  id: string;
  name: string;
  other: CharacterSummary | undefined;
  size?: "xs" | "sm" | "md";
}) {
  return other ? (
    <CharacterAvatar
      id={id}
      name={other.name}
      avatarUrl={other.avatarUrl}
      kind={other.kind}
      size={size}
      decorative
    />
  ) : (
    <Avatar name={name} size={size} decorative />
  );
}

/** Where the states they hold toward them stand, as words. */
function towardWords(
  stats: readonly StatDefinition[],
  toward: Acquaintance["toward"],
): string[] {
  return stats
    .filter((stat) => stat.name in toward)
    .map((stat) => statWord(stat, statValue(stat, toward[stat.name])));
}

function Acquaintance({
  self,
  one,
  other,
  stats,
  open,
  onToggle,
}: {
  self: CharacterSummary;
  one: Acquaintance;
  other: CharacterSummary | undefined;
  stats: readonly StatDefinition[];
  open: boolean;
  onToggle: () => void;
}) {
  const t = useTranslations("characters.people");
  const words = towardWords(stats, one.toward);
  return (
    <AcquaintanceCard
      name={one.name}
      face={<Face id={one.id} name={one.name} other={other} />}
      under={
        words.length ? (
          <span className="truncate text-xs font-bold text-ui-accent-ink">
            {words.join(" · ")}
          </span>
        ) : !one.simulated ? (
          <span className="text-xs text-ui-soft">{t("notSimulated")}</span>
        ) : null
      }
      take={one.take}
      empty={t("noTakeYet", { name: shortName(self) })}
      open={open}
      onToggle={onToggle}
    >
      <Mirror self={self} one={one} other={other} />
    </AcquaintanceCard>
  );
}

/** Each side's page on the other, as far as there is one. */
function Mirror({
  self,
  one,
  other,
}: {
  self: CharacterSummary;
  one: Acquaintance;
  other: CharacterSummary | undefined;
}) {
  const t = useTranslations("characters.people");
  const tPages = useTranslations("pages.people");
  const [, setParams] = useQueryStates({
    ...charactersParsers,
    "wiki.part": wikiParsers["wiki.part"],
    "wiki.edit": wikiParsers["wiki.edit"],
    "wiki.raw": wikiParsers["wiki.raw"],
  });
  const mine = useWikiPage(one.id, self.id);
  const theirs = useWikiPage(one.simulated ? self.id : undefined, one.id);
  const selfName = shortName(self);
  const lookup = usePageLookup();
  const person = other ?? lookup(one.id);
  const otherName = shortName(person?.name === one.name ? person : one);
  return (
    <Opinions
      end={
        other && other.kind === "agent" ? (
          <Button
            tone="ghost"
            size="sm"
            className="self-end"
            icon={<ArrowRightIcon aria-hidden className="rtl:-scale-x-100" />}
            onClick={() => void setParams(profilePatch(one.id))}
          >
            {tPages("profileOf", { name: otherName })}
          </Button>
        ) : null
      }
    >
      <Opinion
        by={selfName}
        about={otherName}
        face={<Face id={self.id} name={self.name} other={self} size="sm" />}
        opinion={mine.data?.personal}
      >
        <Note>
          {mine.isLoading
            ? tPages("reading")
            : mine.error
              ? tPages("readNotesError", { name: selfName })
              : t("noMoreWritten", { by: selfName, about: otherName })}
        </Note>
      </Opinion>
      <Opinion
        by={otherName}
        about={selfName}
        face={<Face id={one.id} name={one.name} other={other} size="sm" />}
        opinion={theirs.data?.personal}
      >
        <Note>
          {!one.simulated
            ? t("notSimulatedNoView", { name: otherName })
            : theirs.isLoading
              ? tPages("reading")
              : theirs.error
                ? tPages("readNotesError", { name: otherName })
                : tPages("noPageOn", { by: otherName, about: selfName })}
        </Note>
      </Opinion>
    </Opinions>
  );
}
