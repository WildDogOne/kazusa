"use client";

import type { CharacterSummary } from "@kazusa/client";
import {
  EllipsisIcon,
  EyeIcon,
  LogOutIcon,
  MessagesSquareIcon,
  SpeechIcon,
} from "lucide-react";
import { useQueryStates } from "nuqs";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useActivityText } from "@/hooks/use-activity-label";
import { useAccess } from "@/hooks/use-access";
import { useBridges } from "@/hooks/use-bridges";
import { useCharacters } from "@/hooks/use-characters";
import { useChats } from "@/hooks/use-chats";
import { usePlace } from "@/hooks/use-location";
import { useSelection } from "@/hooks/use-selection";
import { useSelfIn } from "@/hooks/use-self";
import { listNames } from "@/lib/source/chats/display";
import { useSources } from "@/lib/source/provider";
import { Button, IconButton } from "@/ui/button";
import {
  Detail,
  DetailActions,
  DetailActionsEnd,
  DetailHeader,
  DetailMark,
  DetailSection,
} from "@/ui/detail";
import { EmptySeats } from "@/ui/empty-seats";
import { Fold, Folds } from "@/ui/fold";
import { ListRow } from "@/ui/list";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/ui/menu";
import { Note } from "@/ui/note";
import { CharacterAvatar } from "../characters/character-avatar";
import { usePresence } from "../characters/presence";
import { chatIcon, useChatTitle } from "../entities/chat-meta";
import {
  AddPeople,
  DiscordChannel,
  JoinGroup,
  LeaveChat,
  OpenToJoin,
  RemoveMember,
  RenameTitle,
  useAloneCopy,
} from "./chat-controls";
import { conversationParsers } from "./open";

const TITLE = "text-[1.0625rem] leading-tight font-extrabold text-balance";

/**
 * Laid out like a person or a place: what it is and what you can do with it
 * (leaving under More), who is in it, then the owner's sharing settings folded
 * away.
 */
