"use client";

import type { ChatMessage } from "@kazusa/client";
import {
  CopyIcon,
  CropIcon,
  PlayIcon,
  SparklesIcon,
  Volume2Icon,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslations } from "use-intl";
import { toast } from "@/ui/toast";
import { useCharacters } from "@/hooks/use-characters";
import { useSimNow } from "@/hooks/use-clock";
import type { useParticipantResolver } from "@/hooks/use-participants";
import { useSelection } from "@/hooks/use-selection";
import { useHearLine } from "@/hooks/use-voice";
import { useFormatters } from "@/lib/i18n/format";
import type { Typist } from "@/lib/live/realtime-state";
import type { BrainActivity } from "@/lib/source/brain/activity";
import {
  actionLine,
  isOneOnOne,
  messageReceipt,
  receiptLabel,
} from "@/lib/source/chats/display";
import { buildRuns, type DisplayMessage } from "@/lib/source/chats/runs";
import {
  includedIn,
  pickMessage,
  type ShotRange,
} from "@/lib/source/chats/screenshot";
import type { ChatInfo, PendingMessage } from "@/lib/source/chats/types";
import { requestInspector } from "@/lib/state/ui-store";
import { Avatar } from "@/ui/avatar";
import { ContextMenu, type ContextAction } from "@/ui/context-menu";
import { LineActions } from "@/ui/line-actions";
import {
  Bubble,
  DayMark,
  MessageFoot,
  MessageRun,
  MessagesLoading,
  Narration,
  Receipt,
  type RunPosition,
  Photo,
  Sticker,
  TypingBubble,
} from "@/ui/message";
import { Note } from "@/ui/note";
import { ScrollLog } from "@/ui/scroll-log";
import { CharacterAvatar } from "../characters/character-avatar";
import { BrainActivityRows, BrainThinking } from "./brain-activity";
import { VoiceMessageLine } from "./voice-message-line";
import { ScreenshotDialog } from "./screenshot/dialog";
import {
  ScreenshotBar,
  ScreenshotFrame,
  ScreenshotReach,
} from "./screenshot/frame";

type Resolve = ReturnType<typeof useParticipantResolver>;

/**
 * A conversation as lines: each sender's run of bubbles under their name, what
 * they did told in italics, days marked, someone typing as dots. Lines that
 * arrive while it's open rise into place; the history it opened on doesn't
 * move. Copy and Screenshot sit beside each sent line.
 */
