import type { OpenClawConfig } from "openclaw/plugin-sdk/core";
import type { PluginCommandRuntime } from "openclaw/plugin-sdk/plugin-command-runtime";
import {
  ApplicationCommandOptionType,
  ChannelType,
  Client,
  GatewayDispatchEvents,
  GatewayIntentBits,
  InteractionType,
  MessageFlags,
  type GatewayMessageCreateDispatchData,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "@discordjs/core";
import { REST, type RESTOptions } from "@discordjs/rest";
import { WebSocketManager, WebSocketShardEvents } from "@discordjs/ws";
import {
  MissingPermission,
  type BridgeTransport,
  type IncomingPicture,
  type TransportHandlers,
} from "./bridge.ts";

/**
 * What the bot reads: servers, their messages and what the messages say, and
 * direct messages, where people send it link codes.
 */
const INTENTS =
  GatewayIntentBits.Guilds |
  GatewayIntentBits.GuildMessages |
  GatewayIntentBits.MessageContent |
  GatewayIntentBits.DirectMessages;

/** A link code as Kazusa shows it: six letters and digits. */
export const LINK_CODE = /^\s*([A-Za-z0-9]{6})\s*$/;

/** The mark on a message nobody in Kazusa heard. */
const UNDELIVERED = "🚫";

/**
 * Close codes Discord ends a connection with for good: a bad token (4004),
 * intents it doesn't know (4013) or won't give this bot (4014).
 */
const REFUSALS: Readonly<Record<number, string>> = {
  4004: "Discord refused the token.",
  4013: "Discord refused the bot's intents.",
  4014: "Discord refused the Message Content intent: switch it on under Bot in the Developer Portal.",
};

/**
 * A webhook name Discord takes: at most 80 characters, and never "discord" or
 * "clyde", which it refuses outright (so a character named for one would post
 * nothing). A zero-width joiner breaks the word up without changing how it
 * reads.
 */
export function webhookName(name: string): string {
  const safe = name
    .replace(/discord|clyde/gi, (word) => `${word[0]}\u200d${word.slice(1)}`)
    .trim();
  return Array.from(safe).slice(0, 80).join("") || "Someone";
}

/** `/link`: someone proves a Discord account is theirs with Kazusa's code. */
const LINK_COMMAND: RESTPostAPIChatInputApplicationCommandsJSONBody = {
  name: "link",
  description:
    "Link your Discord account to Kazusa, with the code it shows you",
  options: [
    {
      type: ApplicationCommandOptionType.String,
      name: "code",
      description: "The six-letter code from Kazusa's Settings, Chat apps",
      required: true,
    },
  ],
};

/** Discord's answer to a request it refused: 403 forbidden, 404 not found. */
const statusOf = (error: unknown): number | undefined =>
  typeof error === "object" && error && "status" in error
    ? Number(error.status)
    : undefined;

/**
 * Requests go through Node's own fetch: the older undici Discord's library
 * brings hangs on every file it uploads once OpenClaw has loaded its newer one.
 * The library tries a dropped connection again by its error code, which fetch
 * keeps in the cause.
 */
const makeRequest: RESTOptions["makeRequest"] = (url, init) =>
  // The same call, typed by that older undici.
  (fetch as RESTOptions["makeRequest"])(url, init).catch((error: unknown) => {
    throw error instanceof Error && error.cause instanceof Error
      ? error.cause
      : error;
  });

/** Names kept per channel for mentions, the newest first to stay. */
const MAX_PEOPLE_NAMES = 500;

/** The webhook the bot keeps in each linked channel to post as characters. */
const WEBHOOK_NAME = "Kazusa";

/**
 * What a mention is never written into: fenced and inline code, links and
 * Discord's own tags.
 */
const KEPT_AS_IS = /(```[\s\S]*?```|`[^`]*`|\b[a-z][\w+.-]*:\/\/\S+|<[^>]*>)/i;

/** The most Discord takes in one message. */
const MAX_CONTENT = 2_000;

/**
 * A line as Discord should get it: `@Name` for someone who has written in the
 * channel becomes a mention of them (`<@id>`), so they are pinged as they asked
 * to be (2026-12-03: `@🍂かつ🍁` went out as plain text). `names` is every name
 * they go by, lower case, to their id; an empty id is a name that pings nobody
 * (two people share it, or a character goes by it). One pass, the longest name
 * first, so "@Kas" never takes "@Kasumi"'s place and nothing is matched twice.
 * Only ASCII letters bound a name, so `ねえ@かつさん` still pings, and an e-mail
 * address never does; code and links are left as written. Cut to what Discord
 * takes, a mention never split.
 */
export function withMentions(
  text: string,
  names: ReadonlyMap<string, string>,
): { readonly text: string; readonly users: readonly string[] } {
  const users = new Set<string>();
  const alternatives = [...names.keys()]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = alternatives.length
    ? new RegExp(
        `(?<![A-Za-z0-9_.])@(${alternatives.join("|")})(?![A-Za-z0-9_])`,
        "giu",
      )
    : undefined;
  let out = pattern
    ? text
        .split(KEPT_AS_IS)
        .map((part, at) =>
          at % 2
            ? part
            : part.replace(pattern, (match: string, name: string) => {
                const id = names.get(name.toLowerCase());
                if (!id) return match;
                users.add(id);
                return `<@${id}>`;
              }),
        )
        .join("")
    : text;
  if (out.length > MAX_CONTENT) {
    let cut = MAX_CONTENT - 1;
    const open = out.lastIndexOf("<@", cut);
    if (open >= 0 && out.indexOf(">", open) >= cut) cut = open;
    out = `${out.slice(0, cut).trimEnd()}…`;
    for (const id of users) if (!out.includes(`<@${id}>`)) users.delete(id);
  }
  return { text: out, users: [...users] };
}

/**
 * Where Discord keeps a message's attached pictures, if they're ones Kazusa
 * takes.
 */
export function picturesOf(
  data: Pick<GatewayMessageCreateDispatchData, "attachments">,
): IncomingPicture[] {
  return data.attachments.flatMap((attachment) => {
    const type = attachment.content_type?.split(";")[0]?.trim();
    return type && PICTURE_TYPES.has(type)
      ? [{ url: attachment.url, contentType: type }]
      : [];
  });
}

const PICTURE_TYPES = new Set([
  "image/webp",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/avif",
]);

/**
 * A message's text as people read it: mentions by name, not by number, and a
 * reply as `@Name` up front, naming whom it answers (a character's post is a
 * webhook's, under the name it posted as).
 */
export function readable(
  data: Pick<
    GatewayMessageCreateDispatchData,
    "content" | "mentions" | "referenced_message"
  >,
): string {
  let text = data.content;
  for (const user of data.mentions) {
    const name =
      user.member?.nick ?? user.global_name ?? user.username ?? "someone";
    // A function, so a name like `$&` is put in as written, not as a pattern.
    text = text.replaceAll(`<@${user.id}>`, () => `@${name}`);
    text = text.replaceAll(`<@!${user.id}>`, () => `@${name}`);
  }
  const answered = data.referenced_message?.author;
  // A reply that is only a picture or a sticker has no words to tag.
  if (!answered || !text.trim()) return text;
  const name = data.referenced_message?.webhook_id
    ? // `webhookName`'s joiners are not part of a character's name.
      answered.username.replaceAll("\u200d", "")
    : (data.mentions.find((user) => user.id === answered.id)?.member?.nick ??
      answered.global_name ??
      answered.username);
  const tag = `@${name}`;
  const tagged =
    text.toLowerCase().startsWith(tag.toLowerCase()) &&
    !/^[A-Za-z0-9_]/.test(text.slice(tag.length));
  return tagged ? text : `${tag} ${text}`;
}

/**
 * One bot token's connection to Discord: it reads what people write in the
 * server channels it can see, and posts as any character through one webhook
 * per channel (a name and a picture per message), so a whole cast needs one
 * bot. Needs the Message Content intent and Manage Webhooks in linked
 * channels.
 */
export function discordTransport(
  token: string,
  warn: (message: string) => void = () => {},
  extensions?: {
    readonly commands: PluginCommandRuntime;
    readonly config: () => OpenClawConfig;
  },
): BridgeTransport {
  const rest = new REST({ version: "10", makeRequest }).setToken(token);
  const gateway = new WebSocketManager({ token, intents: INTENTS, rest });
  const client = new Client({ rest, gateway });
  const webhooks = new Map<string, Promise<{ id: string; token: string }>>();
  let applicationId: string | undefined;
  /**
   * Each channel's people by every name they go by, for `withMentions`: a name
   * two people go by maps to "" and pings nobody. The newest few hundred.
   */
  const people = new Map<string, Map<string, string>>();
  /** Names characters post under in each channel: never a ping. */
  const posters = new Map<string, Set<string>>();
  const remember = (
    channelId: string,
    id: string,
    names: ReadonlyArray<string | null | undefined>,
  ) => {
    const known =
      people.get(channelId) ??
      people.set(channelId, new Map<string, string>()).get(channelId)!;
    for (const raw of names) {
      const name = raw?.trim().toLowerCase();
      if (!name) continue;
      const before = known.get(name);
      known.delete(name);
      known.set(name, before === undefined || before === id ? id : "");
    }
    for (const name of known.keys()) {
      if (known.size <= MAX_PEOPLE_NAMES) break;
      known.delete(name);
    }
  };

  /** The bot's own webhook in a channel, made the first time it's needed. */
  /** Webhooks found or made, as opposed to still being looked up. */
  const found = new WeakSet<Promise<{ id: string; token: string }>>();
  /**
   * Forgets a channel's webhook so the next use looks it up again (deleted in
   * Discord), unless it is still being looked up or made: two lookups at once
   * would each make one.
   */
  const forgetWebhook = (channelId: string) => {
    const hook = webhooks.get(channelId);
    if (hook && found.has(hook)) webhooks.delete(channelId);
  };
  const webhookFor = (channelId: string) => {
    let hook = webhooks.get(channelId);
    if (!hook) {
      hook = (async () => {
        const existing = (
          await client.api.channels.getWebhooks(channelId)
        ).find(
          (candidate) =>
            candidate.application_id === applicationId && candidate.token,
        );
        const made =
          existing ??
          (await client.api.channels.createWebhook(channelId, {
            name: WEBHOOK_NAME,
          }));
        if (!made.token) throw new Error("Discord gave the webhook no token.");
        return { id: made.id, token: made.token };
      })();
      const pending = hook;
      // A failure is tried again with the next line, not kept, unless a newer
      // lookup has taken its place.
      pending.then(
        () => found.add(pending),
        () => {
          if (webhooks.get(channelId) === pending) webhooks.delete(channelId);
        },
      );
      webhooks.set(channelId, pending);
    }
    return hook;
  };

  return {
    async start(handlers: TransportHandlers) {
      // A bad token fails here, before any connection is made.
      const me = await client.api.users.getCurrent();
      const appId = (await client.api.applications.getCurrent()).id;
      applicationId = appId;
      // The bridge owns this bot's command catalog. Replacing it also retires
      // commands removed from the world on reconnect/reload. /link is reserved.
      const commands = new Map(
        (extensions?.commands.listNativeCandidates("discord") ?? [])
          .filter(
            (command) =>
              !command.requireAuth && command.name !== LINK_COMMAND.name,
          )
          .map((command) => [command.name, command]),
      );
      await client.api.applicationCommands
        .bulkOverwriteGlobalCommands(appId, [
          LINK_COMMAND,
          ...[...commands.values()].map(
            (command): RESTPostAPIChatInputApplicationCommandsJSONBody => ({
              name: command.name,
              description: command.description,
              ...(command.acceptsArgs
                ? {
                    options: [
                      {
                        type: ApplicationCommandOptionType.String,
                        name: "args",
                        description: "Command arguments",
                        required: false,
                      },
                    ],
                  }
                : {}),
            }),
          ),
        ])
        .catch((error: unknown) =>
          warn(`Bridge: couldn't register bot commands: ${String(error)}`),
        );
      client.on(GatewayDispatchEvents.InteractionCreate, ({ data }) => {
        if (
          data.type === InteractionType.ApplicationCommand &&
          data.data.name !== LINK_COMMAND.name
        ) {
          const command = commands.get(data.data.name);
          if (!command || !extensions) return;
          const option =
            "options" in data.data
              ? data.data.options?.find((given) => given.name === "args")
              : undefined;
          const args = option && "value" in option ? String(option.value) : "";
          const user = data.member?.user ?? data.user;
          if (!user) return;
          const dispatch = command.prepareDispatch(args);
          if (dispatch.kind !== "plugin") return;
          void (async () => {
            await client.api.interactions.defer(data.id, data.token);
            try {
              const result = await dispatch.execute({
                senderId: user.id,
                channel: "discord",
                isAuthorizedSender: false,
                commandBody: `/${command.name}${args ? ` ${args}` : ""}`,
                config: extensions.config(),
                from: user.id,
                to: data.channel_id,
              });
              const text = result.text || "Done.";
              for (let offset = 0; offset < text.length; offset += 2000) {
                const body = {
                  content: text.slice(offset, offset + 2000),
                  allowed_mentions: { parse: [] },
                };
                if (offset === 0)
                  await client.api.interactions.editReply(
                    appId,
                    data.token,
                    body,
                  );
                else
                  await client.api.interactions.followUp(
                    appId,
                    data.token,
                    body,
                  );
              }
            } catch (error) {
              warn(`Bridge: /${command.name} failed: ${String(error)}`);
              await client.api.interactions.editReply(appId, data.token, {
                content: "The command could not be completed.",
              });
            }
          })().catch((error: unknown) =>
            warn(`Bridge: couldn't answer /${command.name}: ${String(error)}`),
          );
          return;
        }
        if (
          data.type !== InteractionType.ApplicationCommand ||
          data.data.name !== LINK_COMMAND.name
        )
          return;
        const option =
          "options" in data.data
            ? data.data.options?.find((given) => given.name === "code")
            : undefined;
        const code = option && "value" in option ? String(option.value) : "";
        const user = data.member?.user ?? data.user;
        if (!user) return;
        void handlers
          .link(code, { id: user.id, name: user.global_name ?? user.username })
          .then((reply) =>
            client.api.interactions.reply(data.id, data.token, {
              content: reply,
              flags: MessageFlags.Ephemeral,
            }),
          )
          .catch((error: unknown) => {
            warn(`Bridge: couldn't answer /link: ${String(error)}`);
          });
      });
      client.on(GatewayDispatchEvents.MessageCreate, ({ data }) => {
        // Our own posts come back as webhook messages; other bots are skipped.
        if (data.webhook_id || data.author.bot) return;
        if (!data.guild_id) {
          // A direct message: only a link code means anything here.
          const code = LINK_CODE.exec(data.content)?.[1];
          if (!code) return;
          void handlers
            .link(code, {
              id: data.author.id,
              name: data.author.global_name ?? data.author.username,
            })
            .then((reply) =>
              client.api.channels.createMessage(data.channel_id, {
                content: reply,
              }),
            )
            .catch((error: unknown) => {
              warn(`Bridge: couldn't answer a link code: ${String(error)}`);
            });
          return;
        }
        remember(data.channel_id, data.author.id, [
          data.member?.nick,
          data.author.global_name,
          data.author.username,
        ]);
        for (const user of data.mentions)
          remember(data.channel_id, user.id, [
            user.member?.nick,
            user.global_name,
            user.username,
          ]);
        handlers.line({
          channelId: data.channel_id,
          messageId: data.id,
          author: {
            id: data.author.id,
            name:
              data.member?.nick ??
              data.author.global_name ??
              data.author.username,
          },
          text: readable(data),
          pictures: picturesOf(data),
        });
      });
      // An emitter's unheard error is thrown; a connection's is only told.
      gateway.on(WebSocketShardEvents.Error, (error) => {
        warn(`Bridge: Discord connection: ${String(error)}`);
      });
      let refusal: string | undefined;
      let started = false;
      const closed = new Promise<never>((_, reject) => {
        gateway.on(WebSocketShardEvents.Closed, (code) => {
          refusal = REFUSALS[code];
          if (!refusal) return;
          // After start-up the connection was working: it ends now.
          if (started) handlers.lost(refusal);
          else reject(new Error(refusal));
        });
      });
      const ready = new Promise<void>((resolve) =>
        gateway.on(WebSocketShardEvents.Ready, () => resolve()),
      );
      const connecting = gateway.connect().then(() => ready);
      // Whichever loses the race below still settles; a rejection nobody
      // hears stops the whole Gateway (OpenClaw exits on one).
      closed.catch(() => {});
      connecting.catch(() => {});
      try {
        await Promise.race([connecting, closed]);
        started = true;
      } catch (error) {
        // A refused connection also fails `connect()`, with Discord's words.
        throw refusal ? new Error(refusal) : error;
      }
      return { name: me.global_name ?? me.username };
    },
    async post(channelId, line) {
      const execute = async () => {
        const hook = await webhookFor(channelId);
        const own =
          posters.get(channelId) ??
          posters.set(channelId, new Set()).get(channelId)!;
        own.add(line.name.trim().toLowerCase());
        // A person who shares a character's name isn't pinged when characters
        // name each other: those names are matched, and ping nobody.
        const { text, users } = withMentions(
          line.text,
          new Map([
            ...(people.get(channelId) ?? []),
            ...[...own].map((name) => [name, ""] as const),
          ]),
        );
        await client.api.webhooks.execute(hook.id, hook.token, {
          // Answered once Discord has kept the message, so a line it didn't
          // keep fails here rather than passing for posted.
          wait: true,
          ...(text ? { content: text } : {}),
          ...(line.file
            ? {
                files: [line.file],
              }
            : {}),
          username: webhookName(line.name),
          ...(line.avatarUrl ? { avatar_url: line.avatarUrl } : {}),
          // A character pings only who it names, never @everyone or a role.
          allowed_mentions: { parse: [], users: users.slice(0, 100) },
        });
      };
      try {
        await execute();
      } catch (error) {
        // The webhook was deleted or reset in Discord: make it again, once.
        const status = statusOf(error);
        if (status !== 404 && status !== 401) throw error;
        forgetWebhook(channelId);
        await execute();
      }
    },
    async typing(channelId) {
      await client.api.channels.showTyping(channelId);
    },
    async remove(channelId, messageId) {
      try {
        await client.api.channels.deleteMessage(channelId, messageId);
      } catch (error) {
        // Gone already: what was wanted.
        if (statusOf(error) === 404) return;
        throw statusOf(error) === 403 ? new MissingPermission() : error;
      }
    },
    async markUndelivered(line, reason) {
      await client.api.channels
        .addMessageReaction(line.channelId, line.messageId, UNDELIVERED)
        .catch((error: unknown) => {
          warn(`Bridge: couldn't mark a message undelivered: ${String(error)}`);
        });
      if (!reason) return;
      // Told to them alone; someone who allows no direct messages isn't.
      await client.api.users
        .createDM(line.author.id)
        .then((dm) =>
          client.api.channels.createMessage(dm.id, { content: reason }),
        )
        .catch(() => {});
    },
    async check(channelId) {
      let channel;
      try {
        channel = await client.api.channels.get(channelId);
      } catch (error) {
        const status = statusOf(error);
        if (status === 404)
          return {
            problem:
              "There's no channel with this ID, or the bot isn't in its server.",
          };
        if (status === 403)
          return {
            problem:
              "The bot can't see this channel, so nothing written there reaches the group. In Discord, allow it View Channel and Read Message History in the channel's permissions.",
          };
        throw error;
      }
      const guildId = "guild_id" in channel ? channel.guild_id : undefined;
      const server = guildId
        ? await client.api.guilds
            .get(guildId)
            .then((guild) => guild.name)
            .catch(() => undefined)
        : undefined;
      const found = {
        ...(channel.name ? { name: channel.name } : {}),
        ...(server ? { server } : {}),
      };
      if (
        channel.type !== ChannelType.GuildText &&
        channel.type !== ChannelType.GuildAnnouncement
      )
        return {
          ...found,
          problem: "Only a server's text channel can be linked.",
        };
      // Looked up afresh: a webhook deleted in Discord is made again.
      forgetWebhook(channelId);
      try {
        await webhookFor(channelId);
      } catch (error) {
        if (statusOf(error) === 403)
          return {
            ...found,
            problem:
              "The bot can't post as characters here. In Discord, allow it Manage Webhooks in the channel's permissions.",
          };
        throw error;
      }
      return found;
    },
    async stop() {
      client.removeAllListeners();
      await gateway.destroy();
    },
  };
}
