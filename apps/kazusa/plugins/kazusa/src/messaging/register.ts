import { isGuest, isOutsider } from "../identity.ts";
import { personLabel } from "../person-label.ts";
import { formatClock } from "../context-engine/format.ts";
import { castOf, createConsole } from "../console.ts";
import { currentConfig } from "../current-config.ts";
import { forgetRegistration, inBackground, standing } from "../background.ts";
import path from "node:path";
import { listAgentIds } from "openclaw/plugin-sdk/agent-scope-runtime";
import {
  generateSecureUuid,
  type OpenClawConfig,
  type OpenClawPluginApi,
  type OpenClawPluginToolContext,
} from "openclaw/plugin-sdk/core";
import { publishSessionTranscriptUpdateByIdentity } from "openclaw/plugin-sdk/session-transcript-runtime";
import type { VoiceMoments } from "../voices/moment.ts";
import type { Agent } from "@kazusa/client";
import { registerMessagingHttp } from "./http.ts";
import type { SentPictures } from "../sent-pictures/register.ts";
import type { Players } from "../player.ts";
import type { Absence } from "../stage/absence.ts";
import { characterName, personName } from "../identity.ts";
import { localAvatarUrl } from "../characters/avatar.ts";
import { z } from "zod";
import { untilRunning, type Clock } from "../clock/clock.ts";
import { shutdownSignal } from "../shutdown.ts";
import { meansToLeave } from "../turn.ts";
import { resolveStateDir } from "../state-dir.ts";
import { startChunkIndex, type ChunkIndexDeps } from "./chunk-index.ts";
import {
  SHOWN_LINES,
  startChronicle,
  type ChronicleDeps,
  type EndedConversation,
} from "../memory/chronicle.ts";
import {
  openMessageDatabase,
  type Chunk,
  type MessageStore,
} from "./message-database.ts";
import { describeTool, pluginSkillText } from "../skill-text.ts";
import {
  readStickers,
  stickerText,
  wornStickers,
} from "../stickers/stickers.ts";
import { readPortraits } from "../scene/portraits.ts";
import { faceMoods, knownMoods, sayFaces } from "./faces.ts";
import type { Perception } from "../perception/perception.ts";
import {
  Messaging,
  createMessagingState,
  messageJournal,
  type MessagingState,
  type MessagingDeps,
  type OpenedChat,
  type OutboxPlan,
  type Roster,
  type SpeechResult,
} from "./messaging.ts";
import {
  AGENT_ID,
  CREATE_GROUP,
  LIST_CHATS,
  chatAddress,
  conversationId,
  MANAGE_CHAT,
  MANAGE_FRIEND,
  heardAs,
  lines,
  sendMessageSchema,
  speakSchema,
  written,
  spokenWords,
  tidyBubbles,
  bareTags,
  withoutSpeakerTag,
  type ChatConversation,
  type ChatSummary,
} from "./conversations.ts";
import { COMPOSING_RATES } from "./composing.ts";
import {
  createGestures,
  createRepeats,
  gestureOf,
  GESTURE_WINDOW,
  REPEAT_WINDOW,
  replayed,
} from "./repeats.ts";
import { Friends, type Friendship, type StartingFriends } from "./friends.ts";
import { appendLedgerEntry } from "../ledger.ts";
import { appendToLedger } from "../ledger-reads.ts";

/** `plugins.entries.kazusa.config.messaging`. */
const MESSAGING_CONFIG = z.strictObject({
  /**
   * Lines, each a bubble (said or done), one `send_message` or `speak` may
   * carry.
   */
  maxBubbles: z.number().int().min(1).max(32).default(15),
  /**
   * A second look at what characters say, against the conversation before it
   * (`speech-check.ts`): "log" writes its flags to the log and changes
   * nothing.
   */
  speechCheck: z.enum(["off", "log"]).default("log"),
  /**
   * What each writing system's characters take per second, typed into a chat or
   * said face to face.
   */
  rates: z
    .strictObject({
      typing: z
        .strictObject({
          letters: z
            .number()
            .min(0.1)
            .max(20)
            .default(COMPOSING_RATES.typing.letters),
          han: z.number().min(0.1).max(20).default(COMPOSING_RATES.typing.han),
          kana: z
            .number()
            .min(0.1)
            .max(20)
            .default(COMPOSING_RATES.typing.kana),
          hangul: z
            .number()
            .min(0.1)
            .max(20)
            .default(COMPOSING_RATES.typing.hangul),
        })
        .prefault({}),
      speaking: z
        .strictObject({
          letters: z
            .number()
            .min(1)
            .max(50)
            .default(COMPOSING_RATES.speaking.letters),
          han: z.number().min(1).max(50).default(COMPOSING_RATES.speaking.han),
          kana: z
            .number()
            .min(1)
            .max(50)
            .default(COMPOSING_RATES.speaking.kana),
          hangul: z
            .number()
            .min(1)
            .max(50)
            .default(COMPOSING_RATES.speaking.hangul),
        })
        .prefault({}),
    })
    .prefault({}),
});

/**
 * One world per process: every registration's Messaging shares conversations,
 * active deliveries and their queue (like the clock cell).
 */
const SHARED_MESSAGING_STATE = Symbol.for("kazusa.messaging.state");

/**
 * A tool's arguments, or an error a model can read: Zod's own message is a JSON
 * dump of every issue (characters got the ID pattern back as a regex).
 */
function parseArguments<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
  return parsed.data;
}

function sharedMessagingState(): MessagingState {
  const scope = globalThis as { [SHARED_MESSAGING_STATE]?: MessagingState };
  const state = (scope[SHARED_MESSAGING_STATE] ??= createMessagingState());
  // Left by an older version of this code in the same process: fill in what
  // it didn't have, keeping what it holds.
  const fresh = createMessagingState();
  for (const key of Object.keys(fresh) as (keyof MessagingState)[])
    if (!(key in state)) Object.assign(state, { [key]: fresh[key] });
  return state;
}

/**
 * What a character reads back from `send_message`: whether it went out and,
 * when cut off, how many bubbles were said and what was heard of the one cut
 * short. Its words are in its own call already; repeating them costs tokens.
 */