export function Transcript({
  chat,
  observed = false,
  messages,
  pending = [],
  typists,
  isLoading,
  error,
  hasMore,
  isLoadingOlder,
  onLoadOlder,
  onRetry,
  resolve,
  userId,
  activity = [],
  activityRunning = false,
  welcome,
  after,
  onShooting,
  onReplay,
  className,
}: {
  chat: ChatInfo;
  observed?: boolean;
  messages: readonly ChatMessage[];
  pending?: readonly PendingMessage[];
  typists: readonly Typist[];
  isLoading: boolean;
  error?: Error;
  hasMore: boolean;
  isLoadingOlder: boolean;
  onLoadOlder: () => void;
  onRetry?: (message: PendingMessage) => void;
  resolve: Resolve;
  userId: string;
  /** The system admin's model calls, placed among its messages. */
  activity?: readonly BrainActivity[];
  activityRunning?: boolean;
  /** What an empty conversation says, instead of its usual greeting. */
  welcome?: {
    readonly title: string;
    readonly body: string;
    readonly media: ReactNode;
  };
  /** At the end of the conversation, after the last line. */
  after?: ReactNode;
  /** Choosing a screenshot began or ended: the reply box gives way to its bar. */
  onShooting?: (shooting: boolean) => void;
  /** A talk that can be played again as a scene, from the line given. */
  onReplay?: (messageId: string) => void;
  className?: string;
}) {
  const t = useTranslations("chats.transcript");
  const ui = useTranslations("ui");
  const preview = useTranslations("chats.display.preview");
  const format = useFormatters();
  const simNow = useSimNow();
  const group = !isOneOnOne(chat, userId);
  const inPerson = chat.type === "huddle";
  const before = useMemo(
    () =>
      new Map(
        activity.flatMap((a) =>
          a.beforeSequence === undefined
            ? []
            : [[a.beforeSequence, a] as const],
        ),
      ),
    [activity],
  );
  const trailing = activity.filter((a) => a.beforeSequence === undefined);
  const runs = buildRuns(
    [...messages, ...pending],
    (timestamp) => format.dayLabel(timestamp, simNow),
    before,
  );
  const pendingById = new Map(pending.map((m) => [m.id, m]));
  const fresh = useArrivals(messages, isLoading, userId);
  const shot = useScreenshot(chat.id, messages, onShooting);
  const voices = useHearLine();
  const nameOf = (id: string) => resolve(id).name;
  const byId = new Map<string, DisplayMessage>(
    [...messages, ...pending].map((message) => [message.id, message]),
  );

  /**
   * What can be done with a sent line: beside it on hover, in a sheet on a long
   * press.
   */
  const actionsOf = (message: DisplayMessage): ContextAction[] =>
    shot.range || pendingById.has(message.id)
      ? []
      : [
          {
            key: "copy",
            label: t("actions.copy"),
            icon: <CopyIcon aria-hidden />,
            run: () =>
              void navigator.clipboard.writeText(message.text).then(
                () => toast.success(t("actions.copied")),
                () => toast.error(t("actions.copyFailed")),
              ),
          },
          // Said face to face by someone with a voice: heard again, or made now.
          ...(inPerson &&
          (message.type ?? "speech") === "speech" &&
          voices.cast.ids.has(message.senderId)
            ? [
                {
                  key: "hear",
                  label: t("actions.readAloud"),
                  icon: <Volume2Icon aria-hidden />,
                  run: () =>
                    void voices.hear(message.id, {
                      speakerId: message.senderId,
                      text: message.text,
                      ...(message.face ? { face: message.face.name } : {}),
                    }),
                },
              ]
            : []),
          ...(onReplay && inPerson
            ? [
                {
                  key: "replay",
                  label: t("actions.replay"),
                  icon: <PlayIcon aria-hidden />,
                  run: () => onReplay(message.id),
                },
              ]
            : []),
          {
            key: "screenshot",
            label: t("actions.screenshot"),
            icon: <CropIcon aria-hidden />,
            run: () => shot.start(message.id),
          },
        ];
  const actionsFor = (message: DisplayMessage): ReactNode => {
    const actions = actionsOf(message);
    return actions.length ? (
      <LineActions
        actions={actions.map(({ label, icon, run }) => ({ label, icon, run }))}
      />
    ) : null;
  };
  const resolveLine = (target: EventTarget | null) => {
    const id = (target as Element | null)
      ?.closest?.("[data-shot-id]")
      ?.getAttribute("data-shot-id");
    const message = id ? byId.get(id) : undefined;
    if (!message) return undefined;
    const actions = actionsOf(message);
    return actions.length
      ? {
          title: `${nameOf(message.senderId)}: ${
            message.type === "voice"
              ? preview("voice")
              : message.text.slice(0, 60)
          }`,
          actions,
        }
      : undefined;
  };
  /** A sent line: picked while framing a shot. */
  const lineProps = (message: DisplayMessage) =>
    pendingById.has(message.id) ? {} : shot.rowProps(message.id);
  const greeting = observed
    ? { title: t("empty.observed.title"), body: t("empty.observed.body") }
    : chat.type === "direct"
      ? {
          title: t("empty.direct.title", { name: chat.name }),
          body: t("empty.direct.body"),
        }
      : chat.type === "group"
        ? {
            title: t("empty.group.title", { name: chat.name }),
            body: t("empty.group.body"),
          }
        : {
            title: t("empty.huddle.title"),
            body: t("empty.huddle.body"),
          };

  return (
    <>
      <ScrollLog
        key={chat.id}
        label={t("logLabel", { name: chat.name })}
        className={className}
        contentClassName="mx-auto w-full max-w-3xl gap-3 px-4 pt-6 pb-6 motion-safe:animate-ui-thread-in"
        history={{
          first: messages[0]?.id,
          hasMore,
          isLoading: isLoadingOlder,
          load: onLoadOlder,
          lineAttribute: "data-shot-id",
        }}
        overlay={
          shot.range ? (
            <>
              <ScreenshotReach
                ids={shot.ids}
                range={shot.range}
                onChange={shot.select}
              />
              <ScreenshotBar
                count={shot.chosen.length}
                onCancel={shot.stop}
                onCreate={() => shot.setExporting(true)}
              />
            </>
          ) : undefined
        }
      >
        <ContextMenu
          resolve={resolveLine}
          label={ui("messageActions")}
          className="flex flex-1 flex-col"
          innerClassName="flex flex-1 flex-col"
        >
          <div
            className={
              shot.range
                ? "relative flex flex-1 cursor-pointer flex-col gap-3 select-none [&_[data-shot-in]:focus-visible]:outline-2 [&_[data-shot-in]:focus-visible]:outline-offset-4 [&_[data-shot-in]:focus-visible]:outline-ui-primary"
                : "relative flex flex-1 flex-col gap-3"
            }
            onClickCapture={shot.onClickCapture}
          >
            {shot.range ? (
              <ScreenshotFrame
                ids={shot.ids}
                range={shot.range}
                excluded={shot.excluded}
                onChange={shot.select}
              />
            ) : null}
            {isLoading ? <MessagesLoading /> : null}
            {error && !isLoading ? <Note>{error.message}</Note> : null}
            {!isLoading && !error && runs.length === 0 && !after ? (
              <div className="m-auto flex max-w-80 flex-col items-center gap-2 py-10 text-center">
                {welcome?.media ?? (
                  <span className="grid size-12 place-items-center rounded-2xl bg-ui-tint text-ui-primary motion-safe:animate-ui-bob [&_svg]:size-5">
                    <SparklesIcon aria-hidden />
                  </span>
                )}
                <p className="text-[0.9375rem] font-extrabold">
                  {(welcome ?? greeting).title}
                </p>
                <p className="text-[0.8125rem] text-pretty text-ui-soft">
                  {(welcome ?? greeting).body}
                </p>
              </div>
            ) : null}

            {runs.map((run) => {
              const sender = resolve(run.senderId, run.senderName);
              const mine = run.senderId === userId;
              const side = mine ? "end" : "start";
              const first = run.messages[0];
              const work =
                first && "sequence" in first
                  ? before.get(first.sequence)
                  : undefined;
              const last = run.messages.at(-1);
              return (
                <Fragment key={run.key}>
                  {work ? (
                    <BrainActivityRows activity={work} running={false} />
                  ) : null}
                  {run.dayLabel ? <DayMark>{run.dayLabel}</DayMark> : null}
                  <MessageRun
                    side={side}
                    face={
                      mine || run.isAction ? undefined : (
                        <SenderFace
                          sender={sender}
                          gone={chat.gone?.[sender.id] !== undefined}
                        />
                      )
                    }
                    name={
                      group && !mine && !run.isAction && !run.introduced
                        ? sender.name
                        : undefined
                    }
                  >
                    {run.messages.map((message, index) => {
                      const pend = pendingById.get(message.id);
                      const enter = fresh(message);
                      const key = message.requestId ?? message.id;
                      if (run.isAction) {
                        const line = actionLine(sender.name, message.text);
                        return (
                          <Narration
                            key={key}
                            side={side}
                            subject={line.subject}
                            rest={line.rest}
                            title={format.time(message.timestamp)}
                            failed={pend?.status === "failed"}
                            sending={pend?.status === "sending"}
                            enter={enter}
                            actions={actionsFor(message)}
                            {...lineProps(message)}
                          />
                        );
                      }
                      if (message.type === "picture" && message.picture) {
                        return (
                          <Photo
                            key={key}
                            side={side}
                            src={message.picture.url}
                            description={message.text}
                            title={t("pictureCaptionTitle")}
                            position={positionOf(index, run.messages.length)}
                            sending={pend?.status === "sending"}
                            failed={pend?.status === "failed"}
                            enter={enter}
                            actions={actionsFor(message)}
                            {...lineProps(message)}
                          />
                        );
                      }
                      if (message.type === "sticker" && message.sticker) {
                        return (
                          <Sticker
                            key={key}
                            side={side}
                            src={message.sticker.url}
                            alt={message.text}
                            enter={enter}
                            actions={actionsFor(message)}
                            {...lineProps(message)}
                          />
                        );
                      }
                      if (message.type === "voice")
                        return (
                          <VoiceMessageLine
                            key={key}
                            message={message}
                            side={side}
                            tone={mine ? "mine" : "theirs"}
                            position={positionOf(index, run.messages.length)}
                            enter={enter}
                            actions={actionsFor(message)}
                            {...lineProps(message)}
                          />
                        );
                      return (
                        <Bubble
                          key={key}
                          side={side}
                          tone={
                            pend?.status === "failed"
                              ? "failed"
                              : mine
                                ? "mine"
                                : "theirs"
                          }
                          position={positionOf(index, run.messages.length)}
                          sending={pend?.status === "sending"}
                          enter={enter}
                          actions={actionsFor(message)}
                          {...lineProps(message)}
                        >
                          {message.text}
                        </Bubble>
                      );
                    })}
                    {/* Something done is timed on hover; only your own says it landed. */}
                    {last && (!run.isAction || mine) ? (
                      <MessageFoot>
                        <Status
                          message={last}
                          pending={pendingById.get(last.id)}
                          onRetry={onRetry}
                          nameOf={mine ? nameOf : undefined}
                          inPerson={inPerson}
                        />
                      </MessageFoot>
                    ) : null}
                  </MessageRun>
                </Fragment>
              );
            })}

            {trailing.map((a) => (
              <BrainActivityRows
                key={a.key}
                activity={a}
                running={activityRunning}
              />
            ))}
            {activityRunning ? <BrainThinking /> : null}

            {typists.map((typist) => {
              const sender = resolve(typist.senderId, typist.senderName);
              return (
                <MessageRun
                  key={`typing-${typist.senderId}`}
                  side="start"
                  face={<SenderFace sender={sender} />}
                  name={group ? sender.name : undefined}
                >
                  <TypingBubble
                    label={format.typing(
                      [sender.name],
                      typist.mode === "speaking"
                        ? "speaking"
                        : typist.recording
                          ? "recording"
                          : "typing",
                    )}
                    recording={typist.recording}
                  />
                  <MessageFoot>{null}</MessageFoot>
                </MessageRun>
              );
            })}
            {after}
            {shot.range ? (
              <div aria-hidden className="h-12 shrink-0 sm:h-14" />
            ) : null}
          </div>
        </ContextMenu>
      </ScrollLog>
      <ScreenshotDialog
        open={Boolean(shot.range) && shot.exporting}
        onOpenChange={shot.setExporting}
        onDone={shot.stop}
        chat={chat}
        messages={shot.chosen}
        userId={userId}
        resolve={resolve}
      />
    </>
  );
}

