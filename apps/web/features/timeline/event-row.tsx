"use client";

import { timelineKindOf, type JournalEvent } from "@kazusa/client";
import {
  BanIcon,
  ClockIcon,
  EarIcon,
  EyeIcon,
  MessageSquareDashedIcon,
  MessageSquareTextIcon,
  MoonIcon,
  PencilLineIcon,
  TimerResetIcon,
  UserCogIcon,
  UsersRoundIcon,
} from "lucide-react";
import { Fragment, memo, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useActivityLabel } from "@/hooks/use-activity-label";
import { useCharacters } from "@/hooks/use-characters";
import { useFormatters } from "@/lib/i18n/format";
import { formatTalkTitle } from "@/lib/source/chats/talk-title";
import { useSources } from "@/lib/source/provider";
import { taskIcon } from "@/lib/state/task-icon";
import type { MessageSentEvent } from "@/lib/timeline/chronicle";
import { MINUTE } from "@/lib/time/sim";
import { TaskChip } from "../entities/task-chip";
import { AvatarStack } from "@/ui/avatar";
import { ClampText } from "@/ui/clamp-text";
import { cx } from "@/ui/cx";
import {
  ChronicleEntry,
  ChronicleMilestone,
  ChronicleMore,
  ChronicleThought,
  type ChronicleTone,
  type ChronicleVariant,
} from "@/ui/timeline";
import { Tooltip } from "@/ui/tooltip";
import { CharacterAvatar } from "../characters/character-avatar";
import { chatIcon } from "../entities/chat-meta";
import { CharacterChip, ChatChip, PlaceChip } from "../entities/chips";
import { OpenConversationButton, WikiPageChip } from "./chips";

const MAX_ACTORS = 3;
const TextedIcon = chatIcon("direct");

function ActorList({
  actors,
  showAvatar = true,
}: {
  actors: readonly string[];
  showAvatar?: boolean;
}) {
  if (actors.length === 0) return null;
  return (
    <>
      {actors.slice(0, MAX_ACTORS).map((id, index) => (
        <Fragment key={id}>
          {index > 0 ? ", " : null}
          <CharacterChip id={id} showAvatar={showAvatar && index === 0} />
        </Fragment>
      ))}
      {actors.length > MAX_ACTORS ? (
        <span className="ms-1 text-xs font-bold text-ui-soft tabular-nums">
          {`+${actors.length - MAX_ACTORS}`}
        </span>
      ) : null}
    </>
  );
}

const NOTE_CLASS = "text-[0.8125rem] leading-normal text-pretty text-ui-soft";

/**
 * Formats a `message.sent` preview cleanly: detects `*action*` lines for
 * italics without literal asterisks, and trims backend 100-char mid-word cuts
 * at a word boundary with an ellipsis. A voice message is its words.
 */
function formatMessagePreview(raw: string): {
  readonly text: string;
  readonly isAction: boolean;
} {
  const trimmed = raw.trim().replace(/^\[voice(?:=[^\]]*)?\]\s*/, "");
  const isAction = trimmed.startsWith("*");
  let text = isAction
    ? trimmed.replace(/^\*+/, "").replace(/\*+$/, "").trim()
    : trimmed;
  if (raw.length >= 100 && !/[.!?…]$/.test(text)) {
    const clean = text.replace(/[,;:\s]+\S*$/, "");
    text = `${clean || text}…`;
  }
  return { text, isAction };
}

function PreviewLine({ preview }: { preview: string }) {
  const { text, isAction } = formatMessagePreview(preview);
  return (
    <span className={isAction ? "text-ui-soft italic" : "text-ui-soft"}>
      {text}
    </span>
  );
}

