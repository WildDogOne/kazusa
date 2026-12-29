"use client";

import type { CharacterSummary } from "@kazusa/client";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import type { WorldCharacter } from "@/lib/setup/setup";
import { groupByNearest, matchesQuery } from "@/lib/state/grouping";
import { Avatar } from "@/ui/avatar";
import { Button } from "@/ui/button";
import { SearchInput } from "@/ui/input";
import { Note } from "@/ui/note";
import { ClubGroupItem } from "../characters/club-group-item";
import { SetupCharacterCard } from "./character-card";

function toSummary(character: WorldCharacter): CharacterSummary {
  return {
    id: character.id,
    name: character.name,
    shortName: character.shortName,
    kind: "agent",
    aliases: [...(character.aliases ?? [])],
    ...(character.summary ? { summary: character.summary } : {}),
    ...(character.avatarUrl ? { avatarUrl: character.avatarUrl } : {}),
    ...(character.groups ? { groups: [...character.groups] } : {}),
  };
}

function setsEqual(a: ReadonlySet<string>, b: readonly string[]): boolean {
  return a.size === b.length && b.every((id) => a.has(id));
}

/**
 * Who starts active in a new game: grouped by club/circle (reusing Timeline's
 * `ClubGroupItem` and FLIP avatar stacks) beside a preview card. Setup and
 * Settings → General share it.
 */
export function CastPicker({
  characters,
  groupNames,
  recommended = [],
  locked = [],
  cast,
  onChange,
}: {
  characters: readonly WorldCharacter[];
  groupNames: Readonly<Record<string, string>>;
  /** The world's own pick, offered back as Recommended. */
  recommended?: readonly string[];
  /** Always active, whatever else is picked: the world's system agent. */
  locked?: readonly string[];
  cast: ReadonlySet<string>;
  onChange: (cast: ReadonlySet<string>) => void;
}) {
  const t = useTranslations("setup.castPicker");
  const tGrouping = useTranslations("characters.grouping");
  const [search, setSearch] = useState("");

  const summaries = useMemo(() => characters.map(toSummary), [characters]);
  const byId = useMemo(
    () => new Map(characters.map((c) => [c.id, c])),
    [characters],
  );

  const q = search.trim().toLowerCase();
  const groups = useMemo(() => {
    const filtered = summaries.filter(
      (c) =>
        !q ||
        matchesQuery(c, q) ||
        (c.groups ?? []).some((g) =>
          (groupNames[g] ?? g).toLowerCase().includes(q),
        ),
    );
    return groupByNearest(
      filtered,
      (id) => groupNames[id] ?? id,
      tGrouping("noGroup"),
    );
  }, [summaries, groupNames, q, tGrouping]);

  // Opens on who is picked: setup starts from the world's own pick.
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const group of groups) {
      if (group.members.some((m) => cast.has(m.id))) initial[group.key] = true;
    }
    if (Object.keys(initial).length === 0 && groups[0])
      initial[groups[0].key] = true;
    return initial;
  });

  const first = characters.find(({ id }) => cast.has(id)) ?? characters[0];
  const [inspectedId, setInspectedId] = useState<string | undefined>(
    () => first?.id,
  );
  const inspected = (inspectedId ? byId.get(inspectedId) : undefined) ?? first;

  const choose = (ids: Iterable<string>) =>
    onChange(new Set([...ids, ...locked]));
  const toggle = (ids: readonly string[], on: boolean) => {
    const next = new Set(cast);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    choose(next);
  };

  const allIds = useMemo(() => characters.map(({ id }) => id), [characters]);
  const isDefault = recommended.length > 0 && setsEqual(cast, recommended);
  const isAll = allIds.length > 0 && cast.size === allIds.length;
  const inspectedOn = inspected ? cast.has(inspected.id) : false;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center sm:gap-1.5">
        <div className="w-full min-w-0 sm:flex-1">
          <SearchInput
            aria-label={t("searchLabel")}
            placeholder={t("searchPlaceholder", { count: characters.length })}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="w-full bg-ui-ground"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {recommended.length > 0 ? (
            <Button
              size="sm"
              tone={isDefault ? "primary" : "soft"}
              onClick={() => choose(recommended)}
            >
              {t("recommended")}
            </Button>
          ) : null}
          <Button
            size="sm"
            tone={isAll ? "primary" : "ghost"}
            onClick={() => choose(allIds)}
          >
            {t("all")}
          </Button>
          <Button
            size="sm"
            tone="ghost"
            disabled={cast.size <= locked.length}
            onClick={() => choose([])}
          >
            {t("clear")}
          </Button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 sm:grid sm:grid-cols-[minmax(0,1fr)_19rem] sm:gap-4">
        <div
          role="list"
          aria-label={t("groupsLabel")}
          className="-mx-1 flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-1 sm:h-full"
        >
          {groups.length === 0 ? (
            <Note inset="list">{t("noMatch", { query: search })}</Note>
          ) : (
            groups.map((group) => {
              const selectedCount = group.members.filter((m) =>
                cast.has(m.id),
              ).length;
              const allSelected =
                selectedCount > 0 && selectedCount === group.members.length;
              const someSelected = selectedCount > 0 && !allSelected;
              return (
                <ClubGroupItem
                  key={group.key}
                  group={group}
                  open={q ? true : Boolean(openGroups[group.key])}
                  onOpenChange={(next) =>
                    setOpenGroups((prev) => ({ ...prev, [group.key]: next }))
                  }
                  highlight={
                    allSelected ? "all" : someSelected ? "some" : "none"
                  }
                  currentStyle="tint"
                  groupAction={{
                    active: allSelected,
                    label: allSelected
                      ? t("removeGroup", { name: group.label })
                      : t("selectGroup", { name: group.label }),
                    onToggle: () =>
                      toggle(
                        group.members.map((m) => m.id),
                        !allSelected,
                      ),
                  }}
                  memberState={(character) => {
                    const active = cast.has(character.id);
                    const fixed = locked.includes(character.id);
                    return {
                      current: inspected?.id === character.id,
                      active,
                      dim: !active,
                      locked: fixed,
                      actionLabel: fixed
                        ? t("alwaysActiveCharacter", { name: character.name })
                        : active
                          ? t("removeCharacter", { name: character.name })
                          : t("addCharacter", { name: character.name }),
                      onClick: () => setInspectedId(character.id),
                      onToggle: () => {
                        toggle([character.id], !active);
                        setInspectedId(character.id);
                      },
                    };
                  }}
                  renderAvatar={(member, size) => (
                    // Where the setup guide's cast reveal lands each face.
                    <span data-cast-id={member.id} className="inline-grid">
                      <Avatar
                        name={member.name}
                        src={member.avatarUrl}
                        size={size}
                        decorative
                      />
                    </span>
                  )}
                />
              );
            })
          )}
        </div>

        <SetupCharacterCard
          character={inspected}
          groupNames={groupNames}
          className="shrink-0 sm:h-full sm:overflow-y-auto"
          action={
            inspected ? (
              <Button
                size="sm"
                tone={inspectedOn ? "soft" : "primary"}
                className="hidden sm:inline-flex"
                disabled={locked.includes(inspected.id)}
                onClick={() => toggle([inspected.id], !inspectedOn)}
              >
                {locked.includes(inspected.id)
                  ? t("alwaysActive")
                  : inspectedOn
                    ? t("remove")
                    : t("add")}
              </Button>
            ) : undefined
          }
        />
      </div>
    </div>
  );
}