function positionOf(index: number, count: number): RunPosition {
  if (count === 1) return "single";
  if (index === 0) return "first";
  return index === count - 1 ? "last" : "middle";
}

/**
 * Which lines arrived while the conversation was open, and so rise into place:
 * your own as you send them, and anyone else's newer than the newest it opened
 * on. The server's copy of your own line doesn't rise again.
 */
function useArrivals(
  messages: readonly ChatMessage[],
  loading: boolean,
  self: string,
) {
  const opened = useRef<number | null>(null);
  if (opened.current === null && !loading)
    opened.current = messages.at(-1)?.sequence ?? -1;
  const after = opened.current;
  return (message: DisplayMessage) => {
    if (after === null) return false;
    if (message.status) return true;
    return (
      "sequence" in message &&
      message.sequence > after &&
      message.senderId !== self
    );
  };
}

/**
 * The message on the row at `y`, anywhere across it (beside a bubble, on its
 * time, on the name above a run): the nearest line within a little way.
 */
function rowAt(content: HTMLElement, y: number): string | undefined {
  let best: { id: string; distance: number } | undefined;
  for (const line of content.querySelectorAll<HTMLElement>("[data-shot-id]")) {
    const { top, bottom } = line.getBoundingClientRect();
    const distance = y < top ? top - y : y > bottom ? y - bottom : 0;
    if (!best || distance < best.distance)
      best = { id: line.dataset.shotId ?? "", distance };
  }
  return best && best.distance <= 28 ? best.id : undefined;
}

