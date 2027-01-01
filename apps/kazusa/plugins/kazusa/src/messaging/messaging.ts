import { randomUUID } from "node:crypto";
import { isGuest, isOutsider, isUser } from "../identity.ts";
import { inBackground } from "../background.ts";
import { bundledSkillText, type SkillText } from "../skill-text.ts";
import type {
  ChatMessage,
  MessagesResponse,
  ReadStreamEvent,
  TypingStreamEvent,
} from "@kazusa/client";
import { KeyedAsyncQueue, OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { sleepSim, type Clock } from "../clock/clock.ts";
import { shutdownSignal } from "../shutdown.ts";
import { sentPictureUrl } from "../sent-pictures/store.ts";
import { stickerUrl } from "../stickers/stickers.ts";
import type { CurrentSpeech, SpeechHandoff } from "../perception/types.ts";
import type { RemovableStateStore, StateStore } from "../state.ts";
import {
  isDeliverySettled,
  type LogWindow,
  type MessageStore,
} from "./message-database.ts";
import { calledIn } from "../names.ts";
import { stimulusKey, type Stimulus } from "../stimulus.ts";
import type { Departed } from "../location/register.ts";
import { tailOf, tailStart, type TailShape } from "./chunks.ts";
import { companyIn, type Company } from "./company.ts";
import { findEpisodes, type Episode, type EpisodeQuery } from "./episodes.ts";
import {
  COMPOSING_RATES,
  composingMs,
  cutOff,
  type ComposingRates,
  type Medium,
} from "./composing.ts";
import { callsOut } from "../names.ts";
import {
  NotFriends,
  type FriendChange,
  type FriendList,
  type Friends,
} from "./friends.ts";
import { Floors, type SpeechFacts, type SpeechJudgment } from "./floor.ts";
import {
  DELIVERY,
  LIST_CHATS,
  SPEECH_REQUEST,
  bubbleOf,
  heardAs,
  readAs,
  MANAGE_CHAT,
  MANAGE_FRIEND,
  PARTICIPANT_ID,
  chatSummary,
  conversationId,
  messagingId,
  newChatId,
  ownChatSession,
  parseChatSession,
  huddleAddress,
  type ChatConversation,
  type ChatKind,
  type ChatSummary,
  type ManageChatParams,
  type ManageFriendParams,
  type FaceRef,
  type PictureRef,
  type SendMessageParams,
  type SpeechParams,
} from "./conversations.ts";

/** The longest a speaker waits on a judgment of what was said to them. */
const HOLD_MAX_MS = 15_000;

export interface GetChatHistoryInput {
  readonly chatId: string;
  readonly userId: string;
  readonly before?: number;
  readonly limit?: number;
}

/** A page of any chat's history, whoever heard it. */
export type ObserveHistoryInput = Omit<GetChatHistoryInput, "userId">;

/** A conversation as an observer sees it, from outside. */
/** Which conversations an observer reads: these, or all of one kind. */
export type ObserveSelection =
  { readonly ids: readonly string[] } | { readonly kind: "text" | "huddle" };

export interface ObservedConversation {
  readonly chat: ChatConversation;
  /** Who is in it, or who was, once it has ended. */
  readonly members: readonly string[];
  readonly ended: boolean;
  readonly latest?: MessageDelivery;
}

export interface MessageCopy {
  readonly agentId: string;
  readonly sessionKey: string;
  readonly role: "assistant" | "user";
  sessionId?: string;
  messageId?: string;
  published?: boolean;
  notified?: boolean;
  /** Recipients: when (sim time) their brain was shown it, or a later one. */
  readAt?: number;
}

/**
 * Permanent canonical message, its acceptance-time audience and projection
 * progress.
 */
/**
 * How long, in sim time, a person in a conversation in person can say nothing
 * before the characters there are told so, and it is paced as among characters
 * only. Live: Sensei said nothing for three hours in the Game Development club
 * room while the four there named them in 306 lines, asking again and again for
 * the same thing (2026-12-24).
 */
export const QUIET_MS = 10 * 60_000;

/** The huddle spoken into has ended: everyone left it. */
export class ConversationOver extends Error {}

export interface MessageDelivery {
  readonly id: string;
  readonly sequence: number;
  readonly sender: string;
  readonly senderName: string;
  readonly chatId: string;
  readonly audience: readonly string[];
  readonly params: SendMessageParams;
  readonly timestamp: number;
  readonly copies: MessageCopy[];
  /**
   * Set on a message read back from the database once every copy was delivered:
   * it keeps no ledger ids, so its copies can't show that themselves.
   */
  readonly settled?: true;
  /** Said by a person playing the sender, not by the sender's own model. */
  readonly byPlayer?: true;
}

export interface SendMessageResult {
  readonly messageId: string;
  readonly status: "delivered" | "pending";
  readonly sessionKey: string;
  readonly recipients: readonly string[];
  readonly chatId: string;
  readonly message: ChatMessage;
}

/**
 * A retained multi-bubble send. It exists only while bubbles may still be
 * unsent; recovery delivers whatever remains.
 */
export interface OutboxPlan {
  readonly id: string;
  readonly sender: string;
  readonly senderName: string;
  readonly params: SpeechParams;
}

export interface SpeechResult {
  readonly status: "delivered" | "pending" | "interrupted";
  readonly sessionKey: string;
  readonly recipients: readonly string[];
  /** Everyone any of its lines reached, while they were there. */
  readonly heardBy?: readonly string[];
  readonly messageIds: readonly string[];
  readonly said: readonly string[];
  readonly unsaid: readonly string[];
  /** A line cut off partway: what was heard of it (also last in `said`). */
  readonly heard?: string;
  /** What reached them meanwhile and stopped them, as a delivery reads. */
  readonly meanwhile?: string;
  /** Who they named but didn't reach: in another conversation. */
  readonly unheard?: string;
  /** Who went before they finished, which ended the conversation. */
  readonly ended?: string;
}

/**
 * The most lines read back of one chat for a turn: more than an open chunk
 * holds, and the turn's budget keeps fewer.
 */
const RECENT_LINES = 300;

/** One line of a chat, as a participant took it in. */
/** A direct chat whose person wrote last (`Messaging.leftOnRead`). */
export interface UnansweredChat {
  readonly sessionKey: string;
  readonly peer: string;
  readonly peerName: string;
  /** Their last line's id: one reminder per line. */
  readonly lastId: string;
  readonly lines: readonly string[];
}

export interface ChatLine {
  readonly id: string;
  readonly sessionKey: string;
  readonly sender: string;
  readonly senderName: string;
  readonly timestamp: number;
  /** As heard: a face, a sticker or an action worded as they read it. */
  readonly text: string;
}

/** Lines read to tell who someone talked with during one activity. */
const COMPANY_LINES = 2_000;

/** Unread lines shown when a chat is opened, the newest. */
const OPEN_UNREAD = 10;
/** Lines shown when a chat with nothing unread is opened, the newest. */
const OPEN_READ = 5;

/** A chat opened to read by `readChat`. */
export interface OpenedChat {
  readonly sessionKey: string;
  readonly kind: ChatKind;
  readonly title: string | null;
  /** How many lines there were unread until now; `lines` shows the newest. */
  readonly unread: number;
  /** Perception's keys for the lines this read, to drop them from waiting. */
  readonly keys: readonly string[];
  /** Oldest first. */
  readonly lines: readonly ChatLine[];
}

/** One chat in a participant's inbox: where it stands, at a glance. */
export interface InboxRow {
  readonly sessionKey: string;
  readonly kind: ChatKind;
  /** A group's own title; none for a direct chat or a huddle. */
  readonly title: string | null;
  /** Everyone else in it, by id. */
  readonly others: readonly string[];
  /**
   * Its latest message they received, read or not: a preview, as a phone's chat
   * list shows one. Seeing it reads nothing.
   */
  readonly last: Omit<ChatLine, "sessionKey">;
  /** Messages there they have not read. */
  readonly unread: number;
  /**
   * Someone spoke after their own latest line, and they read it: the newest
   * such message. Absent when nothing they read waits on them.
   */
  readonly awaiting?: Pick<ChatLine, "sender" | "senderName" | "timestamp">;
}

/**
 * Canonical facts a person weighs before answering: who is in the chat and
 * where the conversation stands for this participant.
 */
export interface ChatFacts {
  readonly sessionKey: string;
  readonly kind: ChatKind;
  readonly title: string | null;
  readonly memberCount: number;
  /** When this participant last spoke here, if ever (simulation time). */
  readonly lastSpokeAt: number | null;
  /** When they last joined it, for a conversation in person, if known. */
  readonly joinedAt?: number | null;
  /** Messages from others since this participant last spoke. */
  readonly unanswered: number;
  /** Simulation time of the oldest of those messages. */
  readonly waitingSince: number | null;
  /** Those messages, counted by sender: someone trying again and again. */
  readonly unansweredBy?: Readonly<Record<string, number>>;
}

/** Bubbles of one message come closer together than this. */
const BURST_MS = 90_000;
/** A private chat quiet for longer than this starts a new exchange. */
const EXCHANGE_GAP_MS = 20 * 60_000;

/** A private chat older than this isn't one they have open. */
const OPEN_CHAT_MS = 60 * 60_000;

/** How busy a group chat has been, for one of its members. */
export interface GroupTraffic {
  /** Lines they received there in the last hour, their own included. */
  readonly lines: number;
  /** Their own lines there in the last ten minutes. */
  readonly mine: number;
}

const OWN_LINES_MS = 10 * 60_000;

/** One of their private chats, as their phone shows it. */
export interface OpenChat {
  readonly sessionKey: string;
  readonly with: string;
  /** Messages since it was last quiet. */
  readonly messages: number;
  readonly bothWrote: boolean;
  readonly lastFromThem: boolean;
  readonly lastAt: number;
  readonly newest: string;
}

/**
 * How much of a conversation in person reaches a slowed character as it is said
 * (`perception/pace.ts`): enough to greet and answer someone who walks up.
 */
const OPENING_LINES = 10;

/** Sim time after a private text of theirs before its silence is noticed. */
const SILENCE_MS = 3 * 60_000;

interface Speech {
  readonly planId: string;
  readonly controller: AbortController;
  readonly params: SpeechParams;
  /** Every bubble to be sent, as the listener reads it. */
  readonly planned: readonly string[];
  readonly said: string[];
  sessionKey?: string;
  /** Settles once it is over, said or stopped: the next send may begin. */
  readonly ended: Promise<void>;
  /**
   * Aborted when the speaker leaves: whatever they were about to say is said on
   * the way out, at once, over whoever is talking.
   */
  readonly hurry: AbortController;
  /** How the bubble under way is being composed, while it is. */
  composing?: Medium;
  /** Medium of this send once known (`"typing"` or `"speaking"`). */
  medium?: Medium;
  /** Whether the speaker is currently paused waiting for the huddle floor. */
  waitingForFloor?: boolean;
  /** Finish the line being said, then stop: something was said over it. */
  yielding?: boolean;
  /** What stopped it, handed back with its result so the turn sees it at once. */
  meanwhile?: string;
}

export type MessagingEvent =
  | { readonly type: "message"; readonly delivery: MessageDelivery }
  | {
      readonly type: "typing";
      readonly typing: TypingStreamEvent;
      readonly audience: readonly string[];
    }
  | {
      readonly type: "chats";
      readonly chatId: string;
      readonly audience: readonly string[];
      /** Who is in it now, and who was before the change (none: it's new). */
      readonly members: readonly string[];
      readonly previous?: readonly string[];
    }
  | {
      readonly type: "read";
      readonly read: ReadStreamEvent;
      readonly audience: readonly string[];
    };

/** One projection shared by history, send responses and live message events. */
export function clientMessage(
  delivery: MessageDelivery,
  /** The stored record's real time. A receipt stays the same on a retry. */
  createdAt?: number,
): ChatMessage {
  const receipts = delivery.copies
    .filter((copy) => copy.role === "user")
    .map((copy) => ({
      id: copy.agentId,
      ...(copy.readAt === undefined ? {} : { readAt: copy.readAt }),
    }));
  return {
    id: delivery.id,
    requestId: delivery.params.requestId,
    sequence: delivery.sequence,
    senderId: delivery.sender,
    senderName: delivery.senderName,
    text: delivery.params.text,
    ...(delivery.params.type === "action" ? { type: "action" } : {}),
    ...(delivery.params.type === "sticker" && delivery.params.sticker
      ? {
          type: "sticker",
          sticker: {
            name: delivery.params.sticker.name,
            url: stickerUrl(delivery.sender, delivery.params.sticker),
          },
        }
      : {}),
    ...(delivery.params.type === "picture" && delivery.params.picture
      ? {
          type: "picture",
          picture: { url: sentPictureUrl(delivery.params.picture) },
        }
      : {}),
    ...(delivery.params.type === "voice" && delivery.params.voice
      ? { type: "voice", voice: delivery.params.voice }
      : {}),
    ...(delivery.params.face
      ? { face: { name: delivery.params.face.name } }
      : {}),
    timestamp: delivery.timestamp,
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(receipts.length ? { receipts } : {}),
  };
}

/** One journal row per canonical message, for history and live events alike. */
export function messageJournal(delivery: MessageDelivery) {
  return {
    simTime: delivery.timestamp,
    kind: "message.sent" as const,
    actors: [...new Set([delivery.sender, ...delivery.audience])],
    chatId: delivery.chatId,
    payload: {
      messageId: delivery.id,
      sequence: delivery.sequence,
      senderId: delivery.sender,
      preview: readAs(delivery.params).slice(0, 100),
    },
  };
}

export interface MessagingDeps {
  readonly api: OpenClawPluginApi;
  /** Where its refusals' wording comes from. Absent: Kazusa's own skills. */
  readonly text?: SkillText;
  readonly store: MessageStore;
  readonly conversations: StateStore<ChatConversation>;
  readonly outbox: RemovableStateStore<OutboxPlan>;
  readonly clock: Pick<Clock, "init" | "time" | "now">;
  /**
   * Lets go of speech frozen on a paused clock: the rest is said at once.
   * Defaults to the process's shutdown signal.
   */
  readonly release?: AbortSignal;
  readonly ensureSession: (
    copy: Pick<MessageCopy, "agentId" | "sessionKey">,
    title: string,
  ) => Promise<string>;
  readonly append: (
    delivery: MessageDelivery,
    copy: MessageCopy,
  ) => Promise<string>;
  readonly publish: (copy: MessageCopy) => Promise<void>;
  readonly receive: (agentId: string, stimulus: Stimulus) => Promise<void>;
  readonly warn: (message: string) => void;
  /**
   * Where a participant stands now, or `undefined` while traveling. Huddles
   * need it: you can only speak aloud to people where you are.
   */
  readonly placeOf?: (
    participantId: string,
  ) => Promise<
    { readonly placeId: string; readonly title: string } | undefined
  >;
  /**
   * The world's characters: one named aloud where they stand hears it, in the
   * conversation or not (`calledAcross`).
   */
  readonly cast?: () => readonly string[];
  /**
   * The trip someone is on, as a place only they stand in, or `undefined` when
   * they aren't traveling: talking to themselves on the way is said there.
   */
  readonly wayOf?: (
    participantId: string,
  ) => Promise<
    { readonly placeId: string; readonly title: string } | undefined
  >;
  /** A participant's display name, for membership lines; defaults to the id. */
  readonly nameOf?: (participantId: string) => Promise<string>;
  /** They sent a private text: its silence, to be noticed later if it lasts. */
  readonly awaiting?: (agentId: string, silence: Stimulus) => Promise<void>;
  /**
   * Who they saw go from where they stand just now
   * (`LocationService.justLeft`): a line to one of them is told it came too
   * late.
   */
  readonly justLeft?: (participantId: string) => Promise<readonly Departed[]>;
  /**
   * Every name a speaker knows someone by: theirs, and the aliases on the
   * speaker's own page about them (Asuna's page on Sensei says "Master").
   */
  readonly namesFor?: (speaker: string, id: string) => Promise<string[]>;
  /**
   * Who the console is in its chat, the one chat a person is in: the character
   * it wears, or itself. Absent: a world with no console, whose people talk
   * with anyone.
   */
  readonly consoleMember?: () => string | undefined;
  /** Who can text whom. Absent: everyone can text everyone. */
  readonly friends?: Friends;
  /** Something changed between these two: a request, an answer, an ending. */
  readonly friendsChanged?: (pair: readonly string[]) => void;
  /** Shared by every instance in the process; each test gets its own. */
  readonly state?: MessagingState;
  /**
   * Face to face, how badly someone wants in when someone else has the floor.
   * Absent or failing: the next pause.
   */
  readonly judgeSpeech?: (
    agentId: string,
    facts: SpeechFacts,
  ) => Promise<SpeechJudgment>;
  /** What each writing system takes to type and say; default `COMPOSING_RATES`. */
  readonly rates?: ComposingRates;
  /**
   * A character began a send, so whatever is waiting to stop them can now ride
   * on it. Must not block or throw.
   */
  readonly speaking?: (agentId: string) => void;
}

/** A conversation going on at a place, as others there could see it. */
export interface Huddle {
  readonly address: string;
  readonly members: readonly string[];
}

/**
 * What every plugin instance in one process must see alike. OpenClaw registers
 * the plugin more than once, and agent turns run on their own instance; with a
 * copy each, a huddle left on one instance stayed joined on another.
 */
export interface MessagingState {
  readonly serial: KeyedAsyncQueue;
  readonly deliveries: Map<string, MessageDelivery>;
  readonly chats: Map<string, ChatConversation>;
  readonly notifying: Set<string>;
  /** Who is being deleted: nobody can bring them into a chat. */
  readonly leaving: Set<string>;
  readonly flushing: Set<string>;
  /**
   * What each character is saying, in order: the first is being said, and sends
   * started with it (parallel tool calls in one turn) wait behind it. One
   * instance runs the turn's speech while another's Perception steers it and
   * another's outbox flush must leave it be.
   */
  readonly speeches: Map<string, Speech[]>;
  /**
   * Who is typing (or saying a line) where, by `chatId:participantId`. The HTTP
   * instance serves it to clients while turns set it from theirs.
   */
  readonly typing: Map<string, TypingStreamEvent>;
  /**
   * Who hears every instance's events, for as long as they listen: a client's
   * live stream, which outlives the instance that served it.
   */
  readonly streams: Set<(event: MessagingEvent) => void>;
  /** Who is speaking in each huddle, and who waits to. */
  readonly floors: Floors;
  /**
   * The face each member last said a line with, by `chatId:participantId`, so a
   * face is read only when it changes; forgotten when they leave.
   */
  readonly faces: Map<string, string>;
  initialized: boolean;
  sequence: number;
}

export function createMessagingState(): MessagingState {
  return {
    serial: new KeyedAsyncQueue(),
    deliveries: new Map(),
    chats: new Map(),
    notifying: new Set(),
    leaving: new Set(),
    flushing: new Set(),
    speeches: new Map(),
    typing: new Map(),
    streams: new Set(),
    floors: new Floors(),
    faces: new Map(),
    initialized: false,
    sequence: 0,
  };
}

/** A send as stored: one form per request, so a retry compares equal. */
function deliveryParams(
  sender: string,
  input: SendMessageParams,
): SendMessageParams {
  PARTICIPANT_ID.parse(sender);
  const params = DELIVERY.parse(input);
  // Aloud, the first named decides where you talk: their order is kept.
  if (!params.aloud) params.members?.sort();
  params.title ??= null;
  if (params.sessionKey) {
    params.sessionKey = ownChatSession(sender, params.sessionKey);
    delete params.members;
    delete params.aloud;
    params.title = null;
  }
  return params;
}

/**
 * Who is in the world, read when it is checked: someone may be deleted while a
 * message waits its turn.
 */
export type Roster = () => ReadonlySet<string>;

/**
 * Owns canonical messages and conversation membership. Native transcripts are
 * private agent projections; Perception owns attention. One queue serializes
 * membership edits with send acceptance so each message freezes one audience.
 * Brain admission runs outside that queue and never blocks the sending tool.
 */
export class Messaging {
  private readonly lifetime = new AbortController();
  private readonly shared: MessagingState;
  private readonly listeners = new Set<(event: MessagingEvent) => void>();
  private timer?: NodeJS.Timeout;

  constructor(private readonly deps: MessagingDeps) {
    this.shared = deps.state ?? createMessagingState();
  }

  /**
   * Who a speaker named but didn't reach, by their last `startHuddle`: talking
   * in another conversation than the one they went to.
   */
  private readonly unheardBy = new Map<string, readonly string[]>();
  /**
   * Speakers whose next line waits on a judgment of something said to them
   * (`hold`): how many holds each has, and who waits for them to lift.
   */
  private readonly holds = new Map<
    string,
    { count: number; waiters: Set<() => void> }
  >();
  /**
   * Who each sender saw go just before their send (`deps.justLeft`), read
   * before the `messages` queue: Location reads huddles through it.
   */
  private readonly goneNow = new Map<string, readonly Departed[]>();

  /** A refusal as the speaker's skills word it (`kazusa-results`). */
  private refusal(
    result: string,
    agentId: string,
    values: Readonly<Record<string, string>> = {},
  ): string {
    return (this.deps.text ?? bundledSkillText())(
      `kazusa-results#${result}`,
      values,
      { agentId },
    );
  }

  private get serial(): KeyedAsyncQueue {
    return this.shared.serial;
  }
  private get deliveries(): Map<string, MessageDelivery> {
    return this.shared.deliveries;
  }
  private get chats(): Map<string, ChatConversation> {
    return this.shared.chats;
  }
  private get notifying(): Set<string> {
    return this.shared.notifying;
  }
  private get flushing(): Set<string> {
    return this.shared.flushing;
  }
  private get speeches(): Map<string, Speech[]> {
    return this.shared.speeches;
  }
  private get typing(): Map<string, TypingStreamEvent> {
    return this.shared.typing;
  }
  private get floors(): Floors {
    return this.shared.floors;
  }
  private get initialized(): boolean {
    return this.shared.initialized;
  }
  private set initialized(value: boolean) {
    this.shared.initialized = value;
  }
  private get sequence(): number {
    return this.shared.sequence;
  }
  private set sequence(value: number) {
    this.shared.sequence = value;
  }

  readonly assertCurrent = (): void => this.lifetime.signal.throwIfAborted();

  /**
   * Events this instance emits, until it is disposed: for work that each
   * instance does for its own (the journal, memory, character status).
   */
  public onEvent(listener: (event: MessagingEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Events from every instance in the process, whichever accepted the message,
   * until unsubscribed: for a client's live stream. Listening on one instance
   * missed what another emitted, and went quiet once a reload disposed it.
   */
  public onAnyEvent(listener: (event: MessagingEvent) => void): () => void {
    this.shared.streams.add(listener);
    return () => {
      this.shared.streams.delete(listener);
    };
  }

  /** Best-effort UI signals never affect canonical acceptance or attention. */
  private emit(event: MessagingEvent): void {
    for (const listener of [...this.listeners, ...this.shared.streams]) {
      try {
        listener(event);
      } catch {
        /* The client can resynchronize from history. */
      }
    }
  }

  /**
   * Someone typing or saying a line, or stopping: only while they really are,
   * never inferred from a brain wake or reasoning. A person's signal lapses
   * unless renewed; a character's lasts until cleared.
   */
  async setTyping(
    participantId: string,
    name: string,
    sessionKey: string,
    composing: Medium | false,
    assertInvocationCurrent?: () => void,
    /** The line being said aloud and its sim-time window; never typed text. */
    speech?: TypingStreamEvent["speech"],
    /**
     * A person's typing, from their client: it lapses unless renewed, since
     * nothing tells the server when they walk away.
     */
    lapses?: boolean,
    /** What they are composing in a chat is a voice message. */
    recording?: boolean,
  ): Promise<void> {
    await this.serial.enqueue("messages", async () => {
      await this.init();
      assertInvocationCurrent?.();
      const chat = this.requireChat(participantId, sessionKey);
      const key = `${chat.id}:${participantId}`;
      const event: TypingStreamEvent = {
        type: "typing",
        chatId: chat.id,
        senderId: participantId,
        senderName: name,
        isTyping: composing !== false,
        mode: composing || "typing",
        ...(composing && lapses ? { expiresAt: Date.now() + 8000 } : {}),
        ...(composing === "typing" && recording ? { recording: true } : {}),
        ...(composing === "speaking" && speech ? { speech } : {}),
      };
      if (composing) this.typing.set(key, event);
      else this.typing.delete(key);
      this.emit({ type: "typing", typing: event, audience: chat.members });
    });
  }

  /** Stop showing someone typing: in one chat, or everywhere. */
  clearTyping(participantId: string, chatId?: string): void {
    for (const stop of this.stopTyping(participantId, chatId)) stop();
  }

  /**
   * Forgets that someone is typing, at once, and returns what tells the clients
   * so: a message that ends it goes out before they are told.
   */
  private stopTyping(participantId: string, chatId?: string): (() => void)[] {
    const stops: (() => void)[] = [];
    for (const [key, event] of this.typing) {
      if (
        event.senderId !== participantId ||
        (chatId && event.chatId !== chatId)
      )
        continue;
      this.typing.delete(key);
      // Stopped: the line, if any, is no longer being said.
      const { speech: _speech, ...stopped } = event;
      const audience = this.chats.get(event.chatId)?.members ?? [];
      stops.push(() =>
        this.emit({
          type: "typing",
          typing: { ...stopped, isTyping: false },
          audience,
        }),
      );
    }
    return stops;
  }

  getComposingChats(participantId: string): string[] {
    const chatIds: string[] = [];
    const now = Date.now();
    for (const event of this.typing.values()) {
      if (event.senderId === participantId && event.isTyping) {
        if (event.expiresAt && event.expiresAt <= now) continue;
        chatIds.push(event.chatId);
      }
    }
    return chatIds;
  }

  /**
   * Reconnecting clients recover only current, visible composition signals; an
   * observer (no `viewer`) sees all of them.
   */
  async getTyping(viewer?: string): Promise<TypingStreamEvent[]> {
    await this.ready();
    return [...this.typing.values()].filter((event) => {
      const members = this.chats.get(event.chatId)?.members ?? [];
      return (
        (!event.expiresAt || event.expiresAt > Date.now()) &&
        (viewer === undefined || members.includes(viewer)) &&
        members.includes(event.senderId)
      );
    });
  }

  /** Restore routing metadata and delivery order before admitting new effects. */
  private async init(): Promise<void> {
    this.assertCurrent();
    if (this.initialized) return;
    await this.deps.clock.init();
    const chats = await this.deps.conversations.entries();
    this.assertCurrent();
    // Only what is unfinished, not all of history.
    for (const delivery of this.deps.store.unsettled())
      this.rememberDelivery(delivery);
    this.sequence = Math.max(this.sequence, this.deps.store.lastSequence());
    for (const { value } of chats) this.chats.set(value.id, value);
    this.initialized = true;
  }

  /** Keep only active deliveries in memory. */
  private rememberDelivery(delivery: MessageDelivery): void {
    if (isDeliverySettled(delivery)) {
      this.deliveries.delete(delivery.id);
    } else this.deliveries.set(delivery.id, delivery);
  }

  /** Commit routing metadata before exposing it to another send or discovery. */
  private async saveChat(
    chat: ChatConversation,
    assertInvocationCurrent?: () => void,
  ): Promise<void> {
    await this.deps.conversations.register(chat.id, chat, {
      assertCurrent: () => {
        this.assertCurrent();
        assertInvocationCurrent?.();
      },
    });
    const previous = this.chats.get(chat.id);
    this.chats.set(chat.id, chat);
    if (
      !previous ||
      previous.title !== chat.title ||
      previous.joinable !== chat.joinable ||
      JSON.stringify(previous.members) !== JSON.stringify(chat.members)
    ) {
      for (const member of previous?.members ?? [])
        if (!chat.members.includes(member)) {
          this.clearTyping(member, chat.id);
          this.shared.faces.delete(`${chat.id}:${member}`);
        }
      this.emit({
        type: "chats",
        chatId: chat.id,
        audience: [...new Set([...(previous?.members ?? []), ...chat.members])],
        members: chat.members,
        ...(previous ? { previous: previous.members } : {}),
      });
    }
    this.scheduleRetry();
  }

  /**
   * The face `agentId` last said a line with in the chat at `sessionKey`, while
   * they are still in it; `undefined` for none, or for a chat they aren't in.
   */
  shownFace(agentId: string, sessionKey: string): string | undefined {
    try {
      const chat = this.requireChat(agentId, sessionKey);
      return this.shared.faces.get(`${chat.id}:${agentId}`);
    } catch {
      return undefined;
    }
  }

  /** Require current membership without disclosing another character's chats. */
  private requireChat(agentId: string, sessionKey: string): ChatConversation {
    const chat = this.chats.get(conversationId(agentId, sessionKey));
    if (!chat?.members.includes(agentId))
      throw new Error(this.notMember(agentId, chat));
    return chat;
  }

  /**
   * Why a chat they aren't in refused them. An open group says how to join:
   * `list_chats` shows only the chats they are in, so it can't find it.
   */
  private notMember(agentId: string, chat?: ChatConversation): string {
    return this.refusal(
      chat?.kind === "group" && chat.joinable
        ? "chat-join-first"
        : "chat-unavailable",
      agentId,
    );
  }

  /** Reject unknown members, against who is in the world right now. */
  private validateMembers(
    members: readonly string[],
    configuredAgents?: Roster,
    /** Who is asking, for a refusal in their words. */
    actor?: string,
  ): void {
    if (members.length > 100)
      throw new Error("A chat supports at most 100 members.");
    // A guest is only in the chats linked to where they write: nobody can
    // bring them into another, or text them.
    const guest = members.find(isGuest);
    if (guest)
      throw new Error(
        actor
          ? this.refusal("guest-unreachable", actor, { who: guest })
          : `${guest} can't be in this chat.`,
      );
    const gone = members.find((member) => this.shared.leaving.has(member));
    if (gone) throw new Error(`Unknown character agent: ${gone}.`);
    const known = configuredAgents?.();
    if (known) {
      for (const member of members) {
        if (!isUser(member) && !known.has(member))
          throw new Error(`Unknown character agent: ${member}.`);
      }
    }
    // A person is outside the world: only the console talks with them, one
    // to one. Nobody else in the world can reach them, or be reached as them.
    const people = members.filter(isUser);
    const console = this.deps.consoleMember?.();
    if (
      people.length &&
      console &&
      (members.length !== 2 ||
        people.length !== 1 ||
        !members.includes(console))
    )
      throw new Error(
        "Only the system agent talks with people outside the world.",
      );
  }

  /**
   * Resolve an existing chat or create routing metadata alongside its first
   * message. Direct pairs reuse their one conversation; a new group gets a
   * fresh short ID.
   */
  private async resolveChat(
    sender: string,
    params: SendMessageParams,
    assertInvocationCurrent?: () => void,
    configuredAgents?: Roster,
  ): Promise<ChatConversation> {
    if (params.sessionKey) {
      const { kind, peerOrGroupId: peer } = parseChatSession(params.sessionKey);
      const chatId = conversationId(sender, params.sessionKey);
      const existing = this.chats.get(chatId);
      if (kind === "huddle") return await this.joinHuddle(sender, existing);
      if (existing) {
        if (!existing.members.includes(sender))
          throw new Error(this.notMember(sender, existing));
        if (kind === "direct") await this.requireFriends(sender, [peer]);
        return existing;
      }
      if (kind === "direct") {
        if (peer === sender)
          throw new Error(
            "Exclude yourself from members; the sender is added automatically.",
          );
        const members = [sender, peer].sort();
        this.validateMembers(members, configuredAgents, sender);
        await this.requireFriends(sender, [peer]);
        const chat: ChatConversation = {
          id: chatId,
          kind: "direct",
          members,
          title: null,
          needsProjection: true,
        };
        await this.saveChat(chat, assertInvocationCurrent);
        return chat;
      }
      throw new Error(this.notMember(sender));
    }
    const others = params.members ?? [];
    if (params.aloud)
      return await this.startHuddle(sender, others, assertInvocationCurrent);
    return await this.textChat(
      sender,
      others,
      params.title ?? null,
      assertInvocationCurrent,
      configuredAgents,
    );
  }

  /** Texting someone, or bringing them into a group, takes being friends. */
  private async requireFriends(
    sender: string,
    others: readonly string[],
  ): Promise<void> {
    const { friends } = this.deps;
    if (!friends) return;
    for (const other of others) {
      if (await friends.canText(sender, other)) continue;
      const { asked, endedBy } = await friends.between(sender, other);
      throw new NotFriends(
        this.refusal(
          asked?.by === sender
            ? "friend-waiting"
            : asked && !asked.declined
              ? "friend-unanswered"
              : endedBy && endedBy !== sender
                ? "friend-gone"
                : "friend-needed",
          sender,
          { who: await this.nameOf(other), id: other },
        ),
      );
    }
  }

  /**
   * Add someone as a friend or delete them (`Friends`). A request and a yes are
   * told in the two's direct chat; a no or a goodbye is only in the actor's own
   * copy of it, so the other learns of it by a text that doesn't go.
   */
  async manageFriend(
    agentId: string,
    input: ManageFriendParams,
    assertInvocationCurrent?: () => void,
    configuredAgents?: Roster,
  ): Promise<FriendChange> {
    PARTICIPANT_ID.parse(agentId);
    const { action, who, message } = MANAGE_FRIEND.parse(input);
    const { friends } = this.deps;
    if (!friends) throw new Error("This world has no friend lists.");
    const change = await this.serial.enqueue("messages", async () => {
      await this.init();
      this.assertCurrent();
      assertInvocationCurrent?.();
      if (who === agentId) throw new Error("That's you.");
      const members = [agentId, who].sort();
      this.validateMembers(members, configuredAgents, agentId);
      const name = await this.nameOf(who);
      const words = message?.replace(/\s+/g, " ").replace(/"/g, "'");
      const saying = words ? `: "${words}"` : "";
      const told: Partial<Record<FriendChange, string>> = {
        asked: `sends a friend request${saying}`,
        accepted: `accepts the friend request${saying}`,
        deleted: `deletes ${name} as a friend`,
        declined: `turns down ${name}'s friend request`,
        withdrawn: `takes back the friend request to ${name}`,
      };
      const tell = async (change: FriendChange): Promise<void> => {
        const text = told[change];
        if (!text) return;
        const shared = change === "asked" || change === "accepted";
        const id = `direct:${messagingId(members)}`;
        let chat = this.chats.get(id);
        if (!chat) {
          // A new, empty chat in the other's list would give it away.
          if (!shared) return;
          chat = {
            id,
            kind: "direct",
            members,
            title: null,
            needsProjection: true,
          };
          await this.saveChat(chat);
        }
        await this.tell(
          chat,
          agentId,
          // Its own each time: a paused clock can't tell two requests apart.
          ["friend", randomUUID()],
          text,
          shared ? undefined : [agentId],
        );
      };
      const change =
        action === "add"
          ? await friends.add(agentId, who, tell)
          : await friends.remove(agentId, who, tell);
      await this.projectChats();
      await this.flushLedgers();
      return change;
    });
    this.notify();
    this.scheduleRetry();
    this.deps.friendsChanged?.([agentId, who]);
    return change;
  }

  /** Whoever runs the world says whether two characters start as friends. */
  setStartingFriends(a: string, b: string, areFriends: boolean): void {
    const { friends } = this.deps;
    if (!friends) throw new Error("This world has no friend lists.");
    friends.setStart(a, b, areFriends);
    this.deps.friendsChanged?.([a, b]);
  }

  /** `id`'s friends and open requests, among `others`. */
  async friendsOf(id: string, others: readonly string[]): Promise<FriendList> {
    return (
      (await this.deps.friends?.listOf(id, others)) ?? {
        friends: others.filter((other) => other !== id),
        incoming: [],
        outgoing: [],
        starting: [],
        settled: [],
        ended: [],
      }
    );
  }

  /** A text chat with others: a group, or with one other your direct chat. */
  private async textChat(
    sender: string,
    others: readonly string[],
    title: string | null,
    assertInvocationCurrent?: () => void,
    configuredAgents?: Roster,
  ): Promise<ChatConversation> {
    if (others.includes(sender))
      throw new Error(
        "Exclude yourself from members; the sender is added automatically.",
      );
    const members = [sender, ...others].sort();
    this.validateMembers(members, configuredAgents, sender);
    await this.requireFriends(sender, others);
    // A group of two is a direct chat with a name: one other person is always
    // the direct chat, whatever the title.
    const kind = others.length === 1 ? "direct" : "group";
    const chatId =
      kind === "direct"
        ? `direct:${messagingId(members)}`
        : `group:${newChatId()}`;
    const existing = this.chats.get(chatId);
    if (existing) {
      if (!existing.members.includes(sender))
        throw new Error("You are no longer a member of this chat.");
      return existing;
    }
    const chat: ChatConversation = {
      id: chatId,
      kind,
      members,
      // Untitled, a group is shown by who is in it.
      title: kind === "group" ? (title ?? null) : null,
      needsProjection: true,
    };
    await this.saveChat(chat, assertInvocationCurrent);
    return chat;
  }

  /**
   * Start a text chat with others and return its address; nobody hears of it
   * until something is said in it.
   */
  async createGroup(
    agentId: string,
    others: readonly string[],
    title: string | null,
    assertInvocationCurrent?: () => void,
    configuredAgents?: Roster,
  ): Promise<ChatSummary> {
    PARTICIPANT_ID.parse(agentId);
    return await this.openChat(agentId, assertInvocationCurrent, () =>
      this.textChat(
        agentId,
        others,
        title,
        assertInvocationCurrent,
        configuredAgents,
      ),
    );
  }

  private async openChat(
    agentId: string,
    assertInvocationCurrent: (() => void) | undefined,
    open: () => Promise<ChatConversation>,
  ): Promise<ChatSummary> {
    const result = await this.serial.enqueue("messages", async () => {
      await this.init();
      assertInvocationCurrent?.();
      const chat = await open();
      await this.projectChats();
      return chatSummary(chat, agentId);
    });
    this.scheduleRetry();
    return result;
  }

  /**
   * Discover only current memberships, returning caller-owned reply addresses.
   * A read: chats enter memory only once saved (`saveChat`), so it needn't wait
   * behind queued sends. Live, a full cast's sends held the chat list for 4-36
   * s.
   */
  async listChats(
    agentId: string,
    input: { readonly query?: string } = {},
    assertInvocationCurrent?: () => void,
  ): Promise<ChatSummary[]> {
    PARTICIPANT_ID.parse(agentId);
    const { query } = LIST_CHATS.parse(input);
    await this.ready();
    assertInvocationCurrent?.();
    return [...this.chats.values()]
      .filter((chat) => chat.members.includes(agentId))
      .map((chat) => chatSummary(chat, agentId))
      .filter(
        (chat) =>
          !query ||
          [chat.sessionKey, chat.title, ...chat.members]
            .join(" ")
            .toLowerCase()
            .includes(query.toLowerCase()),
      );
  }

  /**
   * A chat of theirs opened, as on a phone: all its unread lines are read from
   * then on, and the newest `OPEN_UNREAD` of them are shown, oldest first, or
   * with nothing unread its newest `OPEN_READ`. In v6 a line Perception let
   * pass was gone (recall was used to read chats 58% of the time). A
   * conversation in person shows nothing: speech is not kept. `undefined` when
   * it is not a chat they are in.
   */
  async readChat(
    agentId: string,
    sessionKey: string,
    assertInvocationCurrent?: () => void,
  ): Promise<OpenedChat | undefined> {
    PARTICIPANT_ID.parse(agentId);
    await this.ready();
    assertInvocationCurrent?.();
    let chatId: string;
    try {
      chatId = conversationId(agentId, sessionKey);
    } catch {
      return undefined;
    }
    const chat = this.chats.get(chatId);
    if (!chat?.members.includes(agentId)) return undefined;
    const ledger = chatSummary(chat, agentId).sessionKey;
    const copyOf = (delivery: MessageDelivery) =>
      delivery.copies.find(
        (copy) => copy.agentId === agentId && copy.role === "user",
      );
    // Said aloud is not kept to read again: what went unheard stays unheard.
    const aloud = chat.kind === "huddle";
    const unread = (
      aloud ? [] : this.deps.store.unreadFrom(agentId, chatId)
    ).filter(
      (delivery) =>
        delivery.sender !== agentId && copyOf(delivery)?.readAt === undefined,
    );
    // As on a phone, opening the chat reads all of it; the newest are shown,
    // and the count says how many came.
    const lines = aloud
      ? []
      : unread.length
        ? unread.slice(-OPEN_UNREAD)
        : this.deps.store
            .page(chatId, { participant: agentId, limit: OPEN_READ })
            .messages.map(({ value }) => value);
    const keys = unread.flatMap((delivery) => {
      const copy = copyOf(delivery);
      return copy
        ? [stimulusKey({ id: delivery.id, sessionKey: copy.sessionKey })]
        : [];
    });
    if (keys.length) await this.markRead(agentId, keys, [ledger]);
    return {
      sessionKey: ledger,
      kind: chat.kind,
      title: chat.kind === "group" ? chat.title : null,
      unread: unread.length,
      keys,
      lines: lines.map((delivery) => ({
        id: delivery.id,
        sessionKey: ledger,
        sender: delivery.sender,
        senderName: delivery.senderName,
        timestamp: delivery.timestamp,
        text: heardAs(delivery.params),
      })),
    };
  }

  /**
   * Return subjective, cursor-paginated chat history for a participant. Only
   * messages accepted while the participant was in the frozen audience are
   * returned, strictly respecting join and leave timeline boundaries.
   */
  async getChatHistory(
    input: GetChatHistoryInput,
    assertInvocationCurrent?: () => void,
  ): Promise<MessagesResponse> {
    PARTICIPANT_ID.parse(input.userId);
    const chatId = input.chatId;
    const limit = Math.max(1, Math.min(input.limit ?? 30, 100));
    const before = input.before;

    await this.ready();
    assertInvocationCurrent?.();
    return this.historyPage(chatId, before, limit, input.userId);
  }

  /**
   * Any chat's history regardless of audience, for an observer outside the
   * world. Reads only: it changes no membership and nobody in the chat can
   * tell.
   */
  async observeChatHistory(
    input: ObserveHistoryInput,
  ): Promise<MessagesResponse> {
    const limit = Math.max(1, Math.min(input.limit ?? 30, 100));
    await this.ready();
    return this.historyPage(input.chatId, input.before, limit);
  }

  /**
   * A page of a chat, oldest first: only what `participant` received, when
   * given, filtered before paging so messages they never saw cannot hide an
   * older page across a leave and rejoin.
   */
  private historyPage(
    chatId: string,
    before: number | undefined,
    limit: number,
    participant?: string,
  ): MessagesResponse {
    const page = this.deps.store.page(chatId, {
      limit,
      ...(before === undefined ? {} : { before }),
      ...(participant === undefined ? {} : { participant }),
    });
    const [oldest] = page.messages;
    return {
      messages: page.messages.map(({ value, createdAt }) =>
        clientMessage(value, createdAt),
      ),
      nextCursor: page.hasMore && oldest ? oldest.value.sequence : undefined,
      hasMore: page.hasMore,
    };
  }

  /** Whether a chat is in this world. */
  async hasChat(chatId: string): Promise<boolean> {
    await this.ready();
    return this.chats.has(chatId);
  }

  /** Who is in a chat now; nobody when there is no such chat. */
  async membersOf(chatId: string): Promise<readonly string[]> {
    await this.ready();
    return this.chats.get(chatId)?.members ?? [];
  }

  /** When each member now in a chat joined it (sim time), where known. */
  async joinedAtOf(chatId: string): Promise<Readonly<Record<string, number>>> {
    await this.ready();
    const chat = this.chats.get(chatId);
    if (!chat) return {};
    return Object.fromEntries(
      Object.entries(chat.joinedAt ?? {}).filter(([id]) =>
        chat.members.includes(id),
      ),
    );
  }

  /**
   * Conversations none of `viewers` is in (the operator, and whoever they
   * play), newest first: what an observer reads. `select` names the chats by
   * id, or by kind: text chats, or talks face to face going on now. A talk that
   * ended stays readable by id, named by who took part; a list skips it unread,
   * since thousands pile up. Two indexed reads per chat listed.
   */
  async observeChats(
    viewers: readonly string[],
    select: ObserveSelection,
  ): Promise<ObservedConversation[]> {
    for (const viewer of viewers) PARTICIPANT_ID.parse(viewer);
    await this.ready();
    const named = "ids" in select ? new Set(select.ids) : undefined;
    const candidates = named
      ? [...named].flatMap((id) => this.chats.get(id) ?? [])
      : [...this.chats.values()].filter(
          (chat) =>
            ("kind" in select && select.kind === "huddle") ===
            (chat.kind === "huddle"),
        );
    return candidates
      .filter(
        (chat) => !viewers.some((viewer) => chat.members.includes(viewer)),
      )
      .flatMap((chat) => {
        // A joinable group with nobody in it is still open.
        const ended = chat.members.length === 0 && !chat.joinable;
        if (ended && chat.kind === "huddle" && !named) return [];
        const latest = this.deps.store.latest(chat.id)?.value;
        if (ended && !latest) return [];
        return [
          {
            chat,
            ended,
            members: ended ? this.deps.store.audienceOf(chat.id) : chat.members,
            ...(latest ? { latest } : {}),
          },
        ];
      })
      .sort(
        (a, b) =>
          (b.latest?.sequence ?? 0) - (a.latest?.sequence ?? 0) ||
          (a.chat.id < b.chat.id ? -1 : a.chat.id > b.chat.id ? 1 : 0),
      );
  }

  /** Messages for the world journal, newest first, in `window`. */
  async messageLog(window: LogWindow): Promise<MessageDelivery[]> {
    await this.ready();
    return this.deps.store.log(window);
  }

  /**
   * A new open group with nobody in it yet, made by the owner or a
   * collaborator, whoever they play or none: people join it by its address (a
   * Discord channel's group, an office line). Returns its id.
   */
  async createOpenGroup(title: string): Promise<string> {
    const named = title.trim();
    if (!named) throw new Error("An open group needs a title.");
    return await this.serial.enqueue("messages", async () => {
      await this.init();
      this.assertCurrent();
      const chat: ChatConversation = {
        id: `group:${newChatId()}`,
        kind: "group",
        members: [],
        title: named.slice(0, 160),
        joinable: true,
        needsProjection: false,
      };
      await this.saveChat(chat);
      return chat.id;
    });
  }

  /**
   * Open a group to anyone who has its address, or close it again: the owner's
   * setting, not a member's. Closing it keeps everyone already in.
   */
  async setJoinable(chatId: string, joinable: boolean): Promise<void> {
    await this.serial.enqueue("messages", async () => {
      await this.init();
      this.assertCurrent();
      const chat = this.chats.get(chatId);
      if (chat?.kind !== "group") throw new Error("No such group chat.");
      if (Boolean(chat.joinable) === joinable) return;
      const { joinable: _was, ...rest } = chat;
      await this.saveChat(joinable ? { ...rest, joinable: true } : rest);
    });
    this.notify();
  }

  /** The chat at this address, for someone in it. */
  async chatOf(agentId: string, sessionKey: string): Promise<ChatConversation> {
    await this.ready();
    return this.requireChat(agentId, sessionKey);
  }

  /**
   * Let any current member edit a group's title or membership, or anyone join a
   * joinable group by its address. Changes affect future sends only: retained
   * deliveries keep their acceptance-time audience, and joining never copies
   * earlier private history into the new member's view.
   */
  async manageChat(
    agentId: string,
    input: ManageChatParams,
    assertInvocationCurrent?: () => void,
    configuredAgents?: Roster,
  ): Promise<ChatSummary> {
    PARTICIPANT_ID.parse(agentId);
    const params = MANAGE_CHAT.parse(input);
    const result = await this.serial.enqueue("messages", async () => {
      await this.init();
      assertInvocationCurrent?.();
      if (params.action === "join") {
        const chat = this.chats.get(conversationId(agentId, params.sessionKey));
        if (chat?.kind !== "group" || !chat.joinable)
          throw new Error(this.refusal("chat-not-joinable", agentId));
        if (chat.members.includes(agentId)) return chatSummary(chat, agentId);
        const updated: ChatConversation = {
          ...chat,
          members: [...chat.members, agentId].sort(),
          needsProjection: true,
        };
        this.validateMembers(updated.members, configuredAgents);
        await this.saveChat(updated, assertInvocationCurrent);
        await this.announce(
          updated,
          agentId,
          [chat.id, agentId, "join", String(this.deps.clock.time())],
          "joins the chat",
        );
        await this.projectChats();
        await this.flushLedgers();
        return chatSummary(updated, agentId);
      }
      const chat = this.requireChat(agentId, params.sessionKey);
      if (chat.kind === "huddle") {
        if (params.action !== "leave")
          throw new Error(this.refusal("conversation-leave-only", agentId));
        // Stepping back: still here, no longer in the conversation.
        await this.leaveHuddle(
          chat,
          agentId,
          ["step-back", agentId, chat.id, String(this.deps.clock.time())],
          "steps back from the conversation",
        );
        await this.projectChats();
        await this.flushLedgers();
        return chatSummary(this.chats.get(chat.id) ?? chat, agentId);
      }
      if (chat.kind !== "group")
        throw new Error(
          "Direct chats have fixed membership; create a new group instead.",
        );
      let members = [...chat.members];
      // Who is coming or going, as everyone in the chat is told.
      let change: { readonly text: string; readonly going: boolean } | null =
        null;
      if (params.action === "add_members") {
        this.validateMembers(params.members, configuredAgents, agentId);
        const added = params.members.filter((id) => !members.includes(id));
        await this.requireFriends(agentId, added);
        members = [...new Set([...members, ...params.members])].sort();
        if (added.length)
          change = {
            text: `adds ${await this.namesOf(added)} to the chat`,
            going: false,
          };
      } else if (params.action === "remove_members") {
        const removed = members.filter((id) => params.members.includes(id));
        members = members.filter((member) => !params.members.includes(member));
        if (removed.length)
          change = {
            text: `removes ${await this.namesOf(removed)} from the chat`,
            going: true,
          };
      } else if (params.action === "leave") {
        members = members.filter((member) => member !== agentId);
        change = { text: "leaves the chat", going: true };
      } else if (params.title !== chat.title) {
        change = {
          text: `renames the chat to "${params.title}"`,
          going: false,
        };
      }
      this.validateMembers(members);
      const updated: ChatConversation = {
        ...chat,
        members,
        title: params.action === "rename" ? params.title : chat.title,
        needsProjection: true,
      };
      const key = [
        chat.id,
        agentId,
        params.action,
        ...members,
        String(this.deps.clock.time()),
      ];
      // Those going hear it before they go; those coming, once they are in.
      if (change?.going) await this.announce(chat, agentId, key, change.text);
      await this.saveChat(updated, assertInvocationCurrent);
      if (change && !change.going)
        await this.announce(updated, agentId, key, change.text);
      await this.projectChats();
      await this.flushLedgers();
      return chatSummary(updated, agentId);
    });
    this.notify();
    this.scheduleRetry();
    return result;
  }

  /**
   * Takes someone being deleted out of every group, since a group with someone
   * unknown in it takes no messages. Nobody can add them to another until what
   * it returns is called: with `true` once they are out of the cast, or `false`
   * if they weren't deleted, which puts them back.
   */
  async leaveGroups(who: string): Promise<(deleted: boolean) => Promise<void>> {
    PARTICIPANT_ID.parse(who);
    const left: string[] = [];
    const settle = async (deleted: boolean) => {
      this.shared.leaving.delete(who);
      if (deleted || !left.length) return;
      await this.serial.enqueue("messages", async () => {
        const joined: ChatConversation[] = [];
        for (const id of left) {
          const chat = this.chats.get(id);
          if (!chat || chat.members.includes(who)) continue;
          const back: ChatConversation = {
            ...chat,
            members: [...chat.members, who].sort(),
            needsProjection: true,
          };
          await this.saveChat(back);
          joined.push(back);
        }
        // Told once they are back in all of them, in case telling fails.
        for (const chat of joined)
          await this.announce(chat, who, [randomUUID()], "joins the chat");
        await this.projectChats();
        await this.flushLedgers();
      });
      this.notify();
    };
    try {
      await this.serial.enqueue("messages", async () => {
        await this.init();
        this.shared.leaving.add(who);
        for (const chat of [...this.chats.values()]) {
          if (chat.kind !== "group" || !chat.members.includes(who)) continue;
          // Said while they are in it.
          await this.announce(chat, who, [randomUUID()], "leaves the chat");
          left.push(chat.id);
          await this.saveChat({
            ...chat,
            members: chat.members.filter((member) => member !== who),
            needsProjection: true,
          });
        }
        await this.projectChats();
        await this.flushLedgers();
      });
    } catch (error) {
      // What made it fail may stop this too; the first failure is the one told.
      await settle(false).catch(() => {});
      throw error;
    }
    this.notify();
    this.scheduleRetry();
    return settle;
  }

  /** Everyone who has been in a conversation with them. */
  async everMet(id: string): Promise<string[]> {
    await this.ready();
    return this.deps.store.companyOf(id);
  }

  /** The name they last spoke under, if they ever did. */
  async lastName(id: string): Promise<string | undefined> {
    await this.ready();
    return this.deps.store.lastName(id);
  }

  /** The visitor a character means by a name or id, if one wrote to them. */
  visitorNamed(
    agentId: string,
    name: string,
  ): { readonly id: string; readonly name: string } | undefined {
    return this.deps.store.visitorNamed(agentId, name);
  }

  /**
   * Where someone stands, required for anything said aloud. On the way, only to
   * themselves (`alone`): said on the trip, where nobody else is.
   */
  private async standingPlace(
    who: string,
    alone = false,
  ): Promise<{ readonly placeId: string; readonly title: string }> {
    const place =
      (await this.deps.placeOf?.(who)) ??
      (alone ? await this.deps.wayOf?.(who) : undefined);
    if (!place) throw new Error(this.refusal("aloud-on-the-way", who));
    return place;
  }

  /**
   * You talk in one huddle at a time: joining one by its address takes you out
   * of the one you were in, as walking over to another group does.
   */
  private async leaveOtherHuddles(who: string, keep: string): Promise<void> {
    for (const chat of [...this.chats.values()]) {
      if (chat.kind !== "huddle" || chat.id === keep) continue;
      if (!chat.members.includes(who)) continue;
      // Talking to themselves (somewhere else, or on the way here) just stops:
      // nobody is there to see them go.
      if (chat.members.length === 1) {
        await this.saveChat({ ...chat, members: [] });
        continue;
      }
      await this.leaveHuddle(
        chat,
        who,
        ["drift", who, chat.id, keep, String(this.deps.clock.time())],
        "moves to another conversation",
      );
    }
  }

  /**
   * Someone goes, with a line to those still in it. A huddle needs two: the one
   * left behind is no longer talking with anyone, so it dissolves. Runs inside
   * the `messages` queue.
   */
  private async leaveHuddle(
    chat: ChatConversation,
    who: string,
    key: readonly string[],
    text: string,
  ): Promise<void> {
    await this.announce(chat, who, key, text);
    const members = chat.members.filter((member) => member !== who);
    await this.saveChat({
      ...chat,
      members: members.length < 2 ? [] : members,
    });
  }

  /**
   * Turning to people where you are, as one person does it: each move is one
   * person's, and two groups never merge (live, merging grew one huddle to 17).
   * Naming people is talking to them, as in a group of friends: it never pulls
   * anyone aside (Gemma named some of its group on most lines, and groups broke
   * into side conversations and then lone talkers, 2026-12-03).
   *
   * - People in your own conversation: you talk to them there; all of it hears.
   * - Someone in another conversation: you walk over and join it. Named people in
   *   two conversations, you go to the first named; the rest don't hear you
   *   (`unheardBy`).
   * - People talking with nobody: they join you where you end up, or a new
   *   conversation starts.
   * - Nobody named (`speak` without `to`): your own conversation, or, in none, a
   *   new one with only you in it, talking to yourself until someone turns to
   *   you.
   */
  private async startHuddle(
    sender: string,
    others: readonly string[],
    assertInvocationCurrent?: () => void,
  ): Promise<ChatConversation> {
    if (others.includes(sender))
      throw new Error(this.refusal("aloud-self", sender));
    const place = await this.standingPlace(sender, others.length === 0);
    for (const other of others) {
      if ((await this.deps.placeOf?.(other))?.placeId !== place.placeId)
        throw new Error(this.notHere(sender, other));
    }
    const huddleOf = (who: string) =>
      [...this.chats.values()].find(
        (chat) =>
          chat.kind === "huddle" &&
          chat.placeId === place.placeId &&
          chat.members.includes(who),
      );
    const mine = huddleOf(sender);
    // The first named who is talking with someone says where you talk.
    const first = others.map(huddleOf).find(Boolean);
    const theirs = first && first.id !== mine?.id ? first : undefined;
    const free = others.filter((other) => !huddleOf(other));
    const there = (theirs ?? mine)?.id;
    this.unheardBy.set(
      sender,
      others.filter((other) => {
        const conversation = huddleOf(other);
        return conversation !== undefined && conversation.id !== there;
      }),
    );
    let target: ChatConversation;
    /** Who comes into the conversation now, so their silence starts now. */
    const joining: string[] = [...free];
    if (theirs) {
      // Walking over: out of your own, into theirs.
      await this.leaveOtherHuddles(sender, theirs.id);
      target = { ...theirs, members: [...theirs.members, sender] };
      joining.push(sender);
    } else if (mine) target = mine;
    else {
      target = this.newHuddle([sender], place);
      joining.push(sender);
      // A new conversation, here or on a new trip: whatever they were saying
      // to themselves before is over.
      await this.leaveOtherHuddles(sender, target.id);
    }
    const members = [...new Set([...target.members, ...free])].sort();
    const joined: ChatConversation = {
      ...target,
      members,
      joinedAt: this.joinedAt(target, members, joining),
      needsProjection: true,
    };
    await this.saveChat(joined, assertInvocationCurrent);
    // Anyone pulled in was talking with nobody here, but may still be in a
    // conversation they started to themselves on the way.
    for (const other of free) await this.leaveOtherHuddles(other, joined.id);
    return joined;
  }

  /**
   * Someone named isn't where the speaker stands: if they were just seen going,
   * the line comes too late; otherwise they aren't here.
   */
  private notHere(sender: string, other: string): string {
    const gone = this.goneNow.get(sender)?.find(({ id }) => id === other);
    if (!gone) return this.refusal("aloud-not-here", sender, { who: other });
    return this.goneRefusal(sender, gone);
  }

  /**
   * A line calling out to someone who isn't where the speaker stands, by any
   * name the speaker knows them by, as `to` naming them would be refused:
   * someone just gone hears it too late, anyone else isn't here. Live: Sensei
   * left SCHALE Office and Asuna, turned to nobody, went on with "Master, your
   * neat pile's getting tall"; later she asked "Arona~!" to check the cameras,
   * with Arona in another room (2026-12-26). A name someone present also goes
   * by is theirs.
   */
  async callingAbsent(
    sender: string,
    lines: readonly string[],
  ): Promise<string | undefined> {
    if (!lines.length) return undefined;
    const namesOf = async (id: string) =>
      (await this.deps.namesFor?.(sender, id)) ?? [id];
    const gone = this.deps.justLeft
      ? await this.deps.justLeft(sender).catch((error: unknown) => {
          this.warn(error);
          return [];
        })
      : [];
    const placeOf = this.deps.placeOf;
    const where = await placeOf?.(sender).catch(() => undefined);
    const others = where
      ? (this.deps.cast?.() ?? []).filter(
          (id) => id !== sender && !gone.some((left) => left.id === id),
        )
      : [];
    const at = await Promise.all(
      others.map((id) =>
        placeOf!(id).then(
          (place) => place?.placeId === where?.placeId,
          () => true,
        ),
      ),
    );
    const present = new Set(
      (
        await Promise.all(
          [sender, ...others.filter((_, i) => at[i])].map(namesOf),
        )
      )
        .flat()
        .map((name) => name.toLowerCase()),
    );
    const calls = async (id: string) => {
      const names = (await namesOf(id)).filter(
        (name) => !present.has(name.toLowerCase()),
      );
      return lines.some((line) => callsOut(line, names));
    };
    for (const left of gone)
      if (await calls(left.id)) return this.goneRefusal(sender, left);
    for (const [i, id] of others.entries())
      if (!at[i] && (await calls(id)))
        return this.refusal("aloud-not-here", sender, { who: id });
    return undefined;
  }

  private goneRefusal(sender: string, gone: Departed): string {
    const other = gone.id;
    return gone.toward
      ? this.refusal("aloud-gone-toward", sender, {
          who: other,
          place: gone.toward,
        })
      : this.refusal("aloud-gone", sender, { who: other });
  }

  /**
   * Why a conversation ended while they were still talking in it: who turned
   * away, or, with nobody of it left here, where they went.
   */
  private async wentBeforeTheEnd(
    sender: string,
    listeners: readonly string[],
  ): Promise<string | undefined> {
    const last = listeners.at(-1);
    if (last === undefined) return undefined;
    const placeOf = async (who: string) =>
      (await this.deps.placeOf?.(who))?.placeId;
    const here = await placeOf(sender);
    const places = await Promise.all(listeners.map(placeOf));
    // Two people on their way are nowhere, not in one place.
    const stayed = listeners.filter(
      (_, at) => here !== undefined && places[at] === here,
    );
    if (stayed.length)
      return this.refusal("turned-away", sender, {
        who: await this.namesOf(stayed),
      });
    this.goneNow.set(sender, (await this.deps.justLeft?.(sender)) ?? []);
    return this.notHere(sender, last);
  }

  /** Members by when they joined, with `joining` joining now. */
  private joinedAt(
    chat: ChatConversation,
    members: readonly string[],
    joining: readonly string[],
  ): Record<string, number> {
    const now = this.deps.clock.time();
    return Object.fromEntries([
      ...Object.entries(chat.joinedAt ?? {}).filter(([id]) =>
        members.includes(id),
      ),
      ...joining.map((id) => [id, now] as const),
    ]);
  }

  private newHuddle(
    members: readonly string[],
    place: { readonly placeId: string; readonly title: string },
  ): ChatConversation {
    return {
      id: `huddle:${newChatId()}`,
      kind: "huddle",
      members: [...members].sort(),
      // A trip is named already ("On the way to …").
      title: place.placeId.startsWith("way:")
        ? place.title
        : `Talking at ${place.title}`,
      placeId: place.placeId,
      needsProjection: true,
    };
  }

  /** Speaking into a huddle at your place joins it. */
  private async joinHuddle(
    sender: string,
    addressed: ChatConversation | undefined,
  ): Promise<ChatConversation> {
    let chat = addressed;
    while (chat?.mergedInto) chat = this.chats.get(chat.mergedInto);
    if (!chat || chat.members.length === 0)
      throw new ConversationOver(this.refusal("conversation-over", sender));
    if (!chat.members.includes(sender)) {
      const place = await this.deps.placeOf?.(sender);
      if (place?.placeId !== chat.placeId)
        throw new Error(this.refusal("aloud-not-there", sender));
    }
    if (chat.members.includes(sender)) return chat;
    await this.leaveOtherHuddles(sender, chat.id);
    const members = [...chat.members, sender].sort();
    const joined: ChatConversation = {
      ...chat,
      members,
      joinedAt: this.joinedAt(chat, members, [sender]),
      needsProjection: true,
    };
    await this.saveChat(joined);
    return joined;
  }

  /**
   * Stop following a conversation in person. In a group, out of it without a
   * word, since drifting off isn't announced and a line would wake everyone in
   * it. One of a pair turns away in the open, and the conversation is over.
   * Returns it as it was, for who was in it, or `undefined` when they didn't
   * leave.
   */
  async tuneOut(
    agentId: string,
    sessionKey: string,
  ): Promise<ChatSummary | undefined> {
    PARTICIPANT_ID.parse(agentId);
    return await this.serial.enqueue("messages", async () => {
      await this.init();
      const chat = this.chats.get(conversationId(agentId, sessionKey));
      if (chat?.kind !== "huddle" || !chat.members.includes(agentId))
        return undefined;
      const members = chat.members.filter((member) => member !== agentId);
      if (!members.length) return undefined;
      // Of two, the other is talking to them: they see them turn away, and the
      // conversation is over.
      if (members.length === 1)
        await this.leaveHuddle(
          chat,
          agentId,
          ["tune-out", agentId, chat.id, String(this.deps.clock.time())],
          (this.deps.text ?? bundledSkillText())(
            "kazusa-deliveries#tuned-out-aside",
            {},
            { agentId },
          ),
        );
      else await this.saveChat({ ...chat, members });
      return chatSummary(chat, agentId);
    });
  }

  /**
   * The huddles going on at a place, for sightings and `With you`: as they are
   * once the writes queued ahead are done, or `asTheyStand`, as other reads
   * are, for one that can't wait that long.
   */
  async huddlesAt(
    placeId: string,
    { asTheyStand = false } = {},
  ): Promise<Huddle[]> {
    const read = (): Huddle[] =>
      [...this.chats.values()]
        .filter(
          (chat) =>
            chat.kind === "huddle" &&
            chat.placeId === placeId &&
            chat.members.length > 0,
        )
        .map((chat) => ({
          address: huddleAddress(chat.id),
          members: [...chat.members],
        }));
    if (asTheyStand) {
      await this.ready();
      return read();
    }
    return await this.serial.enqueue("messages", async () => {
      await this.init();
      return read();
    });
  }

  /** The place now goes by another id: its huddles go on there, unannounced. */
  async renamePlace(from: string, to: string): Promise<void> {
    await this.serial.enqueue("messages", async () => {
      await this.init();
      for (const chat of [...this.chats.values()]) {
        if (chat.kind === "huddle" && chat.placeId === from)
          await this.saveChat({ ...chat, placeId: to });
      }
    });
    this.notify();
  }

  /**
   * Someone left a place: they leave every huddle there with a line to those
   * still in it ("_has left, heading toward …_"), told as done: a goodbye
   * called after them comes too late. The last one out dissolves it; its
   * history stays in each member's ledger.
   */
  async leavePlace(
    who: string,
    name: string,
    placeId: string,
    options: { readonly toward?: string; readonly at: number },
  ): Promise<void> {
    PARTICIPANT_ID.parse(who);
    void name;
    // A goodbye sent with the move is said on the way out, before they go:
    // what they were waiting to say goes at once, over whoever is talking.
    // Outside the queue, which those lines need.
    const saying = [...(this.speeches.get(who) ?? [])];
    for (const speech of saying) speech.hurry.abort();
    await Promise.all(saying.map((speech) => speech.ended));
    await this.serial.enqueue("messages", async () => {
      await this.init();
      for (const chat of [...this.chats.values()]) {
        if (chat.kind !== "huddle" || chat.placeId !== placeId) continue;
        if (!chat.members.includes(who)) continue;
        await this.leaveHuddle(
          chat,
          who,
          ["leave", who, chat.id, String(options.at)],
          options.toward
            ? `has left, heading toward ${options.toward}`
            : "has left",
        );
      }
      await this.projectChats();
      await this.flushLedgers();
    });
    this.notify();
    this.scheduleRetry();
  }

  /**
   * Those a line said aloud calls by name who stand where it is said but are
   * not in the conversation: they hear it too, without joining it. Calling
   * across a room reaches whoever is called. Live: Sensei called Plana twice
   * from a conversation she had drifted out of, in the same room, and she never
   * heard it (2026-12-24).
   */
  private async calledAcross(
    sender: string,
    chat: ChatConversation,
    params: SendMessageParams,
  ): Promise<string[]> {
    const placeOf = this.deps.placeOf;
    if (
      chat.kind !== "huddle" ||
      !chat.placeId ||
      chat.placeId.startsWith("way:") ||
      !placeOf ||
      !this.deps.cast ||
      params.type === "sticker" ||
      params.type === "picture"
    )
      return [];
    const named = this.deps
      .cast()
      .filter(
        (id) =>
          id !== sender &&
          !chat.members.includes(id) &&
          calledIn(id).test(params.text),
      );
    const here = await Promise.all(
      named.map(async (id) => {
        try {
          return (await placeOf(id))?.placeId === chat.placeId;
        } catch (error) {
          this.warn(error);
          return false;
        }
      }),
    );
    return named.filter((_, at) => here[at]);
  }

  /**
   * Accept one message with its audience frozen to the chat's members now. Runs
   * inside the `messages` queue.
   */
  private async accept(
    sender: string,
    senderName: string,
    chat: ChatConversation,
    id: string,
    params: SendMessageParams,
    assertInvocationCurrent?: () => void,
    byPlayer?: boolean,
    /** Who hears it, when not everyone in the chat. */
    only?: readonly string[],
  ): Promise<MessageDelivery> {
    const timestamp = this.deps.clock.time();
    const owners = [
      sender,
      // Who hears it: as asked (`only`), or the chat and anyone in the same
      // place it calls out to.
      ...(
        only ?? [
          ...chat.members,
          ...(await this.calledAcross(sender, chat, params)),
        ]
      ).filter((member) => member !== sender),
    ];
    const copies: MessageCopy[] = owners
      .filter((agentId) => !isOutsider(agentId))
      .map((agentId) => ({
        agentId,
        sessionKey: chatSummary(chat, agentId).sessionKey,
        role: agentId === sender ? "assistant" : "user",
      }));
    const delivery: MessageDelivery = {
      id,
      sequence: ++this.sequence,
      sender,
      senderName,
      chatId: chat.id,
      audience: owners,
      params,
      timestamp,
      copies,
      ...(byPlayer ? { byPlayer: true as const } : {}),
    };
    // A failed acceptance performs no ledger writes. Once accepted, delivery
    // survives the invoking turn and can be completed by the plugin service.
    await this.save(delivery, assertInvocationCurrent, chat.placeId);
    this.rememberDelivery(delivery);
    if (params.face)
      this.shared.faces.set(`${chat.id}:${sender}`, params.face.name);
    // The message first, then that they stopped: a line said aloud that stops
    // with no message was never said, and a client takes it off the screen.
    const stops = this.stopTyping(sender, delivery.chatId);
    this.emit({ type: "message", delivery });
    for (const stop of stops) stop();
    return delivery;
  }

  private async nameOf(id: string): Promise<string> {
    return (await this.deps.nameOf?.(id)) ?? id;
  }

  /**
   * Tells a chat, in the actor's own voice, that its membership changed ("_adds
   * Natsu_", "_leaves_"). `chat` is the audience: as it was for anyone going,
   * as it is now for anyone coming. Runs inside the `messages` queue; a replay
   * of the same change is a no-op.
   */
  private async announce(
    chat: ChatConversation,
    actor: string,
    key: readonly string[],
    text: string,
  ): Promise<void> {
    // Alone in a chat, nobody hears it, unless it is open: someone outside
    // may be reading (a linked Discord channel).
    if (!chat.members.includes(actor)) return;
    if (chat.members.length < 2 && !chat.joinable) return;
    await this.tell(chat, actor, key, text);
  }

  /** A line of what the actor did, to the whole chat or to `only` some of it. */
  private async tell(
    chat: ChatConversation,
    actor: string,
    key: readonly string[],
    text: string,
    only?: readonly string[],
  ): Promise<void> {
    const requestId = messagingId(["notice", ...key]);
    const id = messagingId([actor, requestId]);
    if (this.deliveries.has(id) || (await this.deps.store.lookup(id))) return;
    // Something the actor does, not says: told as an action.
    await this.accept(
      actor,
      await this.nameOf(actor),
      chat,
      id,
      {
        sessionKey: chatSummary(chat, actor).sessionKey,
        text,
        type: "action",
        requestId,
        title: null,
      },
      undefined,
      undefined,
      only,
    );
  }

  /** "Natsu", "Airi and Natsu", "Airi, Natsu and Yoshimi". */
  private async namesOf(ids: readonly string[]): Promise<string> {
    const names = await Promise.all(ids.map((id) => this.nameOf(id)));
    return names.length <= 1
      ? (names[0] ?? "")
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  }

  /** Persist acceptance or progress before publishing success to the caller. */
  private async save(
    delivery: MessageDelivery,
    assertInvocationCurrent?: () => void,
    placeId?: string,
  ): Promise<void> {
    await this.deps.store.register(delivery.id, delivery, {
      assertCurrent: () => {
        this.assertCurrent();
        assertInvocationCurrent?.();
      },
      ...(placeId ? { placeId } : {}),
    });
  }

  /** Advance one copy only after its progress checkpoint commits successfully. */
  private async updateCopy(
    delivery: MessageDelivery,
    copy: MessageCopy,
    patch: Partial<MessageCopy>,
  ): Promise<void> {
    await this.save({
      ...delivery,
      copies: delivery.copies.map((item) =>
        item === copy ? { ...item, ...patch } : item,
      ),
    });
    Object.assign(copy, patch);
    this.rememberDelivery(delivery);
  }

  /**
   * Accept a new message with a fixed audience, text, identity and simulation
   * timestamp, or replay its existing receipt. Only new acceptance consults
   * membership; retries finish the original delivery even after a member
   * leaves.
   */
  async send(
    sender: string,
    senderName: string,
    input: SendMessageParams,
    assertInvocationCurrent?: () => void,
    configuredAgents?: Roster,
    /** A person typed it, as the sender they play (`byPlayer`). */
    byPlayer?: boolean,
  ): Promise<SendMessageResult> {
    const params = deliveryParams(sender, input);
    const id = messagingId([sender, params.requestId]);
    // Only words aloud to people named can find one of them gone.
    const gone =
      params.aloud && params.members?.length && this.deps.justLeft
        ? await this.deps.justLeft(sender).catch((error: unknown) => {
            this.warn(error);
            return [];
          })
        : [];
    const result = await this.serial.enqueue("messages", async () => {
      await this.init();
      this.assertCurrent();
      assertInvocationCurrent?.();
      this.goneNow.set(sender, gone);
      // Settled messages leave RAM, not history. Always consult the canonical
      // record before retrying a delivery with today's membership/time.
      let delivery =
        this.deliveries.get(id) ?? (await this.deps.store.lookup(id));
      let chat: ChatConversation | undefined;
      if (delivery) {
        if (JSON.stringify(delivery.params) !== JSON.stringify(params)) {
          throw new Error("Request ID already belongs to a different message.");
        }
        chat = this.chats.get(delivery.chatId);
      } else {
        chat = await this.resolveChat(
          sender,
          params,
          assertInvocationCurrent,
          configuredAgents,
        );
        this.validateMembers(chat.members, configuredAgents);
        delivery = await this.accept(
          sender,
          senderName,
          chat,
          id,
          params,
          assertInvocationCurrent,
          byPlayer,
        );
      }
      await this.projectChats();
      await this.flushLedgers();
      return {
        messageId: id,
        chatId: delivery.chatId,
        message: clientMessage(delivery),
        sessionKey: chat
          ? chatSummary(chat, sender).sessionKey
          : (delivery.copies[0]?.sessionKey ?? ""),
        status:
          delivery.settled || delivery.copies.every((copy) => copy.messageId)
            ? ("delivered" as const)
            : ("pending" as const),
        recipients: delivery.audience.filter(
          (member) => member !== delivery.sender,
        ),
      };
    });
    this.notify();
    this.scheduleRetry();
    return result;
  }

  /**
   * A guest's line from a linked chat on another platform, into a group they
   * are not in: whoever is in it now hears it, and nobody else; with nobody in
   * it, nobody does. `requestId` is the platform's message id, so a line
   * received twice is accepted once. Returns the message id.
   */
  async postAsGuest(input: {
    readonly chatId: string;
    readonly guest: string;
    readonly name: string;
    readonly text: string;
    readonly requestId: string;
    /** A picture they sent, which `text` describes. */
    readonly picture?: PictureRef;
  }): Promise<string> {
    if (!isGuest(PARTICIPANT_ID.parse(input.guest)))
      throw new Error(`Not a guest: ${input.guest}.`);
    if (!input.chatId.startsWith("group:"))
      throw new Error("No such group chat.");
    const params = deliveryParams(input.guest, {
      sessionKey: `chat:group:${input.chatId.slice("group:".length)}`,
      text: input.text,
      requestId: input.requestId,
      ...(input.picture ? { type: "picture", picture: input.picture } : {}),
    });
    const id = messagingId([input.guest, params.requestId]);
    await this.serial.enqueue("messages", async () => {
      await this.init();
      this.assertCurrent();
      if (this.deliveries.has(id) || (await this.deps.store.lookup(id))) return;
      const chat = this.chats.get(input.chatId);
      if (chat?.kind !== "group") throw new Error("No such group chat.");
      await this.accept(input.guest, input.name, chat, id, params);
      await this.projectChats();
      await this.flushLedgers();
    });
    this.notify();
    this.scheduleRetry();
    return id;
  }

  /**
   * Type and send each bubble as its own canonical message, pacing later
   * bubbles on the simulation clock while the tool call stays open. The plan is
   * retained first so a crash flushes what remains; an interrupt drops the
   * unsent rest.
   */
  async speak(
    sender: string,
    senderName: string,
    input: SpeechParams,
    assertInvocationCurrent?: () => void,
    configuredAgents?: Roster,
    /** The console's: outside the world's time, sent at once. */
    unpaced = false,
    abortSignal?: AbortSignal,
  ): Promise<SpeechResult> {
    PARTICIPANT_ID.parse(sender);
    const params = SPEECH_REQUEST.parse(input);
    return await this.play(
      {
        id: messagingId([sender, params.requestId]),
        sender,
        senderName,
        params,
      },
      true,
      assertInvocationCurrent,
      configuredAgents,
      unpaced,
      abortSignal,
    );
  }

  /**
   * Deliver a plan's bubbles in order. A live plan is persisted, paced and
   * interruptible; a recovered plan is flushed at once. Bubble identities are
   * stable, so replaying an already-sent bubble returns its original receipt.
   */
  private async play(
    plan: OutboxPlan,
    live: boolean,
    assertInvocationCurrent?: () => void,
    configuredAgents?: Roster,
    unpaced = false,
    abortSignal?: AbortSignal,
  ): Promise<SpeechResult> {
    const { sender, senderName, params } = plan;
    const { messages, requestId, ...target } = params;
    // Actions are seen only where the speaker is; in a text chat one is sent
    // as typed, asterisks and all, the way people text `*sighs*`.
    // Stickers are a phone thing, dropped face to face.
    // A face is seen only where the speaker is, as actions are.
    // The original index keeps each bubble's identity stable across replays.
    const inPlace =
      target.aloud === true ||
      Boolean(target.sessionKey?.match(/(?:^|:)chat:huddle:/));
    const bubbles = messages.flatMap((bubble, at) => {
      const { face, ...typed } = bubbleOf(bubble);
      const kept: typeof typed & { readonly face?: FaceRef } =
        face && inPlace ? { ...typed, face } : typed;
      const pieces =
        typed.type === "sticker" && inPlace
          ? []
          : typed.type === "voice" && inPlace
            ? [{ text: typed.text, type: "speech" as const }]
            : typed.type === "action" && !inPlace
              ? [{ ...kept, text: readAs(typed), type: "speech" as const }]
              : [kept];
      // The type was settled when the bubble was written (`written`); nothing
      // inside a line is read as Markdown here.
      return pieces.map((piece, part) => ({
        index: part === 0 ? String(at) : `${at}.${part}`,
        ...piece,
      }));
    });
    let end = (): void => {};
    const speech: Speech = {
      planId: plan.id,
      controller: new AbortController(),
      params,
      planned: bubbles.map(readAs),
      said: [],
      medium: inPlace ? "speaking" : "typing",
      // Known before the first line is said: attention reads it while they
      // wait for the floor ("someone just said what I was about to").
      ...(target.sessionKey
        ? { sessionKey: ownChatSession(sender, target.sessionKey) }
        : {}),
      hurry: new AbortController(),
      ended: new Promise<void>((resolve) => {
        end = resolve;
      }),
    };
    const signal = AbortSignal.any([
      speech.controller.signal,
      this.lifetime.signal,
      ...(abortSignal ? [abortSignal] : []),
    ]);
    const sent: SendMessageResult[] = [];
    // Every bubble takes its time to type, or face to face to say, the first
    // included: thinking is not typing. The console is outside the world's
    // time and sends at once, as does a recovered plan.
    let paced = live && !unpaced;
    /** How badly this send wants in, asked once. */
    let judged: SpeechJudgment | undefined;
    /** Huddles this send has spoken in, whose turn it may hold. */
    const turns = new Set<string>();
    /** The bubble being typed or said, until it is sent. */
    let saying:
      | {
          readonly chatId: string;
          readonly sessionKey: string;
          readonly medium: Medium;
          readonly text: string;
          readonly index: string;
          readonly face?: FaceRef;
          readonly startedAt: number;
          readonly ms: number;
        }
      | undefined;
    /** A line cut off partway: what was heard of it. */
    let cut: string | undefined;
    /** Who hears them, as of the latest line. */
    let listeners: readonly string[] = [];
    /** The conversation ended before they were done. */
    let over = false;
    // A stopping Gateway, or the speaker leaving, lets the rest go at once.
    const released = AbortSignal.any([
      this.deps.release ?? shutdownSignal(),
      speech.hurry.signal,
    ]);
    const hurry = speech.hurry.signal;
    try {
      // The console's sends wait on nobody: the face it wears may be typing
      // in the world, held by a paused clock.
      if (live && !unpaced) {
        // One thing after another: live, a later send cut off an earlier one
        // from the same message before it said a word.
        const queue = this.speeches.get(sender) ?? [];
        const ahead = queue.map((other) => other.ended);
        queue.push(speech);
        this.speeches.set(sender, queue);
        if (paced) this.deps.speaking?.(sender);
        await Promise.all(ahead);
        // Interrupted while waiting its turn: nothing to say or retain.
        signal.throwIfAborted();
      }
      // Its turn now: who goes unheard is this speech's, not the one before.
      this.unheardBy.delete(sender);
      await this.init();
      if (live)
        await this.deps.outbox.register(plan.id, plan, {
          assertCurrent: () => {
            this.assertCurrent();
            assertInvocationCurrent?.();
          },
        });
      /**
       * Where the next bubble goes: the target, until a bubble opens or reaches
       * its chat. Resolving a target again could open a second new group.
       */
      let address: typeof target = target;
      for (const { index, text, type, sticker, voice, face } of bubbles) {
        // Between lines, what was just said to them is taken in first.
        if (sent.length && live) {
          await this.heldBack(sender, signal);
          signal.throwIfAborted();
        }
        const first = sent[0];
        const to = (where: typeof target): SendMessageParams => ({
          ...where,
          text,
          ...(type === "speech" ? {} : { type }),
          ...(sticker ? { sticker } : {}),
          ...(voice ? { voice } : {}),
          ...(face ? { face } : {}),
          requestId: messagingId([requestId, index]),
        });
        let bubble = to(address);
        // An action is done, not composed; a bubble already sent was composed
        // before a restart.
        const chat =
          paced &&
          type !== "action" &&
          !(await this.accepted(sender, bubble.requestId))
            ? await this.conversationFor(
                sender,
                bubble,
                first,
                assertInvocationCurrent,
                configuredAgents,
              )
            : undefined;
        if (chat) {
          const sessionKey = chatSummary(chat, sender).sessionKey;
          address = { sessionKey };
          bubble = to(address);
          listeners = chat.members.filter((member) => member !== sender);
          // Attention knows where it goes while it is being composed.
          speech.sessionKey = sessionKey;
          // A restart sends the rest there too, as the first was sent.
          if (!first)
            await this.deps.outbox.register(
              plan.id,
              { ...plan, params: { messages, requestId, sessionKey } },
              {
                assertCurrent: () => {
                  this.assertCurrent();
                  assertInvocationCurrent?.();
                },
              },
            );
          const medium = chat.kind === "huddle" ? "speaking" : "typing";
          speech.medium = medium;
          const floor =
            medium === "speaking"
              ? this.floors.contested(chat.id, sender, plan.id)
              : undefined;
          if (!judged && speech.hurry.signal.aborted)
            judged = { floor: "CUT_IN" };
          // A text, or nobody else holding the floor: nothing to judge.
          judged ??= floor
            ? await this.judgeSpeech(sender, { sessionKey, medium, floor })
            : { floor: "NEXT" };
          signal.throwIfAborted();
          const { floor: choice } = judged;
          if (medium === "speaking") {
            if (choice === "CUT_IN" && turns.size === 0)
              this.floors.cutIn(chat.id, sender, plan.id);
            else {
              speech.waitingForFloor = true;
              try {
                await this.floors.take(
                  chat.id,
                  {
                    agentId: sender,
                    planId: plan.id,
                    // A cut-in is only the first line; after it, the next pause.
                    choice: choice === "CUT_IN" ? "NEXT" : choice,
                  },
                  signal,
                  released,
                );
              } finally {
                delete speech.waitingForFloor;
              }
            }
            turns.add(chat.id);
          }
          const ms = composingMs(
            sticker ? undefined : text,
            // Recording one takes as long as saying it.
            voice ? "speaking" : medium,
            this.rates,
          );
          saying = {
            chatId: chat.id,
            sessionKey,
            medium,
            text,
            index,
            ...(face ? { face } : {}),
            startedAt: this.deps.clock.now().simTime,
            ms,
          };
          speech.composing = medium;
          // Said aloud, the line goes out with its time as it starts: it is
          // heard as it is said. Typed text stays unseen until it is sent.
          await this.setTyping(
            sender,
            senderName,
            sessionKey,
            medium,
            assertInvocationCurrent,
            medium === "speaking" && !sticker
              ? {
                  text,
                  ...(face ? { face: { name: face.name } } : {}),
                  from: saying.startedAt,
                  until: saying.startedAt + saying.ms,
                }
              : undefined,
            false,
            Boolean(voice),
          );
          // A paused world holds the bubble; a stopping Gateway lets the rest
          // go at once rather than wait on a frozen clock. It ends when the
          // line was said to: the wait for the queue above is part of it.
          paced = await sleepSim(
            this.deps.clock,
            Math.max(0, saying.startedAt + ms - this.deps.clock.now().simTime),
            signal,
            {
              release: released,
              hurry,
            },
          );
        }
        signal.throwIfAborted();
        sent.push(
          await this.send(
            sender,
            senderName,
            bubble,
            assertInvocationCurrent,
            configuredAgents,
          ),
        );
        speech.said.push(
          readAs({
            text,
            type,
            ...(sticker ? { sticker } : {}),
            ...(voice ? { voice } : {}),
          }),
        );
        listeners = sent.at(-1)?.recipients ?? [];
        speech.sessionKey = sent[0].sessionKey;
        address = { sessionKey: sent[0].sessionKey };
        if (saying?.medium === "speaking")
          this.floors.done(saying.chatId, plan.id);
        saying = undefined;
        delete speech.composing;
        // The line is out; now they take in what was said over it.
        if (speech.yielding) break;
      }
    } catch (error) {
      // Over since they began: what they said was heard, so this is no failure.
      // Told as one, characters said it all again (live, Arona, 2026-12-30).
      over =
        live &&
        error instanceof ConversationOver &&
        (saying !== undefined || sent.length > 0);
      if (!over && !speech.controller.signal.aborted && !abortSignal?.aborted)
        throw error;
      // Stopped mid-line by what they heard: the words already out were heard.
      // A text stopped while typing is never sent.
      if (saying?.medium === "speaking" && speech.controller.signal.aborted) {
        const heard = cutOff(
          saying.text,
          (this.deps.clock.now().simTime - saying.startedAt) / saying.ms,
          this.rates,
        );
        if (heard && this.liveChat(saying.chatId)?.members.includes(sender)) {
          try {
            sent.push(
              await this.send(
                sender,
                senderName,
                {
                  sessionKey: saying.sessionKey,
                  text: heard,
                  ...(saying.face ? { face: saying.face } : {}),
                  requestId: messagingId([requestId, saying.index, "cut"]),
                },
                assertInvocationCurrent,
                configuredAgents,
              ),
            );
            if (heard !== saying.text) cut = heard;
            speech.said.push(heard);
          } catch (error) {
            this.deps.warn(`Cut-off line of ${sender}: ${String(error)}`);
          }
        }
      }
    } finally {
      // Whatever stopped it, they are no longer typing or saying it.
      if (saying) {
        this.clearTyping(sender, saying.chatId);
        if (saying.medium === "speaking")
          this.floors.done(saying.chatId, plan.id);
      }
      for (const chatId of turns) this.floors.endTurn(chatId, plan.id);
      try {
        // Keep the plan only for a later generation to flush, and never what
        // an interrupt took back; forget it before releasing the speaker so
        // recovery can never resurrect dropped bubbles.
        if (!this.lifetime.signal.aborted || speech.controller.signal.aborted)
          await this.deps.outbox.delete(plan.id);
      } finally {
        // Only once the plan is gone: a flush that misses it here finds no plan.
        const queue = this.speeches.get(sender) ?? [];
        const at = queue.indexOf(speech);
        if (at >= 0) queue.splice(at, 1);
        if (!queue.length) this.speeches.delete(sender);
        end();
      }
    }
    // A cut-off line was heard in part: said as heard, and still unsaid whole.
    const whole = sent.length - (cut === undefined ? 0 : 1);
    const unsaid = bubbles.slice(whole).map(readAs);
    const unheard = this.unheardBy.get(sender) ?? [];
    this.unheardBy.delete(sender);
    const ended = over
      ? await this.wentBeforeTheEnd(sender, listeners).catch(
          (error: unknown) => {
            this.warn(error);
            return undefined;
          },
        )
      : undefined;
    return {
      ...(ended === undefined ? {} : { ended }),
      ...(unheard.length
        ? {
            unheard: this.refusal("aloud-unheard", sender, {
              who: await this.namesOf(unheard),
            }),
          }
        : {}),
      status: unsaid.length
        ? "interrupted"
        : sent.every((result) => result.status === "delivered")
          ? "delivered"
          : "pending",
      sessionKey: sent[0]?.sessionKey ?? target.sessionKey ?? "",
      recipients: sent.at(-1)?.recipients ?? [],
      heardBy: [...new Set(sent.flatMap((result) => result.recipients))],
      messageIds: sent.map((result) => result.messageId),
      said: [
        ...bubbles.slice(0, whole).map(readAs),
        ...(cut === undefined ? [] : [cut]),
      ],
      unsaid,
      ...(cut === undefined ? {} : { heard: cut }),
      // Read after leaving the queue: an interrupt from then on finds no speech.
      ...(speech.meanwhile === undefined
        ? {}
        : { meanwhile: speech.meanwhile }),
    };
  }

  /**
   * The conversation a bubble goes to, opened before it is composed: you open
   * the chat to type, or walk over to talk and wait for a pause. Sending it
   * later resolves the same one.
   */
  private async conversationFor(
    sender: string,
    bubble: SendMessageParams,
    first: SendMessageResult | undefined,
    assertInvocationCurrent?: () => void,
    configuredAgents?: Roster,
  ): Promise<ChatConversation | undefined> {
    if (first) {
      const chat = this.liveChat(first.chatId);
      if (!chat || chat.kind !== "huddle" || chat.members.includes(sender))
        return chat;
      // Moved while still talking: they go on where they stand now.
      return (
        [...this.chats.values()].find(
          (other) =>
            other.kind === "huddle" &&
            other.placeId === chat.placeId &&
            other.members.includes(sender),
        ) ?? chat
      );
    }
    const params = deliveryParams(sender, bubble);
    const chat = await this.serial.enqueue("messages", async () => {
      await this.init();
      this.assertCurrent();
      assertInvocationCurrent?.();
      const chat = await this.resolveChat(
        sender,
        params,
        assertInvocationCurrent,
        configuredAgents,
      );
      await this.projectChats();
      await this.flushLedgers();
      return chat;
    });
    this.notify();
    this.scheduleRetry();
    return chat;
  }

  /** A huddle as it is now: merges followed, `undefined` once it is over. */
  private liveChat(chatId: string): ChatConversation | undefined {
    let chat = this.chats.get(chatId);
    while (chat?.mergedInto) chat = this.chats.get(chat.mergedInto);
    return chat?.members.length ? chat : undefined;
  }

  private get rates(): ComposingRates {
    return this.deps.rates ?? COMPOSING_RATES;
  }

  /** How badly they want in; the next pause when unjudged. */
  private async judgeSpeech(
    agentId: string,
    facts: SpeechFacts,
  ): Promise<SpeechJudgment> {
    const ordinary: SpeechJudgment = { floor: "NEXT" };
    if (!this.deps.judgeSpeech) return ordinary;
    try {
      return await this.deps.judgeSpeech(agentId, facts);
    } catch (error) {
      this.deps.warn(`Speech judgment for ${agentId}: ${String(error)}`);
      return ordinary;
    }
  }

  private async accepted(sender: string, requestId: string): Promise<boolean> {
    return Boolean(await this.acceptedSend(sender, requestId));
  }

  /** What `sender` already sent under `requestId`, as stored; none if nothing. */
  async acceptedSend(
    sender: string,
    requestId: string,
  ): Promise<SendMessageParams | undefined> {
    const id = messagingId([sender, requestId]);
    return (this.deliveries.get(id) ?? (await this.deps.store.lookup(id)))
      ?.params;
  }

  /**
   * Stop a character mid-speech, and whatever they were about to say next;
   * returns whether anything was being said. A `handoff` comes back with the
   * result of the send under way, so the turn sees what stopped it at once
   * instead of after its next tool call. With `atPause`, a line being said
   * aloud is finished first.
   */
  interrupt(agentId: string, handoff?: SpeechHandoff): boolean {
    const [current, ...waiting] = this.speeches.get(agentId) ?? [];
    if (!current) return false;
    if (handoff)
      current.meanwhile =
        current.meanwhile === undefined
          ? handoff.message
          : `${current.meanwhile}\n\n${handoff.message}`;
    if (handoff?.atPause && current.composing === "speaking")
      current.yielding = true;
    else current.controller.abort(new Error("Speech interrupted"));
    for (const speech of waiting)
      speech.controller.abort(new Error("Speech interrupted"));
    return true;
  }

  currentSpeech(agentId: string): CurrentSpeech | undefined {
    const speech = this.speeches.get(agentId)?.[0];
    if (!speech) return undefined;
    return {
      ...(speech.sessionKey ? { sessionKey: speech.sessionKey } : {}),
      ...(speech.medium ? { medium: speech.medium } : {}),
      state: speech.waitingForFloor ? "waiting_for_floor" : "composing",
      said: [...speech.said],
      unsaid: speech.planned.slice(speech.said.length),
    };
  }

  /**
   * Hold a speaker's next line until the returned release, or `HOLD_MAX_MS`:
   * named mid-speech, they wait to take it in before going on. Live, Kei called
   * Momoi a low-level NPC between her lines and the next went out as if nothing
   * was said; the judgment came after it.
   */
  hold(agentId: string): () => void {
    const entry = this.holds.get(agentId) ?? { count: 0, waiters: new Set() };
    entry.count += 1;
    this.holds.set(agentId, entry);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      entry.count -= 1;
      if (entry.count > 0) return;
      this.holds.delete(agentId);
      for (const wake of entry.waiters) wake();
    };
  }

  /** Until no hold is on the speaker, the cap passes, or the speech stops. */
  private async heldBack(agentId: string, signal: AbortSignal): Promise<void> {
    const entry = this.holds.get(agentId);
    if (!entry || signal.aborted) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        entry.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, HOLD_MAX_MS);
      signal.addEventListener("abort", done, { once: true });
      entry.waiters.add(done);
    });
  }

  /** Whether another participant currently has an active typing indicator here. */
  isPeerTyping(agentId: string, sessionKey: string): boolean {
    let chatId: string;
    try {
      chatId = conversationId(agentId, sessionKey);
    } catch {
      return false;
    }
    const now = Date.now();
    for (const event of this.typing.values()) {
      if (
        event.chatId === chatId &&
        event.senderId !== agentId &&
        event.isTyping &&
        event.mode === "typing" &&
        (!event.expiresAt || event.expiresAt > now)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Messaging has read its chats. Only the first call waits, behind whatever
   * else is queued; reads after it don't take the queue.
   */
  private async ready(): Promise<void> {
    if (!this.initialized)
      await this.serial.enqueue("messages", () => this.init());
  }

  /**
   * The chats they are in whose latest message came at or after `since`, or
   * `ownSince` when they sent it, newest first, each with its latest line. In
   * v6 a hidden unread line was gone for good once Perception let it pass ("7
   * unread" and no way to read them); `list_chats` opens one. `awaiting` is the
   * newest message from someone else after their own latest line that they have
   * read (`markRead`): one never shown to their brain is not read. Nor does it
   * wait once they have said anything that person heard since, in person or in
   * another chat: live, Kurumi answered Sensei's "I can head over now" in
   * person a minute later, and an hour and a half on texted him "Too late"
   * about it (2027-01-01).
   */
  async inbox(
    agentId: string,
    since: number,
    ownSince: number,
  ): Promise<InboxRow[]> {
    PARTICIPANT_ID.parse(agentId);
    await this.ready();
    const rows: InboxRow[] = [];
    for (const chat of this.chats.values()) {
      if (!chat.members.includes(agentId)) continue;
      const latest = this.deps.store.latest(chat.id, agentId)?.value;
      if (!latest) continue;
      const own = latest.sender === agentId;
      if (latest.timestamp < (own ? ownSince : since)) continue;
      const read = (delivery: MessageDelivery): boolean =>
        delivery.sender === agentId ||
        delivery.copies.some(
          (copy) => copy.agentId === agentId && copy.readAt !== undefined,
        );
      const unread = this.deps.store
        .unreadFrom(agentId, chat.id)
        .filter((delivery) => !read(delivery)).length;
      const lastRead = this.deps.store.conversation(
        agentId,
        chat.id,
        since,
      ).lastRead;
      const waiting =
        lastRead &&
        !this.deps.store.spokeTo(agentId, lastRead.sender, lastRead.timestamp)
          ? lastRead
          : undefined;
      rows.push({
        sessionKey: chatSummary(chat, agentId).sessionKey,
        kind: chat.kind,
        title: chat.kind === "group" ? chat.title : null,
        others: chat.members.filter((member) => member !== agentId),
        last: {
          id: latest.id,
          sender: latest.sender,
          senderName: latest.senderName,
          timestamp: latest.timestamp,
          text: heardAs(latest.params),
        },
        unread,
        ...(waiting
          ? {
              awaiting: {
                sender: waiting.sender,
                senderName: waiting.senderName,
                timestamp: waiting.timestamp,
              },
            }
          : {}),
      });
    }
    return rows.sort((a, b) => b.last.timestamp - a.last.timestamp);
  }

  /**
   * Who they talked with from `from` to `to` (sim times, inclusive): the people
   * in every chat they said something in (`companyIn`).
   */
  async company(agentId: string, from: number, to: number): Promise<Company[]> {
    PARTICIPANT_ID.parse(agentId);
    await this.ready();
    const lines = this.deps.store.log({
      after: from - 1,
      before: to + 1,
      actors: [agentId],
      limit: COMPANY_LINES,
    });
    return companyIn(agentId, lines, (chatId) => this.chats.get(chatId));
  }

  /**
   * The tail of these chats, oldest first (messaging.md, chunks): what they
   * said and read since each chat's last closed chunk, the conversation's last
   * `shape.closedChunks` closed chunks before it (`tailStart`), and its lines
   * from the last `shape.minutes`, newest first within `shape.maxTokens`
   * (`tailOf`). Every earlier line is in a closed chunk and comes back only by
   * relevance. Quiet chunks are closed by `now` first, so a silence starts the
   * next conversation with an empty tail. Lines not yet read, and those keyed
   * in `except` (as Perception keys stimuli), are left out: the turn being
   * built is handed those itself.
   */
  async recentLines(
    agentId: string,
    sessionKeys: readonly string[],
    now: number,
    except: readonly string[] = [],
    shape: TailShape = { closedChunks: 0, minutes: 0, maxTokens: Infinity },
  ): Promise<ChatLine[]> {
    PARTICIPANT_ID.parse(agentId);
    await this.ready();
    this.deps.store.closeQuiet(now);
    const skip = new Set(except);
    const lines: ChatLine[] = [];
    for (const sessionKey of new Set(sessionKeys)) {
      let chatId: string;
      try {
        chatId = conversationId(agentId, sessionKey);
      } catch {
        continue;
      }
      const after = tailStart(this.deps.store, chatId, shape.closedChunks);
      const { messages } = this.deps.store.page(chatId, {
        participant: agentId,
        limit: RECENT_LINES,
      });
      const took = messages
        .map(({ value }) => value)
        .filter((delivery) => {
          const own = delivery.sender === agentId;
          const copy = delivery.copies.find((item) => item.agentId === agentId);
          return (
            (own || copy?.readAt !== undefined) &&
            !skip.has(stimulusKey({ id: delivery.id, sessionKey }))
          );
        });
      for (const delivery of tailOf(took, after, now, shape))
        lines.push({
          id: delivery.id,
          sessionKey,
          sender: delivery.sender,
          senderName: delivery.senderName,
          timestamp: delivery.timestamp,
          text: heardAs(delivery.params),
        });
    }
    return lines.sort(
      (a, b) =>
        a.timestamp - b.timestamp || a.sessionKey.localeCompare(b.sessionKey),
    );
  }

  /**
   * Direct chats among `sessionKeys` where a person (`played`, or a user) wrote
   * last, and the character read it: what a turn that saw it left on read. The
   * lines are theirs since the character's own last one there.
   */
  async leftOnRead(
    agentId: string,
    sessionKeys: readonly string[],
    played: (id: string) => Promise<boolean>,
    now: number,
  ): Promise<UnansweredChat[]> {
    const found: UnansweredChat[] = [];
    for (const sessionKey of new Set(sessionKeys)) {
      let peer: string;
      try {
        const parsed = parseChatSession(sessionKey);
        if (parsed.kind !== "direct") continue;
        peer = parsed.peerOrGroupId;
      } catch {
        continue;
      }
      if (!isUser(peer) && !(await played(peer))) continue;
      const lines = await this.recentLines(agentId, [sessionKey], now);
      const own = lines.findLastIndex((line) => line.sender === agentId);
      const theirs = lines
        .slice(own + 1)
        .filter((line) => line.sender === peer);
      const last = theirs.at(-1);
      if (!last || lines.at(-1) !== last) continue;
      if (this.answeredInPerson(agentId, peer, last.timestamp)) continue;
      found.push({
        sessionKey,
        peer,
        peerName: last.senderName,
        lastId: last.id,
        lines: theirs.map((line) => line.text),
      });
    }
    return found;
  }

  /**
   * Whether `agentId` said something in person in `peer`'s hearing from sim
   * time `since` on: a text the talk face to face already answered. Live, Hina
   * sat with Sensei and answered his late "I am" (to her "Are you in?") aloud;
   * the hand-back then had her say it again by text.
   */
  private answeredInPerson(
    agentId: string,
    peer: string,
    since: number,
  ): boolean {
    return this.deps.store
      .log({ after: since - 1, limit: COMPANY_LINES, actors: [agentId] })
      .some(
        (line) =>
          line.sender === agentId &&
          line.chatId.startsWith("huddle:") &&
          line.audience.includes(peer),
      );
  }

  /**
   * What they took in of their chats that answers `query`, as whole episodes,
   * best first (`findEpisodes`), within `budget` tokens. What `turn` shows is
   * left out: its stimuli and its chat tail's lines (`shown`), for `recall` and
   * passive recall alike, so each line appears at most once.
   */
  episodes(
    agentId: string,
    query: Omit<EpisodeQuery, "hidden">,
    turn?: {
      readonly sessionKeys: readonly string[];
      readonly keys: readonly string[];
      readonly shown?: readonly string[];
    },
    budget?: number,
  ): Episode[] {
    PARTICIPANT_ID.parse(agentId);
    const keys = new Set(turn?.keys);
    const ids: string[] = [...(turn?.shown ?? [])];
    if (keys.size)
      for (const sessionKey of new Set(turn?.sessionKeys)) {
        let chatId: string;
        try {
          chatId = conversationId(agentId, sessionKey);
        } catch {
          continue;
        }
        // The stimuli are its latest lines, as the tail reads them.
        for (const { value } of this.deps.store.page(chatId, {
          participant: agentId,
          limit: RECENT_LINES,
        }).messages)
          if (keys.has(stimulusKey({ id: value.id, sessionKey })))
            ids.push(value.id);
      }
    return findEpisodes(
      this.deps.store,
      agentId,
      { ...query, ...(turn ? { hidden: { ids } } : {}) },
      budget,
    );
  }

  /**
   * What a send of theirs into one chat answers, for the recorder: the lines
   * there that woke or steered the turn (`keys`), and the latest line by
   * someone else they had read. Reads only.
   */
  answering(
    agentId: string,
    sessionKey: string,
    keys: readonly string[],
  ): { readonly heard: string[]; readonly lastRead?: string } {
    PARTICIPANT_ID.parse(agentId);
    let chatId: string;
    try {
      chatId = conversationId(agentId, sessionKey);
    } catch {
      return { heard: [] };
    }
    const turn = new Set(keys);
    const heard: string[] = [];
    let lastRead: MessageDelivery | undefined;
    for (const { value } of this.deps.store.page(chatId, {
      participant: agentId,
      limit: RECENT_LINES,
    }).messages) {
      if (turn.has(stimulusKey({ id: value.id, sessionKey })))
        heard.push(value.id);
      const copy = value.copies.find((item) => item.agentId === agentId);
      if (
        value.sender !== agentId &&
        copy?.readAt !== undefined &&
        (!lastRead || value.sequence > lastRead.sequence)
      )
        lastRead = value;
    }
    return lastRead ? { heard, lastRead: lastRead.id } : { heard };
  }

  /**
   * Since when `memberId` has said nothing in the conversation `chatId`: their
   * latest line there, or when they joined it before saying any. Nothing for
   * someone not in it.
   */
  async quietSince(
    chatId: string,
    memberId: string,
  ): Promise<number | undefined> {
    await this.ready();
    const chat = this.chats.get(chatId);
    if (!chat?.members.includes(memberId)) return undefined;
    return (
      this.deps.store.conversation(memberId, chat.id).lastSpokeAt ??
      chat.joinedAt?.[memberId] ??
      undefined
    );
  }

  /**
   * Who said each line in a chat after sim time `since` (exclusive), oldest
   * first.
   */
  async sendersSince(chatId: string, since: number): Promise<string[]> {
    await this.ready();
    const chat = this.chats.get(chatId);
    if (!chat) return [];
    return this.deps.store
      .log({ after: since, limit: COMPANY_LINES, actors: chat.members })
      .filter((line) => line.chatId === chat.id)
      .sort((a, b) => a.sequence - b.sequence)
      .map((line) => line.sender);
  }

  /**
   * Those of `played` in a conversation in person with `agentId` who have said
   * nothing there for `QUIET_MS` by `now`, with since when.
   */
  async quietPeople(
    agentId: string,
    played: (id: string) => Promise<boolean>,
    now: number,
  ): Promise<{ id: string; name: string; since: number }[]> {
    PARTICIPANT_ID.parse(agentId);
    await this.ready();
    const quiet = new Map<
      string,
      { id: string; name: string; since: number }
    >();
    for (const chat of this.chats.values()) {
      if (chat.kind !== "huddle" || !chat.members.includes(agentId)) continue;
      for (const member of chat.members) {
        if (member === agentId || quiet.has(member)) continue;
        if (!(await played(member))) continue;
        const since = await this.quietSince(chat.id, member);
        if (since === undefined || now - since < QUIET_MS) continue;
        quiet.set(member, {
          id: member,
          name: await this.nameOf(member),
          since,
        });
      }
    }
    return [...quiet.values()];
  }

  /**
   * Whether the newest line in a conversation in person they are in, with
   * someone else, is their own: what they said there has no answer yet.
   */
  async unanswered(agentId: string): Promise<boolean> {
    PARTICIPANT_ID.parse(agentId);
    await this.ready();
    return [...this.chats.values()].some(
      (chat) =>
        chat.kind === "huddle" &&
        chat.members.length > 1 &&
        chat.members.includes(agentId) &&
        this.deps.store.latest(chat.id)?.value.sender === agentId,
    );
  }

  /**
   * The conversations in person they are in now, by their address. With
   * `withOthers`, only those someone else is in: talking to themselves is not a
   * conversation to show them again.
   */
  async huddles(
    agentId: string,
    { withOthers = false }: { readonly withOthers?: boolean } = {},
  ): Promise<string[]> {
    PARTICIPANT_ID.parse(agentId);
    await this.ready();
    return [...this.chats.values()]
      .filter(
        (chat) =>
          chat.kind === "huddle" &&
          chat.members.includes(agentId) &&
          (!withOthers || chat.members.length > 1),
      )
      .map((chat) => chatSummary(chat, agentId).sessionKey);
  }

  /** When they sent voice messages, from a sim time on. */
  async voicedAt(agentId: string, since: number): Promise<number[]> {
    PARTICIPANT_ID.parse(agentId);
    await this.ready();
    return this.deps.store.voicedAt(agentId, since);
  }

  /** Their text chats with one person since `since` (sim time), latest first. */
  async textedWith(agentId: string, since: number): Promise<string[]> {
    PARTICIPANT_ID.parse(agentId);
    await this.ready();
    return this.deps.store
      .sharedSince(agentId, since, "direct:")
      .flatMap((chatId) => {
        const chat = this.chats.get(chatId);
        return chat ? [chatSummary(chat, agentId).sessionKey] : [];
      });
  }

  /**
   * The conversations in person, over or not, in which they and someone else
   * said or were sent a line since `since` (sim time), by their address, the
   * latest first. `inbox` and `huddles` list only what they are in now, so a
   * talk that ended a minute ago was in neither. In v8 Serika said "I'm
   * leaving!", the talk ended, and the next one with the same people showed her
   * none of it.
   */
  async talkedInPerson(agentId: string, since: number): Promise<string[]> {
    PARTICIPANT_ID.parse(agentId);
    await this.ready();
    return this.deps.store
      .sharedSince(agentId, since, "huddle:")
      .map((chatId) =>
        isOutsider(agentId)
          ? `chat:${chatId}`
          : `agent:${agentId}:chat:${chatId}`,
      );
  }

  /**
   * The brain was shown these stimuli (`keys`, as Perception keys them). In a
   * text chat everything up to the latest of them is read, as opening a chat
   * shows everything above it; face to face only the lines taken in are, since
   * a line let go unheard isn't heard later.
   */
  async markRead(
    agentId: string,
    keys: readonly string[],
    sessionKeys: readonly string[],
  ): Promise<void> {
    PARTICIPANT_ID.parse(agentId);
    const shown = new Set(keys);
    const chats = new Set(sessionKeys);
    if (!shown.size || !chats.size) return;
    const events = await this.serial.enqueue("messages", async () => {
      await this.init();
      const readAt = this.deps.clock.time();
      const unread = new Map<
        string,
        { delivery: MessageDelivery; copy: MessageCopy; seen: boolean }[]
      >();
      const upTo = new Map<string, number>();
      // Each chat from the reader's oldest unread message on: anything older
      // is read already, and a shown message older than every unread one
      // makes nothing more read.
      const chatIds = new Set(
        [...chats].flatMap((sessionKey) => {
          try {
            return [conversationId(agentId, sessionKey)];
          } catch {
            return [];
          }
        }),
      );
      const candidates = [...chatIds].flatMap((chatId) =>
        this.deps.store.unreadFrom(agentId, chatId),
      );
      for (const value of candidates) {
        // An unsettled delivery's live copy, so its other progress isn't lost.
        const delivery = this.deliveries.get(value.id) ?? value;
        const copy = delivery.copies.find(
          (item) =>
            item.agentId === agentId &&
            item.role === "user" &&
            chats.has(item.sessionKey),
        );
        if (!copy) continue;
        const seen = shown.has(
          stimulusKey({ id: delivery.id, sessionKey: copy.sessionKey }),
        );
        if (seen)
          upTo.set(
            delivery.chatId,
            Math.max(upTo.get(delivery.chatId) ?? 0, delivery.sequence),
          );
        if (copy.readAt === undefined)
          unread.set(delivery.chatId, [
            ...(unread.get(delivery.chatId) ?? []),
            { delivery, copy, seen },
          ]);
      }
      const events: MessagingEvent[] = [];
      for (const [chatId, sequence] of upTo) {
        const read = (unread.get(chatId) ?? []).filter(
          ({ delivery, copy, seen }) =>
            delivery.sequence <= sequence &&
            (seen || !copy.sessionKey.includes(":chat:huddle:")),
        );
        if (!read.length) continue;
        for (const { delivery, copy } of read)
          await this.updateCopy(delivery, copy, { readAt });
        events.push({
          type: "read",
          read: {
            type: "read",
            chatId,
            readerId: agentId,
            readAt,
            messageIds: read.map(({ delivery }) => delivery.id),
          },
          audience: [
            ...new Set(read.flatMap(({ delivery }) => delivery.audience)),
          ],
        });
      }
      return events;
    });
    for (const event of events) this.emit(event);
  }

  /** Conversation facts for the participant's own chat ledger keys. */
  async chatFacts(
    agentId: string,
    sessionKeys: readonly string[],
  ): Promise<ChatFacts[]> {
    PARTICIPANT_ID.parse(agentId);
    await this.ready();
    return [...new Set(sessionKeys)].flatMap((sessionKey) => {
      const chat = this.chats.get(conversationId(agentId, sessionKey));
      if (!chat?.members.includes(agentId)) return [];
      const { lastSpokeAt, unanswered, waitingSince, unansweredBy } =
        this.deps.store.conversation(agentId, chat.id);
      return [
        {
          sessionKey: chatSummary(chat, agentId).sessionKey,
          kind: chat.kind,
          title: chat.kind === "direct" ? null : chat.title,
          memberCount: chat.members.length,
          lastSpokeAt,
          joinedAt: chat.joinedAt?.[agentId] ?? null,
          unanswered,
          waitingSince,
          unansweredBy,
        },
      ];
    });
  }

  /** How busy the group at `sessionKey` has been (`reply-score.ts`). */
  async traffic(
    agentId: string,
    sessionKey: string,
    simTime: number,
  ): Promise<GroupTraffic | undefined> {
    PARTICIPANT_ID.parse(agentId);
    await this.ready();
    const chat = this.chats.get(conversationId(agentId, sessionKey));
    if (chat?.kind !== "group" || !chat.members.includes(agentId))
      return undefined;
    const lines = this.deps.store
      .page(chat.id, { participant: agentId, limit: 100 })
      .messages.filter(
        ({ value }) => simTime - value.timestamp <= OPEN_CHAT_MS,
      );
    return {
      lines: lines.length,
      // Counted apart: a busy room pushes their own lines off the page.
      mine: this.deps.store.sentSince(agentId, chat.id, simTime - OWN_LINES_MS),
    };
  }

  /** Their private chats of the last hour, the latest first. */
  async phone(agentId: string, simTime: number): Promise<OpenChat[]> {
    PARTICIPANT_ID.parse(agentId);
    await this.ready();
    return [...this.chats.values()]
      .flatMap((chat): OpenChat[] => {
        if (chat.kind !== "direct" || !chat.members.includes(agentId))
          return [];
        const other = chat.members.find((member) => member !== agentId);
        // A person's own chat is the console's, never a character's.
        if (!other || isUser(other)) return [];
        const latest = this.deps.store.latest(chat.id, agentId)?.value;
        if (!latest || simTime - latest.timestamp > OPEN_CHAT_MS) return [];
        const mine = this.deps.store.exchange(
          agentId,
          chat.id,
          EXCHANGE_GAP_MS,
        );
        return [
          {
            sessionKey: chatSummary(chat, agentId).sessionKey,
            with: other,
            messages: mine?.messages ?? 1,
            bothWrote: Boolean(mine?.answered && mine.heard),
            lastFromThem: latest.sender === other,
            lastAt: latest.timestamp,
            newest: heardAs(latest.params),
          },
        ];
      })
      .sort((a, b) => b.lastAt - a.lastAt);
  }

  /**
   * When they sent the private text whose silence this is, if it is still the
   * last word: nobody has written there since, and they haven't talked in
   * person with whoever it went to.
   */
  async stillSilent(
    agentId: string,
    item: Stimulus,
  ): Promise<number | undefined> {
    PARTICIPANT_ID.parse(agentId);
    if (!item.silence) return undefined;
    await this.ready();
    const chat = this.chats.get(conversationId(agentId, item.sessionKey));
    if (!chat?.members.includes(agentId)) return undefined;
    const latest = this.deps.store.latest(chat.id, agentId)?.value;
    if (latest?.id !== item.silence.messageId) return undefined;
    const met = this.deps.store
      .sharedSince(agentId, latest.timestamp, "huddle:")
      .some((huddle) =>
        this.deps.store.together(
          [agentId, item.sender],
          huddle,
          latest.timestamp,
        ),
      );
    return met ? undefined : latest.timestamp;
  }

  /**
   * They sent a private text: a while on, if nothing came, they may look at the
   * phone again. How often they already wrote without an answer counts as
   * looks, so nobody goes on for ever.
   */
  private async awaitAnswer(
    delivery: MessageDelivery,
    copy: MessageCopy,
  ): Promise<void> {
    const chat = this.chats.get(delivery.chatId);
    const other = chat?.members.find((member) => member !== copy.agentId);
    if (
      !this.deps.awaiting ||
      chat?.kind !== "direct" ||
      !other ||
      isUser(other) ||
      isOutsider(copy.agentId) ||
      delivery.byPlayer ||
      // A line only they can see, such as one about a friendship, is no text.
      !delivery.audience.includes(other)
    )
      return;
    const looks = Math.max(
      0,
      this.deps.store.unansweredBursts(copy.agentId, chat.id, BURST_MS) - 1,
    );
    await this.deps.awaiting(copy.agentId, {
      id: `silence:${delivery.id}:${looks}`,
      sessionKey: copy.sessionKey,
      sender: other,
      senderName: await this.nameOf(other),
      text: "nothing new",
      timestamp: delivery.timestamp + SILENCE_MS,
      foreseen: true,
      silence: {
        messageId: delivery.id,
        looks,
        since: delivery.timestamp,
      },
    });
  }

  /** A chat's kind; undefined when there is no such chat. */
  async kindOf(chatId: string): Promise<ChatKind | undefined> {
    await this.ready();
    return this.chats.get(chatId)?.kind;
  }

  /** Whether this chat of the participant's is a huddle: said face to face. */
  async isHuddle(agentId: string, sessionKey: string): Promise<boolean> {
    PARTICIPANT_ID.parse(agentId);
    await this.ready();
    const chat = this.chats.get(conversationId(agentId, sessionKey));
    return chat?.kind === "huddle" && chat.members.includes(agentId);
  }

  /** Send every bubble of plans a previous generation left unfinished. */
  private async flushOutbox(): Promise<void> {
    for (const { key } of await this.deps.outbox.entries()) {
      if (this.lifetime.signal.aborted) return;
      // Being said on any instance: its speaker owns it, and deletes it when
      // done. Checked before the lookup, which then misses a finished plan.
      if (
        [...this.speeches.values()].some((queue) =>
          queue.some((speech) => speech.planId === key),
        )
      )
        continue;
      // Entries are a snapshot: a speech can end, and take back its unsaid
      // bubbles, while earlier plans flush.
      const plan = await this.deps.outbox.lookup(key);
      if (!plan || this.flushing.has(plan.id)) continue;
      this.flushing.add(plan.id);
      try {
        await this.play(plan, false);
      } catch (error) {
        this.warn(error);
      } finally {
        this.flushing.delete(plan.id);
      }
    }
  }

  /** Recover metadata projections and pending copies without invoking a brain. */
  async resume(): Promise<void> {
    if (this.lifetime.signal.aborted) return;
    try {
      await this.serial.enqueue("messages", async () => {
        if (this.lifetime.signal.aborted) return;
        await this.init();
        if (this.lifetime.signal.aborted) return;
        await this.projectChats();
        if (this.lifetime.signal.aborted) return;
        await this.flushLedgers();
      });
      if (this.lifetime.signal.aborted) return;
      this.notify();
      await this.flushOutbox();
    } finally {
      this.scheduleRetry();
    }
  }

  /** A ledger's label: the chat's title, or else who else is in it. */
  private async ledgerTitle(
    chat: ChatConversation,
    agentId: string,
  ): Promise<string> {
    const title = chatSummary(chat, agentId).title;
    if (title !== null) return title;
    const others = chat.members.filter((member) => member !== agentId);
    const names = await Promise.all(others.map((id) => this.nameOf(id)));
    return names.join(", ");
  }

  /**
   * Project titles and empty member views into native sessions. The registry is
   * authoritative; a failed projection remains pending and never rolls back an
   * accepted membership edit. This writes no dialogue or historical copies.
   */
  private async projectChats(): Promise<void> {
    for (const chat of this.chats.values()) {
      if (!chat.needsProjection) continue;
      try {
        for (const agentId of chat.members) {
          this.assertCurrent();
          if (isOutsider(agentId)) continue;
          const summary = chatSummary(chat, agentId);
          await this.deps.ensureSession(
            { agentId, sessionKey: summary.sessionKey },
            await this.ledgerTitle(chat, agentId),
          );
        }
        await this.saveChat({ ...chat, needsProjection: false });
      } catch (error) {
        this.warn(error);
      }
    }
  }

  /**
   * Append in acceptance order using stable native copy keys. A failed ledger
   * blocks only its later copies; other participants can continue receiving.
   */
  private async flushLedgers(): Promise<void> {
    const blocked = new Set<string>();
    for (const delivery of this.deliveries.values()) {
      for (const copy of delivery.copies) {
        if (copy.messageId || blocked.has(copy.sessionKey)) continue;
        try {
          this.assertCurrent();
          if (!copy.sessionId) {
            const chat = this.chats.get(delivery.chatId);
            if (!chat)
              throw new Error("Delivery has no conversation metadata.");
            const sessionId = await this.deps.ensureSession(
              copy,
              await this.ledgerTitle(chat, copy.agentId),
            );
            await this.updateCopy(delivery, copy, { sessionId });
          }
          const messageId = await this.deps.append(delivery, copy);
          await this.updateCopy(delivery, copy, { messageId });
        } catch (error) {
          // Keep newer messages behind this copy in the same ledger, while
          // allowing unaffected participants and conversations to progress.
          blocked.add(copy.sessionKey);
          this.warn(error);
        }
      }
    }
  }

  /** Launch committed-copy notifications outside the queue to permit replies. */
  private notify(): void {
    for (const delivery of this.deliveries.values()) {
      for (const copy of delivery.copies) {
        if (
          !copy.messageId ||
          (copy.published && (copy.role === "assistant" || copy.notified))
        )
          continue;
        const key = `${delivery.id}:${copy.agentId}`;
        if (this.notifying.has(key)) continue;
        this.notifying.add(key);
        // Retain an independent host scope before the HTTP/tool caller returns.
        // Perception may dispatch a reply which sends again: never await that
        // work from send() or while holding the ledger/state queue.
        inBackground(
          this.deps.api,
          () =>
            this.notifyCopy(delivery, copy).finally(() => {
              this.notifying.delete(key);
              this.scheduleRetry();
            }),
          (error) => {
            this.warn(error);
          },
        );
      }
    }
  }

  /**
   * Publish native transcript visibility, then hand the unchanged stimulus to
   * Perception.
   */
  private async notifyCopy(
    delivery: MessageDelivery,
    copy: MessageCopy,
  ): Promise<void> {
    this.assertCurrent();
    if (!copy.published) {
      await this.deps.publish(copy);
      await this.serial.enqueue("messages", async () => {
        await this.updateCopy(delivery, copy, { published: true });
      });
    }
    this.assertCurrent();
    if (copy.role === "assistant") await this.awaitAnswer(delivery, copy);
    // A line they already read by opening the chat (`readChat`) is not news.
    if (copy.role === "user" && !copy.notified && copy.readAt !== undefined)
      await this.serial.enqueue("messages", async () => {
        await this.updateCopy(delivery, copy, { notified: true });
      });
    else if (copy.role === "user" && !copy.notified) {
      await this.deps.receive(copy.agentId, {
        id: delivery.id,
        sessionKey: copy.sessionKey,
        sender: delivery.sender,
        senderName: delivery.senderName,
        text: heardAs(delivery.params),
        timestamp: delivery.timestamp,
        ...(delivery.byPlayer
          ? {
              byPlayer: true,
              oneToOne: delivery.audience.every(
                (id) => id === delivery.sender || id === copy.agentId,
              ),
            }
          : {}),
        ...(delivery.chatId.startsWith("huddle:") &&
        this.deps.store.linesUpTo(delivery.chatId, delivery.sequence) <=
          OPENING_LINES
          ? { opening: true }
          : {}),
      });
      await this.serial.enqueue("messages", async () => {
        await this.updateCopy(delivery, copy, { notified: true });
      });
    }
  }

  /** Retry retained infrastructure work only while something remains unsettled. */
  private scheduleRetry(): void {
    if (this.lifetime.signal.aborted || this.timer) return;
    const pending =
      !this.initialized ||
      [...this.chats.values()].some((chat) => chat.needsProjection) ||
      this.deliveries.size > 0;
    if (!pending) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      inBackground(
        this.deps.api,
        () => this.resume(),
        (error) => {
          this.warn(error);
        },
      );
    }, 1000);
    this.timer.unref();
  }

  private warn(error: unknown): void {
    if (!this.lifetime.signal.aborted)
      this.deps.warn(`Messaging delivery retained for retry: ${String(error)}`);
  }

  /** Revoke this generation's writes and timers; durable work survives reload. */
  dispose(): void {
    this.lifetime.abort();
    if (this.timer) clearTimeout(this.timer);
    // Speech and typing are shared with the other instances: what this
    // generation was saying stops on the lifetime above and clears its own
    // typing as it goes.
    this.listeners.clear();
  }
}
