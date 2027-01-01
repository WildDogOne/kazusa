"use client";

import type { CharacterSummary } from "@kazusa/client";
import { usePlainText } from "@kazusa/pages";
import { EyeIcon } from "lucide-react";
import { useQueryStates } from "nuqs";
import { useTranslations } from "use-intl";
import { useCharacters } from "@/hooks/use-characters";
import { usePlayer } from "@/hooks/use-location";
import { useSelfIn } from "@/hooks/use-self";
import { shortName } from "@/lib/format";
import { useFormatters } from "@/lib/i18n/format";
import { useRealtimeStore } from "@/lib/live/realtime-state";
import { actionLine } from "@/lib/source/chats/display";
import { serializeEntityRef } from "@/lib/state/entity-ref";
import { useActivityLabel, useActivityText } from "@/hooks/use-activity-label";
import { taskIcon } from "@/lib/state/task-icon";
import { markQuietSelection } from "@/lib/state/ui-store";
import { IconButton } from "@/ui/button";
import { ListRow } from "@/ui/list";
import { TalkGroup } from "@/ui/talk-group";
import { CharacterAvatar } from "../characters/character-avatar";
import { usePresence } from "../characters/presence";
import { conversationParsers, conversationPatch } from "../chats/open";
import { rememberTalkOrigin } from "./talk-origin";
import type { Talk } from "./talks";

/**
 * Who is at a place, the way the room is laid out: each talk as a group of the
 * people in it (nobody is in two), its latest line opening it, then everyone
 * else. `talkingOnly` leaves out those not talking.
 */
export function PlacePeople({
  people,
  talks,
  talkingOnly = false,
  selectedId,
  onPick,
}: {
  people: readonly CharacterSummary[];
  talks: readonly Talk[];
  talkingOnly?: boolean;
  selectedId?: string | null;
  onPick: (character: CharacterSummary) => void;
}) {
  const player = usePlayer();
  // One setter for every row: a list holds a hundred people.
  const [params, setParams] = useQueryStates(conversationParsers);
  // A talk open over the map comes before a watch (`WorldStage`). Only on
  // World: the watch stays in the address when another section opens, and
  // there the eye takes you back to it.
  const watchedId =
    params.view !== "world" || params["world.talk"]
      ? null
      : params["world.watch"];
  const byId = new Map(people.map((c) => [c.id, c]));
  const talking = new Set(talks.flatMap((t) => t.chat.members));
  const loose = talkingOnly ? [] : people.filter((c) => !talking.has(c.id));
  const row = (c: CharacterSummary) => (
    <li key={c.id}>
      <PersonRow
        character={c}
        current={selectedId === c.id}
        onPick={() => onPick(c)}
        {...(c.id === player.id
          ? {}
          : {
              watching: watchedId === c.id,
              onWatch: (from: Element) => {
                if (watchedId === c.id) return;
                rememberTalkOrigin(from);
                void setParams({
                  view: "world",
                  "world.talk": null,
                  "world.watch": c.id,
                });
              },
            })}
      />
    </li>
  );
  return (
    <ul className="flex flex-col gap-1">
      {talks.map((talk) => (
        <li key={talk.chat.id}>
          <TalkGroupOf
            talk={talk}
            people={talk.chat.members
              .map((m) => byId.get(m))
              .filter((c): c is CharacterSummary => Boolean(c))}
          >
            {(c) => row(c)}
          </TalkGroupOf>
        </li>
      ))}
      {loose.map(row)}
    </ul>
  );
}