function AttentionSummary({
  payload,
  actor,
}: {
  payload: Extract<JournalEvent, { kind: "attention.decided" }>["payload"];
  /** Whose attention: their activity's chip opens their Timeline. */
  actor: string | undefined;
}) {
  const t = useTranslations("timeline");
  const fmt = useFormatters();
  const { outcome, lines, tunedOut } = payload;
  const activity =
    outcome === "deferred" && lines.length ? undefined : payload.activity;

  const senders = [...new Set(lines.map((line) => line.sender))];
  const chats = new Set(lines.map((line) => line.chatId));
  const group = chats.size === 1 && lines[0]?.chatId.startsWith("group:");
  const count = lines.reduce((sum, line) => sum + (line.count ?? 1), 0);

  const what =
    senders.length === 1
      ? t.rich("events.attention.messagesFromOne", {
          count,
          sender: () => <CharacterChip id={senders[0]} showAvatar={false} />,
        })
      : senders.length === 2
        ? t.rich("events.attention.messagesFromTwo", {
            count,
            first: () => <CharacterChip id={senders[0]} showAvatar={false} />,
            second: () => <CharacterChip id={senders[1]} showAvatar={false} />,
          })
        : t("events.attention.messagesMany", { count });

  const passed =
    outcome && lines.length > 0
      ? outcome === "ignored"
        ? group
          ? t.rich("events.attention.ignoredInGroup", {
              what: () => <Fragment>{what}</Fragment>,
              chat: () => <ChatChip id={lines[0].chatId} />,
            })
          : t.rich("events.attention.ignored", {
              what: () => <Fragment>{what}</Fragment>,
            })
        : activity
          ? group
            ? t.rich("events.attention.deferredInGroupUntil", {
                time: fmt.time(activity.endAt),
                what: () => <Fragment>{what}</Fragment>,
                chat: () => <ChatChip id={lines[0].chatId} />,
                task: () => <TaskChip type={activity.type} actor={actor} />,
              })
            : t.rich("events.attention.deferredUntil", {
                time: fmt.time(activity.endAt),
                what: () => <Fragment>{what}</Fragment>,
                task: () => <TaskChip type={activity.type} actor={actor} />,
              })
          : group
            ? t.rich("events.attention.deferredInGroup", {
                what: () => <Fragment>{what}</Fragment>,
                chat: () => <ChatChip id={lines[0].chatId} />,
              })
            : t.rich("events.attention.deferred", {
                what: () => <Fragment>{what}</Fragment>,
              })
      : null;

  return (
    <>
      {passed}
      {tunedOut
        ? t.rich(
            lines.length
              ? "events.attention.andStoppedFollowing"
              : "events.attention.stoppedFollowing",
            {
              chat: () => <ChatChip id={tunedOut} />,
            },
          )
        : null}
      {activity ? (
        <span className="text-ui-soft">
          {t.rich("events.attention.whileActivity", {
            task: () => <TaskChip type={activity.type} actor={actor} />,
          })}
        </span>
      ) : null}
    </>
  );
}

