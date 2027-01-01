"use client";

import type { CharacterSummary } from "@kazusa/client";
import { usePlainText } from "@kazusa/pages";
import { InfoIcon, MapPinIcon, SpeechIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useActivityText } from "@/hooks/use-activity-label";
import { useCharacterStatus, useCharacters } from "@/hooks/use-characters";
import { useSimNow } from "@/hooks/use-clock";
import { usePlace, usePlayer, usePosition } from "@/hooks/use-location";
import { useAccess } from "@/hooks/use-access";
import { useSelection } from "@/hooks/use-selection";
import { useFormatters } from "@/lib/i18n/format";
import type { Typist } from "@/lib/live/realtime-state";
import { chatSubject, isOneOnOne, listNames } from "@/lib/source/chats/display";
import type { ChatInfo } from "@/lib/source/chats/types";
import { useSources } from "@/lib/source/provider";
import { sameEntity, type EntityRef } from "@/lib/state/entity-ref";
import { taskIcon } from "@/lib/state/task-icon";
import { requestInspector } from "@/lib/state/ui-store";
import { IconButton } from "@/ui/button";
import { cx } from "@/ui/cx";
import { ChatAvatars, chatFaces, chatRoster } from "./chat-avatars";
import { PaneBackButton } from "@/ui/pane-nav";

/**
 * Who a conversation is with and what they're up to. The faces open them (one
 * person) or the conversation's details (several), and Details shows its
 * subject, pressed while the panel already does. `tools` sit before Details:
 * how a talk is drawn, full screen and the like.
 */
