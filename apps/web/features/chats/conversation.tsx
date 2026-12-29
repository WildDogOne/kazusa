"use client";

import type { BrainTurn } from "@kazusa/client";
import { EyeIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import { useBrainTrace } from "@/hooks/use-brain";
import { useCharacters, useCharacterStatus } from "@/hooks/use-characters";
import { useChatActions } from "@/hooks/use-chats";
import { useFriendship } from "@/hooks/use-friends";
import { useObservedMessages } from "@/hooks/use-observed-chats";
import { useParticipantResolver } from "@/hooks/use-participants";
import { shortName } from "@/lib/format";
import { useTyping } from "@/lib/live/realtime-state";
import { brainActivity } from "@/lib/source/brain/activity";
import type { Chat, ChatInfo } from "@/lib/source/chats/types";
import { useSources } from "@/lib/source/provider";
import { openVisitorWelcome } from "@/lib/state/ui-store";
import { COMPOSER_DOCK } from "@/ui/composer";
import { cx } from "@/ui/cx";
import { CharacterAvatar } from "../characters/character-avatar";
import { ConversationHeader } from "./conversation-header";
import { AiNotice } from "./ai-notice";
import { FriendGate, GoneNote, useStrangersCopy } from "./friend-gate";
import { ChatAlone, ChatFailure, EmptyRoom } from "./notices";
import { ReplyBox } from "./reply-box";
import { Transcript } from "./transcript";
import { useConversation } from "./use-conversation";

/** The system admin's work is the player's to watch; a character's is theirs. */
const ADMIN_TURNS = 20;

/**
 * A text conversation you're in: who it's with, the transcript, and the reply
 * box floating over its foot. A draft becomes real on its first send.
 */
/**
 * The console's latest run failure. Turns are newest first; a message sent as a
 * run failed waits after it, unanswered, and the failure is still the news.
 */
function latestFailure(
  turns: readonly BrainTurn[] | undefined,
): BrainTurn["failure"] {
  const [newest, before] = turns ?? [];
  return (
    newest?.failure ??
    (newest?.id.startsWith("waiting:") ? before?.failure : undefined)
  );
}

export function Conversation({
  chat,
  onSent,
  onAsked,
  onTalkInPerson,
}: {
  chat: Chat;
  onSent: (chat: Chat) => void;
  /** A friend request made a draft with this person a real chat. */
  onAsked: (id: string) => void;
  onTalkInPerson: (id: string) => void;
}) {
  const t = useTranslations("chats.conversation");
  const { player, world } = useSources();
  const { byId } = useCharacters();
  const { refreshChats } = useChatActions();
  const friendshipWith = useFriendship();
  const strangersCopy = useStrangersCopy();
  const typists = useTyping(chat.id);
  const resolve = useParticipantResolver();
  const { history, pending, retry, reply, self, others, canPlay } =
    useConversation(chat, { onSent });

  // The operator's console: what its own brain is doing shows here.
  const console = world?.console;
  const admin =
    console &&
    chat.type === "direct" &&
    !chat.draft &&
    chat.members.includes(console.member) &&
    chat.members.some((id) => id.startsWith("user:"))
      ? console.agent
      : undefined;
  const adminThinking = useCharacterStatus(admin)?.brain === "thinking";
  const { data: trace } = useBrainTrace(admin, ADMIN_TURNS, adminThinking);
  const activity = useMemo(
    () => (trace ? brainActivity(trace.turns, history.messages) : []),
    [trace, history.messages],
  );
  const alone = !chat.draft && chat.type === "group" && others.length === 0;
  const [other] = others;
  const gone = chat.type === "direct" && other && chat.gone?.[other];
  const friendship =
    chat.type === "direct" && self === player.id && other
      ? friendshipWith(other)
      : undefined;
  const person = byId.get(other ?? "");
  const called = shortName(person ?? chat.name);
  const strangers =
    friendship === "none" && person
      ? {
          ...strangersCopy(called),
          media: (
            <CharacterAvatar
              id={person.id}
              name={person.name}
              avatarUrl={person.avatarUrl}
              kind={person.kind}
              size="lg"
              decorative
            />
          ),
        }
      : undefined;
  const blank = !history.isLoading && history.messages.length === 0;
  // Choosing a screenshot, nothing is sent: its bar takes the reply box's place.
  const [shooting, setShooting] = useState(false);

  return (
    <section
      aria-label={chat.name}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <ConversationHeader
        chat={chat}
        userId={self}
        typists={typists}
        onTalkInPerson={onTalkInPerson}
      />
      <Transcript
        chat={chat}
        messages={history.messages}
        pending={pending}
        typists={typists}
        isLoading={history.isLoading}
        error={history.error}
        hasMore={history.hasMore}
        isLoadingOlder={history.isLoadingOlder}
        onLoadOlder={history.loadOlder}
        onRetry={retry}
        resolve={resolve}
        userId={self}
        activity={activity}
        activityRunning={adminThinking}
        welcome={strangers}
        after={alone ? <ChatAlone chat={chat} canAdd={canPlay} /> : null}
        onShooting={setShooting}
      />
      <div className={cx("shrink-0", COMPOSER_DOCK, shooting && "hidden")}>
        <ChatFailure
          members={others}
          own={
            admin && console
              ? {
                  id: console.member,
                  // A run under way hasn't failed yet.
                  failure: adminThinking
                    ? undefined
                    : latestFailure(trace?.turns),
                }
              : undefined
          }
        />
        {gone ? (
          <GoneNote name={gone} />
        ) : other && friendship && friendship !== "friends" ? (
          <FriendGate
            key={friendship}
            id={other}
            name={person?.name ?? chat.name}
            called={called}
            friendship={friendship}
            bare={Boolean(strangers) && blank}
            onAsked={() => {
              // The request is the chat's first line: open the real one.
              if (chat.draft) void refreshChats().then(() => onAsked(other));
            }}
          />
        ) : (
          <ReplyBox
            {...reply}
            placeholder={t("messagePlaceholder", { name: chat.name })}
            className="mx-auto max-w-3xl"
          />
        )}
        <AiNotice
          members={chat.members}
          className="pt-1.5 pb-2 text-center text-balance"
        />
      </div>
    </section>
  );
}

/**
 * A text conversation you're not in, read from outside: no reply box, nothing
 * that passes for taking part, and a note that nobody in it can tell.
 */
export function ObservedConversation({ chat }: { chat: ChatInfo }) {
  const t = useTranslations("chats.conversation");
  const { player } = useSources();
  const messages = useObservedMessages(chat.id);
  const resolve = useParticipantResolver();
  const typists = useTyping(chat.id);
  const { isReadOnly, isLoading } = useAccess();
  const empty =
    !chat.ended && chat.type === "group" && chat.members.length === 0;

  return (
    <section
      aria-label={t("observingLabel", { name: chat.name })}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <ConversationHeader chat={chat} userId={player.id} typists={typists} />
      <Transcript
        chat={chat}
        observed
        messages={messages.messages}
        typists={typists}
        isLoading={messages.isLoading}
        error={messages.error}
        hasMore={messages.hasMore}
        isLoadingOlder={messages.isLoadingOlder}
        onLoadOlder={messages.loadOlder}
        resolve={resolve}
        userId={player.id}
      />
      {empty ? <EmptyRoom slim /> : null}
      <ObservingNote chat={chat} visitor={isReadOnly && !isLoading} />
    </section>
  );
}

export function ObservingNote({
  chat,
  visitor,
  className,
}: {
  chat: ChatInfo;
  visitor: boolean;
  className?: string;
}) {
  const t = useTranslations("chats.conversation");
  return (
    <footer
      className={
        className ??
        "flex shrink-0 flex-wrap items-center justify-center gap-x-2 gap-y-1 border-t border-ui-line px-4 py-3 text-center text-xs font-semibold text-balance text-ui-soft"
      }
    >
      <EyeIcon aria-hidden className="size-3.5 shrink-0" />
      <span>{chat.ended ? t("observingEnded") : t("observingReadOnly")}</span>
      {visitor ? (
        <button
          type="button"
          className="font-bold text-ui-primary hover:underline"
          onClick={() => openVisitorWelcome()}
        >
          {t("observingCreateWorld")}
        </button>
      ) : null}
      <AiNotice members={chat.members} className="basis-full font-normal" />
    </footer>
  );
}