/**
 * A crop over the sent messages, kept by id so it survives older pages loading
 * above it and belongs to the chat it was made in.
 */
function useScreenshot(
  chatId: string,
  messages: readonly ChatMessage[],
  onShooting?: (shooting: boolean) => void,
) {
  const [shot, setShot] = useState<{
    chatId: string;
    startId: string;
    endId: string;
  } | null>(null);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [exporting, setExporting] = useState(false);
  const ids = useMemo(() => messages.map((m) => m.id), [messages]);
  const indexById = useMemo(
    () => new Map(ids.map((id, index) => [id, index])),
    [ids],
  );
  const indexOf = (id: string) => indexById.get(id) ?? -1;
  const startAt = shot?.chatId === chatId ? indexOf(shot.startId) : -1;
  const endAt = shot?.chatId === chatId ? indexOf(shot.endId) : -1;
  const range: ShotRange | undefined =
    startAt !== -1 && endAt !== -1 ? { start: startAt, end: endAt } : undefined;
  const chosen = useMemo(
    () =>
      startAt !== -1 && endAt !== -1
        ? includedIn([...messages], { start: startAt, end: endAt }, excluded)
        : [],
    [messages, startAt, endAt, excluded],
  );
  const select = (next: ShotRange) => {
    const startId = ids[next.start];
    const endId = ids[next.end];
    if (startId && endId) setShot({ chatId, startId, endId });
  };
  const stop = () => {
    setShot(null);
    setExporting(false);
    onShooting?.(false);
  };
  const pick = (id: string) => {
    const index = indexOf(id);
    if (!range || index === -1) return;
    const next = pickMessage(ids, { range, excluded }, index);
    select(next.range);
    setExcluded(next.excluded);
  };

  const shooting = range !== undefined;
  useEffect(() => {
    onShooting?.(shooting);
  }, [shooting, onShooting]);

  useEffect(() => {
    if (!shooting || exporting) return;
    const leave = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShot(null);
        onShooting?.(false);
      }
    };
    window.addEventListener("keydown", leave);
    return () => window.removeEventListener("keydown", leave);
  }, [shooting, exporting, onShooting]);

  return {
    ids,
    range,
    excluded,
    chosen,
    exporting,
    setExporting,
    select,
    stop,
    start: (id: string) => {
      const index = indexOf(id);
      if (index === -1) return;
      setExcluded(new Set());
      select({ start: index, end: index });
      onShooting?.(true);
    },
    /** While framing, a click on a message changes the picture and nothing else. */
    onClickCapture: (event: React.MouseEvent) => {
      if (!range) return;
      const id =
        (event.target as Element)
          .closest("[data-shot-id]")
          ?.getAttribute("data-shot-id") ??
        rowAt(event.currentTarget as HTMLElement, event.clientY);
      if (!id) return;
      event.preventDefault();
      event.stopPropagation();
      pick(id);
    },
    /**
     * Inside the frame a message is a checkbox for whether it goes in, so its
     * state is announced and the keyboard can change it.
     */
    rowProps: (id: string) => {
      const index = range ? indexOf(id) : -1;
      const inFrame = range && index >= range.start && index <= range.end;
      return {
        "data-shot-id": id,
        ...(inFrame
          ? {
              "data-shot-in": "",
              role: "checkbox",
              "aria-checked": !excluded.has(id),
              tabIndex: 0,
              onKeyDown: (event: React.KeyboardEvent) => {
                if (event.target !== event.currentTarget) return;
                if (event.key !== " " && event.key !== "Enter") return;
                event.preventDefault();
                pick(id);
              },
            }
          : {}),
      };
    },
  };
}

