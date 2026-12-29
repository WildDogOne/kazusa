import {
  BridgeLinkPayloadSchema,
  BridgeTokenPayloadSchema,
  type BridgeAccountResponse,
  type BridgeLinkCodeResponse,
  type BridgeLinkEntry,
  type BridgesResponse,
  SENT_PICTURE_MAX_BYTES,
} from "@kazusa/client";
import { createPluginCommandRuntime } from "openclaw/plugin-sdk/plugin-command-runtime";
import { listAgentIds } from "openclaw/plugin-sdk/agent-scope-runtime";
import {
  KeyedAsyncQueue,
  type OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import { currentConfig } from "../current-config.ts";
import {
  createRouteRegistrar,
  readJsonBody,
  sendJson,
} from "../http/helpers.ts";
import { inBackground } from "../background.ts";
import { createConsole } from "../console.ts";
import { personName } from "../identity.ts";
import type { PictureRef } from "../messaging/conversations.ts";
import { NotFriends } from "../messaging/friends.ts";
import type { Messaging } from "../messaging/messaging.ts";
import type { SentPictures } from "../sent-pictures/register.ts";
import { keepSentPicture } from "../sent-pictures/store.ts";
import type { Players } from "../player.ts";
import type { Absence } from "../stage/absence.ts";
import { mayPlay } from "../world-access.ts";
import { openUserSettings, type UserSettingsStore } from "../user-settings.ts";
import { authProfileKeys, type ProviderKeys } from "../providers/keys.ts";
import type { RemovableStateStore } from "../state.ts";
import {
  Bridge,
  BridgeLinkSchema,
  NotDelivered,
  WATCHING,
  type BridgeDeps,
  type BridgeLink,
  type BridgeTransport,
  type IncomingPicture,
} from "./bridge.ts";
import { discordTransport } from "./discord.ts";
import { publicPictures } from "./pictures.ts";

/** The bot token's auth profile, beside the provider keys: `discord:manual`. */
const TOKEN = "discord";

const CELL = Symbol.for("kazusa.bridges");

interface BridgeCell {
  bridge?: Bridge;
  unsubscribe?: () => void;
}

/**
 * The one bridge in the process, whichever registration made it, hearing every
 * Messaging instance's events once. A registration's dependencies are used
 * while it is the oldest live one, and let go when it is disposed.
 */
function sharedBridge(
  api: Pick<OpenClawPluginApi, "lifecycle">,
  deps: BridgeDeps,
  messaging: Pick<Messaging, "onAnyEvent">,
): Bridge {
  const scope = globalThis as { [CELL]?: BridgeCell };
  const cell = (scope[CELL] ??= {});
  if (cell.bridge) cell.bridge.attach(deps);
  else cell.bridge = new Bridge(deps);
  const bridge = cell.bridge;
  // The first registration too: the next oldest takes over when it goes.
  api.lifecycle?.onDispose?.(() => bridge.release(deps));
  cell.unsubscribe ??= messaging.onAnyEvent((event) => bridge.outgoing(event));
  return bridge;
}

// Plugin registrations share the retained store, so links change one at a time
// across them: two codes sent from one account leave it one person's.
const ACCOUNTS = Symbol.for("kazusa.bridges.accounts");
function accountChanges(): KeyedAsyncQueue {
  const scope = globalThis as { [ACCOUNTS]?: KeyedAsyncQueue };
  return (scope[ACCOUNTS] ??= new KeyedAsyncQueue());
}

/** Lets a test start from no bridge. */
export function resetSharedBridge(): void {
  const scope = globalThis as { [CELL]?: BridgeCell };
  scope[CELL]?.unsubscribe?.();
  delete scope[CELL];
}

export interface BridgeRegistration {
  readonly bridge: Bridge;
}

/** Where Discord keeps attachments: the only hosts a picture is fetched from. */
const DISCORD_CDN = new Set(["cdn.discordapp.com", "media.discordapp.net"]);

/** Fetches a picture attached on Discord and keeps it as a sent picture. */
export async function fetchDiscordPicture(
  picture: IncomingPicture,
  get: typeof fetch,
): Promise<PictureRef> {
  const url = new URL(picture.url);
  if (url.protocol !== "https:" || !DISCORD_CDN.has(url.hostname))
    throw new Error(`Not a Discord attachment: ${url.hostname}`);
  const response = await get(url, {
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Discord answered ${response.status}.`);
  const size = Number(response.headers.get("content-length") ?? 0);
  if (size > SENT_PICTURE_MAX_BYTES) throw new Error("The picture is too big.");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > SENT_PICTURE_MAX_BYTES)
    throw new Error("The picture is too big.");
  // By its bytes alone: Discord names the type after the file's extension, so
  // a JPEG saved as `.png` arrives called a PNG.
  const ref = keepSentPicture(bytes, undefined);
  if (!ref) throw new Error("That isn't a picture Kazusa takes.");
  return ref;
}

/**
 * Links group and direct chats to Discord channels (`bridges/`): a bot token
 * kept as an auth profile beside the provider keys, the links in the retained
 * `"bridges"` store, and one connection per process, made when the Gateway
 * starts or a token is saved. What a chat says shows in its channel as its
 * speakers; people writing there are guests in a group, and a linked account
 * speaks as whoever its person plays.
 */
export function registerBridges(
  api: OpenClawPluginApi,
  deps: {
    readonly messaging: Messaging;
    /** Everyone who plays: each may link an account, and speaks as theirs. */
    readonly players: Pick<
      Players,
      "operator" | "of" | "playing" | "playingNow"
    >;
    /** Told when someone invited writes from the platform: they aren't away. */
    readonly absence?: Pick<Absence, "here">;
    /** Each person's own settings, where a linked account is kept. */
    readonly userSettings?: UserSettingsStore;
    /** The characters there are, for checking members. */
    readonly roster?: () => ReadonlySet<string>;
    /** The token store; the auth profiles unless a test gives its own. */
    readonly keys?: ProviderKeys;
    /** The connection for a token; Discord unless a test gives a fake. */
    readonly transport?: (token: string) => BridgeTransport;
    readonly store?: RemovableStateStore<BridgeLink>;
    /** The live world, where its git clone is: the Gateway's cwd. */
    readonly world?: string;
    /** Describes pictures people send; without it, theirs are left out. */
    readonly pictures?: SentPictures;
    /** Fetches a picture from the platform; `fetch` unless a test fakes it. */
    readonly fetch?: typeof fetch;
  },
): BridgeRegistration {
  const keys = deps.keys ?? authProfileKeys;
  const transport =
    deps.transport ??
    ((token: string) =>
      discordTransport(token, (message) => api.logger.warn(message), {
        commands: createPluginCommandRuntime(),
        config: () => currentConfig(api),
      }));
  const store =
    deps.store ??
    api.runtime.state.openKeyedStore<BridgeLink>({
      namespace: "bridges",
      retention: "retained",
    });
  const world = deps.world ?? process.cwd();
  const pictures = publicPictures({
    world,
    workspaceOf: (agentId) => {
      try {
        return api.runtime.agent.resolveAgentWorkspaceDir(
          currentConfig(api),
          agentId,
        );
      } catch {
        return undefined;
      }
    },
  });
  const warn = (message: string) => api.logger.warn(message);
  const settings = deps.userSettings ?? openUserSettings(api);
  const roster =
    deps.roster ?? (() => new Set(listAgentIds(currentConfig(api))));
  const { messaging, players } = deps;
  const forgetAccount = async (person: string): Promise<void> => {
    const { discord: _gone, ...rest } = await settings.get(person);
    await settings.set(person, rest);
  };
  /**
   * Asked of the world's own list for every line, so an account speaks no
   * longer than its person may play, whatever the Gateway was told.
   */
  const mayStillPlay = (person: string): boolean =>
    person === players.operator.id || mayPlay(world, person);
  const systemConsole = createConsole(api);
  const bridge = sharedBridge(
    api,
    {
      chatExists: (chatId) => messaging.hasChat(chatId),
      postAsGuest: (input) => messaging.postAsGuest(input),
      personOf: async (accountId) => {
        const person = await settings.byDiscord(accountId);
        if (!person) return undefined;
        if (!mayStillPlay(person)) return undefined;
        const actor = await players.playing(person);
        return { person, ...(actor ? { actor } : {}) };
      },
      ...(deps.pictures
        ? {
            takePicture: async (picture, caption) => {
              const ref = await fetchDiscordPicture(
                picture,
                deps.fetch ?? fetch,
              );
              return {
                picture: ref,
                text: await deps.pictures!.describe(ref, caption),
              };
            },
          }
        : {}),
      postAsCharacter: async ({
        chatId,
        person,
        actor,
        text,
        requestId,
        picture,
      }) => {
        // Describing a picture takes a while, as can Messaging's queue: whoever
        // stopped playing them meanwhile, or was removed, says nothing more as
        // them. Messaging asks again as it accepts the line.
        const assertPlaying = () => {
          if (!mayStillPlay(person) || players.playingNow(person) !== actor.id)
            throw new NotDelivered(WATCHING);
        };
        assertPlaying();
        const members = await messaging.membersOf(chatId);
        if (person !== players.operator.id) {
          deps.absence?.here(person)();
          if (systemConsole.isOperators(members))
            throw new NotDelivered(
              "Only the world's owner can write in the chat this channel is linked to, so nobody heard that.",
            );
        }
        let sessionKey: string;
        if (chatId.startsWith("direct:")) {
          // A direct chat is addressed by the other person in it.
          const peer = members.find((member) => member !== actor.id);
          if (!peer || !members.includes(actor.id))
            throw new NotDelivered(
              `${actor.name}, whom you play in Kazusa, isn't in the chat this channel is linked to, so nobody heard that.`,
            );
          sessionKey = `chat:direct:${peer}`;
        } else {
          sessionKey = `chat:group:${chatId.slice("group:".length)}`;
          // Writing in an open group's channel is joining it, as on Discord.
          if (!members.includes(actor.id))
            await messaging
              .manageChat(
                actor.id,
                { action: "join", sessionKey },
                assertPlaying,
                roster,
              )
              .catch(() => {
                assertPlaying();
                throw new NotDelivered(
                  `${actor.name}, whom you play in Kazusa, isn't in the chat this channel is linked to, and it isn't open to join, so nobody heard that.`,
                );
              });
        }
        try {
          const { messageId } = await messaging.send(
            actor.id,
            actor.name,
            {
              sessionKey,
              text,
              requestId,
              ...(picture ? { type: "picture" as const, picture } : {}),
            },
            assertPlaying,
            roster,
            true,
          );
          return messageId;
        } catch (error) {
          if (!(error instanceof NotFriends)) throw error;
          const peer = members.find((member) => member !== actor.id) ?? "";
          throw new NotDelivered(
            `${actor.name}, whom you play in Kazusa, isn't friends with ${await personName(api, peer, currentConfig(api))}, so nobody heard that.`,
          );
        }
      },
      linkAccount: (person, account) =>
        accountChanges().enqueue("accounts", async () => {
          if (!mayStillPlay(person)) return false;
          // One account is one person's: whoever had it before loses it.
          const before = await settings.byDiscord(account.id);
          if (before && before !== person) await forgetAccount(before);
          await settings.set(person, {
            ...(await settings.get(person)),
            discord: { ...account, linkedAt: Date.now() },
          });
          return true;
        }),
      avatarOf: pictures.avatarOf,
      stickerOf: pictures.stickerOf,
      warn,
    },
    messaging,
  );

  const loadLinks = async () => {
    const links = new Map<string, BridgeLink>();
    for (const { key, value } of await store.entries()) {
      const parsed = BridgeLinkSchema.safeParse(value);
      if (parsed.success) links.set(key, parsed.data);
    }
    bridge.setLinks(links);
  };

  /**
   * Connects with the saved token, or disconnects without one. Started as
   * background work: the connection's events run in the context they start in,
   * and the Gateway's start or a settings request is long over by then.
   */
  const connect = () =>
    new Promise<void>((resolve) => {
      inBackground(
        api,
        async () => {
          try {
            const token = keys.read(TOKEN);
            if (!token) await bridge.disconnect();
            else {
              await bridge.connect(transport(token));
              const status = bridge.status;
              if (status.state === "failed") warn(`Bridge: ${status.error}`);
            }
          } finally {
            resolve();
          }
        },
        (error) => {
          warn(`Bridge: ${String(error)}`);
          resolve();
        },
      );
    });

  api.on("gateway_start", (_event, ctx) => {
    void (async () => {
      await loadLinks();
      // Stopped while the links loaded: this start connects nothing.
      if (ctx.abortSignal?.aborted) return;
      await connect();
    })().catch((error: unknown) => warn(`Bridge: ${String(error)}`));
    ctx.abortSignal?.addEventListener("abort", () => {
      void bridge.disconnect();
    });
  });

  const respond = (): BridgesResponse => ({
    discord: { hasToken: keys.has(TOKEN), status: bridge.status },
    links: [...bridge.allLinks()].map(([chatId, link]): BridgeLinkEntry => {
      const check = bridge.checkOf(chatId);
      return {
        chatId,
        ...link,
        ...(check?.name ? { channelName: check.name } : {}),
        ...(check?.server ? { server: check.server } : {}),
        ...(check?.problem ? { problem: check.problem } : {}),
      };
    }),
  });

  const route = createRouteRegistrar(api);
  route("bridges", "GET", async (_req, res) => {
    // Looked at again now and then, so a permission fixed in Discord shows.
    await bridge.checkLinks(15_000);
    sendJson(res, 200, respond());
  });
  route("bridges/token", "POST", async (req, res) => {
    const { token } = BridgeTokenPayloadSchema.parse(await readJsonBody(req));
    if (token) await keys.save(TOKEN, token);
    else await keys.remove(TOKEN, currentConfig(api));
    await connect();
    sendJson(res, 200, respond());
  });
  route("bridges/link", "POST", async (req, res) => {
    const { chatId, channelId } = BridgeLinkPayloadSchema.parse(
      await readJsonBody(req),
    );
    // Not a conversation in person: it ends, and nobody on Discord is there.
    if (!chatId.startsWith("group:") && !chatId.startsWith("direct:"))
      throw new Error("Only a group or a direct chat can be linked.");
    if (channelId && !(await messaging.hasChat(chatId)))
      throw new Error("That chat isn't in this world.");
    // One link change at a time, so two can't claim one channel while Discord
    // is asked about it.
    await bridge.linking(async () => {
      if (channelId) {
        const taken = [...bridge.allLinks()].find(
          ([other, link]) => other !== chatId && link.channelId === channelId,
        );
        if (taken)
          throw new Error("That channel is already linked to another chat.");
        // A channel the bot can't use is refused, with why, before it is kept.
        const { problem } = await bridge.checkChannel(channelId);
        if (problem) throw new Error(problem);
        await store.register(chatId, { platform: "discord", channelId });
      } else await store.delete(chatId);
      await loadLinks();
    });
    await bridge.checkLinks();
    sendJson(res, 200, respond());
  });

  // The Discord account of whoever asks: each person's own, never another's.
  const account = async (person: string): Promise<BridgeAccountResponse> => {
    const { discord } = await settings.get(person);
    const status = bridge.status;
    return {
      account: discord
        ? { name: discord.name, linkedAt: discord.linkedAt }
        : null,
      bot: status.state === "connected" ? status.name : null,
    };
  };
  route("bridges/account", "GET", async (_req, res, viewer) => {
    sendJson(res, 200, await account(players.of(viewer).person.id));
  });
  route("bridges/account/code", "POST", async (_req, res, viewer) => {
    if (bridge.status.state !== "connected")
      throw new Error("There's no Discord bot connected to link with yet.");
    const { code, until } = bridge.makeCode(players.of(viewer).person.id);
    sendJson(res, 200, { code, until } satisfies BridgeLinkCodeResponse);
  });
  route("bridges/account/unlink", "POST", async (_req, res, viewer) => {
    const person = players.of(viewer).person.id;
    await accountChanges().enqueue("accounts", () => forgetAccount(person));
    sendJson(res, 200, await account(person));
  });

  return { bridge };
}
