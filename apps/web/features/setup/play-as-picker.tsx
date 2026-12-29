"use client";

import { useMemo } from "react";
import { useTranslations } from "use-intl";
import type { WorldOption } from "@/lib/setup/setup";
import { Avatar } from "@/ui/avatar";
import { ChooseList } from "@/ui/choose-list";
import type { PickGroup } from "@/ui/pick-list";
import { SetupCharacterCard, WatchMark } from "./character-card";

/** The Play as choice for nobody: no character id starts with a colon. */
export const OBSERVER = ":observer";

/** Who the person plays from the first start: one of the cast, or nobody. */
export function PlayAsPicker({
  world,
  value,
  onChange,
}: {
  world: WorldOption;
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslations("setup.playAsPicker");
  const groupNames = useMemo(() => world.groupNames ?? {}, [world.groupNames]);
  const byId = useMemo(
    () => new Map(world.characters.map((c) => [c.id, c])),
    [world.characters],
  );
  const suggested =
    world.defaultUserCharacter &&
    world.defaultUserCharacter !== world.systemAgent
      ? byId.get(world.defaultUserCharacter)
      : undefined;

  const groups = useMemo<PickGroup[]>(() => {
    const itemFor = (
      character: (typeof world.characters)[number],
      fallbackSub?: string,
    ) => {
      const primary = character.groups?.[0];
      return {
        value: character.id,
        label: character.name,
        keywords: [...(character.aliases ?? [])],
        sub: primary ? (groupNames[primary] ?? primary) : fallbackSub,
        media: (
          <Avatar
            name={character.name}
            src={character.avatarUrl}
            size="sm"
            decorative
          />
        ),
      };
    };

    // The console operator is the console's: nobody plays them.
    const rest = world.characters
      .filter((c) => c.id !== suggested?.id && c.id !== world.systemAgent)
      .map((c) => itemFor(c));

    return [
      {
        label: t("watchGroup"),
        items: [
          {
            value: OBSERVER,
            label: t("observerLabel"),
            sub: t("observerSub"),
            keywords: t("observerKeywords")
              .split(",")
              .map((word) => word.trim())
              .filter(Boolean),
            media: <WatchMark />,
          },
        ],
      },
      ...(suggested
        ? [
            {
              label: t("recommendedGroup"),
              items: [itemFor(suggested, t("worldDefault"))],
            },
          ]
        : []),
      ...(rest.length
        ? [
            {
              label: t("charactersGroup"),
              items: rest,
            },
          ]
        : []),
    ];
  }, [world.characters, suggested, groupNames, t]);

  const chosen = value === OBSERVER ? undefined : byId.get(value);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 sm:grid sm:grid-cols-[minmax(0,1fr)_19rem] sm:gap-4">
      <ChooseList
        label={t("listLabel")}
        groups={groups}
        value={value}
        onValueChange={onChange}
        placeholder={t("searchPlaceholder", { count: world.characters.length })}
        className="min-h-0 flex-1 sm:h-full"
      />
      <SetupCharacterCard
        character={chosen}
        groupNames={groupNames}
        className="shrink-0 sm:h-full sm:overflow-y-auto"
      />
    </div>
  );
}