export const EventRow = memo(function EventRow({
  event,
  enter = false,
  live = false,
}: {
  event: JournalEvent;
  enter?: boolean;
  live?: boolean;
}) {
  const t = useTranslations("timeline");
  const tChat = useTranslations("chats.display");
  const fmt = useFormatters();
  const { player } = useSources();
  const talkTitle = (raw: string) =>
    formatTalkTitle(raw, {
      talkingAt: (place) => tChat("talkingAt", { place }),
      onTheWayTo: (place) => tChat("onTheWayTo", { place }),
    });
  const time = fmt.time(event.simTime);
  const dateTime = new Date(event.simTime).toISOString();
  const key = event.id;
  const playerInvolved =
    Boolean(player.id) &&
    (event.actors.includes(player.id) ||
      (event.kind === "location.noticed" &&
        event.payload.subjects.includes(player.id)));

  const soft = (chunks: ReactNode) => (
    <span className="text-ui-soft">{chunks}</span>
  );

  if (event.kind === "clock.changed") {
    const label =
      event.payload.advancedMinutes !== undefined
        ? t("events.clock.advanced", {
            duration: fmt.duration(event.payload.advancedMinutes * MINUTE),
          })
        : event.payload.speed === 0
          ? t("events.clock.paused")
          : t("events.clock.speedSet", {
              speed: fmt.speed(event.payload.speed ?? 0),
            });
    return (
      <ChronicleMilestone
        value={key}
        time={time}
        dateTime={dateTime}
        icon={<ClockIcon aria-hidden />}
        label={label}
        enter={enter}
      />
    );
  }

  let icon: ReactNode;
  let tone: ChronicleTone = playerInvolved ? "accent" : "neutral";
  let variant: ChronicleVariant = "quiet";
  let actors: readonly string[] = event.actors;
  let title: ReactNode;
  let meta: ReactNode = null;
  let description: ReactNode = null;
  let trailing: ReactNode = null;

  switch (event.kind) {
    case "task.started": {
      const Icon = taskIcon(event.payload.type);
      icon = <Icon aria-hidden />;
      const {
        type,
        description: taskDesc,
        duration,
        where,
        from,
        spot,
        unknown,
        monologue,
      } = event.payload;
      const formattedDuration =
        duration === undefined ? undefined : fmt.duration(duration * MINUTE);
      title = (
        <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <ActorList actors={actors} />
          <TaskChip type={type} actor={actors[0]} capital />
          {spot ? <span className="text-ui-soft">{`(${spot})`}</span> : null}
          {unknown ? (
            <span className="text-ui-soft">
              {t("events.taskStarted.toward", { destination: unknown })}
            </span>
          ) : null}
        </span>
      );
      meta = (
        <span className="inline-flex items-center gap-1.5">
          {from && where ? (
            <>
              <PlaceChip id={from} quiet />
              <span aria-hidden="true">→</span>
              <PlaceChip id={where} bare quiet />
            </>
          ) : where ? (
            <PlaceChip id={where} quiet />
          ) : null}
          {formattedDuration ? (
            <Tooltip label={t("events.taskStarted.estimatedTimeLeft")}>
              <span
                tabIndex={0}
                aria-label={formattedDuration}
                className="cursor-help rounded-md px-1 outline-none hover:bg-ui-tint hover:text-ui-ink focus-visible:outline-2 focus-visible:outline-ui-primary"
              >
                {formattedDuration}
              </span>
            </Tooltip>
          ) : null}
        </span>
      );
      if (taskDesc || monologue) {
        description = (
          <>
            {taskDesc ? (
              <ClampText lines={1} className={NOTE_CLASS}>
                {taskDesc}
              </ClampText>
            ) : null}
            {monologue ? (
              <ChronicleThought>{monologue}</ChronicleThought>
            ) : null}
          </>
        );
      }
      break;
    }

    case "task.delayed": {
      icon = <TimerResetIcon aria-hidden />;
      const text = [event.payload.reason, event.payload.monologue]
        .filter(Boolean)
        .join(" ");
      title = (
        <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-0.5">
          {t.rich("events.taskDelayed.title", {
            actors: () => <ActorList actors={actors} />,
            soft,
          })}
        </span>
      );
      meta = `+${fmt.duration(Math.max(0, event.payload.endAt - event.simTime))}`;
      if (text) {
        description = <ChronicleThought>{text}</ChronicleThought>;
      }
      break;
    }

    case "task.stopped": {
      icon = <BanIcon aria-hidden />;
      title = (
        <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-0.5">
          {t.rich("events.taskStopped.title", {
            actors: () => <ActorList actors={actors} />,
            soft,
            task: () => (
              <TaskChip type={event.payload.type} actor={actors[0]} />
            ),
          })}
        </span>
      );
      if (event.payload.description) {
        description = (
          <ClampText lines={1} className={NOTE_CLASS}>
            {event.payload.description}
          </ClampText>
        );
      }
      break;
    }

    case "message.sent": {
      icon = <MessageSquareTextIcon aria-hidden />;
      actors = [event.payload.senderId];
      const chatId = event.chatId;
      const { text, isAction } = formatMessagePreview(event.payload.preview);
      title = (
        <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-0.5">
          {chatId
            ? t.rich("events.messageSent.inChat", {
                actors: () => <ActorList actors={actors} />,
                soft,
                chat: () => <ChatChip id={chatId} />,
              })
            : t.rich("events.messageSent.inUnknownChat", {
                actors: () => <ActorList actors={actors} />,
                soft,
              })}
        </span>
      );
      description = isAction ? (
        <p className="text-[0.8125rem] leading-normal text-pretty text-ui-soft italic">
          {text}
        </p>
      ) : (
        <ClampText lines={1} className={NOTE_CLASS}>
          {text}
        </ClampText>
      );
      if (chatId) {
        trailing = (
          <OpenConversationButton
            chatId={chatId}
            messageId={event.payload.messageId}
          />
        );
      }
      break;
    }

    case "chat.created": {
      icon = <UsersRoundIcon aria-hidden />;
      variant = "card";
      if (!playerInvolved) tone = "primary";
      actors = event.actors.slice(0, 1);
      const others = event.payload.members.filter(
        (id) => id !== event.actors[0],
      );
      title = (
        <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-0.5">
          {event.payload.type === "huddle"
            ? others.length > 0
              ? t.rich("events.chatCreated.huddleWith", {
                  actors: () => <ActorList actors={actors} />,
                  others: () => (
                    <ActorList actors={others} showAvatar={false} />
                  ),
                })
              : // Nobody else there yet: a scene starting with one person.
                t.rich("events.chatCreated.huddleAlone", {
                  actors: () => <ActorList actors={actors} />,
                })
            : t.rich(
                event.payload.type === "group"
                  ? "events.chatCreated.group"
                  : "events.chatCreated.chat",
                {
                  title: talkTitle(event.payload.title),
                  actors: () => <ActorList actors={actors} />,
                  name: (chunks) => <span className="font-bold">{chunks}</span>,
                },
              )}
        </span>
      );
      if (event.chatId) {
        trailing = <OpenConversationButton chatId={event.chatId} />;
      }
      break;
    }

    case "chat.renamed": {
      icon = <PencilLineIcon aria-hidden />;
      actors = event.actors.slice(0, 1);
      const chatId = event.chatId;
      title = (
        <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-0.5">
          {chatId
            ? t.rich("events.chatRenamed.withChat", {
                title: talkTitle(event.payload.title),
                actors: () => <ActorList actors={actors} />,
                soft,
                chat: () => <ChatChip id={chatId} />,
                name: (chunks) => (
                  <span className="font-semibold">{chunks}</span>
                ),
              })
            : t.rich("events.chatRenamed.withoutChat", {
                title: talkTitle(event.payload.title),
                actors: () => <ActorList actors={actors} />,
                soft,
                name: (chunks) => (
                  <span className="font-semibold">{chunks}</span>
                ),
              })}
        </span>
      );
      if (chatId) {
        trailing = <OpenConversationButton chatId={chatId} />;
      }
      break;
    }

    case "chat.members_changed": {
      icon = <UserCogIcon aria-hidden />;
      actors = event.actors.slice(0, 1);
      const { added, removed } = event.payload;
      const chatId = event.chatId;
      title = (
        <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-0.5">
          {added.length > 0 && removed.length > 0 ? (
            chatId ? (
              t.rich("events.chatMembersChanged.addedAndRemovedInChat", {
                actors: () => <ActorList actors={actors} />,
                added: () => <ActorList actors={added} showAvatar={false} />,
                removed: () => (
                  <ActorList actors={removed} showAvatar={false} />
                ),
                chat: () => <ChatChip id={chatId} />,
                soft,
              })
            ) : (
              t.rich("events.chatMembersChanged.addedAndRemoved", {
                actors: () => <ActorList actors={actors} />,
                added: () => <ActorList actors={added} showAvatar={false} />,
                removed: () => (
                  <ActorList actors={removed} showAvatar={false} />
                ),
                soft,
              })
            )
          ) : added.length > 0 ? (
            chatId ? (
              t.rich("events.chatMembersChanged.addedInChat", {
                actors: () => <ActorList actors={actors} />,
                added: () => <ActorList actors={added} showAvatar={false} />,
                chat: () => <ChatChip id={chatId} />,
                soft,
              })
            ) : (
              t.rich("events.chatMembersChanged.added", {
                actors: () => <ActorList actors={actors} />,
                added: () => <ActorList actors={added} showAvatar={false} />,
                soft,
              })
            )
          ) : removed.length > 0 ? (
            chatId ? (
              t.rich("events.chatMembersChanged.removedInChat", {
                actors: () => <ActorList actors={actors} />,
                removed: () => (
                  <ActorList actors={removed} showAvatar={false} />
                ),
                chat: () => <ChatChip id={chatId} />,
                soft,
              })
            ) : (
              t.rich("events.chatMembersChanged.removed", {
                actors: () => <ActorList actors={actors} />,
                removed: () => (
                  <ActorList actors={removed} showAvatar={false} />
                ),
                soft,
              })
            )
          ) : chatId ? (
            t.rich("events.chatMembersChanged.updatedInChat", {
              actors: () => <ActorList actors={actors} />,
              chat: () => <ChatChip id={chatId} />,
              soft,
            })
          ) : (
            <ActorList actors={actors} />
          )}
        </span>
      );
      if (chatId) {
        trailing = <OpenConversationButton chatId={chatId} />;
      }
      break;
    }

    case "attention.decided": {
      icon = <MessageSquareDashedIcon aria-hidden />;
      const [first] = event.payload.lines;
      title = (
        <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-0.5">
          <ActorList actors={actors} />
          <AttentionSummary payload={event.payload} actor={actors[0]} />
        </span>
      );
      if (event.payload.lines.length === 1) {
        description = (
          <ClampText lines={1} className={NOTE_CLASS}>
            {t("events.attention.excerpt", {
              excerpt: event.payload.lines[0].excerpt,
            })}
          </ClampText>
        );
      } else if (event.payload.lines.length > 1) {
        description = (
          <ChronicleMore
            summary={t("events.attention.excerptsSummary", {
              count: event.payload.lines.length,
            })}
          >
            {event.payload.lines.map((line) => (
              <p key={line.messageId} className="min-w-0 text-pretty">
                <CharacterChip
                  id={line.sender}
                  showAvatar={false}
                  className="-ms-1 me-1 align-baseline"
                />
                <PreviewLine preview={line.excerpt} />
              </p>
            ))}
          </ChronicleMore>
        );
      }
      if (event.chatId) {
        trailing = (
          <OpenConversationButton
            chatId={event.chatId}
            messageId={
              first?.chatId === event.chatId ? first.messageId : undefined
            }
          />
        );
      }
      break;
    }

    case "location.noticed": {
      icon = <EyeIcon aria-hidden />;
      tone = "accent";
      variant = "card";
      const {
        subjects,
        placeId,
        moment,
        between,
        huddle,
        word,
        probability,
        roll,
      } = event.payload;
      title = (
        <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-0.5">
          {between
            ? t.rich(`events.noticed.${moment}Between`, {
                actors: () => <ActorList actors={actors} />,
                subjects: () => (
                  <ActorList actors={subjects} showAvatar={false} />
                ),
                place: () => <PlaceChip id={placeId} />,
                other: () => <PlaceChip id={between} />,
              })
            : t.rich(`events.noticed.${moment}`, {
                actors: () => <ActorList actors={actors} />,
                subjects: () => (
                  <ActorList actors={subjects} showAvatar={false} />
                ),
                place: () => <PlaceChip id={placeId} />,
              })}
        </span>
      );
      description = (
        <ChronicleMore summary={t("events.noticed.encounterRollSummary")}>
          <span>
            {t("events.noticed.encounterRollDetail", {
              word,
              percent: Math.round(probability * 100),
              roll: roll.toFixed(2),
            })}
          </span>
        </ChronicleMore>
      );
      if (huddle) {
        trailing = <OpenConversationButton chatId={huddle} />;
      }
      break;
    }

    case "memory.consolidated": {
      icon = <MoonIcon aria-hidden />;
      tone = "accent";
      variant = "card";
      const { pages, newPages, dream } = event.payload;
      const newSet = new Set(newPages);
      title = (
        <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-0.5">
          {t.rich(
            dream
              ? "events.memory.dreamedOvernight"
              : "events.memory.sleptOnTheDay",
            {
              actors: () => <ActorList actors={actors} />,
            },
          )}
        </span>
      );
      if (dream || pages.length > 0) {
        description = (
          <>
            {dream ? <ChronicleThought>{dream}</ChronicleThought> : null}
            {pages.length > 0 ? (
              <ChronicleMore summary={t("events.memory.memoriesUpdated")}>
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {pages.map((pageId) => (
                    <WikiPageChip
                      key={pageId}
                      id={pageId}
                      isNew={newSet.has(pageId)}
                    />
                  ))}
                </div>
              </ChronicleMore>
            ) : null}
          </>
        );
      }
      break;
    }

    default: {
      const exhaustive: never = event;
      void exhaustive;
      return null;
    }
  }

  return (
    <ChronicleEntry
      value={key}
      time={time}
      dateTime={dateTime}
      icon={icon}
      tone={tone}
      variant={variant}
      live={live}
      enter={enter}
      title={title}
      meta={meta}
      description={description}
      trailing={trailing}
    />
  );
});