function TalkGroupOf({
  talk,
  people,
  children,
}: {
  talk: Talk;
  people: readonly CharacterSummary[];
  children: (character: CharacterSummary) => React.ReactNode;
}) {
  const t = useTranslations("world.placePeople");
  const fmt = useFormatters();
  const selfOf = useSelfIn();
  const [params, setParams] = useQueryStates(conversationParsers);
  const speakers = useRealtimeStore(
    (state) => state.typingByChat[talk.chat.id],
  );
  const self = talk.mine ? selfOf(talk.chat) : "";
  const last = talk.chat.lastMessage;
  const { byId } = useCharacters();
  const who = (id: string | undefined, name: string | undefined) =>
    id && id === self
      ? t("you")
      : shortName((id && byId.get(id)) ?? name ?? "");
  // Thinking aloud, the line is plainly theirs: said with no name before it.
  // One left by someone who has since gone keeps its name.
  const theirs =
    talk.alone && !!last?.senderId && talk.chat.members.includes(last.senderId);
  const line = last
    ? last.type === "action"
      ? (() => {
          const told = actionLine(
            who(last.senderId, last.senderName),
            last.text,
            last.senderName,
          );
          return `${told.subject}${told.rest}`;
        })()
      : theirs
        ? t("quote", { text: last.text })
        : t("said", {
            name: who(last.senderId, last.senderName),
            text: last.text,
          })
    : undefined;
  const speaking = speakers?.length
    ? fmt.typing(
        speakers.map((s) => who(s.senderId, s.senderName)),
        "speaking",
      )
    : undefined;
  const names = fmt.list(people.map(shortName));

  return (
    <TalkGroup
      label={
        names
          ? talk.alone
            ? t("thinkingAloud", { names })
            : t("talking", { names })
          : talk.chat.name
      }
      line={line}
      speaking={speaking}
      openLabel={talk.mine ? t("joinTalk") : t("listenIn")}
      current={params["world.talk"] === talk.chat.id}
      open={talk.alone}
      onOpen={(event) => {
        rememberTalkOrigin(event.currentTarget);
        // Someone thinking aloud: their scene, followed wherever it goes.
        const alone = talk.alone && !talk.mine ? talk.others[0] : undefined;
        if (alone) {
          markQuietSelection(
            serializeEntityRef({ kind: "character", id: alone }),
          );
          void setParams({
            view: "world",
            "world.talk": null,
            "world.watch": alone,
            sel: { kind: "character", id: alone },
          });
          return;
        }
        const patch = conversationPatch(talk.chat, self || selfOf(talk.chat));
        if (patch.sel) markQuietSelection(serializeEntityRef(patch.sel));
        void setParams({ ...patch, "world.watch": null });
      }}
    >
      {people.map(children)}
    </TalkGroup>
  );
}

function PersonRow({
  character,
  current,
  onPick,
  watching = false,
  onWatch,
}: {
  character: CharacterSummary;
  current: boolean;
  onPick: () => void;
  /** They are the one being watched: the eye stays, pressed. */
  watching?: boolean;
  onWatch?: (from: Element) => void;
}) {
  const t = useTranslations("world.placePeople");
  return (
    <div className="group/person relative">
      <ListRow
        current={current}
        onClick={onPick}
        leading={
          <CharacterAvatar
            id={character.id}
            name={character.name}
            avatarUrl={character.avatarUrl}
            kind={character.kind}
          />
        }
        title={character.name}
        sub={<Activity character={character} />}
      />
      {/* Beside the row, not in it: a button can't hold another. */}
      {onWatch ? (
        <IconButton
          // One name either way: `aria-pressed` says it's on.
          label={t("watch", { name: character.name })}
          size="sm"
          aria-pressed={watching}
          // Stays once pressed, as Watch does on their profile.
          className="absolute inset-e-1.5 top-1/2 -translate-y-1/2 bg-ui-surface opacity-0 shadow-ui transition-opacity duration-150 group-focus-within/person:opacity-100 group-hover/person:opacity-100 aria-pressed:bg-ui-tint aria-pressed:text-ui-primary aria-pressed:opacity-100 [@media(hover:none)]:opacity-90 [@media(hover:none)]:aria-pressed:opacity-100"
          onClick={(event) => onWatch(event.currentTarget)}
        >
          <EyeIcon aria-hidden />
        </IconButton>
      ) : null}
    </div>
  );
}

/**
 * What someone is doing, by its category's icon and their own words; their
 * summary when they're doing nothing in particular.
 */
function Activity({ character }: { character: CharacterSummary }) {
  const { status } = usePresence(character);
  const activityLabel = useActivityLabel();
  const activityText = useActivityText();
  const plain = usePlainText();
  const task = status?.onstage === false ? undefined : status?.task;
  if (!task) return character.summary ? plain(character.summary) : null;
  const Icon = taskIcon(task.type);
  return (
    <>
      <Icon
        {...(task.description
          ? { "aria-label": activityLabel(task.type, true) }
          : { "aria-hidden": true })}
        className="me-1 inline size-3 align-[-0.125em]"
      />
      {activityText(task)}
    </>
  );
}