export function speechReply(result: SpeechResult): Record<string, unknown> {
  if (result.status !== "interrupted") return { status: result.status };
  const said = result.said.length - (result.heard === undefined ? 0 : 1);
  return {
    status: result.status,
    said,
    of: said + result.unsaid.length,
    ...(result.heard === undefined ? {} : { heard: result.heard }),
  };
}

/** A chat `create_group` opened, as its starter reads it. */
function opened(chat: ChatSummary) {
  const reply = {
    sessionKey: chatAddress(chat.sessionKey),
    title: chat.title,
    members: chat.members,
  };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(reply) }],
    details: chat,
  };
}

/** Read optional roster presentation without changing canonical authorship. */
async function rosterAgent(
  api: OpenClawPluginApi,
  agentId: string,
  config: OpenClawConfig,
): Promise<Agent> {
  const agent: Agent = {
    id: agentId,
    name: await characterName(api, config, agentId),
  };
  // Their face is the avatar picture in their workspace, nothing else.
  agent.avatarUrl = await localAvatarUrl(api, agentId, config);
  return agent;
}

/**
 * Bind conversation policy to the installed OpenClaw SDK: retained state owns
 * canonical messages and membership, native sessions hold private projections,
 * and Perception receives committed messages. Register discovery, sending and
 * group management together so agents never need to reconstruct membership.
 */
import type { CharacterStatus } from "@kazusa/client";
import { withJournalSeq, type KazusaRealtimeBroadcaster } from "../realtime.ts";
import type { SpeechCheck } from "./speech-check.ts";
import { refusedTwice } from "./refused-twice.ts";

/** Chunk-walk limit back to where a conversation began. */
const CONVERSATION_CHUNKS = 30;

/**
 * A closed chunk as the conversation it ends: one a silence closed, from the
 * line after the silence before it; one the size cap closed ends nothing and
 * comes back without lines.
 */
export function endedConversation(
  store: Pick<MessageStore, "chunkBefore" | "page">,
  seq: number,
  chunk: Chunk,
): EndedConversation {
  const base = {
    seq,
    chatId: chunk.chatId,
    ...(chunk.place ? { place: chunk.place } : {}),
    lastAt: chunk.lastAt,
  };
  if (chunk.closed !== "silence") return { ...base, lines: [], audience: [] };
  let before = store.chunkBefore(chunk);
  for (
    let hops = 0;
    before?.closed === "size" && hops < CONVERSATION_CHUNKS;
    hops++
  )
    before = store.chunkBefore(before);
  const floor = before?.lastSequence ?? Number.MIN_SAFE_INTEGER;
  const said = store
    .page(chunk.chatId, {
      before: chunk.lastSequence + 1,
      limit: SHOWN_LINES + 20,
    })
    .messages.map(({ value }) => value)
    .filter((delivery) => delivery.sequence > floor);
  return {
    ...base,
    lines: said.map((delivery) => ({
      sender: delivery.sender,
      senderName: delivery.senderName,
      timestamp: delivery.timestamp,
      text: delivery.params.text,
    })),
    audience: [
      ...new Set([
        ...chunk.audience,
        ...said.flatMap((delivery) => delivery.audience),
      ]),
    ],
  };
}