/** One line of a conversation: when, who, and what they said. */
function SaidLine({
  event,
  named = true,
  own = false,
}: {
  event: MessageSentEvent;
  /** Whether to say who: not when the row's title already does. */
  named?: boolean;
  /** Said by someone followed: the text itself, not context. */
  own?: boolean;
}) {
  const fmt = useFormatters();
  const { text, isAction } = formatMessagePreview(event.payload.preview);
  return (
    <div className="flex items-baseline gap-2">
      <span className="shrink-0 text-xs font-semibold text-ui-soft tabular-nums">
        {fmt.time(event.simTime)}
      </span>
      <p className="min-w-0 flex-1 text-pretty">
        {named ? (
          <CharacterChip
            id={event.payload.senderId}
            showAvatar={false}
            className="-ms-1 me-1 align-baseline"
          />
        ) : null}
        <span
          className={cx(
            own ? "text-ui-ink" : "text-ui-soft",
            isAction && "italic",
          )}
        >
          {text}
        </span>
      </p>
    </div>
  );
}

/** Chats the people followed took in without a word of their own. */
export const HeardRow = memo(function HeardRow({
  events,
  enter = false,
}: {
  events: readonly MessageSentEvent[];
  enter?: boolean;
}) {
  const t = useTranslations("timeline");
  const fmt = useFormatters();
  const newest = events[0];
  const chatIds = [
    ...new Set(events.flatMap((event) => (event.chatId ? [event.chatId] : []))),
  ];
  const texted = events.every(
    (event) => timelineKindOf(event) === "message.texted",
  );
  return (
    <ChronicleEntry
      value={`heard-${events[events.length - 1].id}`}
      time={fmt.time(newest.simTime)}
      dateTime={new Date(newest.simTime).toISOString()}
      icon={texted ? <TextedIcon aria-hidden /> : <EarIcon aria-hidden />}
      variant="quiet"
      enter={enter}
      title={
        <span className="text-ui-soft">
          {chatIds.length > 1
            ? t(
                texted
                  ? "heard.othersTextedInChats"
                  : "heard.othersTalkedInChats",
                { count: chatIds.length },
              )
            : t(texted ? "heard.othersTexted" : "heard.othersTalked")}
        </span>
      }
      trailing={
        chatIds.length === 1 ? (
          <OpenConversationButton chatId={chatIds[0]} />
        ) : null
      }
      description={
        <ChronicleMore
          summary={t("heard.showMessages", { count: events.length })}
        >
          {events.map((event, index) => (
            <Fragment key={event.id}>
              {event.chatId && event.chatId !== events[index - 1]?.chatId ? (
                <div>
                  <ChatChip id={event.chatId} />
                </div>
              ) : null}
              <SaidLine event={event} />
            </Fragment>
          ))}
        </ChronicleMore>
      }
    />
  );
});

