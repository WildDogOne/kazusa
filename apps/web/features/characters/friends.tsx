"use client";

import type { CharacterSummary } from "@kazusa/client";
import { PencilIcon } from "lucide-react";
import { parseAsString, useQueryStates } from "nuqs";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import { useCharacters } from "@/hooks/use-characters";
import { useFriends } from "@/hooks/use-friends";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useSelection } from "@/hooks/use-selection";
import { useSources } from "@/lib/source/provider";
import type { EntityRef } from "@/lib/state/entity-ref";
import { Button } from "@/ui/button";
import { Note } from "@/ui/note";
import { FriendAnswer } from "../chats/friend-gate";
import { wikiParsers } from "../wiki/search-params";
import { PersonChip } from "./person-chip";
import { charactersParsers, profilePatch } from "./search-params";

const OPENS = {
  view: parseAsString,
  ...charactersParsers,
  "wiki.part": wikiParsers["wiki.part"],
  "wiki.edit": wikiParsers["wiki.edit"],
  "wiki.raw": wikiParsers["wiki.raw"],
};

/** Rows of faces to start with; the rest open in place. */
const SHOWN = 12;

/** Who they can text, and the requests still waiting for an answer. */
export function CharacterFriendsSection({ entity }: { entity: EntityRef }) {
  const t = useTranslations("characters.friends");
  const folds = useTranslations("characters.detail.folds");
  const { player } = useSources();
  const { byId } = useCharacters();
  const { data, error } = useFriends(entity.id);
  const [all, setAll] = useState(false);
  const people = useMemo(() => {
    const named = (ids: readonly string[] = []) =>
      ids
        .flatMap((id) => byId.get(id) ?? [])
        .toSorted((a, b) => a.name.localeCompare(b.name));
    return {
      friends: named(data?.friends),
      incoming: named(data?.incoming),
      outgoing: named(data?.outgoing),
    };
  }, [data, byId]);
  if (!data) return <Note>{error ? t("loadError") : t("loading")}</Note>;
  const yours = entity.id === player.id;
  const { friends, incoming, outgoing } = people;
  const requests = incoming.length + outgoing.length > 0;
  const shown = all ? friends : friends.slice(0, SHOWN);
  return (
    <div className="flex flex-col gap-3">
      {incoming.length ? (
        <Group title={t("incoming")}>
          {yours ? (
            <ul className="flex flex-col gap-1.5">
              {incoming.map((person) => (
                <li
                  key={person.id}
                  className="flex flex-wrap items-center justify-between gap-1.5"
                >
                  <PersonChip person={person} />
                  <FriendAnswer id={person.id} name={person.name} size="sm" />
                </li>
              ))}
            </ul>
          ) : (
            <Faces people={incoming} />
          )}
        </Group>
      ) : null}
      {outgoing.length ? (
        <Group title={t("outgoing")}>
          <Faces people={outgoing} />
        </Group>
      ) : null}
      {friends.length ? (
        // Under requests they need a heading of their own; alone, the fold's does.
        <Group title={folds("friends")} quiet={!requests}>
          <Faces people={shown} />
          {friends.length > SHOWN ? (
            <Button
              tone="soft"
              size="sm"
              className="mt-1 self-start"
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all ? t("showFewer") : t("showAll", { count: friends.length })}
            </Button>
          ) : null}
        </Group>
      ) : (
        <Note>{t("empty")}</Note>
      )}
      <EditFriends id={entity.id} />
    </div>
  );
}

/** To their Relationships, where each pair is set. */
function EditFriends({ id }: { id: string }) {
  const t = useTranslations("characters.friends");
  const { canManage } = useAccess();
  const [params, setParams] = useQueryStates(OPENS);
  const [, select] = useSelection();
  const docked = useMediaQuery("(min-width: 1280px)");
  const there =
    params.view === "characters" &&
    params.character === id &&
    params["wiki.part"] === "people";
  if (!canManage || there) return null;
  return (
    <Button
      tone="soft"
      size="sm"
      className="self-start"
      icon={<PencilIcon aria-hidden />}
      onClick={() => {
        void setParams({ ...profilePatch(id), "wiki.part": "people" });
        // Closes the sheet this is in, which would cover them.
        if (!docked) void select(null);
      }}
    >
      {t("edit")}
    </Button>
  );
}

/** Folded: how many friends, and how many requests are waiting. */
export function CharacterFriendsSummary({ entity }: { entity: EntityRef }) {
  const t = useTranslations("characters.friends");
  const { data } = useFriends(entity.id);
  if (!data) return null;
  const requests = data.incoming.length + data.outgoing.length;
  return requests ? (
    <>{t("summaryWithRequests", { count: data.friends.length, requests })}</>
  ) : (
    <>{data.friends.length}</>
  );
}

function Group({
  title,
  quiet = false,
  children,
}: {
  title: string;
  quiet?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-1.5">
      {quiet ? null : (
        <h4 className="text-xs font-extrabold text-ui-soft">{title}</h4>
      )}
      {children}
    </section>
  );
}

function Faces({ people }: { people: readonly CharacterSummary[] }) {
  return (
    <ul className="flex flex-wrap gap-1">
      {people.map((person) => (
        <li key={person.id}>
          <PersonChip person={person} />
        </li>
      ))}
    </ul>
  );
}