export function ConversationHeader({
  chat,
  userId,
  typists,
  leading,
  tools,
  inert,
  onTalkInPerson,
}: {
  chat: ChatInfo;
  userId: string;
  typists: readonly Typist[];
  /** Before the faces: a way back. */
  leading?: ReactNode;
  tools?: ReactNode;
  inert?: boolean;
  /** A DM partner standing where you are: talk face to face instead. */
  onTalkInPerson?: (id: string) => void;
}) {
  const t = useTranslations("chats.header");
  const { byId, isLoading } = useCharacters();
  const { operator } = useSources();
  const [selection, select] = useSelection();
  const { canPlay } = useAccess();
  const place = usePlace(chat.placeId);
  const direct = isOneOnOne(chat, userId);
  const others = chat.members.filter((id) => id !== userId);
  const subject = chatSubject(chat, userId);
  const showing = subject !== null && sameEntity(subject, selection);
  const show = (ref: EntityRef | null) => {
    if (ref) void select(ref);
    requestInspector();
  };
  const icon = chatFaces(chat, userId, { byId, operator, isLoading });
  const partner = direct ? icon.faces[0] : undefined;
  const title = chat.type === "huddle" && place ? place.name : chat.name;

  return (
    <header
      inert={inert}
      className="flex min-h-16 shrink-0 items-center gap-3 border-b border-ui-line ps-4 pe-2.5"
    >
      <PaneBackButton />
      {leading}
      {icon.faces.length > 0 ? (
        <button
          type="button"
          aria-label={
            partner
              ? t("aboutCharacter", { name: partner.name })
              : t("peopleIn", { title })
          }
          onClick={() => show(subject)}
          // On a phone the names under the title say who's there.
          className={cx(
            "shrink-0 rounded-full transition-transform duration-150 hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary active:scale-95",
            !direct && "max-sm:hidden",
          )}
        >
          <ChatAvatars {...icon} header direct={direct} />
        </button>
      ) : chat.type === "huddle" ? (
        <span className="grid size-10 shrink-0 place-items-center rounded-[0.875rem] bg-ui-tint text-ui-primary [&_svg]:size-5">
          <MapPinIcon aria-hidden />
        </span>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <h2 className="truncate text-[0.9375rem] leading-tight font-extrabold">
          {title}
        </h2>
        <ChatSubtitle chat={chat} userId={userId} typists={typists} />
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {tools}
        {direct && canPlay && others[0] && onTalkInPerson ? (
          <TalkInPerson id={others[0]} onTalk={onTalkInPerson} />
        ) : null}
        {subject ? (
          <IconButton
            label={t("details")}
            aria-pressed={showing}
            className={cx(showing && "bg-ui-tint text-ui-ink")}
            onClick={() => show(subject)}
          >
            <InfoIcon aria-hidden />
          </IconButton>
        ) : null}
      </div>
    </header>
  );
}

/**
 * Who is typing or speaking now, else who is there, or what a DM's partner is
 * doing and for how long. Task text is shown as written, never parsed.
 */
export function ChatSubtitle({
  chat,
  userId,
  typists,
}: {
  chat: ChatInfo;
  userId: string;
  typists: readonly Typist[];
}) {
  const t = useTranslations("chats.header");
  const format = useFormatters();
  const { byId, isLoading } = useCharacters();
  const { operator } = useSources();
  const direct = isOneOnOne(chat, userId);
  const className =
    "flex min-w-0 items-center gap-1 text-[0.8125rem] leading-tight text-ui-soft [&_svg]:size-3.5 [&_svg]:shrink-0";

  if (typists.length > 0) {
    const label = direct
      ? typists[0]?.mode === "speaking"
        ? t("speaking")
        : typists[0]?.recording
          ? t("recording")
          : t("typing")
      : format.typing(
          typists.map((item) => item.senderName),
          typists.every((item) => item.mode === "speaking")
            ? "speaking"
            : typists.every((item) => item.recording)
              ? "recording"
              : "typing",
        );
    return (
      <p
        key="typing"
        className={cx(
          className,
          "font-semibold text-ui-accent-ink motion-safe:animate-ui-fade-in",
        )}
      >
        <span className="truncate">{label}</span>
        <span aria-hidden="true" className="inline-flex gap-0.5 pt-1">
          {[
            "[animation-delay:0ms]",
            "[animation-delay:160ms]",
            "[animation-delay:320ms]",
          ].map((delay) => (
            <span
              key={delay}
              className={cx(
                "size-1 rounded-full bg-current motion-safe:animate-ui-dot",
                delay,
              )}
            />
          ))}
        </span>
      </p>
    );
  }
  const { members, limit, profile, pending } = chatRoster(chat, userId, {
    byId,
    operator,
    isLoading,
  });
  if (pending) return null;
  const names = listNames(
    members.map((id) => profile(id)?.name ?? id),
    limit,
  );
  if (chat.type === "huddle")
    return (
      <p className={className}>
        <SpeechIcon aria-hidden />
        <span className="truncate">
          {names
            ? chat.ended
              ? t("wasInPersonWith", { names })
              : t("inPersonWith", { names })
            : chat.ended
              ? t("wasInPersonAlone")
              : t("inPersonAlone")}
        </span>
      </p>
    );
  if (direct)
    return (
      <p className={className}>
        <Activity character={members[0] ? byId.get(members[0]) : undefined} />
      </p>
    );
  return (
    <p className={className}>
      <span className="truncate">
        {names ||
          (chat.members.includes(userId) ? t("justYou") : t("noOneHere"))}
      </span>
    </p>
  );
}

function Activity({ character }: { character: CharacterSummary | undefined }) {
  const t = useTranslations("chats.header");
  const format = useFormatters();
  const status = useCharacterStatus(
    character?.kind === "agent" ? character.id : undefined,
  );
  const now = useSimNow();
  const plain = usePlainText();
  const activityText = useActivityText();
  const task = status?.task;
  if (!task)
    return (
      <span className="truncate">
        {character?.summary ? plain(character.summary) : t("directMessage")}
      </span>
    );
  const Icon = taskIcon(task.type);
  return (
    <>
      <Icon aria-hidden />
      <span className="truncate">{activityText(task)}</span>
      {now !== 0 && task.endAt && task.endAt > now ? (
        <span className="shrink-0 tabular-nums">
          {t("timeLeft", { duration: format.duration(task.endAt - now) })}
        </span>
      ) : null}
    </>
  );
}

/** Only while they stand where you are. */
function TalkInPerson({
  id,
  onTalk,
}: {
  id: string;
  onTalk: (id: string) => void;
}) {
  const t = useTranslations("chats.header");
  const player = usePlayer();
  const position = usePosition(id);
  const together =
    position?.kind === "at" &&
    player.placeId !== undefined &&
    position.placeId === player.placeId;
  if (!together) return null;
  return (
    <IconButton label={t("talkInPerson")} onClick={() => onTalk(id)}>
      <SpeechIcon aria-hidden />
    </IconButton>
  );
}