export const BurstRow = memo(function BurstRow({
  category,
  label,
  chatId,
  events,
  following,
  enter = false,
}: {
  category: "task" | "message";
  label: string;
  chatId?: string;
  events: readonly JournalEvent[];
  /** Who is followed: what they said shows without unfolding. */
  following?: ReadonlySet<string>;
  enter?: boolean;
}) {
  const t = useTranslations("timeline");
  const fmt = useFormatters();
  const activityLabel = useActivityLabel();
  const { byId } = useCharacters();
  const newest = events[0];
  const time = fmt.time(newest.simTime);
  const dateTime = new Date(newest.simTime).toISOString();

  const uniqueActorIds = [
    ...new Set(
      events.flatMap((event) =>
        event.kind === "message.sent" ? [event.payload.senderId] : event.actors,
      ),
    ),
  ];

  const avatars = (
    <AvatarStack size="xs">
      {uniqueActorIds.slice(0, 3).map((id) => {
        const c = byId.get(id);
        return (
          <CharacterAvatar
            key={id}
            id={id}
            name={c?.name ?? id}
            avatarUrl={c?.avatarUrl}
            kind={c?.kind}
            size="xs"
            decorative
          />
        );
      })}
    </AvatarStack>
  );

  if (category === "message" && chatId) {
    const said = events.filter((event) => event.kind === "message.sent");
    const own = said.filter((event) => following?.has(event.payload.senderId));
    const speakers = new Set(own.map((event) => event.payload.senderId));
    return (
      <ChronicleEntry
        value={`burst-${events[events.length - 1].id}`}
        time={time}
        dateTime={dateTime}
        icon={<MessageSquareTextIcon aria-hidden />}
        variant="quiet"
        enter={enter}
        title={
          <span className="inline-flex flex-wrap items-center gap-1.5">
            {avatars}
            {speakers.size === 1 ? (
              t.rich("burst.speakerInChat", {
                speaker: () => (
                  <CharacterChip
                    id={own[0].payload.senderId}
                    showAvatar={false}
                  />
                ),
                soft: (chunks) => (
                  <span className="text-ui-soft">{chunks}</span>
                ),
                chat: () => <ChatChip id={chatId} />,
              })
            ) : (
              <ChatChip id={chatId} />
            )}
          </span>
        }
        trailing={
          <OpenConversationButton
            chatId={chatId}
            messageId={own[0]?.payload.messageId}
          />
        }
        description={
          <>
            {own.length > 0 ? (
              <div className="flex flex-col gap-1 text-[0.8125rem] leading-relaxed">
                {own.map((event) => (
                  <SaidLine
                    key={event.id}
                    event={event}
                    named={speakers.size > 1}
                    own
                  />
                ))}
              </div>
            ) : null}
            {own.length < said.length ? (
              <ChronicleMore summary={t("burst.showConversation")}>
                {said.map((event) => (
                  <SaidLine key={event.id} event={event} />
                ))}
              </ChronicleMore>
            ) : null}
          </>
        }
      />
    );
  }

  const Icon = taskIcon(label);
  const activity = activityLabel(label);

  return (
    <ChronicleEntry
      value={`burst-${events[events.length - 1].id}`}
      time={time}
      dateTime={dateTime}
      icon={<Icon aria-hidden />}
      variant="quiet"
      enter={enter}
      title={
        <span className="inline-flex flex-wrap items-center gap-1.5 text-ui-soft">
          {avatars}
          {uniqueActorIds.length === 1
            ? t.rich("burst.oneSpentTime", {
                activity,
                actor: () => (
                  <CharacterChip id={uniqueActorIds[0]} showAvatar={false} />
                ),
              })
            : t("burst.severalPeople", { activity })}
        </span>
      }
      description={
        <ChronicleMore summary={t("burst.showActivityNotes", { activity })}>
          {events.map((event) =>
            event.kind === "task.started" ? (
              <div key={event.id} className="flex items-baseline gap-2">
                <span className="shrink-0 text-xs font-semibold tabular-nums">
                  {fmt.time(event.simTime)}
                </span>
                <p className="min-w-0 flex-1 text-pretty">
                  <CharacterChip
                    id={event.actors[0]}
                    showAvatar={false}
                    className="-ms-1 align-baseline"
                  />
                  <span className="ms-1 text-ui-soft">
                    {event.payload.description}
                  </span>
                  {event.payload.where ? (
                    <>
                      {" "}
                      <PlaceChip
                        id={event.payload.where}
                        bare
                        quiet
                        className="align-baseline"
                      />
                    </>
                  ) : null}
                </p>
              </div>
            ) : null,
          )}
        </ChronicleMore>
      }
    />
  );
});