export function ChatDetail({
  id,
  onClose,
}: {
  id: string;
  onClose?: () => void;
}) {
  const t = useTranslations("chats.detail");
  const [query, setParams] = useQueryStates(conversationParsers);
  const [, select] = useSelection();
  const { byId } = useCharacters();
  const { chats } = useChats();
  const selfOf = useSelfIn();
  const {
    title,
    type,
    mine,
    readable,
    ended,
    draft,
    placeId,
    joinable,
    members: everyone,
    gone,
  } = useChatTitle(id);
  const place = usePlace(placeId);
  const { canPlay, canManage } = useAccess();
  const { watching } = useSources();
  const bridges = useBridges();
  const [leaving, setLeaving] = useState(false);

  const self = selfOf({ members: everyone });
  const members = everyone.filter((m) => m !== self);
  const Icon = chatIcon(type);
  const own = chats.find((chat) => chat.id === id);
  const runsGroup = canPlay && own?.type === "group";
  const canAdd =
    Boolean(own) && canPlay && (runsGroup || own?.type === "huddle");
  const canLeave = canPlay && (own?.type === "group" || own?.type === "huddle");
  const canJoin =
    canPlay && !watching && !own && readable && type === "group" && !!joinable;
  const huddle = type === "huddle";
  const isOpen = huddle
    ? query.view === "world" && query["world.talk"] === id
    : query.view === "chats" && query["chats.id"] === id;
  const sharing =
    readable && !draft && type !== "huddle" && (canManage || bridges.enabled);

  const nameOf = (m: string) => byId.get(m)?.name ?? gone?.[m] ?? m;
  const names = members.map(nameOf);
  const meta = [
    t(`type.${type}`),
    draft
      ? t("meta.startsOnSend")
      : !mine
        ? ended
          ? t("meta.ended")
          : t("meta.watching")
        : type !== "direct"
          ? names.length === 0
            ? t("meta.justYou")
            : names.length <= 2
              ? t("meta.youAndNames", { names: listNames(names) })
              : t("meta.youAndOthers", { count: names.length })
          : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const alone = useAloneCopy({ type }, canAdd);

  return (
    <Detail label={title}>
      <DetailHeader
        media={
          <DetailMark>
            <Icon />
          </DetailMark>
        }
        title={<RenameTitle chat={own} title={title} className={TITLE} />}
        subtitle={
          <>
            {meta}
            {huddle && place ? (
              <>
                {" · "}
                <button
                  type="button"
                  className="font-bold text-ui-primary hover:underline hover:underline-offset-3"
                  onClick={() => void select({ kind: "place", id: place.id })}
                >
                  {place.name}
                </button>
              </>
            ) : null}
          </>
        }
        onClose={onClose}
      />

      {!readable ? (
        <Note inset="panel">{t("unavailable")}</Note>
      ) : canJoin || !isOpen || (own && canLeave) ? (
        <DetailActions label={t("actionsLabel", { title })}>
          {canJoin ? <JoinGroup id={id} title={title} /> : null}
          {!isOpen ? (
            <Button
              tone={canJoin ? "soft" : "primary"}
              icon={
                mine ? (
                  huddle ? (
                    <SpeechIcon aria-hidden />
                  ) : (
                    <MessagesSquareIcon aria-hidden />
                  )
                ) : (
                  <EyeIcon aria-hidden />
                )
              }
              onClick={() =>
                void setParams({
                  view: huddle ? "world" : "chats",
                  "chats.id": huddle ? null : id,
                  "world.talk": huddle ? id : null,
                })
              }
            >
              {huddle
                ? mine
                  ? t("open.joinTalk")
                  : t("open.listenIn")
                : mine
                  ? t("open.openChat")
                  : t("open.readAlong")}
            </Button>
          ) : null}
          {own && canLeave ? (
            <DetailActionsEnd>
              <Menu>
                <MenuTrigger
                  render={
                    <IconButton
                      label={t("moreLabel", { title })}
                      title={t("more")}
                      tone="soft"
                      size="md"
                    />
                  }
                >
                  <EllipsisIcon aria-hidden />
                </MenuTrigger>
                <MenuContent>
                  <MenuItem
                    danger
                    icon={<LogOutIcon aria-hidden />}
                    onSelect={() => setLeaving(true)}
                  >
                    {t("leave")}
                  </MenuItem>
                </MenuContent>
              </Menu>
              <LeaveChat
                chat={own}
                title={title}
                placeName={place?.name}
                open={leaving}
                onOpenChange={setLeaving}
              />
            </DetailActionsEnd>
          ) : null}
        </DetailActions>
      ) : null}

      {type !== "direct" ? (
        <DetailSection
          title={t("characters")}
          meta={members.length || undefined}
          action={
            own && canAdd ? (
              <AddPeople chat={own} placeName={place?.name} />
            ) : undefined
          }
        >
          {members.length === 0 && !draft ? (
            <EmptySeats slim title={mine ? alone.title : t("empty.title")}>
              {mine ? alone.body : t("empty.body")}
            </EmptySeats>
          ) : (
            <ul className="-mx-2 flex flex-col">
              {members.map((m) => {
                const character = byId.get(m);
                return (
                  <li
                    key={m}
                    className="group/member flex items-center gap-1 pe-2"
                  >
                    <div className="min-w-0 flex-1">
                      {character ? (
                        <MemberRow
                          character={character}
                          onPick={() =>
                            void select({ kind: "character", id: character.id })
                          }
                        />
                      ) : (
                        <ListRow
                          onClick={() => {}}
                          title={
                            m.startsWith("guest:") ? t("guest") : nameOf(m)
                          }
                        />
                      )}
                    </div>
                    {runsGroup && own ? (
                      <RemoveMember chat={own} id={m} name={nameOf(m)} />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </DetailSection>
      ) : null}

      {sharing ? (
        <Folds>
          <Fold
            value="sharing"
            title={t("sharing.title")}
            summary={
              [
                joinable ? t("sharing.openToJoin") : null,
                bridges.data?.links.some((l) => l.chatId === id)
                  ? t("sharing.onDiscord")
                  : null,
              ]
                .filter(Boolean)
                .join(" · ") || t("sharing.private")
            }
          >
            <div className="flex flex-col gap-2">
              {canManage && type === "group" ? (
                <OpenToJoin id={id} joinable={!!joinable} />
              ) : null}
              <DiscordChannel id={id} direct={type === "direct"} />
            </div>
          </Fold>
        </Folds>
      ) : null}
    </Detail>
  );
}

/** Someone in the chat: their face and what they're up to. */
function MemberRow({
  character,
  onPick,
}: {
  character: CharacterSummary;
  onPick: () => void;
}) {
  const t = useTranslations("chats.detail");
  const { status, presence } = usePresence(character);
  const presenceText =
    presence === "unknown" ? undefined : t(`presence.${presence}`);
  const activityText = useActivityText();
  const sub = status?.task ? activityText(status.task) : presenceText;
  return (
    <ListRow
      onClick={onPick}
      leading={
        <CharacterAvatar
          id={character.id}
          name={character.name}
          avatarUrl={character.avatarUrl}
          kind={character.kind}
          size="sm"
          decorative
        />
      }
      title={character.name}
      sub={sub}
    />
  );
}
