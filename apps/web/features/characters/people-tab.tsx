"use client";

import {
  statValue,
  statWord,
  type CharacterSummary,
  type FriendsResponse,
  type StatDefinition,
} from "@kazusa/client";
import {
  AcquaintanceCard,
  ACQUAINTANCES,
  Opinion,
  Opinions,
  PeopleSection,
} from "@kazusa/pages";
import { ArrowRightIcon, UserCheckIcon, UserXIcon } from "lucide-react";
import { useQueryStates } from "nuqs";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import { useCharacters } from "@/hooks/use-characters";
import { useFriends, useSetStartingFriends } from "@/hooks/use-friends";
import { useStats } from "@/hooks/use-stats";
import { usePageLookup, useWikiList, useWikiPage } from "@/hooks/use-wiki";
import { acquaintances, type Acquaintance } from "@/lib/characters/cast-book";
import { shortName } from "@/lib/format";
import { Avatar } from "@/ui/avatar";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";
import { Note } from "@/ui/note";
import { SwitchRow } from "@/ui/switch";
import { toast } from "@/ui/toast";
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
  const { data: friendList } = useFriends(isAgent ? character.id : undefined);
  const [open, setOpen] = useState<string | null>(null);
  const called = shortName(character);
  const { canManage } = useAccess();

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
            <>
              {canManage &&
              friendList &&
              people.some((one) => one.simulated) ? (
                <p className="-mt-2 text-[0.8125rem] text-pretty text-ui-soft">
                  {t("friendsHow")}
                </p>
              ) : null}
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
                      pair={
                        friendList && one.simulated
                          ? pairOf(friendList, one.id)
                          : undefined
                      }
                      open={open === one.id}
                      onToggle={() => setOpen(open === one.id ? null : one.id)}
                    />
                  </li>
                ))}
              </ul>
            </>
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
  pair,
  open,
  onToggle,
}: {
  self: CharacterSummary;
  one: Acquaintance;
  other: CharacterSummary | undefined;
  stats: readonly StatDefinition[];
  /** Undefined while it loads, and for who can't be friends. */
  pair: Pair | undefined;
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
        words.length || !one.simulated || pair ? (
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-ui-soft">
            {pair ? <Standing pair={pair} /> : null}
            {words.length ? (
              <span className="truncate font-bold text-ui-accent-ink">
                {words.join(" · ")}
              </span>
            ) : !one.simulated ? (
              <span>{t("notSimulated")}</span>
            ) : null}
          </span>
        ) : null
      }
      take={one.take}
      empty={t("noTakeYet", { name: shortName(self) })}
      open={open}
      onToggle={onToggle}
    >
      <Mirror self={self} one={one} other={other} pair={pair} />
    </AcquaintanceCard>
  );
}

/** What two characters are to each other on their phones. */
interface Pair {
  readonly friends: boolean;
  /** Whether they start as friends, which play can change. */
  readonly starts: boolean;
  /** Whether play has a say, so the default no longer changes them now. */
  readonly settled: boolean;
  /** Whether one of them ended it. */
  readonly ended: boolean;
}

const pairOf = (list: FriendsResponse, id: string): Pair => ({
  friends: list.friends.includes(id),
  starts: list.starting.includes(id),
  settled: list.settled.includes(id),
  ended: list.ended.includes(id),
});

/** Whether they are friends now, and whether that came of play. */
function Standing({ pair: { friends, starts, ended } }: { pair: Pair }) {
  const t = useTranslations("characters.people");
  const Icon = friends ? UserCheckIcon : UserXIcon;
  return (
    <span className="flex min-w-0 items-center gap-1 text-[0.8125rem] font-bold text-ui-ink">
      <Icon
        aria-hidden
        className={cx(
          "size-3.5 shrink-0",
          friends ? "text-ui-primary" : "text-ui-soft",
        )}
      />
      {t(
        friends
          ? starts
            ? "friends"
            : "becameFriends"
          : ended
            ? "stoppedBeingFriends"
            : "notFriends",
      )}
    </span>
  );
}

/** Whether two characters start as friends, for whoever runs the world to set. */
function FriendsSwitch({
  ids,
  pair: { friends, starts, settled, ended },
}: {
  ids: [string, string];
  pair: Pair;
}) {
  const t = useTranslations("characters.people");
  const setStartingFriends = useSetStartingFriends();
  const [saving, setSaving] = useState<boolean>();
  return (
    <div className="rounded-2xl bg-ui-surface inset-ring inset-ring-ui-line">
      <SwitchRow
        grouped
        label={t("friendsByDefault")}
        hint={t(
          !settled
            ? "defaultHint"
            : friends
              ? "defaultAfterFriends"
              : ended
                ? "defaultAfterEnd"
                : "defaultAfterRequest",
        )}
        checked={saving ?? starts}
        disabled={saving !== undefined}
        onCheckedChange={(next) => {
          setSaving(next);
          setStartingFriends({ pair: ids, friends: next })
            .catch((error: unknown) =>
              toast.error(t("friendsError"), {
                description: error instanceof Error ? error.message : undefined,
              }),
            )
            .finally(() => setSaving(undefined));
        }}
      />
    </div>
  );
}

/** Each side's page on the other, as far as there is one. */
function Mirror({
  self,
  one,
  other,
  pair,
}: {
  self: CharacterSummary;
  one: Acquaintance;
  other: CharacterSummary | undefined;
  pair: Pair | undefined;
}) {
  const t = useTranslations("characters.people");
  const tPages = useTranslations("pages.people");
  const [, setParams] = useQueryStates({
    ...charactersParsers,
    "wiki.part": wikiParsers["wiki.part"],
    "wiki.edit": wikiParsers["wiki.edit"],
    "wiki.raw": wikiParsers["wiki.raw"],
  });
  const { canManage } = useAccess();
  const mine = useWikiPage(one.id, self.id);
  const theirs = useWikiPage(one.simulated ? self.id : undefined, one.id);
  const selfName = shortName(self);
  const lookup = usePageLookup();
  const person = other ?? lookup(one.id);
  const otherName = shortName(person?.name === one.name ? person : one);
  return (
    <Opinions
      start={
        canManage && pair ? (
          <FriendsSwitch ids={[self.id, one.id]} pair={pair} />
        ) : null
      }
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
