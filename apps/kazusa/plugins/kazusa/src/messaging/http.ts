import { castOf, createConsole } from "../console.ts";
import { currentConfig } from "../current-config.ts";
import { listAgentIds } from "openclaw/plugin-sdk/agent-scope-runtime";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { z } from "zod";
import {
  ChatSettingsPayloadSchema,
  ChatTypeSchema,
  OpenGroupPayloadSchema,
  SentPictureSendPayloadSchema,
  type Agent,
  type AgentsResponse,
  type CharacterStatus,
  type Chat,
  type ChatsResponse,
  type ManageChatResponse,
  type ObservedChat,
  type ObservedChatsResponse,
  type OpenGroupResponse,
  type SendResponse,
  type SentPictureSendResponse,
  type StreamEvent,
  hasPermission,
} from "@kazusa/client";
import {
  createRouteRegistrar,
  readJsonBody,
  sendJson,
  watchesOnly,
} from "../http/helpers.ts";
import { involvesUser, isUser } from "../identity.ts";
import type { KazusaRealtimeBroadcaster } from "../realtime.ts";
import {
  TYPING,
  DELIVERY_REQUEST,
  LIST_CHATS,
  MANAGE_CHAT,
  conversationId,
  parseChatSession,
  type ChatSummary,
} from "./conversations.ts";
import {
  clientMessage,
  type Messaging,
  type ObservedConversation,
} from "./messaging.ts";
import { WatchingError, type Actor, type Player } from "../player.ts";
import { shutdownSignal } from "../shutdown.ts";
import type { SentPictures } from "../sent-pictures/register.ts";
import { parseSentPictureName } from "../sent-pictures/store.ts";

