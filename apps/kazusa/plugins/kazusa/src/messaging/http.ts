import { castOf, createConsole } from "../console.ts";
import { currentConfig } from "../current-config.ts";
import { listAgentIds } from "openclaw/plugin-sdk/agent-scope-runtime";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { z } from "zod";
import {
  ChatSettingsPayloadSchema,
  ChatTypeSchema,
  FriendsQuerySchema,
  ManageFriendPayloadSchema,
  StartingFriendsPayloadSchema,
  OpenGroupPayloadSchema,
  SentPictureSendPayloadSchema,
  type Agent,
  type AgentsResponse,
  type CharacterStatus,
  type FriendsResponse,
  type ManageFriendResponse,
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
  type Viewer,
} from "../http/helpers.ts";
import { involvesUser, isOutsider, isUser } from "../identity.ts";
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
import {
  WatchingError,
  type Actor,
  type Player,
  type Players,
} from "../player.ts";
import type { Absence } from "../stage/absence.ts";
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
 * The HTTP adapter for people. Who acts comes from the server, never JSON: the
 * operator in their console with the system agent, and everywhere else the
 * character each person plays. Watching, they send nothing of their own.
 *
 * Only the operator reaches the console. Someone they invited plays the same
 * way, but a chat a person outside the world is in is never shown to them, by
 * any route or event, and no chat with the system agent's own agent takes what
 * they do: it has the admin tools. A visitor plays nobody, so every chat they
 * may read is someone else's.
 */