/** The sender's face beside their run; a character's opens their details. */
function SenderFace({
  sender,
  gone = false,
}: {
  sender: { id: string; name: string; avatarUrl?: string; isSelf: boolean };
  /** Deleted since: drawn like someone inactive. */
  gone?: boolean;
}) {
  const t = useTranslations("chats.transcript");
  const { byId } = useCharacters();
  const [, select] = useSelection();
  const character = sender.isSelf ? undefined : byId.get(sender.id);
  if (!character)
    return (
      <Avatar
        name={sender.name}
        src={sender.avatarUrl}
        presence={gone ? "offstage" : "unknown"}
        size="sm"
      />
    );
  return (
    <button
      type="button"
      aria-label={t("aboutCharacter", { name: character.name })}
      className="rounded-full transition-transform duration-150 hover:scale-108 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary active:scale-95"
      onClick={() => {
        void select({ kind: "character", id: character.id });
        requestInspector();
      }}
    >
      <CharacterAvatar
        id={character.id}
        name={character.name}
        avatarUrl={character.avatarUrl}
        kind={character.kind}
        size="sm"
        decorative
      />
    </button>
  );
}

/** The time, a receipt on your own, or why it didn't go. */
function Status({
  message,
  pending,
  onRetry,
  nameOf,
  inPerson,
}: {
  message: DisplayMessage;
  pending?: PendingMessage;
  onRetry?: (message: PendingMessage) => void;
  nameOf?: (id: string) => string;
  inPerson: boolean;
}) {
  const t = useTranslations("chats.transcript.status");
  const receiptT = useTranslations("chats.display.receipt");
  const format = useFormatters();
  if (pending?.status === "sending") return <span>{t("sending")}</span>;
  if (pending?.status === "failed")
    return (
      <>
        <span className="text-ui-danger">{t("notDelivered")}</span>
        {onRetry ? (
          <button
            type="button"
            className="font-bold text-ui-primary hover:underline"
            onClick={() => onRetry(pending)}
          >
            {t("retry")}
          </button>
        ) : null}
      </>
    );
  const time = (
    <time dateTime={new Date(message.timestamp).toISOString()}>
      {format.time(message.timestamp)}
    </time>
  );
  const receipt = nameOf ? messageReceipt(message) : undefined;
  if (!receipt || !nameOf) return time;
  return (
    <>
      <Receipt
        read={receipt.read}
        label={receiptLabel(receipt, nameOf, format.time, inPerson, {
          sent: receiptT("sent"),
          notObservedYet: receiptT("notObservedYet"),
          readAt: (at) => receiptT("readAt", { time: at }),
          observedByAt: (names, at) =>
            receiptT("observedByAt", { names, time: at }),
          readByEveryoneAt: (at) => receiptT("readByEveryoneAt", { time: at }),
          observedByEveryoneAt: (at) =>
            receiptT("observedByEveryoneAt", { time: at }),
          readBySome: (names, read, total) =>
            receiptT("readBySome", { names, read, total }),
          observedBySome: (names, read, total) =>
            receiptT("observedBySome", { names, read, total }),
        })}
      />
      {time}
    </>
  );
}
