"use client";

import { RichText } from "@kazusa/pages";
import type { ComponentType } from "react";
import { useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import { useCharacters } from "@/hooks/use-characters";
import { useRunsOnModel } from "@/hooks/use-models";
import { useSources } from "@/lib/source/provider";
import type { EntityRef } from "@/lib/state/entity-ref";
import { Detail, DetailAbout, DetailHeader } from "@/ui/detail";
import { Fold, Folds } from "@/ui/fold";
import { Note } from "@/ui/note";
import { CharacterRecentSection, CharacterRecentSummary } from "./recent";
import { CharacterFriendsSection, CharacterFriendsSummary } from "./friends";
import { CharacterStatesSection, CharacterStatesSummary } from "./states";
import { useWorldNow } from "../world/world-state";
import { CharacterActions, FailureLine, StatusLine } from "./character-actions";
import { CharacterAvatar } from "./character-avatar";
import { Desires } from "./desires";
import { usePresence } from "./presence";
import { RightNow } from "./right-now";
import {
  CharacterContextSection,
  CharacterContextSummary,
  CharacterModelSection,
  CharacterModelSummary,
} from "./settings-folds";

type FoldSpec = {
  value: string;
  title: string;
  Section: ComponentType<{ entity: EntityRef }>;
  Summary: ComponentType<{ entity: EntityRef }>;
};

/**
 * The folds under someone's live state: their states and friends, and for
 * whoever runs the world their model and context. `recent` adds their latest
 * events, which a profile shows as its Story instead.
 */
export function CharacterFolds({
  id,
  recent = true,
  yours = false,
}: {
  id: string;
  recent?: boolean;
  /** The one you play: you think for them, so no recent turns, model or context. */
  yours?: boolean;
}) {
  const t = useTranslations("characters.detail");
  const { hasPermission } = useAccess();
  const runsOnModel = useRunsOnModel({ id });
  const { byId } = useCharacters();
  const entity: EntityRef = { kind: "character", id };
  const folds: FoldSpec[] = [
    {
      value: "states",
      title: t("folds.states"),
      Section: CharacterStatesSection,
      Summary: CharacterStatesSummary,
    },
    ...(byId.get(id)?.kind === "agent"
      ? [
          {
            value: "friends",
            title: t("folds.friends"),
            Section: CharacterFriendsSection,
            Summary: CharacterFriendsSummary,
          },
        ]
      : []),
    ...(recent && !yours
      ? [
          {
            value: "recent",
            title: t("folds.recent"),
            Section: CharacterRecentSection,
            Summary: CharacterRecentSummary,
          },
        ]
      : []),
    ...(hasPermission("manage") && runsOnModel && !yours
      ? [
          {
            value: "model",
            title: t("folds.model"),
            Section: CharacterModelSection,
            Summary: CharacterModelSummary,
          },
          {
            value: "context",
            title: t("folds.context"),
            Section: CharacterContextSection,
            Summary: CharacterContextSummary,
          },
        ]
      : []),
  ];
  return (
    <Folds>
      {folds.map(({ value, title, Section, Summary }) => (
        <Fold
          key={value}
          value={value}
          title={title}
          summary={<Summary entity={entity} />}
        >
          <Section entity={entity} />
        </Fold>
      ))}
    </Folds>
  );
}

/**
 * Read in the order a watcher asks: who is this, what can I do, where are they
 * and with whom, how do they feel. Their profile in Characters goes deeper.
 */
export function CharacterDetail({
  id,
  onClose,
}: {
  id: string;
  onClose?: () => void;
}) {
  const t = useTranslations("characters.detail");
  const { byId, isLoading } = useCharacters();
  const character = byId.get(id);
  const { status, presence } = usePresence({ id, kind: character?.kind });
  const { rooms } = useWorldNow();
  const { player } = useSources();
  const yours = id === player.id;

  if (!character)
    return isLoading ? null : <Note inset="panel">{t("notFound")}</Note>;

  const room = rooms.find((r) => r.members.some((m) => m.id === id));
  const company = room?.members.filter((m) => m.id !== id) ?? [];
  const failure = status?.brain === "thinking" ? undefined : status?.failure;

  return (
    <Detail label={character.name}>
      <DetailHeader
        media={
          <CharacterAvatar
            id={character.id}
            name={character.name}
            avatarUrl={character.avatarUrl}
            kind={character.kind}
          />
        }
        title={character.name}
        subtitle={<StatusLine character={character} presence={presence} />}
        onClose={onClose}
      />

      {failure ? <FailureLine failure={failure} /> : null}

      <CharacterActions character={character} />

      {character.summary ? (
        <DetailAbout>
          <RichText text={character.summary} />
        </DetailAbout>
      ) : null}

      <RightNow character={character} company={company} yours={yours} />

      {character.kind === "agent" && !yours ? <Desires id={id} /> : null}

      <CharacterFolds id={id} yours={yours} />
    </Detail>
  );
}