export function registerMessagingHttp(
  api: OpenClawPluginApi,
  messaging: Messaging,
  agent: (id: string) => Promise<Agent>,
  players: Players,
  options?: {
    readonly broadcaster?: KazusaRealtimeBroadcaster;
    readonly getStatuses?: () => Promise<Record<string, CharacterStatus>>;
    /** Serve `/kazusa/observe/*`: reading chats the player isn't in. */
    readonly observer?: boolean;
    /** Serve `/kazusa/sent-picture/send`, describing each picture first. */
    readonly pictures?: SentPictures;
    /** The operator sent something. */
    readonly onSent?: () => Promise<void>;
    /** Told when someone invited opens a page, and when it closes. */
    readonly absence?: Pick<Absence, "here">;
  },
): void {
  const getConfig = () => currentConfig(api);
  const { operator } = players;
  /** Whom a person may bring into a chat: the console is the operator's. */
  const roster = (viewer: Viewer): ReadonlySet<string> =>
    new Set(
      viewer.role === "owner" ? listAgentIds(getConfig()) : castOf(getConfig()),
    );
  const route = createRouteRegistrar(api);
  const systemConsole = createConsole(api);
  /**
   * Who a request acts as, and the members it names besides them. The operator
   * in their console with the system agent: its session, a new one naming them
   * among its members, or one to her alone while they play nobody. Everywhere
   * else the character the person plays, who may have a chat with her of their
   * own when that person is the operator.
   */
  const actorFor = async <
    T extends {
      readonly sessionKey?: string;
      readonly members?: readonly string[];
    },
  >(
    viewer: Viewer,
    target: T,
  ): Promise<{ readonly actor: Actor; readonly target: T }> => {
    const player = players.of(viewer);
    if (viewer.role !== "owner") {
      const actor = await player.playing();
      if (!actor) throw new WatchingError();
      await refuseConsole(actor, target);
      return { actor, target };
    }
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
  /**
   * Refuses what someone invited does in a chat with the console's agent or a
   * person outside the world: the owner's alone, old ones too.
   */
  const refuseConsole = async (
    actor: Actor,
    target: {
      readonly sessionKey?: string;
      readonly members?: readonly string[];
    },
  ): Promise<void> => {
    const present = [
      ...(target.members ?? []),
      ...(target.sessionKey
        ? [
            parseChatSession(target.sessionKey).peerOrGroupId,
            ...(await messaging.membersOf(
              conversationId(actor.id, target.sessionKey),
            )),
          ]
        : []),
    ];
    if (systemConsole.isOperators(present))
      throw new Error("Only the world's owner talks with the system agent.");
  };
  /** Whoever of the person and their character is in this chat. */
  const readerOf = async (player: Player, chatId: string): Promise<string> => {
    const members = await messaging.membersOf(chatId);
    return (await player.actorIn(members))?.id ?? player.person.id;
  };
  /**
   * The operator's console: them and who the console is now, alone. One with
   * someone it wore before is history, read with the rest.
   */
  const isConsole = (members: readonly string[]): boolean =>
    members.includes(operator.id) && systemConsole.isChat(members);
  /** The people whose chats the person sees as their own, given who they play. */
  const viewersOf = (player: Player, playing: Actor | undefined): string[] =>
    playing ? [player.person.id, playing.id] : [player.person.id];
  /** A chat a person outside the world is in: theirs alone to read. */
  const isPersons = async (chatId: string): Promise<boolean> =>
    (await messaging.membersOf(chatId)).some(isUser);
  /** A page of any chat for anyone but the operator; no person's is there. */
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
  /** Says who in each chat was deleted, since nobody else can name them. */
  const withGone = async <T extends Pick<Chat, "members" | "gone">>(
    chats: readonly T[],
  ): Promise<T[]> => {
    const here = new Set(listAgentIds(getConfig()));
    return await Promise.all(
      chats.map(async (chat) => {
        const gone = chat.members.filter(
          (id) => !isOutsider(id) && !here.has(id),
        );
        if (!gone.length) return chat;
        const names = gone.map(
          async (id) => [id, (await messaging.lastName(id)) || id] as const,
        );
        return { ...chat, gone: Object.fromEntries(await Promise.all(names)) };
      }),
    );
  };
  route("chats", "GET", async (req, res, viewer) => {
    if (watchesOnly(viewer)) {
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
    const player = players.of(viewer);
    const playing = await player.playing();
    const listed = await Promise.all(
      viewersOf(player, playing).map(async (viewer) =>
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
    // Nobody else sees one a person is in, not even as the character who is in
    // it: the console may have worn them.
    const once = listed.flat().filter(({ summary, viewer: side }) => {
      if (side === operator.id && !isConsole(summary.members)) return false;
      if (viewer.role !== "owner" && summary.members.some(isUser)) return false;
      const id = conversationId(side, summary.sessionKey);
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
      operator: player.person,
      player: playing ?? null,
      chats: await withGone(chats),
    } satisfies ChatsResponse);
  });
  route("messages", "GET", async (req, res, viewer) => {
    const params = HISTORY.parse(
      Object.fromEntries(
        new URL(req.url ?? "/", "http://localhost").searchParams,
      ),
    );
    if (
      watchesOnly(viewer) ||
      (viewer.role !== "owner" && (await isPersons(params.chatId)))
    ) {
      sendJson(res, 200, await watchHistory(params));
      return;
    }
    sendJson(
      res,
      200,
      await messaging.getChatHistory({
        ...params,
        userId: await readerOf(players.of(viewer), params.chatId),
      }),
    );
  });
  if (options?.observer) {
    route("observe/chats", "GET", async (req, res, viewer) => {
      const query = OBSERVED_CHATS.parse(
        Object.fromEntries(
          new URL(req.url ?? "/", "http://localhost").searchParams,
        ),
      );
      // Not the character they play's, and not the console; the operator's older
      // chats with characters are read here, by the operator alone: nobody else
      // reads one a person is in.
      const playing = watchesOnly(viewer)
        ? undefined
        : await players.of(viewer).playing();
      const listed = (
        await messaging.observeChats(
          playing ? [playing.id] : [],
          query.ids ? { ids: query.ids } : { kind: query.type ?? "text" },
        )
      ).filter(
        (item) =>
          // Who took part, for a talk that ended: it has nobody in it now.
          (viewer.role === "owner"
            ? !isConsole(item.chat.members)
            : !item.members.some(isUser)) && matchesObserved(item, query),
      );
      const page: ObservedChatsResponse =
        query.ids || query.type === "huddle"
          ? { chats: listed.map(observedChat) }
          : observedPage(listed, query.before, query.limit);
      sendJson(res, 200, {
        ...page,
        chats: await withGone(page.chats),
      } satisfies ObservedChatsResponse);
    });
    route("observe/messages", "GET", async (req, res, viewer) => {
      const params = HISTORY.parse(
        Object.fromEntries(
          new URL(req.url ?? "/", "http://localhost").searchParams,
        ),
      );
      sendJson(
        res,
        200,
        viewer.role === "owner"
          ? await messaging.observeChatHistory(params)
          : await watchHistory(params),
      );
    });
  }
  route("send", "POST", async (req, res, viewer) => {
    const { actor, target: params } = await actorFor(
      viewer,
      DELIVERY_REQUEST.parse(await readJsonBody(req)),
    );
    const result = await messaging.send(
      actor.id,
      actor.name,
      params,
      undefined,
      () => roster(viewer),
      actor.id !== operator.id,
    );
    if (viewer.role === "owner") await options?.onSent?.();
    sendJson(res, 200, {
      chatId: result.chatId,
      sessionKey: result.sessionKey,
      message: result.message,
      status: result.status,
    } satisfies SendResponse);
  });
  const pictures = options?.pictures;
  if (pictures)
    route("sent-picture/send", "POST", async (req, res, viewer) => {
      const { picture, caption, requestId, ...where } =
        SentPictureSendPayloadSchema.parse(await readJsonBody(req));
      const ref = parseSentPictureName(picture);
      if (!ref) throw new Error("No such picture.");
      const { actor, target } = await actorFor(viewer, where);
      // A retry keeps the words it was sent with: described again, they could
      // differ, and the retry would no longer match what was sent.
      const earlier = await messaging.acceptedSend(actor.id, requestId);
      const text =
        earlier?.type === "picture" &&
        earlier.picture?.id === ref.id &&
        earlier.picture.ext === ref.ext
          ? earlier.text
          : await pictures.describe(ref, caption);
      // Describing takes a while: whoever was removed meanwhile, or stopped
      // playing them, says nothing more as them.
      if (
        viewer.role !== "owner" &&
        (await players.of(viewer).playing())?.id !== actor.id
      )
        throw new WatchingError();
      const byPlayer = actor.id !== operator.id;
      const result = await messaging.send(
        actor.id,
        actor.name,
        { ...target, requestId, type: "picture", picture: ref, text },
        undefined,
        () => roster(viewer),
        byPlayer,
      );
      // The picture was sent, whatever happens to its words.
      if (viewer.role === "owner") await options?.onSent?.();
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
            () => roster(viewer),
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
  route("chats/manage", "POST", async (req, res, viewer) => {
    const params = MANAGE_CHAT.parse(await readJsonBody(req));
    const actor = await players.of(viewer).playing();
    if (!actor) throw new WatchingError();
    if (viewer.role !== "owner")
      await refuseConsole(actor, { sessionKey: params.sessionKey });
    const summary = await messaging.manageChat(
      actor.id,
      params,
      undefined,
      () => roster(viewer),
    );
    sendJson(res, 200, {
      chat: clientChat(summary, actor.id),
    } satisfies ManageChatResponse);
  });
  /** Everyone who can be on a friends list: the cast, never the console. */
  route("friends", "GET", async (req, res) => {
    const { character } = FriendsQuerySchema.parse(
      Object.fromEntries(
        new URL(req.url ?? "/", "http://localhost").searchParams,
      ),
    );
    const cast = castOf(getConfig());
    const { friends, incoming, outgoing, starting, settled, ended } =
      await messaging.friendsOf(
        character,
        cast.includes(character) ? cast : [],
      );
    sendJson(res, 200, {
      friends: [...friends],
      incoming: [...incoming],
      outgoing: [...outgoing],
      starting: [...starting],
      settled: [...settled],
      ended: [...ended],
    } satisfies FriendsResponse);
  });
  route("friends/manage", "POST", async (req, res, viewer) => {
    const params = ManageFriendPayloadSchema.parse(await readJsonBody(req));
    const actor = await players.of(viewer).playing();
    if (!actor) throw new WatchingError();
    sendJson(res, 200, {
      change: await messaging.manageFriend(
        actor.id,
        params,
        undefined,
        () => new Set(castOf(getConfig())),
      ),
    } satisfies ManageFriendResponse);
  });
  // The world's, whoever is played.
  route("friends/start", "POST", async (req, res) => {
    const { pair, friends } = StartingFriendsPayloadSchema.parse(
      await readJsonBody(req),
    );
    const cast = castOf(getConfig());
    if (!pair.every((id) => cast.includes(id)))
      throw new Error("Only characters can be friends.");
    messaging.setStartingFriends(pair[0], pair[1], friends);
    sendJson(res, 200, { ok: true });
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
  route("agents", "GET", async (_req, res, viewer) => {
    const config = getConfig();
    const console = systemConsole.agent();
    const ids = [
      ...castOf(config),
      ...(console && !systemConsole.face() && viewer.role === "owner"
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
  route("typing", "POST", async (req, res, viewer) => {
    const params = TYPING.parse(await readJsonBody(req));
    const { actor } = await actorFor(viewer, params);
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
  route("events", "GET", async (_req, res, viewer) => {
    const player = watchesOnly(viewer) ? undefined : players.of(viewer);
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
    const unsubscribeMessaging = messaging.onAnyEvent((event) => {
      const audience =
        event.type === "message" ? event.delivery.audience : event.audience;
      // Who they see as themselves, read per event: they may switch mid-stream.
      const own =
        (player?.owns(audience) ?? false) &&
        (viewer.role === "owner" || !audience.some(isUser));
      if (event.type === "chats") {
        // Both ways: joining one takes it off the list of everyone else's. One
        // a person is in is never named there, unless it could be seen until
        // now: it leaves.
        if (own) write({ type: "chats", chatId: event.chatId });
        const seen =
          !event.members.some(isUser) ||
          (event.previous !== undefined && !event.previous.some(isUser));
        if (options?.observer && seen)
          write({
            type: "observed",
            event: { type: "chats", chatId: event.chatId },
          });
        return;
      }
      if (event.type === "read") {
        if (own) write(event.read);
        return;
      }
      const shown =
        event.type === "message"
          ? ({
              type: "message",
              chatId: event.delivery.chatId,
              message: clientMessage(event.delivery),
            } as const)
          : event.typing;
      if (own) write(shown);
      // Everyone else's, less what a person outside the world says or is told.
      else if (options?.observer && !audience.some(isUser))
        write({ type: "observed", event: shown });
    });
    // What the operator says or is told stays theirs, and so does why the world
    // paused itself. Who plays whom is for those who play.
    const manages = hasPermission(viewer.role, "manage");
    const unsubscribeBroadcaster = options?.broadcaster?.subscribe((event) => {
      if (!player && event.type === "player") return;
      if (!manages && event.type === "journal" && involvesUser(event.event))
        return;
      if (!manages && event.type === "clock" && event.clock.hold) {
        const { hold: _hold, ...clock } = event.clock;
        write({ ...event, clock });
        return;
      }
      if (
        !manages &&
        event.type === "status" &&
        event.characterId === systemConsole.agent()
      )
        return;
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
    const left =
      viewer.role === "collaborator"
        ? options?.absence?.here(viewer.person.id)
        : undefined;
    res.on("close", () => {
      left?.();
      unsubscribeMessaging();
      unsubscribeBroadcaster?.();
      clearInterval(heartbeat);
      stopping.removeEventListener("abort", endOnStop);
    });
    if (stopping.aborted) endOnStop();
    try {
      const typing = !manages
        ? await watchedTyping()
        : options?.observer
          ? await messaging.getTyping()
          : (
              await Promise.all(
                viewersOf(players.owner, await players.owner.playing()).map(
                  (viewer) => messaging.getTyping(viewer),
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