const HISTORY = z.object({
  chatId: z.string().min(1),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const LIST = z.string().transform((value) => value.split(",").filter(Boolean));

/**
 * `GET /kazusa/observe/chats`: chats by `ids`, the talks going on now
 * (`type=huddle`), or a page of text chats (`type=text`, the default), newest
 * first, after the `before` cursor. Filters, all optional and all applied:
 * `kind` narrows texts to direct or group chats, `member` is in it, one of
 * `anyOf` is, and `query` is in its title or latest line, or one of `named`
 * (the people a client found by that query) is in it.
 */
const OBSERVED_CHATS = z.object({
  ids: LIST.optional(),
  type: z.enum(["text", "huddle"]).optional(),
  kind: ChatTypeSchema.exclude(["huddle"]).optional(),
  member: z.string().min(1).optional(),
  anyOf: LIST.optional(),
  query: z.string().optional(),
  named: LIST.optional(),
  before: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
type ObservedChatsQuery = z.infer<typeof OBSERVED_CHATS>;

const OBSERVED_PAGE = 50;

function matchesObserved(
  { chat, members, latest }: ObservedConversation,
  query: ObservedChatsQuery,
): boolean {
  if (query.kind && chat.kind !== query.kind) return false;
  if (query.member && !members.includes(query.member)) return false;
  if (query.anyOf && !members.some((id) => query.anyOf?.includes(id)))
    return false;
  const needle = query.query?.trim().toLowerCase();
  if (!needle) return true;
  return (
    Boolean(chat.title?.toLowerCase().includes(needle)) ||
    Boolean(latest?.params.text.toLowerCase().includes(needle)) ||
    members.some(
      (id) => id.toLowerCase().includes(needle) || query.named?.includes(id),
    )
  );
}

/** Where a chat sorts: its latest line's sequence, then its id. */
function cursorOf({ chat, latest }: ObservedConversation): string {
  return `${latest?.sequence ?? 0}:${chat.id}`;
}

/**
 * A page of newest-first chats after `before`. A line only ever moves a chat
 * up, past every cursor, so pages never repeat or skip one: what moves up
 * reaches the client by the stream instead.
 */
function observedPage(
  listed: readonly ObservedConversation[],
  before: string | undefined,
  limit = OBSERVED_PAGE,
): ObservedChatsResponse {
  let start = 0;
  if (before) {
    const split = before.indexOf(":");
    const sequence = Number(before.slice(0, split));
    const id = before.slice(split + 1);
    start = listed.findIndex((item) => {
      const at = item.latest?.sequence ?? 0;
      return at < sequence || (at === sequence && item.chat.id > id);
    });
    if (start < 0) start = listed.length;
  }
  const page = listed.slice(start, start + limit);
  const last = page.at(-1);
  const hasMore = start + limit < listed.length;
  return {
    chats: page.map(observedChat),
    hasMore,
    ...(hasMore && last ? { nextCursor: cursorOf(last) } : {}),
  };
}

function clientChat(summary: ChatSummary, viewer: string): Chat {
  return {
    id: conversationId(viewer, summary.sessionKey),
    sessionKey: summary.sessionKey,
    type: summary.kind,
    // Untitled, the client names it by its members.
    name: summary.title ?? "",
    members: [...summary.members],
    ...(summary.placeId ? { placeId: summary.placeId } : {}),
    ...(summary.joinable ? { joinable: true } : {}),
  };
}

/** No address: an observed chat can be read, never written to. */
function observedChat({
  chat,
  members,
  ended,
  latest,
}: ObservedConversation): ObservedChat {
  return {
    id: chat.id,
    type: chat.kind,
    // An untitled direct chat has no one viewpoint to title it from.
    name: chat.title ?? "",
    members: [...members],
    ...(chat.placeId ? { placeId: chat.placeId } : {}),
    ...(chat.joinable ? { joinable: true } : {}),
    ...(ended ? { ended } : {}),
    ...(latest
      ? {
          lastMessage: {
            text: latest.params.text,
            timestamp: latest.timestamp,
            sequence: latest.sequence,
            senderId: latest.sender,
            senderName: latest.senderName,
            ...(latest.params.type && latest.params.type !== "speech"
              ? { type: latest.params.type }
              : {}),
          },
        }
      : {}),
  };
}

const MAX_STREAM_BACKLOG_BYTES = 8 * 1024 * 1024;

/**
 * The person's HTTP adapter. Who acts comes from the server, never JSON: the
 * operator in their console with the system agent, and everywhere else the
 * character they play. Watching, they read and send nothing of their own.
 *
 * A viewer without `play` (a visitor) is never the operator: they watch,
 * whoever the operator plays. No chat is theirs, the played character's chats
 * are everyone else's to them, and a chat a person outside the world is in is
 * never shown to them, by any route or event.
 */
export function registerMessagingHttp(
  api: OpenClawPluginApi,
  messaging: Messaging,
  agent: (id: string) => Promise<Agent>,
  player: Player,
  options?: {
    readonly broadcaster?: KazusaRealtimeBroadcaster;
    readonly getStatuses?: () => Promise<Record<string, CharacterStatus>>;
    /** Serve `/kazusa/observe/*`: reading chats the player isn't in. */
    readonly observer?: boolean;
    /** Serve `/kazusa/sent-picture/send`, describing each picture first. */
    readonly pictures?: SentPictures;
    /** The person at the keyboard sent something. */
    readonly onSent?: () => Promise<void>;
  },
): void {
  const getConfig = () => currentConfig(api);
  const { operator } = player;
  const roster = (): ReadonlySet<string> => new Set(listAgentIds(getConfig()));
  const route = createRouteRegistrar(api);
  const systemConsole = createConsole(api);
  /**
   * Who a request acts as, and the members it names besides them. The operator
   * in their console with the system agent: its session, a new one naming them
   * among its members, or one to her alone while they play nobody. Everywhere
   * else the character they play, who may have a chat with her of their own.
   */
  const actorFor = async <
    T extends {
      readonly sessionKey?: string;
      readonly members?: readonly string[];
    },
  >(
    target: T,
  ): Promise<{ readonly actor: Actor; readonly target: T }> => {
    if (target.sessionKey) {
      // The operator's keys carry no owner: theirs is only ever the console.
      if (parseChatSession(target.sessionKey).owner === undefined)
        return { actor: operator, target };
    }
    // Read once: a switch landing mid-request never mixes two of them.
    const playing = await player.playing();
    if (!target.sessionKey && target.members) {
      const named = target.members.includes(operator.id);
      const others = target.members.filter((id) => id !== operator.id);
      const console = systemConsole.member();
      if (
        console &&
        others.length === 1 &&
        others[0] === console &&
        (named || !playing)
      )
        return { actor: operator, target: { ...target, members: others } };
      if (named) throw new Error("Only the system agent talks with you.");
    }
    if (!playing) throw new WatchingError();
    return { actor: playing, target };
  };
  /** Whoever of the operator and their character is in this chat. */
  const viewerOf = async (chatId: string): Promise<string> => {
    const members = await messaging.membersOf(chatId);
    return (await player.actorIn(members))?.id ?? operator.id;
  };
  /**
   * The operator's console: them and who the console is now, alone. One with
   * someone it wore before is history, read with the rest.
   */
  const isConsole = (members: readonly string[]): boolean =>
    members.includes(operator.id) && systemConsole.isChat(members);
  /** The people whose chats the person sees as their own, given who they play. */
  const viewersOf = (playing: Actor | undefined): string[] =>
    playing ? [operator.id, playing.id] : [operator.id];
  /** A chat a person outside the world is in: theirs alone to read. */
  const isPersons = async (chatId: string): Promise<boolean> =>
    (await messaging.membersOf(chatId)).some(isUser);
  /** A page of any chat for someone watching; a person's chat isn't there. */
  const watchHistory = async (
    params: z.infer<typeof HISTORY>,
  ): Promise<Awaited<ReturnType<Messaging["observeChatHistory"]>>> => {
    if (await isPersons(params.chatId))
      throw new Error(`No chat called ${params.chatId}.`);
    return await messaging.observeChatHistory(params);
  };
  /** Who is composing where, less the chats a person is in. */
  const watchedTyping = async () => {
    const typing = await messaging.getTyping();
    const shown = await Promise.all(
      typing.map(async (event) => !(await isPersons(event.chatId))),
    );
    return typing.filter((_, index) => shown[index]);
  };
  route("chats", "GET", async (req, res, role) => {
    if (watchesOnly(role)) {
      sendJson(res, 200, {
        operator,
        player: null,
        chats: [],
      } satisfies ChatsResponse);
      return;
    }
    const query =
      new URL(req.url ?? "/", "http://localhost").searchParams.get("query") ??
      undefined;
    const playing = await player.playing();
    const listed = await Promise.all(
      viewersOf(playing).map(async (viewer) =>
        (await messaging.listChats(viewer, LIST_CHATS.parse({ query }))).map(
          (summary) => ({ summary, viewer }),
        ),
      ),
    );
    // A chat both of them are in is listed once, from the operator's side, as
    // `viewerOf` reads it. The operator's own are only their console: a chat
    // with characters from before they played characters is read-only history,
    // with everyone else's.
    const seen = new Set<string>();
    const once = listed.flat().filter(({ summary, viewer }) => {
      if (viewer === operator.id && !isConsole(summary.members)) return false;
      const id = conversationId(viewer, summary.sessionKey);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    const chats = await Promise.all(
      once.map(async ({ summary, viewer }) => {
        const chat = clientChat(summary, viewer);
        const history = await messaging.getChatHistory({
          chatId: chat.id,
          userId: viewer,
          limit: 1,
        });
        const latest = history.messages[0];
        if (latest)
          chat.lastMessage = {
            text: latest.text,
            timestamp: latest.timestamp,
            sequence: latest.sequence,
            senderId: latest.senderId,
            senderName: latest.senderName,
            ...(latest.type ? { type: latest.type } : {}),
          };
        return chat;
      }),
    );
    sendJson(res, 200, {
      operator,
      player: playing ?? null,
      chats,
    } satisfies ChatsResponse);
  });
  route("messages", "GET", async (req, res, role) => {
    const params = HISTORY.parse(
      Object.fromEntries(
        new URL(req.url ?? "/", "http://localhost").searchParams,
      ),
    );
    if (watchesOnly(role)) {
      sendJson(res, 200, await watchHistory(params));
      return;
    }
    sendJson(
      res,
      200,
      await messaging.getChatHistory({
        ...params,
        userId: await viewerOf(params.chatId),
      }),
    );
  });
  if (options?.observer) {
    route("observe/chats", "GET", async (req, res, role) => {
      const query = OBSERVED_CHATS.parse(
        Object.fromEntries(
          new URL(req.url ?? "/", "http://localhost").searchParams,
        ),
      );
      // Not the played character's, and not the console; the operator's older
      // chats with characters are read here. Someone watching reads the played
      // character's with everyone's, and none a person is in.
      const playing = watchesOnly(role) ? undefined : await player.playing();
      const listed = (
        await messaging.observeChats(
          playing ? [playing.id] : [],
          query.ids ? { ids: query.ids } : { kind: query.type ?? "text" },
        )
      ).filter(
        (item) =>
          // Who took part, for a talk that ended: it has nobody in it now.
          (watchesOnly(role)
            ? !item.members.some(isUser)
            : !isConsole(item.chat.members)) && matchesObserved(item, query),
      );
      sendJson(
        res,
        200,
        query.ids || query.type === "huddle"
          ? ({
              chats: listed.map(observedChat),
            } satisfies ObservedChatsResponse)
          : observedPage(listed, query.before, query.limit),
      );
    });
    route("observe/messages", "GET", async (req, res, role) => {
      const params = HISTORY.parse(
        Object.fromEntries(
          new URL(req.url ?? "/", "http://localhost").searchParams,
        ),
      );
      sendJson(
        res,
        200,
        watchesOnly(role)
          ? await watchHistory(params)
          : await messaging.observeChatHistory(params),
      );
    });
  }
  route("send", "POST", async (req, res) => {
    const { actor, target: params } = await actorFor(
      DELIVERY_REQUEST.parse(await readJsonBody(req)),
    );
    const result = await messaging.send(
      actor.id,
      actor.name,
      params,
      undefined,
      roster(),
      actor.id !== operator.id,
    );
    await options?.onSent?.();
    sendJson(res, 200, {
      chatId: result.chatId,
      sessionKey: result.sessionKey,
      message: result.message,
      status: result.status,
    } satisfies SendResponse);
  });
  const pictures = options?.pictures;
  if (pictures)
    route("sent-picture/send", "POST", async (req, res) => {
      const { picture, caption, requestId, ...where } =
        SentPictureSendPayloadSchema.parse(await readJsonBody(req));
      const ref = parseSentPictureName(picture);
      if (!ref) throw new Error("No such picture.");
      const { actor, target } = await actorFor(where);
      // A retry keeps the words it was sent with: described again, they could
      // differ, and the retry would no longer match what was sent.
      const earlier = await messaging.acceptedSend(actor.id, requestId);
      const text =
        earlier?.type === "picture" &&
        earlier.picture?.id === ref.id &&
        earlier.picture.ext === ref.ext
          ? earlier.text
          : await pictures.describe(ref, caption);
      const byPlayer = actor.id !== operator.id;
      const result = await messaging.send(
        actor.id,
        actor.name,
        { ...target, requestId, type: "picture", picture: ref, text },
        undefined,
        roster(),
        byPlayer,
      );
      // The picture was sent, whatever happens to its words.
      await options?.onSent?.();
      // Its words go in the same request, so they follow it into the chat it
      // went to, said by whoever sent it, even if the player switches meanwhile.
      const words = caption?.trim();
      const said = words
        ? await messaging.send(
            actor.id,
            actor.name,
            {
              sessionKey: result.sessionKey,
              requestId: `${requestId}:caption`,
              text: words,
            },
            undefined,
            roster(),
            byPlayer,
          )
        : undefined;
      sendJson(res, 200, {
        chatId: result.chatId,
        sessionKey: result.sessionKey,
        message: result.message,
        status: result.status,
        ...(said ? { caption: said.message } : {}),
      } satisfies SentPictureSendResponse);
    });
  route("chats/manage", "POST", async (req, res) => {
    const params = MANAGE_CHAT.parse(await readJsonBody(req));
    const actor = await player.playing();
    if (!actor) throw new WatchingError();
    const summary = await messaging.manageChat(
      actor.id,
      params,
      undefined,
      roster(),
    );
    sendJson(res, 200, {
      chat: clientChat(summary, actor.id),
    } satisfies ManageChatResponse);
  });
  // An open group nobody is in yet, for people to join: anyone who plays can
  // make one, playing someone or only watching.
  route("chats/open", "POST", async (req, res) => {
    const { title } = OpenGroupPayloadSchema.parse(await readJsonBody(req));
    sendJson(res, 200, {
      chatId: await messaging.createOpenGroup(title),
    } satisfies OpenGroupResponse);
  });
  // The owner's, whoever they play or none: not a member's to change.
  route("chats/settings", "POST", async (req, res) => {
    const { chatId, joinable } = ChatSettingsPayloadSchema.parse(
      await readJsonBody(req),
    );
    await messaging.setJoinable(chatId, joinable);
    sendJson(res, 200, { ok: true });
  });
  // Everyone a chat can show: the cast, and the console when it wears nobody,
  // for the operator alone.
  route("agents", "GET", async (_req, res, role) => {
    const config = getConfig();
    const console = systemConsole.agent();
    const ids = [
      ...castOf(config),
      ...(console && !systemConsole.face() && !watchesOnly(role)
        ? [console]
        : []),
    ];
    const agents = await Promise.all(
      ids.map(async (id) => {
        try {
          return await agent(id);
        } catch {
          return { id, name: id };
        }
      }),
    );
    sendJson(res, 200, { agents } satisfies AgentsResponse);
  });
  route("typing", "POST", async (req, res) => {
    const params = TYPING.parse(await readJsonBody(req));
    const { actor } = await actorFor(params);
    await messaging.setTyping(
      actor.id,
      actor.name,
      params.sessionKey,
      params.isTyping && "typing",
      undefined,
      undefined,
      true,
    );
    sendJson(res, 200, { success: true });
  });
  route("events", "GET", async (_req, res, role) => {
    const watching = watchesOnly(role);
    // Subscribe before awaiting the snapshot, then replay changes after it.
    // This closes the connect/read race without a retained event log.
    const buffered: StreamEvent[] = [];
    let ready = false;
    const send = (chunk: string): void => {
      if (res.destroyed || res.writableEnded) return;
      // A full socket buffer only asks for patience. A client that stays behind
      // is dropped instead of held in memory; it reconnects and catches up.
      if (res.writableLength > MAX_STREAM_BACKLOG_BYTES) res.destroy();
      else res.write(chunk);
    };
    const write = (event: StreamEvent): void => {
      if (!ready) {
        buffered.push(event);
        return;
      }
      send(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };
    // Who they see as themselves, read per event: they may switch mid-stream.
    const own = (audience: readonly string[]) => player.owns(audience);
    const unsubscribeMessaging = messaging.onAnyEvent((event) => {
      const audience =
        event.type === "message" ? event.delivery.audience : event.audience;
      if (!own(audience)) return;
      if (watching) {
        // The played character's chats are someone else's to a watcher: they
        // arrive as everyone else's do. The broadcaster skips them as the
        // operator's own, and already says when the chat list changed.
        if (audience.some(isUser)) return;
        if (event.type === "message")
          write({
            type: "observed",
            event: {
              type: "message",
              chatId: event.delivery.chatId,
              message: clientMessage(event.delivery),
            },
          });
        else if (event.type === "typing")
          write({ type: "observed", event: event.typing });
        return;
      }
      if (event.type === "message") {
        write({
          type: "message",
          chatId: event.delivery.chatId,
          message: clientMessage(event.delivery),
        });
      } else {
        write(
          event.type === "typing"
            ? event.typing
            : event.type === "read"
              ? event.read
              : { type: "chats", chatId: event.chatId },
        );
      }
    });
    // Who the operator plays, and what they say or are told, stays theirs.
    // Why the world paused itself is for whoever manages its providers.
    const manages = hasPermission(role, "manage");
    const unsubscribeBroadcaster = options?.broadcaster?.subscribe((event) => {
      if (watching && event.type === "player") return;
      if (watching && event.type === "journal" && involvesUser(event.event))
        return;
      if (!manages && event.type === "clock" && event.clock.hold) {
        const { hold: _hold, ...clock } = event.clock;
        write({ ...event, clock });
        return;
      }
      write(event);
    });

    const heartbeat = setInterval(() => {
      if (ready) send(": keepalive\n\n");
    }, 25_000);
    heartbeat.unref();
    // Without a listener, a failed write takes the whole Gateway down.
    res.on("error", (error) => {
      api.logger.warn(`Event stream failed: ${String(error)}`);
    });
    // OpenClaw holds a stop or restart until every request has ended, and an
    // event stream never ends by itself: end it when the drain begins. The
    // browser's EventSource reconnects once the Gateway is back.
    const stopping = shutdownSignal();
    const endOnStop = () => {
      if (!res.writableEnded) res.end();
    };
    stopping.addEventListener("abort", endOnStop, { once: true });
    res.on("close", () => {
      unsubscribeMessaging();
      unsubscribeBroadcaster?.();
      clearInterval(heartbeat);
      stopping.removeEventListener("abort", endOnStop);
    });
    if (stopping.aborted) endOnStop();
    try {
      const typing = watching
        ? await watchedTyping()
        : options?.observer
          ? await messaging.getTyping()
          : (
              await Promise.all(
                viewersOf(await player.playing()).map((viewer) =>
                  messaging.getTyping(viewer),
                ),
              )
            ).flat();
      const statuses = options?.getStatuses
        ? await options.getStatuses()
        : undefined;
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      ready = true;
      write({ type: "connected", typing, statuses });
      for (const event of buffered) write(event);
    } catch (error) {
      unsubscribeMessaging();
      unsubscribeBroadcaster?.();
      clearInterval(heartbeat);
      throw error;
    }
  });
}