export function registerMessaging(
  api: OpenClawPluginApi,
  deps: {
    readonly clock: Pick<Clock, "init" | "time" | "now">;
    readonly perception: Pick<Perception, "receive"> &
      Partial<Pick<Perception, "holdBack">> &
      Partial<
        Pick<
          Perception,
          | "onRead"
          | "attachSpeech"
          | "attachConversations"
          | "judgeSpeech"
          | "speaking"
          | "readElsewhere"
          | "runInput"
        >
      >;
    readonly broadcaster?: KazusaRealtimeBroadcaster;
    readonly getStatuses?: () => Promise<Record<string, CharacterStatus>>;
    /** Everyone who plays, and the character each does. */
    readonly players: Players;
    /** Told when someone invited opens a page, and when it closes. */
    readonly absence?: Pick<Absence, "here">;
    /** Let people read chats they aren't in (`observer.enabled`). */
    readonly observer?: boolean;
    /** Lets people send pictures, described by the world's picture model. */
    readonly pictures?: SentPictures;
    /** The operator sent something. */
    readonly onSent?: () => Promise<void>;
    /** The outfit word a character wears, or nothing in the usual clothes. */
    readonly wearing?: (agentId: string) => string | undefined;
    /** The voice messages turns are offered (`voices/moment.ts`). */
    readonly voice?: Pick<VoiceMoments, "offered" | "use">;
    /** Where a participant stands, for speaking aloud. */
    readonly placeOf?: MessagingDeps["placeOf"];
    /** The trip someone is on, for what they say to themselves on the way. */
    readonly wayOf?: MessagingDeps["wayOf"];
    /** Who someone saw go just now, for a line that comes too late. */
    readonly justLeft?: MessagingDeps["justLeft"];
    readonly namesFor?: MessagingDeps["namesFor"];
    /** Checks what characters said, after the fact (`speech-check.ts`). */
    readonly speechCheck?: SpeechCheck;
    /** Who starts as friends (`Friends`); absent, no lists. */
    readonly startingFriends?: StartingFriends;
    /** Lets go of anything frozen on a paused clock; the process's shutdown. */
    readonly release?: AbortSignal;
    /**
     * Where messages are kept; Kazusa's database in the state folder by
     * default.
     */
    readonly messages?: MessageStore;
    /**
     * The embedding model saved chat chunks embed with (`memory.embedder`):
     * with it, the chunk index runs in the background.
     */
    readonly embedder?: ChunkIndexDeps["embedder"];
    /**
     * Puts what someone is doing now in new words (`speak`'s `doing`,
     * `TaskmanService.redescribe`).
     */
    readonly redescribe?: (
      agentId: string,
      description: string,
      at: number,
    ) => Promise<void>;
    readonly modelsReady?: ChunkIndexDeps["modelsReady"];
    /** A line in a character's own records; `appendLedgerEntry` by default. */
    readonly appendLedger?: (
      entry: Parameters<typeof appendLedgerEntry>[1],
    ) => Promise<void>;
    /**
     * Reads each conversation as it ends for what it settled
     * (`memory/chronicle.ts`); none, no chronicle.
     */
    readonly chronicle?: Omit<ChronicleDeps, "ended" | "lastClose">;
  },
): Messaging {
  const getConfig = () => currentConfig(api);
  const release = deps.release ?? shutdownSignal();
  // What each character said aloud lately: `speak` holds back a line said
  // again word for word.
  const repeats = createRepeats();
  // And the gestures they made in person lately: a third slam is held back.
  const gestures = createGestures();
  // Both are kept in memory, so after a restart what each character said
  // lately is read back from the chats before their first line: a restart
  // forgot them, and Momoi and Yuzu said four lines again word for word
  // (live, 2026-12-24).
  const recalled = new Set<string>();
  const recallSaid = async (agentId: string): Promise<void> => {
    if (recalled.has(agentId)) return;
    recalled.add(agentId);
    const now = deps.clock.time();
    const window = Math.max(REPEAT_WINDOW, GESTURE_WINDOW);
    try {
      const said = (
        await messaging.messageLog({
          after: now - window,
          limit: 200,
          actors: [agentId],
        })
      )
        .filter(
          (message) =>
            message.sender === agentId &&
            message.timestamp <= now &&
            message.params.type !== "sticker" &&
            message.params.type !== "picture",
        )
        .sort((a, b) => a.timestamp - b.timestamp);
      for (const message of said) {
        repeats.note(agentId, [message.params.text], message.timestamp);
        if (message.chatId.startsWith("huddle:"))
          gestures.note(
            agentId,
            [gestureOf(message.params.text, message.params.type === "action")],
            message.timestamp,
          );
      }
    } catch (error) {
      api.logger.warn(
        `Messaging: can't read back what ${agentId} said lately: ${String(error)}`,
      );
    }
  };
  const messagingConfig = MESSAGING_CONFIG.parse(
    api.pluginConfig?.messaging ?? {},
  );
  const text = pluginSkillText(api);
  /**
   * What a character just said, checked against the conversation before it, in
   * the background: log only, nothing waits on it.
   */
  /** Speech refused twice the same way ends the turn (`refused-twice.ts`). */
  const refused = refusedTwice();
  const checkSaid = (
    agentId: string,
    senderName: string,
    startedAt: number,
    result: SpeechResult,
  ) => {
    const check =
      messagingConfig.speechCheck === "log" ? deps.speechCheck : undefined;
    if (!check || !result.said.length) return;
    const ids = new Set(result.messageIds);
    // Its own background scope: the tool call's has closed by the time the
    // model is asked (live: "Async work scope is closed").
    inBackground(
      api,
      async () => {
        const lines = await messaging.recentLines(
          agentId,
          [result.sessionKey],
          deps.clock.time(),
        );
        // Who heard the lines as they were said: read after, someone who
        // left meanwhile looked absent (live: Midori to Momoi).
        const members =
          result.heardBy ??
          (await messaging.membersOf(
            conversationId(agentId, result.sessionKey),
          ));
        const present = await Promise.all(
          members
            .filter((id) => id !== agentId)
            .map(async (id) => ({
              id,
              name: await personName(api, id, getConfig()),
            })),
        );
        await check({
          speaker: { id: agentId, name: senderName },
          chat: chatAddress(result.sessionKey),
          present,
          before: lines.filter(
            (line) => !ids.has(line.id) && line.timestamp <= startedAt,
          ),
          said: result.said,
        });
      },
      (error) => {
        api.logger.warn(`Speech check ${agentId}: ${String(error)}`);
      },
    );
  };
  /** A chat opened with `list_chats`, as its reader sees it. */
  const readChatText = (
    opened: OpenedChat | undefined,
    agentId: string,
  ): string => {
    if (!opened) return text("kazusa-results#chat-read-none", {}, { agentId });
    const chat = chatAddress(opened.sessionKey);
    if (opened.kind === "huddle")
      return text("kazusa-results#chat-read-aloud", { chat }, { agentId });
    if (!opened.lines.length)
      return text("kazusa-results#chat-read-empty", { chat }, { agentId });
    const now = deps.clock.time();
    const you = text("kazusa-results#chat-read-you", {}, { agentId });
    const rows = opened.lines.map((line) =>
      text(
        "kazusa-results#chat-read-row",
        {
          who:
            line.sender === agentId
              ? you
              : isGuest(line.sender)
                ? personLabel(line.senderName, line.sender)
                : line.sender,
          time: formatClock(line.timestamp, now),
          text: line.text,
        },
        { agentId },
      ),
    );
    const heading = text(
      !opened.unread
        ? "kazusa-results#chat-read-nothing-new"
        : opened.unread > opened.lines.length
          ? "kazusa-results#chat-read-newest"
          : "kazusa-results#chat-read",
      {
        chat,
        count: String(opened.unread),
        shown: String(opened.lines.length),
      },
      { agentId },
    );
    return `${heading}\n\n${rows.join("\n")}`;
  };
  const appendLedger =
    deps.appendLedger ?? ((entry) => appendLedgerEntry(api, entry));
  const store =
    deps.messages ??
    openMessageDatabase({
      path: path.join(resolveStateDir(), "kazusa", "messages.sqlite"),
    });
  if (deps.embedder)
    startChunkIndex(
      {
        store,
        embedder: deps.embedder,
        now: () => deps.clock.time(),
        warn: (message) => api.logger.warn(message),
        ...(deps.modelsReady ? { modelsReady: deps.modelsReady } : {}),
        live: () => standing(api),
        forget: () => forgetRegistration(api),
      },
      release,
    );
  if (deps.chronicle) {
    const stop = startChronicle({
      ...deps.chronicle,
      live: () => standing(api),
      forget: () => forgetRegistration(api),
      ended: (after, limit) => {
        store.closeQuiet(deps.clock.time());
        return store
          .closedSince(after, limit)
          .map(({ seq, chunk }) => endedConversation(store, seq, chunk));
      },
      lastClose: () => store.lastCloseSeq(),
    });
    api.lifecycle.onDispose?.(stop);
  }
  const systemConsole = createConsole(api);
  const messaging = new Messaging({
    consoleMember: () => systemConsole.member(),
    api,
    text,
    state: sharedMessagingState(),
    store,
    conversations: api.runtime.state.openKeyedStore<ChatConversation>({
      namespace: "chats",
      retention: "retained",
    }),
    outbox: api.runtime.state.openKeyedStore<OutboxPlan>({
      namespace: "outbox",
      retention: "retained",
    }),
    ...(deps.startingFriends
      ? {
          friends: new Friends(
            api.runtime.state.openKeyedStore<Friendship>({
              namespace: "friends",
              retention: "retained",
            }),
            deps.startingFriends,
          ),
          friendsChanged: (pair: readonly string[]) =>
            deps.broadcaster?.broadcast({ type: "friends", pair: [...pair] }),
        }
      : {}),
    clock: deps.clock,
    release,
    nameOf: (id) => personName(api, id, getConfig()),
    cast: () => castOf(getConfig()),
    /** Create or label a passive ledger; this never starts an agent turn. */
    ensureSession: async (copy, title) => {
      messaging.assertCurrent();
      const now = Date.now();
      // OpenClaw 2026.10.5 exposes only this guarded entry-patch API. On an SDK
      // upgrade, use prepareSessionEntryPatch (prepare + authority); the rolling
      // migration guide deprecates this method, but neither replacement ships
      // in the installed runtime or declarations yet.
      const entry = await api.runtime.agent.session.patchSessionEntry({
        agentId: copy.agentId,
        sessionKey: copy.sessionKey,
        assertCommitAllowed: messaging.assertCurrent,
        fallbackEntry: { sessionId: "", updatedAt: now },
        preserveActivity: true,
        update: (current) => {
          messaging.assertCurrent();
          if (!current.sessionId?.trim())
            return {
              sessionId: generateSecureUuid(),
              updatedAt: now,
              displayName: title,
            };
          return current.displayName === title ? null : { displayName: title };
        },
      });
      const sessionId = entry?.sessionId?.trim();
      if (!sessionId)
        throw new Error(`Could not initialize chat ledger ${copy.sessionKey}.`);
      return sessionId;
    },
    /** Commit one attributed private copy with its original simulation time. */
    append: async (delivery, copy) => {
      messaging.assertCurrent();
      if (!copy.sessionId)
        throw new Error("Chat ledger has no session identity.");
      const appended = await appendToLedger({
        agentId: copy.agentId,
        sessionKey: copy.sessionKey,
        sessionId: copy.sessionId,
        preparation: { source: messaging.assertCurrent },
        message: {
          // Every chat line is an observation attributed by senderIdentity, the
          // character's own included: the native catalog projects sender
          // identity only for user-role rows, so assistant rows read back as
          // unattributed.
          role: "user",
          content: [{ type: "text", text: heardAs(delivery.params) }],
          timestamp: delivery.timestamp,
          idempotencyKey: `kazusa:message:${delivery.id}:${copy.agentId}`,
          __openclaw: {
            senderId: delivery.sender,
            senderName: delivery.senderName,
            senderIdentity: {
              type: "observation",
              id: delivery.sender,
              pluginId: "kazusa",
              accountId: null,
              senderKind: isOutsider(delivery.sender) ? "human" : "bot",
            },
          },
        },
      });
      if (appended.kind !== "result")
        throw new Error(
          `Chat ledger append ${appended.kind}: ${copy.sessionKey}.`,
        );
      return appended.result.messageId;
    },
    /**
     * Publish only a native committed receipt; Perception is notified
     * separately.
     */
    publish: async (copy) => {
      messaging.assertCurrent();
      if (!copy.sessionId || !copy.messageId)
        throw new Error("Cannot publish an uncommitted chat message.");
      await publishSessionTranscriptUpdateByIdentity({
        agentId: copy.agentId,
        sessionKey: copy.sessionKey,
        sessionId: copy.sessionId,
        update: { messageId: copy.messageId },
      });
    },
    // The console's chat reaches the console's brain; every other line the
    // character it wears hears reaches their own.
    receive: (agentId, stimulus) =>
      deps.perception.receive(
        systemConsole.brainFor(agentId, stimulus.sessionKey),
        stimulus,
      ),
    awaiting: (agentId, silence) => deps.perception.receive(agentId, silence),
    ...(deps.perception.judgeSpeech
      ? {
          judgeSpeech: deps.perception.judgeSpeech.bind(deps.perception),
        }
      : {}),
    rates: messagingConfig.rates,
    ...(deps.perception.speaking
      ? {
          speaking: (agentId: string) =>
            inBackground(
              api,
              async () => {
                await deps.perception.speaking?.(agentId);
              },
              (error) => api.logger.warn(`Perception: ${String(error)}`),
            ),
        }
      : {}),
    warn: (message) => api.logger.warn(message),
    ...(deps.placeOf ? { placeOf: deps.placeOf } : {}),
    ...(deps.wayOf ? { wayOf: deps.wayOf } : {}),
    ...(deps.justLeft ? { justLeft: deps.justLeft } : {}),
    ...(deps.namesFor ? { namesFor: deps.namesFor } : {}),
  });
  api.lifecycle.onDispose?.(() => messaging.dispose());
  // Steering lands at the next tool boundary; an open send_message is that
  // boundary, so Perception cuts the speaker off and hands what stopped them
  // back with its result.
  deps.perception.attachSpeech?.({
    current: (agentId) => messaging.currentSpeech(agentId),
    interrupt: (agentId, handoff) => messaging.interrupt(agentId, handoff),
    hold: (agentId) => messaging.hold(agentId),
    peerTyping: (agentId, sessionKey) =>
      messaging.isPeerTyping(agentId, sessionKey),
  });
  // Attention decides someone stopped following a conversation in person: out
  // of it, and a note in their own records so their next turn knows.
  deps.perception.attachConversations?.({
    tuneOut: async (agentId, conversation) => {
      const left = await messaging.tuneOut(agentId, conversation);
      if (!left) return false;
      const others = left.members.filter((member) => member !== agentId);
      const names = await Promise.all(
        others.map((id) => personName(api, id, getConfig())),
      );
      const who =
        names.length <= 1
          ? (names[0] ?? "")
          : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
      // They are out of it whether or not the note to themselves is kept.
      await appendLedger({
        agentId,
        stream: "tasks",
        text: text(
          "kazusa-deliveries#tuned-out",
          { people: who, address: conversation },
          { agentId },
        ),
        timestamp: deps.clock.time(),
      }).catch((error: unknown) =>
        api.logger.warn(`Messaging: ${agentId} tuned out: ${String(error)}`),
      );
      return others;
    },
  });
  if (deps.broadcaster) {
    const unsubscribeJournal = messaging.onEvent((event) => {
      if (event.type === "message") {
        deps.broadcaster?.broadcast({
          type: "journal",
          event: withJournalSeq(messageJournal(event.delivery)),
        });
      }
    });
    api.lifecycle.onDispose?.(unsubscribeJournal);
  }
  api.registerService({
    id: "kazusa-messaging",
    start: () => messaging.resume(),
    stop: () => messaging.dispose(),
  });
  /**
   * Capture the runtime's caller and roster, never model-supplied authorship.
   * The console acts as who it wears (`agentId`), its brain (`brain`) apart.
   */
  const caller = (
    context: OpenClawPluginToolContext<2>,
  ): {
    agentId: string;
    brain: string;
    /** The console's turn: in its chat only, outside the world's time. */
    console: boolean;
    config: OpenClawConfig;
    agents: Roster;
  } => {
    context.assertInvocationCurrent();
    const brain = AGENT_ID.parse(context.agentId);
    if (context.sessionKey !== `agent:${brain}:brain`)
      throw new Error(
        "Messaging tools require the caller's brain execution context.",
      );
    const current = () =>
      context.getRuntimeConfig?.() ??
      context.runtimeConfig ??
      context.config ??
      getConfig();
    const config = current();
    const agents = () => new Set(listAgentIds(current()));
    if (!agents().has(brain))
      throw new Error(`Unknown character agent: ${brain}.`);
    const agentId = systemConsole.speaksAs(brain);
    return {
      agentId,
      brain,
      console: brain === config.agents?.defaults?.systemAgent?.agentId,
      config,
      agents,
    };
  };
  /** The console's chat, as its member's ledger has it; refused elsewhere. */
  const consoleChat = async (agentId: string): Promise<string> => {
    const chat = (await messaging.listChats(agentId)).find((one) =>
      systemConsole.isChat(one.members),
    );
    if (!chat) throw new Error("You have no chat with the operator yet.");
    return chat.sessionKey;
  };

  // What the brain was shown is read: the sender sees a read receipt.
  deps.perception.onRead?.(async (delivery) => {
    try {
      await messaging.markRead(
        systemConsole.speaksAs(delivery.agentId),
        delivery.keys,
        delivery.sessionKeys ?? [],
      );
    } catch (err: unknown) {
      api.logger.warn(`Messaging read receipts error: ${String(err)}`);
    }
  });

  /** A character's own stickers, read again for each turn's tools. */
  const stickersOf = (agentId: string | undefined) =>
    agentId
      ? readStickers(
          api.runtime.agent.resolveAgentWorkspaceDir(getConfig(), agentId),
        )
      : undefined;
  const portraitsOf = (agentId: string) =>
    readPortraits(
      api.runtime.agent.resolveAgentWorkspaceDir(getConfig(), agentId),
    );
  /** The faces a character is offered for a line: their moods as dressed. */
  const moodsOf = (agentId: string | undefined) =>
    agentId ? faceMoods(portraitsOf(agentId), deps.wearing?.(agentId)) : [];

  api.registerTool(
    {
      contextVersion: 2,
      create: (context) => {
        const skillContext = context.agentId
          ? { agentId: context.agentId }
          : {};
        // Their wording is the `kazusa-tools` skill's.
        const worded = <P>(
          name: string,
          parameters: P,
          values: Readonly<Record<string, string | number>> = {},
          after: Readonly<Record<string, string>> = {},
        ) =>
          describeTool(text, { name, parameters }, values, skillContext, after);
        // Bubbles are plain text. What this character can write into one, a
        // face or a sticker of theirs, is the `{data}` of its wording.
        // Only in what they are wearing: a change of outfit changes both. The
        // console's are those of who it wears.
        const self = context.agentId
          ? systemConsole.speaksAs(context.agentId)
          : undefined;
        const stickers = stickersOf(self);
        const names = stickers
          ? wornStickers(stickers, self ? deps.wearing?.(self) : undefined).map(
              ({ name }) => name,
            )
          : [];
        const offered = moodsOf(self);
        const offer = self ? deps.voice?.offered(self) : undefined;
        /**
         * The lines of what was said or texted, at most `maxBubbles`: more is a
         * speech, refused so it is said in parts (with one string, 3% of calls
         * ran over, 2026-12-09).
         */
        const linesOf = (said: string, agentId: string): string[] => {
          const all = lines(said);
          if (all.length > messagingConfig.maxBubbles)
            throw new Error(
              text(
                "kazusa-results#speech-lines",
                { maxBubbles: messagingConfig.maxBubbles },
                { agentId },
              ),
            );
          return all;
        };
        /** What a call to `send_message` or `speak` returns. */
        const replied = (details: SpeechResult) => ({
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(speechReply(details)),
            },
            // What stopped them, read as any delivery is.
            ...(details.meanwhile === undefined
              ? []
              : [{ type: "text" as const, text: details.meanwhile }]),
            // Named but not reached: in another conversation.
            ...(details.unheard === undefined
              ? []
              : [{ type: "text" as const, text: details.unheard }]),
            // Who went before they finished.
            ...(details.ended === undefined
              ? []
              : [{ type: "text" as const, text: details.ended }]),
          ],
          details,
        });
        /** `send_message`, refused or said. */
        const sendMessage = async (input: unknown, signal?: AbortSignal) => {
          const { agentId, config, agents, console } = caller(context);
          const params = parseArguments(sendMessageSchema, input);
          // A chat with a person is the console's alone: who it wears
          // remembers it, but never writes there from the world.
          if (!console && /(?:^|:)chat:direct:user:/.test(params.sessionKey))
            throw new Error(
              text("kazusa-results#persons-chat", {}, { agentId }),
            );
          // The console speaks as who it wears in its chat alone.
          if (
            console &&
            chatAddress(params.sessionKey) !==
              chatAddress(await consoleChat(agentId))
          )
            throw new Error(
              text("kazusa-results#console-elsewhere", {}, { agentId }),
            );
          if (!console)
            await untilRunning(
              deps.clock,
              signal ? AbortSignal.any([release, signal]) : release,
            );
          // Texting only: what is said in person is `speak`'s.
          if (/(?:^|:)chat:huddle:/.test(params.sessionKey))
            throw new Error(text("kazusa-results#text-only", {}, { agentId }));
          const [there] = console
            ? []
            : await messaging.chatFacts(agentId, [params.sessionKey]);
          if (
            there &&
            (await deps.perception.holdBack?.(
              agentId,
              params.sessionKey,
              there.lastSpokeAt,
            ))
          )
            throw new Error(text("kazusa-results#left-chat", {}, { agentId }));
          if (!console) await recallSaid(agentId);
          const senderName = await characterName(api, config, agentId);
          // A sticker is sent as its description, frozen now. Any of theirs
          // is taken: the tool lists those of what they are wearing, and
          // one of other clothes is not refused. Nothing else in a text is
          // read: `*sighs*` goes as typed.
          const own = stickersOf(agentId);
          // A face or sticker written as a bare `[laughing]` is taken as
          // one, not sent as words (`bareTags`).
          const moods = console ? [] : knownMoods(portraitsOf(agentId));
          const stickers = console ? [] : [...(own?.stickers.keys() ?? [])];
          // Whoever is in the chat, by id and name: a line opening on one
          // of them in brackets drops it (`withoutSpeakerTag`).
          const speakers = console
            ? []
            : (
                await Promise.all(
                  (
                    await messaging.membersOf(
                      conversationId(agentId, params.sessionKey),
                    )
                  ).map(async (id) => [
                    id.replace(/^user:/u, ""),
                    await personName(api, id, getConfig()),
                  ]),
                )
              ).flat();
          const messages = tidyBubbles(
            linesOf(params.text, agentId).map((line) =>
              bareTags(withoutSpeakerTag(line, speakers), {
                moods,
                stickers,
                aloud: false,
              }),
            ),
            false,
          )
            .map((line) => {
              const bubble = written(line, [], false);
              if (!("sticker" in bubble)) return bubble;
              const sticker = own?.stickers.get(bubble.sticker);
              if (!sticker)
                throw new Error(`You have no sticker "${bubble.sticker}".`);
              return {
                text: stickerText(senderName, sticker),
                type: "sticker" as const,
                sticker: { name: sticker.name, v: sticker.version },
              };
            })
            // After every sticker is known: a refused call keeps the offer.
            .map((bubble) => {
              if ("sticker" in bubble) return bubble;
              if (!("voice" in bubble)) return bubble.text;
              // Nothing said, not offered this turn, or to someone else:
              // a text.
              const said = spokenWords(bubble.text);
              return said && deps.voice?.use(agentId, params.sessionKey)
                ? { ...bubble, text: said }
                : bubble.text;
            });
          // Lines just sent, sent again word for word, are held back as
          // `speak`'s are, and a send mostly of them is a replay (live:
          // Momoi sent her last three texts again). Stickers are never a
          // repeat; the console types what it likes.
          const now = deps.clock.time();
          const lineOf = (message: (typeof messages)[number]) =>
            typeof message === "string" ? message : undefined;
          const held = (message: (typeof messages)[number]) => {
            const line = lineOf(message);
            return (
              !console &&
              line !== undefined &&
              repeats.repeated(agentId, line, now)
            );
          };
          const fresh = messages.filter((message) => !held(message));
          if (replayed(messages.length, messages.length - fresh.length))
            throw new Error(
              text(
                fresh.length
                  ? "kazusa-results#speak-replay"
                  : "kazusa-results#speak-repeat",
                {},
                { agentId },
              ),
            );
          // Provider call IDs can repeat within one brain session. Each
          // execution accepts a new send; retained delivery/outbox records
          // own retries without another model call.
          const requestId = generateSecureUuid();
          const result = await messaging.speak(
            agentId,
            senderName,
            {
              sessionKey: params.sessionKey,
              messages: fresh,
              requestId,
            },
            context.assertInvocationCurrent,
            agents,
            console,
            signal,
          );
          if (!console) {
            repeats.note(
              agentId,
              fresh
                .slice(0, result.said.length)
                .map(lineOf)
                .filter((line): line is string => line !== undefined),
              now,
            );
            checkSaid(agentId, senderName, now, result);
          }
          return replied(result);
        };
        /** `speak`, refused or said. */
        const speak = async (input: unknown, signal?: AbortSignal) => {
          const { agentId, config, agents, console } = caller(context);
          if (console)
            throw new Error(
              text("kazusa-results#console-elsewhere", {}, { agentId }),
            );
          await untilRunning(
            deps.clock,
            signal ? AbortSignal.any([release, signal]) : release,
          );
          const { text: said, to, doing } = parseArguments(speakSchema, input);
          await recallSaid(agentId);
          // What they are doing now stands even if the words are held
          // back: the talk moved them on either way.
          if (doing && deps.redescribe)
            await deps
              .redescribe(agentId, doing, deps.clock.time())
              .catch((error: unknown) => {
                api.logger.warn(
                  `Messaging: can't put what ${agentId} is doing in new words: ${String(error)}`,
                );
              });
          // A turn woken only by the clock ("wrap up", "pick something
          // to do") is for choosing what's next. Their own line still
          // waiting on an answer is not said again in other words (live:
          // Arona greeted a silent Sensei on both nudges, 2026-12-24).
          if (
            (await deps.perception.runInput?.(agentId))?.nudge &&
            (await messaging.unanswered(agentId))
          )
            throw new Error(
              text("kazusa-results#speak-nudge", {}, { agentId }),
            );
          const senderName = await characterName(api, config, agentId);
          // What each line means, then its face as everyone sees it, only
          // as it changes. Any mood of theirs is taken, offered or not.
          const moods = knownMoods(portraitsOf(agentId));
          const [here] = await messaging.huddles(agentId);
          const bubbles = sayFaces(
            tidyBubbles(
              linesOf(said, agentId).map((line) =>
                bareTags(line, { moods, aloud: true }),
              ),
              true,
            ).map((line) => written(line, moods, true)),
            here ? messaging.shownFace(agentId, here) : undefined,
          );
          // Stickers are a phone thing: one written here isn't shown.
          const messages = bubbles.filter(
            (bubble): bubble is Exclude<typeof bubble, { sticker: string }> =>
              !("sticker" in bubble),
          );
          if (!messages.length)
            throw new Error(
              text(
                // Only a face, or nothing, left: nothing said (Gemma 4
                // sends a lone broken `[face=` tag).
                bubbles.length
                  ? "kazusa-results#speak-sticker"
                  : "kazusa-results#speak-empty",
                {},
                { agentId },
              ),
            );
          // A line they just said, said again word for word, is held
          // back; if that is all of it, they are told. Mostly lines just
          // said is a replay, and none of it is said (`repeats.ts`).
          const now = deps.clock.time();
          const fresh = messages.filter(
            (bubble) => !repeats.repeated(agentId, bubble.text, now),
          );
          if (replayed(messages.length, messages.length - fresh.length))
            throw new Error(
              text(
                fresh.length
                  ? "kazusa-results#speak-replay"
                  : "kazusa-results#speak-repeat",
                {},
                { agentId },
              ),
            );
          // A gesture made over and over is held back, the rest said; if
          // that is all of it, they are told (`repeats.ts`).
          const made = fresh.map((bubble) =>
            gestureOf(bubble.text, bubble.type === "action"),
          );
          const overdone = gestures.held(agentId, made, now);
          const spoken = fresh.filter((_, at) => !overdone[at]);
          if (!spoken.length)
            throw new Error(
              text("kazusa-results#speak-gesture", {}, { agentId }),
            );
          // Called by name from a conversation they are not in, nobody
          // named: they answer into it (`calledAcross`).
          const calledFrom =
            to?.length || here
              ? undefined
              : (await deps.perception.runInput?.(agentId))?.sessionKeys.find(
                  (key) => key.includes(":chat:huddle:"),
                );
          // Alone, turned to nobody, on a turn a text woke: that answer is
          // said to nobody. Live: Neru, still on her way, answered Asuna's
          // text aloud to an empty street, sliding into a booth she hadn't
          // reached (2026-12-25). Talking to themselves otherwise stands.
          if (!to?.length && !calledFrom) {
            const texted = (
              await deps.perception.runInput?.(agentId)
            )?.sessionKeys.find((key) => /:chat:(?:direct|group):/.test(key));
            if (
              texted &&
              !(await messaging.huddles(agentId, { withOthers: true })).length
            )
              throw new Error(
                text(
                  "kazusa-results#aloud-alone-texted",
                  { chat: chatAddress(texted) },
                  { agentId },
                ),
              );
          }
          // Calling out to someone not here, by any name they know them by.
          const late = await messaging.callingAbsent(
            agentId,
            spoken
              .filter((bubble) => bubble.type !== "action")
              .map((bubble) => bubble.text),
          );
          if (late) throw new Error(late);
          // To whoever they turn to; else the conversation they are in
          // here, or the one they were called from, or, in none, to
          // themselves (`startHuddle`).
          const result = await messaging.speak(
            agentId,
            senderName,
            {
              aloud: true,
              ...(to?.length
                ? { members: to }
                : calledFrom
                  ? { sessionKey: chatAddress(calledFrom) }
                  : {}),
              messages: spoken,
              requestId: generateSecureUuid(),
            },
            context.assertInvocationCurrent,
            agents,
            console,
            signal,
          );
          repeats.note(
            agentId,
            spoken.slice(0, result.said.length).map((bubble) => bubble.text),
            now,
          );
          gestures.note(
            agentId,
            made.filter((_, at) => !overdone[at]).slice(0, result.said.length),
            now,
          );
          if (!console) checkSaid(agentId, senderName, now, result);
          return replied(result);
        };
        return [
          {
            ...worded(
              "send_message",
              z.toJSONSchema(sendMessageSchema),
              {
                maxBubbles: messagingConfig.maxBubbles,
                stickers: names.join(", ") || "none",
              },
              offer
                ? { text: text("kazusa-tools#voice", { who: offer.to }) }
                : {},
            ),
            label: "Send Message",
            // Speech is how characters act on most turns; keep its schema
            // visible instead of behind Tool Search.
            catalogMode: "direct-only",
            async execute(_toolCallId, input: unknown, signal?: AbortSignal) {
              return await refused(
                caller(context).agentId,
                "send_message",
                () => sendMessage(input, signal),
              );
            },
          },
          {
            ...worded("speak", z.toJSONSchema(speakSchema), {
              maxBubbles: messagingConfig.maxBubbles,
              faces: offered.join(", ") || "none",
            }),
            label: "Speak",
            // Talking where they are is most turns' action, as texting is.
            catalogMode: "direct-only",
            async execute(_toolCallId, input: unknown, signal?: AbortSignal) {
              return await refused(caller(context).agentId, "speak", () =>
                speak(input, signal),
              );
            },
          },
          {
            ...worded("create_group", z.toJSONSchema(CREATE_GROUP)),
            label: "Create Group Chat",
            async execute(_id, input: unknown) {
              const { agentId, agents, console } = caller(context);
              if (console)
                throw new Error(
                  text("kazusa-results#console-elsewhere", {}, { agentId }),
                );
              await untilRunning(deps.clock, release);
              const { members, title } = CREATE_GROUP.parse(input);
              return opened(
                await messaging.createGroup(
                  agentId,
                  members,
                  title ?? null,
                  context.assertInvocationCurrent,
                  agents,
                ),
              );
            },
          },
          {
            ...worded("list_chats", z.toJSONSchema(LIST_CHATS)),
            label: "List Chats",
            async execute(_id, input: unknown) {
              const { agentId, brain, console } = caller(context);
              const { sessionKey, query } = LIST_CHATS.parse(input);
              const own = console ? await consoleChat(agentId) : undefined;
              if (
                own &&
                sessionKey &&
                chatAddress(sessionKey) !== chatAddress(own)
              )
                throw new Error(
                  text("kazusa-results#console-elsewhere", {}, { agentId }),
                );
              if (
                !own &&
                sessionKey &&
                /(?:^|:)chat:direct:user:/.test(sessionKey)
              )
                throw new Error(
                  text("kazusa-results#persons-chat", {}, { agentId }),
                );
              if (sessionKey) {
                const opened = await messaging.readChat(
                  agentId,
                  sessionKey,
                  context.assertInvocationCurrent,
                );
                // What they read is no longer waiting to come up. Never holds
                // the tool up behind a decision being made for them.
                if (opened?.keys.length)
                  void deps.perception
                    .readElsewhere?.(brain, opened.keys)
                    ?.catch((error: unknown) =>
                      api.logger.warn(
                        `Messaging: ${agentId} read a chat: ${String(error)}`,
                      ),
                    );
                return {
                  content: [
                    {
                      type: "text",
                      text: readChatText(opened, agentId),
                    },
                  ],
                  details: { chat: opened ?? null },
                };
              }
              const result = (
                await messaging.listChats(
                  agentId,
                  query ? { query } : {},
                  context.assertInvocationCurrent,
                )
              ).filter((chat) =>
                own
                  ? chat.sessionKey === own
                  : !chat.members.some((id) => id.startsWith("user:")),
              );
              const chats = result.map((chat) => ({
                ...chat,
                sessionKey: chatAddress(chat.sessionKey),
              }));
              // Nothing found: texting several people one by one was what
              // came next (2026-12-03), so say how to reach them together.
              return {
                content: [
                  {
                    type: "text",
                    text: chats.length
                      ? JSON.stringify(chats)
                      : text("kazusa-results#chats-none", {}, { agentId }),
                  },
                ],
                details: { chats: result },
              };
            },
          },
          {
            ...worded("manage_chat", {
              type: "object",
              properties: {
                action: {
                  type: "string",
                  enum: [
                    "rename",
                    "add_members",
                    "remove_members",
                    "leave",
                    "join",
                  ],
                },
                sessionKey: { type: "string" },
                members: {
                  type: "array",
                  items: { type: "string" },
                  minItems: 1,
                  maxItems: 99,
                  uniqueItems: true,
                },
                title: { type: "string", minLength: 1, maxLength: 160 },
              },
              required: ["action", "sessionKey"],
              additionalProperties: false,
            }),
            label: "Manage Group Chat",
            // A goodbye written before leaving is sent before leaving: in
            // parallel the leave could win and the goodbye was refused.
            executionMode: "sequential",
            async execute(_id, input: unknown) {
              const { agentId, agents, console } = caller(context);
              if (console)
                throw new Error(
                  text("kazusa-results#console-elsewhere", {}, { agentId }),
                );
              await untilRunning(deps.clock, release);
              const params = MANAGE_CHAT.parse(input);
              if (params.action === "leave") {
                const chat = await messaging.chatOf(agentId, params.sessionKey);
                if (chat.kind === "group" && !meansToLeave(agentId, chat.id))
                  return {
                    content: [
                      {
                        type: "text",
                        text: text(
                          chat.joinable
                            ? "kazusa-results#chat-leave-open"
                            : "kazusa-results#chat-leave",
                          {},
                          { agentId },
                        ),
                      },
                    ],
                    details: { left: false },
                  };
              }
              const result = await messaging.manageChat(
                agentId,
                params,
                context.assertInvocationCurrent,
                agents,
              );
              const chat = {
                ...result,
                sessionKey: chatAddress(result.sessionKey),
              };
              return {
                content: [{ type: "text", text: JSON.stringify(chat) }],
                details: result,
              };
            },
          },
          {
            ...worded("manage_friend", z.toJSONSchema(MANAGE_FRIEND)),
            label: "Manage Friends",
            // Before a text in the same turn: adding someone who asked lets
            // the text go.
            executionMode: "sequential",
            async execute(_id, input: unknown) {
              const { agentId, console } = caller(context);
              if (console)
                throw new Error(
                  text("kazusa-results#console-elsewhere", {}, { agentId }),
                );
              await untilRunning(deps.clock, release);
              const params = parseArguments(MANAGE_FRIEND, input);
              const change = await messaging.manageFriend(
                agentId,
                params,
                context.assertInvocationCurrent,
                () => new Set(castOf(getConfig())),
              );
              return {
                content: [
                  {
                    type: "text",
                    text: text(
                      `kazusa-results#friend-${change}`,
                      {
                        who: await personName(api, params.who, getConfig()),
                        id: params.who,
                      },
                      { agentId },
                    ),
                  },
                ],
                details: { change },
              };
            },
          },
        ];
      },
    },
    {
      names: [
        "send_message",
        "speak",
        "create_group",
        "list_chats",
        "manage_chat",
        "manage_friend",
      ],
    },
  );

  registerMessagingHttp(
    api,
    messaging,
    (id) => rosterAgent(api, id, getConfig()),
    deps.players,
    {
      broadcaster: deps.broadcaster,
      getStatuses: deps.getStatuses,
      ...(deps.observer ? { observer: true } : {}),
      ...(deps.pictures ? { pictures: deps.pictures } : {}),
      ...(deps.onSent ? { onSent: deps.onSent } : {}),
      ...(deps.absence ? { absence: deps.absence } : {}),
    },
  );
  return messaging;
}
