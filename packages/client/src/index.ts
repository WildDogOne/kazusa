import { z } from "zod";
import { StatsStreamEventSchema } from "./stats.ts";
export * from "./access.ts";
export * from "./wiki-editor.ts";
import {
  WikiGroupSchema,
  WikiIdSchema,
  WikiKindSchema,
} from "./wiki-editor.ts";
export * from "./custom-model.ts";
export * from "./picture-names.ts";
export * from "./saves.ts";
export * from "./speech.ts";
export * from "./stats.ts";
export * from "./typos.ts";

/* ========================================================================== */
/* Core Entities & Wire Schemas                                               */
/* ========================================================================== */

export const AgentSchema = z.object({
  id: z.string(),
  name: z.string(),
  avatarUrl: z.string().optional(),
});
export type Agent = z.infer<typeof AgentSchema>;

/** `huddle`: a face-to-face conversation at a place; it ends when all leave. */
export const ChatTypeSchema = z.enum(["direct", "group", "huddle"]);
export type ChatType = z.infer<typeof ChatTypeSchema>;

/** A line's face (§6.3): a portrait's name in the speaker's set. */
export const FaceSchema = z.object({ name: z.string() });
export type Face = z.infer<typeof FaceSchema>;

export const ChatMessageSchema = z.object({
  id: z.string(),
  requestId: z.string(),
  sequence: z.number(),
  senderId: z.string(),
  senderName: z.string(),
  /**
   * Plain text; for an action, what the sender does (render as done); for a
   * sticker, what it shows, as everyone in the chat reads it (its alt text);
   * for a picture, its description, all that characters ever see of it.
   */
  text: z.string(),
  /**
   * Absent: speech. An action is done where the sender is, in third person. A
   * sticker is a picture from a character's own set, shown without a bubble. A
   * picture is one a person sent (`POST /kazusa/sent-picture/send`). A voice
   * message is one a character said into their phone: `text` is what they say.
   */
  type: z.enum(["speech", "action", "sticker", "picture", "voice"]).optional(),
  /** Stickers only: its name in the sender's set and where to load it. */
  sticker: z.object({ name: z.string(), url: z.string() }).optional(),
  /** Pictures only: where to load it. */
  picture: z.object({ url: z.string() }).optional(),
  /**
   * Voice messages only: how it sounds, in the sender's words. Its audio is
   * made when it is played (`POST /kazusa/voice/speak`, `sound` as the mood).
   */
  voice: z.object({ sound: z.string().optional() }).optional(),
  /**
   * Face to face only: the face the line was said or done with, a picture's
   * name in the sender's portrait set (`[<outfit>-]<mood>`), frozen when it was
   * sent. The figure keeps it until their next line with one; a name the set
   * lacks shows that outfit's neutral face.
   */
  face: FaceSchema.optional(),
  timestamp: z.number(),
  /**
   * The stored record's real time, for lining it up with a brain trace. Only
   * history has it.
   */
  createdAt: z.number().optional(),
  /**
   * Each character it reached, and when (sim time) their brain was shown it:
   * read, in a text chat (or a later message there, as opening a chat shows
   * it); observed, face to face. One that hasn't yet has no `readAt`. Humans
   * have no receipts.
   */
  receipts: z
    .array(z.object({ id: z.string(), readAt: z.number().optional() }))
    .optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ChatSchema = z.object({
  id: z.string(),
  sessionKey: z.string(),
  type: ChatTypeSchema,
  name: z.string(),
  members: z.array(z.string()),
  /** Members who were deleted, by id, with the name they last spoke under. */
  gone: z.record(z.string(), z.string()).optional(),
  /** Huddles only: the place where the conversation is happening. */
  placeId: z.string().optional(),
  /** Groups only: anyone can join it by its address, as the owner set. */
  joinable: z.boolean().optional(),
  lastMessage: ChatMessageSchema.pick({
    text: true,
    timestamp: true,
    sequence: true,
    type: true,
  })
    .extend(
      ChatMessageSchema.pick({ senderId: true, senderName: true }).partial()
        .shape,
    )
    .optional(),
});
export type Chat = z.infer<typeof ChatSchema>;

/* ========================================================================== */
/* HTTP Endpoint Request & Response Schemas                                    */
/* ========================================================================== */

/** GET /kazusa/agents */
export const AgentsResponseSchema = z.object({
  agents: z.array(AgentSchema),
});
export type AgentsResponse = z.infer<typeof AgentsResponseSchema>;

/** Someone, by id and the name others know them by. */
export const ActorSchema = z.object({ id: z.string(), name: z.string() });
export type Actor = z.infer<typeof ActorSchema>;

/**
 * GET /kazusa/chats: those of the character the person plays, and for the
 * world's owner their console with the system agent, each from its owner's
 * side.
 */
export const ChatsResponseSchema = z.object({
  /** The person at the keyboard, outside the world. */
  operator: ActorSchema,
  /** The character they play, or `null` while watching. */
  player: ActorSchema.nullable(),
  chats: z.array(ChatSchema),
});
export type ChatsResponse = z.infer<typeof ChatsResponseSchema>;

/** GET /kazusa/messages */
export const MessagesQuerySchema = z.object({
  chatId: z.string(),
  before: z.number().nullable().optional(),
  limit: z.number().optional(),
});
export type MessagesQuery = z.infer<typeof MessagesQuerySchema>;

export const MessagesResponseSchema = z.object({
  messages: z.array(ChatMessageSchema),
  nextCursor: z.number().optional(),
  hasMore: z.boolean(),
});
export type MessagesResponse = z.infer<typeof MessagesResponseSchema>;

/**
 * GET /kazusa/observe/chats: conversations the player is not in. Read-only, so
 * there is no address to send to. `ended`: nobody is left in it (a huddle that
 * dissolved); `members` are then the people who were.
 */
export const ObservedChatSchema = ChatSchema.omit({ sessionKey: true }).extend({
  ended: z.boolean().optional(),
});
export type ObservedChat = z.infer<typeof ObservedChatSchema>;

export const ObservedChatsResponseSchema = z.object({
  chats: z.array(ObservedChatSchema),
  /** A page of text chats only: whether older ones follow, and the cursor. */
  hasMore: z.boolean().optional(),
  nextCursor: z.string().optional(),
});
export type ObservedChatsResponse = z.infer<typeof ObservedChatsResponseSchema>;

/** POST /kazusa/send */
export const SendPayloadSchema = z
  .object({
    requestId: z.string().trim().min(1),
    text: z.string().min(1),
    /** Absent: speech. Actions are kept only in huddles (face to face). */
    type: z.enum(["speech", "action"]).optional(),
    /**
     * Say it face to face where you are, as a character's `speak` does: with
     * `members`, you join the conversation they are in or they join yours (in
     * two conversations, the first named; the rest don't hear it); without,
     * your own conversation, or a new one with only you in it.
     */
    aloud: z.boolean().optional(),
    sessionKey: z.string().optional(),
    members: z.array(z.string()).optional(),
    title: z.string().nullable().optional(),
  })
  .refine(
    (data) =>
      Boolean(data.sessionKey) ||
      Boolean(data.members?.length) ||
      data.aloud === true,
    { message: "Must provide sessionKey, members, or aloud." },
  );
export type SendPayload = z.infer<typeof SendPayloadSchema>;

/**
 * POST /kazusa/sent-picture/send: a picture the person uploaded
 * (`sent-picture/upload`), into a chat as `send` addresses one. It is described
 * first by the world's picture model, and the answer is the picture message.
 * `caption`, what they wrote with it, only helps describe it: send it as its
 * own line.
 */
export const SentPictureSendPayloadSchema = z
  .object({
    /** The picture's; its caption goes as `<requestId>:caption`. */
    requestId: z.string().trim().min(1).max(100),
    /** `<hash>.<ext>`, as the upload answered. */
    picture: z.string().min(1),
    /** Said after the picture, by the same sender in the same chat. */
    caption: z.string().max(4_000).optional(),
    aloud: z.boolean().optional(),
    sessionKey: z.string().optional(),
    members: z.array(z.string()).optional(),
    title: z.string().nullable().optional(),
  })
  .refine(
    (data) =>
      Boolean(data.sessionKey) ||
      Boolean(data.members?.length) ||
      data.aloud === true,
    { message: "Must provide sessionKey, members, or aloud." },
  );
export type SentPictureSendPayload = z.infer<
  typeof SentPictureSendPayloadSchema
>;

/** POST /kazusa/sent-picture/upload: the picture's bytes, kept by their hash. */
export const SentPictureUploadResponseSchema = z.object({ id: z.string() });
export type SentPictureUploadResponse = z.infer<
  typeof SentPictureUploadResponseSchema
>;

export const SendResponseSchema = z.object({
  chatId: z.string(),
  sessionKey: z.string(),
  message: ChatMessageSchema,
  status: z.enum(["delivered", "pending"]),
});
export type SendResponse = z.infer<typeof SendResponseSchema>;

/** POST /kazusa/sent-picture/send: the picture, and its caption when it had one. */
export const SentPictureSendResponseSchema = SendResponseSchema.extend({
  caption: ChatMessageSchema.optional(),
});
export type SentPictureSendResponse = z.infer<
  typeof SentPictureSendResponseSchema
>;

/** POST /kazusa/chats/manage */
export const ManageChatPayloadSchema = z.discriminatedUnion("action", [
  z.object({
    sessionKey: z.string(),
    action: z.literal("rename"),
    title: z.string().trim().min(1),
  }),
  z.object({
    sessionKey: z.string(),
    action: z.literal("add_members"),
    members: z.array(z.string()).min(1),
  }),
  z.object({
    sessionKey: z.string(),
    action: z.literal("remove_members"),
    members: z.array(z.string()).min(1),
  }),
  z.object({
    sessionKey: z.string(),
    action: z.literal("leave"),
  }),
  /** A joinable group the played character isn't in. */
  z.object({
    sessionKey: z.string(),
    action: z.literal("join"),
  }),
]);
export type ManageChatPayload = z.infer<typeof ManageChatPayloadSchema>;

export const ManageChatResponseSchema = z.object({
  chat: ChatSchema,
});
export type ManageChatResponse = z.infer<typeof ManageChatResponseSchema>;

/**
 * POST /kazusa/chats/open: anyone who plays makes an open group nobody is in
 * yet.
 */
export const OpenGroupPayloadSchema = z.object({
  title: z.string().trim().min(1).max(160),
});
export type OpenGroupPayload = z.infer<typeof OpenGroupPayloadSchema>;
export const OpenGroupResponseSchema = z.object({ chatId: z.string() });
export type OpenGroupResponse = z.infer<typeof OpenGroupResponseSchema>;

/** GET /kazusa/friends: who a character can text, and requests not answered. */
export const FriendsQuerySchema = z.object({ character: z.string().min(1) });
export const FriendsResponseSchema = z.object({
  friends: z.array(z.string()),
  /** Asked them. */
  incoming: z.array(z.string()),
  /** They asked. */
  outgoing: z.array(z.string()),
  /** Who they start as friends with, whatever came of it in play. */
  starting: z.array(z.string()),
  /** Who play has a say on, so how they start no longer changes them now. */
  settled: z.array(z.string()),
  /** Who was a friend until one of them ended it. */
  ended: z.array(z.string()),
});
export type FriendsResponse = z.infer<typeof FriendsResponseSchema>;

/**
 * POST /kazusa/friends/manage, as whoever is played: `add` asks, or says yes to
 * someone who asked; `delete` ends it, or turns a request down.
 */
export const ManageFriendPayloadSchema = z.object({
  action: z.enum(["add", "delete"]),
  who: z.string().min(1),
  message: z.string().trim().max(200).optional(),
});
export type ManageFriendPayload = z.infer<typeof ManageFriendPayloadSchema>;
export const ManageFriendResponseSchema = z.object({
  change: z.enum([
    "asked",
    "accepted",
    "already-friends",
    "already-asked",
    "deleted",
    "declined",
    "withdrawn",
    "not-friends",
  ]),
});
export type ManageFriendResponse = z.infer<typeof ManageFriendResponseSchema>;

/** POST /kazusa/friends/start: whether two characters start as friends. */
export const StartingFriendsPayloadSchema = z.object({
  pair: z
    .tuple([z.string().min(1), z.string().min(1)])
    .refine(([a, b]) => a !== b),
  friends: z.boolean(),
});
export type StartingFriendsPayload = z.infer<
  typeof StartingFriendsPayloadSchema
>;

/** POST /kazusa/chats/settings: the owner's settings for a group. */
export const ChatSettingsPayloadSchema = z.object({
  chatId: z.string().min(1),
  joinable: z.boolean(),
});
export type ChatSettingsPayload = z.infer<typeof ChatSettingsPayloadSchema>;

/* -------------------------------------------------------------- bridges */

/** Where a platform connection stands. */
export const BridgeStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("off") }),
  z.object({ state: z.literal("connecting") }),
  /** `name`: the bot's, as Discord shows it. */
  z.object({ state: z.literal("connected"), name: z.string() }),
  z.object({ state: z.literal("failed"), error: z.string() }),
]);
export type BridgeStatus = z.infer<typeof BridgeStatusSchema>;

/** A group linked to a channel on another platform. */
export const BridgeLinkEntrySchema = z.object({
  chatId: z.string(),
  platform: z.literal("discord"),
  channelId: z.string(),
  /** The channel's name, without the `#`, as the bot last found it. */
  channelName: z.string().optional(),
  /** The server it is in. */
  server: z.string().optional(),
  /** What stops it working (the bot can't see the channel, say), in plain words. */
  problem: z.string().optional(),
});
export type BridgeLinkEntry = z.infer<typeof BridgeLinkEntrySchema>;

/** GET /kazusa/bridges: owner only. The token itself is never sent back. */
export const BridgesResponseSchema = z.object({
  discord: z.object({ hasToken: z.boolean(), status: BridgeStatusSchema }),
  links: z.array(BridgeLinkEntrySchema),
});
export type BridgesResponse = z.infer<typeof BridgesResponseSchema>;

/**
 * GET /kazusa/bridges/account: the person's own Discord account, for anyone who
 * plays. What they write in a linked channel is said by whoever they play.
 */
export const BridgeAccountResponseSchema = z.object({
  account: z.object({ name: z.string(), linkedAt: z.number() }).nullable(),
  /** The connected bot's name, to send a code to; null with none connected. */
  bot: z.string().nullable(),
});
export type BridgeAccountResponse = z.infer<typeof BridgeAccountResponseSchema>;

/** POST /kazusa/bridges/account/code: a code to link with, for ten minutes. */
export const BridgeLinkCodeResponseSchema = z.object({
  code: z.string(),
  until: z.number(),
});
export type BridgeLinkCodeResponse = z.infer<
  typeof BridgeLinkCodeResponseSchema
>;

/** POST /kazusa/bridges/token: the bot's token, or null to disconnect. */
export const BridgeTokenPayloadSchema = z.object({
  token: z.string().trim().min(1).max(200).nullable(),
});
export type BridgeTokenPayload = z.infer<typeof BridgeTokenPayloadSchema>;

/** POST /kazusa/bridges/link: a group's Discord channel, or null to unlink. */
export const BridgeLinkPayloadSchema = z.object({
  chatId: z.string().min(1),
  channelId: z
    .string()
    .trim()
    .regex(/^\d{1,24}$/, "A Discord channel id is a number.")
    .nullable(),
});
export type BridgeLinkPayload = z.infer<typeof BridgeLinkPayloadSchema>;

/** POST /kazusa/typing */
export const TypingPayloadSchema = z.object({
  sessionKey: z.string(),
  isTyping: z.boolean(),
});
export type TypingPayload = z.infer<typeof TypingPayloadSchema>;

/* ========================================================================== */
/* Realtime Server-Sent Events (GET /kazusa/events)                           */
/* ========================================================================== */

export const TypingStreamEventSchema = z.object({
  type: z.literal("typing"),
  chatId: z.string(),
  senderId: z.string(),
  senderName: z.string(),
  isTyping: z.boolean(),
  /** Typed into a chat, or said aloud face to face. */
  mode: z.enum(["typing", "speaking"]),
  /** What they are composing in a chat is a voice message. */
  recording: z.boolean().optional(),
  /** A person's own signal lapses unless renewed; a character's is cleared. */
  expiresAt: z.number().optional(),
  /**
   * The line being said and when (sim-time ms), present only while a line is
   * said aloud (`mode: "speaking"`, `isTyping: true`): clients reveal it across
   * `from..until` (`sayingOf`). The message still commits once it has been
   * said; a cut-off commits what was heard (`cutOff`). Never on a typed
   * message. `face`, the line's (as its message will carry it), so the figure
   * shows it as the line starts.
   */
  speech: z
    .object({
      text: z.string(),
      face: FaceSchema.optional(),
      from: z.number(),
      until: z.number(),
    })
    .optional(),
});
export type TypingStreamEvent = z.infer<typeof TypingStreamEventSchema>;

export const MessageStreamEventSchema = z.object({
  type: z.literal("message"),
  chatId: z.string(),
  message: ChatMessageSchema,
});
export type MessageStreamEvent = z.infer<typeof MessageStreamEventSchema>;

/** A character read these messages (and every earlier one of theirs here). */
export const ReadStreamEventSchema = z.object({
  type: z.literal("read"),
  chatId: z.string(),
  readerId: z.string(),
  /** Sim time. */
  readAt: z.number(),
  messageIds: z.array(z.string()),
});
export type ReadStreamEvent = z.infer<typeof ReadStreamEventSchema>;

export const ConnectedEventSchema = z.object({
  type: z.literal("connected"),
  typing: z.array(TypingStreamEventSchema),
});
export type ConnectedEvent = z.infer<typeof ConnectedEventSchema>;

export const ChatsStreamEventSchema = z.object({
  type: z.literal("chats"),
  /** The chat that was made, renamed, or joined or left. */
  chatId: z.string(),
});
export type ChatsStreamEvent = z.infer<typeof ChatsStreamEventSchema>;

export const ChatStreamEventSchema = z.discriminatedUnion("type", [
  MessageStreamEventSchema,
  TypingStreamEventSchema,
  ReadStreamEventSchema,
  ConnectedEventSchema,
  ChatsStreamEventSchema,
]);
export type ChatStreamEvent = z.infer<typeof ChatStreamEventSchema>;

/* ========================================================================== */
/* Read model: world + clock (PROPOSED — GET /kazusa/world, POST /kazusa/clock) */
/* ========================================================================== */

/** A slice of the read model that resolves to live/unavailable on its own. */
export const DomainSchema = z.enum([
  "clock",
  "characters",
  "status",
  "chats",
  "observe",
  "timeline",
  "places",
  "location",
  "relationships",
  "attention",
  "desires",
  "stage",
  "models",
  "general",
  "wiki",
  "brain",
  "usage",
  "context",
  "simulation",
  "scene",
  "stats",
]);
export type Domain = z.infer<typeof DomainSchema>;
export const DOMAINS = DomainSchema.options;

export const CapabilitySchema = z.enum(["live", "unavailable"]);
export type Capability = z.infer<typeof CapabilitySchema>;

/** Clock anchor. Clients interpolate `simTime + (now - updatedAt) * speed`. */
/**
 * Why the world paused itself: a provider stopped serving its characters until
 * the owner acts. `credit`: out of credit or over a spending limit. `key`: it
 * rejected the key. Gone once time runs again.
 */
export const ClockHoldSchema = z.object({
  provider: z.string(),
  problem: z.enum(["credit", "key"]),
  /** Epoch-ms wall time it paused. */
  at: z.number(),
});
export type ClockHold = z.infer<typeof ClockHoldSchema>;

export const ClockStateSchema = z.object({
  /** Epoch-ms simulation time at `updatedAt`. */
  simTime: z.number(),
  /** Multiplier; 0 means paused. */
  speed: z.number().nonnegative(),
  /** Epoch-ms server wall time when this anchor was taken. */
  updatedAt: z.number(),
  /** Set while the world is paused because a provider stopped serving it. */
  hold: ClockHoldSchema.optional(),
});
export type ClockState = z.infer<typeof ClockStateSchema>;

/**
 * A word for visitors to one install of a world, like where to talk to its
 * characters: set in that install's own config (`world.visitorNote`), so the
 * world's template, and every world made from it, never carries it.
 */
export const VisitorNoteSchema = z.object({
  title: z.string().min(1).optional(),
  text: z.string().min(1),
  link: z
    .object({ label: z.string().min(1), href: z.url({ protocol: /^https?$/ }) })
    .optional(),
});
export type VisitorNote = z.infer<typeof VisitorNoteSchema>;

export const WorldMetaSchema = z.object({
  title: z.string(),
  summary: z.string().optional(),
  /** Hex color from `shared/wiki/world.md` frontmatter. */
  accent: z.string().optional(),
  visitorNote: VisitorNoteSchema.optional(),
  /**
   * The kinds of activity this world has (`taskman.categories`), in its own
   * order.
   */
  activities: z.array(z.string()).optional(),
  /**
   * Who made the world and where it lives, from the world's npm-style
   * `package.json` (`displayName` or `name`, `version`, `author`'s name,
   * `homepage`). Absent for a world without one. Shared screenshots credit it.
   */
  package: z
    .object({
      name: z.string(),
      version: z.string().optional(),
      author: z.string().optional(),
      homepage: z.string().optional(),
    })
    .optional(),
  /**
   * The creator's newer release of the world this one was made from, downloaded
   * into its repository and not yet brought in. The system agent brings it in
   * (`world_update`) when asked, so the client offers to ask them.
   */
  update: z
    .object({
      /** The creator's commit, its date and first line. */
      commit: z.string(),
      date: z.string(),
      subject: z.string().optional(),
      /** The release's version and notes, when it's a release. */
      version: z.string().optional(),
      notes: z.string().optional(),
      /** Where to read about it: the release's page. */
      url: z.string().optional(),
      /** Whether it changes code or skills the world brings. */
      changes: z.array(z.enum(["code", "skills"])).optional(),
      /** The page that explains its code and skills, once an AI reviewed them. */
      explained: z.string().optional(),
      /** The Kazusa it was published with, when it says. */
      madeWith: z.string().optional(),
    })
    .optional(),
  /**
   * The system agent, the operator's console. Absent for a visitor, and in a
   * world without one.
   */
  console: z
    .object({
      /** Who it is in its chat: the character it wears, or itself. */
      member: z.string(),
      /** Its own agent, whose brain answers there. */
      agent: z.string(),
    })
    .optional(),
  /** The character the console wears, whom nobody can play. */
  consoleFace: z.string().optional(),
});
export type WorldMeta = z.infer<typeof WorldMetaSchema>;

/**
 * A world's `package.json`: what it is, who made it and which version, in npm's
 * own fields, and everything Kazusa needs under `kazusa`, the way tools keep
 * their config in a package. Every world ships one at its root. Not wire data,
 * but the plugin and the setup guide both read it, so it is defined once,
 * here.
 */
export const WorldPluginsSchema = z.object({
  allow: z.array(z.string().trim().min(1)).optional(),
  load: z.object({ paths: z.array(z.string().trim().min(1)) }).optional(),
  entries: z
    .record(
      z.string().trim().min(1),
      z.looseObject({
        enabled: z.boolean().optional(),
        config: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .optional(),
});

/**
 * The day a new game starts on: a date (`2031-04-08`), or only its year
 * (`2031`), which leaves the day to the player's own calendar. Never the time:
 * that is always the player's.
 */
export const StartDateSchema = z
  .union([z.string().regex(/^\d{4}$/), z.iso.date()])
  // No calendar has a year 0, and the date fields can't show it.
  .refine((day) => !day.startsWith("0000"));

export const WorldPackageSchema = z.looseObject({
  /** Npm's name: a lowercase slug, and the world's lasting identity. */
  name: z.string().trim().min(1),
  /** The name people read. Not npm's own field; editors use it the same way. */
  displayName: z.string().trim().min(1).optional(),
  /**
   * Semver. A template's goes up with each release, which is how a world can
   * tell it's behind.
   */
  version: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  /** Npm's author: "Name <email> (url)", or `{ name, email, url }`. */
  author: z.union([z.string(), z.looseObject({ name: z.string() })]).optional(),
  homepage: z.string().trim().min(1).optional(),
  /** Npm's repository: where the world lives, and where its updates come from. */
  repository: z
    .union([
      z.string().trim().min(1),
      z.looseObject({
        type: z.string().optional(),
        url: z.string().trim().min(1),
      }),
    ])
    .optional(),
  private: z.boolean().optional(),
  kazusa: z.looseObject({
    /** How the setup guide lists a template, when not by its `displayName`. */
    title: z.string().optional(),
    /**
     * The picture the setup guide shows for a template: a path in its
     * repository, a PNG, JPEG, WebP or AVIF of at most 1 MB.
     */
    cover: z.string().optional(),
    /**
     * The world's display picture, square, as OpenRP shows a world's avatar: a
     * path in its repository, like `cover`. Nothing shows it yet.
     */
    avatar: z.string().optional(),
    /** Who the system agent appears as: a character's id; absent, nobody. */
    systemAgent: z.string().optional(),
    /** What characters speak and write, as a code (`zh-Hans`). */
    language: z.string().trim().min(1).optional().catch(undefined),
    /**
     * The group picked to start with: one its characters' pages name in
     * `groups`.
     */
    defaultGroup: z.string().optional(),
    /** Multiple groups whose members start active by default. */
    defaultGroups: z.array(z.string()).optional(),
    /** Individual character ids recommended to start active by default. */
    defaultCharacters: z.array(z.string()).optional(),
    /**
     * The character the setup guide picks for the person to play (they can pick
     * another, or nobody). Saved as `config.user.defaultCharacter`.
     */
    defaultUserCharacter: z.string().optional(),
    /** What the setup guide's Time step opens on; absent, the player's today. */
    defaultStartDate: StartDateSchema.optional().catch(undefined),
    /** Place ids the creator renamed, `{ "old_id": "new_id" }`, for updates. */
    renames: z.record(z.string(), z.string()).optional(),
    /**
     * The world's page at a registry, in the last release of one whose creator
     * moved it there from a repository of their own: updates come from it.
     */
    movedTo: z.string().optional(),
    /** Native plugin entries and world-relative load paths, merged at setup. */
    plugins: WorldPluginsSchema.optional(),
    /** Merged into the plugin's config when the world is set up. */
    config: z.record(z.string(), z.unknown()).default({}),
  }),
});
export type WorldPackage = z.infer<typeof WorldPackageSchema>;

/** Npm's author, either form, down to the name. */
export function authorName(author: WorldPackage["author"]): string | undefined {
  const name = (typeof author === "string" ? author : author?.name)
    ?.replace(/<[^>]*>|\([^)]*\)/g, "")
    .trim();
  return name || undefined;
}

/** GET /kazusa/world. Missing capability keys mean "unavailable". */
export const WorldResponseSchema = z.object({
  /**
   * The person at the keyboard, outside the world: whoever is asking, or its
   * owner for a visitor.
   */
  operator: ActorSchema,
  /** The character they play, or `null` while watching. */
  player: ActorSchema.nullable(),
  /** Everyone playing now, and whom. Absent for a visitor. */
  players: z
    .array(z.object({ person: ActorSchema, character: z.string() }))
    .optional(),
  serverNow: z.number(),
  clock: ClockStateSchema,
  capabilities: z.partialRecord(DomainSchema, CapabilitySchema),
  world: WorldMetaSchema,
});
export type WorldResponse = z.infer<typeof WorldResponseSchema>;

/** POST /kazusa/clock. Forward-only; observer lens only. */
export const ClockActionPayloadSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("set_speed"),
    speed: z.number().nonnegative(),
  }),
  z.object({
    action: z.literal("advance"),
    minutes: z.number().int().positive(),
  }),
]);
export type ClockActionPayload = z.infer<typeof ClockActionPayloadSchema>;

export const ClockResponseSchema = z.object({ clock: ClockStateSchema });
export type ClockResponse = z.infer<typeof ClockResponseSchema>;

/* ========================================================================== */
/* Read model: milestones (GET /kazusa/milestones)                            */
/* ========================================================================== */

/**
 * Firsts in a world's life, each kept once: when they happened, never what was
 * said. Its owner's, and whoever hosts the world for them (`/status`).
 */
export const MILESTONES = [
  /** The system agent's written welcome reached the player. */
  "welcome",
  /** Someone pressed play: the clock first set running from the client. */
  "firstPlay",
  /** A character's turn first finished. */
  "firstTurn",
  /** The owner first sent a message. */
  "firstOwnerMessage",
] as const;
export type Milestone = (typeof MILESTONES)[number];

export const MilestonesResponseSchema = z.object(
  Object.fromEntries(
    MILESTONES.map((name) => [name, z.iso.datetime().nullable()]),
  ) as Record<Milestone, z.ZodNullable<z.ZodISODateTime>>,
);
export type MilestonesResponse = z.infer<typeof MilestonesResponseSchema>;

/* ========================================================================== */
/* Read model: machine (GET /kazusa/machine)                                  */
/* ========================================================================== */

/**
 * How much of one resource the world's machine uses. Memory and storage are in
 * bytes, the processor in cores; memory and processor are averages over up to
 * the last half hour.
 */
export const MachineResourceSchema = z.object({
  resource: z.enum(["memory", "storage", "processor"]),
  used: z.number().nonnegative(),
  limit: z.number().positive(),
  /** Whether it's running short, which takes half an hour to tell. */
  isLow: z.boolean(),
});
export type MachineResource = z.infer<typeof MachineResourceSchema>;

/** The worst to run out of first, without what can't be measured. */
export const MachineResponseSchema = z.object({
  resources: z.array(MachineResourceSchema),
});
export type MachineResponse = z.infer<typeof MachineResponseSchema>;

/* ========================================================================== */
/* Read model: models (GET /kazusa/models, POST /kazusa/model|thinking)       */
/* ========================================================================== */

/** `provider/model`, as OpenClaw writes model refs. */
export const ModelRefSchema = z.string().regex(/^[^/\s]+\/\S+$/);

/**
 * OpenClaw's reasoning ladder (`/think`), without `ultra`: that is a harness
 * mode (planning, sub-agents), not how hard the model reasons.
 */
export const ThinkingLevelSchema = z.enum([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "adaptive",
  "max",
]);
export type ThinkingLevel = z.infer<typeof ThinkingLevelSchema>;

/**
 * A level a model accepts; `label` is the provider's word (Z.AI calls `low`
 * "on").
 */
export const ThinkingOptionSchema = z.object({
  id: ThinkingLevelSchema,
  label: z.string(),
});
export type ThinkingOption = z.infer<typeof ThinkingOptionSchema>;

/** One model from the Gateway's catalog (`models.list`). */
export const ModelOptionSchema = z.object({
  ref: ModelRefSchema,
  provider: z.string(),
  id: z.string(),
  name: z.string(),
  /** Display name from `agents.defaults.models`. */
  alias: z.string().optional(),
  /** False when the provider has no working credentials right now. */
  available: z.boolean(),
  unavailableReason: z
    .enum(["missing-auth", "auth-failed", "cooldown"])
    .optional(),
  contextWindow: z.number().int().optional(),
  reasoning: z.boolean().optional(),
  /** Levels this model accepts, weakest first. Empty: it can't be tuned. */
  thinkingLevels: z.array(ThinkingOptionSchema),
  /** What the model runs at when no level is configured. */
  thinkingDefault: ThinkingLevelSchema.optional(),
});
export type ModelOption = z.infer<typeof ModelOptionSchema>;

export const ModelProviderStatusSchema = z.object({
  provider: z.string(),
  status: z.enum(["ready", "auth-rejected", "unavailable"]),
});
export type ModelProviderStatus = z.infer<typeof ModelProviderStatusSchema>;

/** Sparse choices for one scope; absent fields inherit their defaults. */
export const ModelOverridesSchema = z.object({
  model: ModelRefSchema.optional(),
  thinking: ThinkingLevelSchema.optional(),
});
export type ModelOverrides = z.infer<typeof ModelOverridesSchema>;

/** GET /kazusa/models. Optional `agentId`; `refresh=1` refreshes the catalog. */
export const ModelsResponseSchema = z.object({
  /** Absent: world defaults. Present: this agent's effective selection. */
  agentId: z.string().optional(),
  /** Only the agent's explicit choices, before world defaults are applied. */
  overrides: ModelOverridesSchema.optional(),
  /**
   * The effective primary: agent choice, then world choice, then `configured`.
   * Kazusa applies it per turn, not through `openclaw.json`.
   */
  current: ModelRefSchema.optional(),
  /**
   * What runs until a model is picked: an agent's own model in `openclaw.json`,
   * else the world's starting model (the first of Kazusa's `models.chat` a
   * provider with a key serves), else the configured primary.
   */
  configured: ModelRefSchema.optional(),
  /**
   * The effective reasoning choice: agent, then world. Absent: OpenClaw's
   * default. A level the model lacks is remapped by OpenClaw to the nearest one
   * it has.
   */
  thinking: ThinkingLevelSchema.optional(),
  models: z.array(ModelOptionSchema),
  providers: z.array(ModelProviderStatusSchema),
});
export type ModelsResponse = z.infer<typeof ModelsResponseSchema>;

/**
 * Where a provider's key comes from. `profile`: the OpenClaw auth profile
 * Kazusa saves a pasted key in. `env`: an environment variable (the world's
 * `.state/.env`, read at Gateway start). `config`: anything written into
 * `openclaw.json` by hand. `none`: no key Kazusa can see.
 */
export const ProviderKeySourceSchema = z.enum([
  "profile",
  "env",
  "config",
  "none",
]);
export type ProviderKeySource = z.infer<typeof ProviderKeySourceSchema>;

/**
 * The provider ids a player's own providers take, first free first. Fixed,
 * because OpenClaw only asks for models of ids a plugin's manifest declares
 * (`plugins/custom-providers/openclaw.plugin.json`, which lists the same
 * ones).
 */
export const CUSTOM_PROVIDER_IDS: readonly string[] = Array.from(
  { length: 8 },
  (_, index) => `custom-${index + 1}`,
);

/**
 * One model on a player's own provider. `use` is the API it answers: `chat`,
 * `memory` (`/embeddings`) or `decision` (`/systemone`, TypeSafe's, which Kev
 * serves too).
 */
export const CustomModelSchema = z.object({
  id: z.string().trim().regex(/^\S+$/, "A model id has no spaces.").max(200),
  name: z.string().trim().min(1).max(100),
  use: z.enum(["chat", "memory", "decision"]),
  /** Tokens it reads at once; absent, OpenClaw estimates. */
  contextWindow: z.number().int().positive().optional(),
  pictures: z.boolean().optional(),
  reasoning: z.boolean().optional(),
});
export type CustomModel = z.infer<typeof CustomModelSchema>;

export const ProviderSummarySchema = z.object({
  /** OpenClaw's provider id, as in model refs (`openrouter/...`). */
  id: z.string(),
  label: z.string(),
  /** Where to create a key; for a `local` provider, where to download it. */
  keysUrl: z.string().url().optional(),
  /** The environment variable it reads when no profile holds a key. */
  keyName: z.string(),
  key: ProviderKeySourceSchema,
  /** A server on the user's own computer, which connects without a key. */
  local: z.boolean().optional(),
  /** Where Kazusa reaches it, for one whose address can change. */
  address: z.string().optional(),
  /** Where it is when no address is set. */
  defaultAddress: z.string().optional(),
  /** It only speaks lines: its models are voice models. */
  speech: z.boolean().optional(),
  /** One the player added: its model list, and whether it has a key. */
  custom: z
    .object({ models: z.array(CustomModelSchema), keyed: z.boolean() })
    .optional(),
});
export type ProviderSummary = z.infer<typeof ProviderSummarySchema>;

/** GET /kazusa/providers: every provider this Gateway can use, alphabetical. */
export const ProvidersResponseSchema = z.object({
  providers: z.array(ProviderSummarySchema),
  /**
   * Whether the world pauses itself when a provider runs out of credit or
   * rejects its key (on unless turned off).
   */
  pauseOnProblem: z.boolean(),
});
export type ProvidersResponse = z.infer<typeof ProvidersResponseSchema>;

/** POST /kazusa/providers/pause: turns pausing on a provider problem on or off. */
export const ProviderPausePayloadSchema = z.object({
  enabled: z.boolean(),
});
export type ProviderPausePayload = z.infer<typeof ProviderPausePayloadSchema>;

/**
 * POST /kazusa/providers/key. Saves `key` as the provider's auth profile, so
 * nothing in `openclaw.json` changes and nothing reloads. Answers with the
 * provider; its models need a catalog refresh. A `local` provider may leave
 * `key` out.
 */
export const ProviderKeyPayloadSchema = z.object({
  provider: z.string().min(1),
  key: z.string().trim().optional(),
  /**
   * Where it runs, for one with a `defaultAddress`; empty goes back to that.
   * Absent keeps the address it has.
   */
  address: z.string().trim().max(500).optional(),
});
export type ProviderKeyPayload = z.infer<typeof ProviderKeyPayloadSchema>;

/** How many models one provider of a player's own holds. */
export const CUSTOM_MODELS_MAX = 500;

/**
 * POST /kazusa/providers/custom. Adds an OpenAI-compatible provider, or changes
 * the one `provider` names. Answers with it.
 */
export const CustomProviderPayloadSchema = z.object({
  provider: z.string().optional(),
  label: z.string().trim().min(1).max(60),
  /** Its base URL, as `https://api.example.com/v1`. */
  address: z.string().trim().min(1).max(500),
  /** Absent keeps the key it has; a server may need none. */
  key: z.string().trim().optional(),
  models: z.array(CustomModelSchema).min(1).max(CUSTOM_MODELS_MAX),
});
export type CustomProviderPayload = z.infer<typeof CustomProviderPayloadSchema>;

/** POST /kazusa/providers/custom/models. Asks an address what it serves. */
export const CustomModelsPayloadSchema = CustomProviderPayloadSchema.pick({
  provider: true,
  address: true,
  key: true,
});
export type CustomModelsPayload = z.infer<typeof CustomModelsPayloadSchema>;

export const CustomModelsResponseSchema = z.object({
  /** The base URL that answered, with `/v1` added when it was missing. */
  address: z.string(),
  /** Empty when it answers but lists nothing: its ids can still be typed. */
  models: z.array(CustomModelSchema),
});
export type CustomModelsResponse = z.infer<typeof CustomModelsResponseSchema>;

/**
 * POST /kazusa/providers/remove. Forgets the key Kazusa saved, and only that; a
 * player's own provider goes with it.
 */
export const ProviderRemovePayloadSchema = z.object({
  provider: z.string().min(1),
});
export type ProviderRemovePayload = z.infer<typeof ProviderRemovePayloadSchema>;

/**
 * Model providers that take one pasted API key (or none, for a server on this
 * computer), from OpenClaw's bundled plugins, the official
 * `@openclaw/*-provider` packages this app ships, and OpenRP's own. Settings
 * and the setup guide both list from it. Ids, plugins and variables come from
 * each plugin's manifest (`providerAuthChoices`, `setup.providers[].envVars`);
 * a provider shows only when its plugin is allowed in `openclaw.json`.
 * Alphabetical by label.
 */
export interface ProviderEntry {
  /** OpenClaw's provider id, as in model refs. */
  readonly id: string;
  readonly plugin: string;
  readonly label: string;
  readonly keysUrl?: string;
  /**
   * A server on the user's own computer, found at its usual port, that needs no
   * key. Any saved key turns its model discovery on, and none is sent to a
   * server at a local address.
   */
  readonly local?: boolean;
  /**
   * Where it is unless someone says otherwise; its address can then change in
   * Settings, with the key.
   */
  readonly address?: string;
  /** It only speaks lines (`voices/`), so it has no chat models. */
  readonly speech?: boolean;
  /** The variable OpenClaw reads first when no auth profile holds a key. */
  readonly keyName: string;
  /** Every variable the plugin reads a key from, `keyName` included. */
  readonly envVars: readonly string[];
}

const entry = (
  id: string,
  label: string,
  rest: Partial<ProviderEntry> & { readonly keyName: string },
): ProviderEntry => ({
  id,
  plugin: id,
  label,
  envVars: [rest.keyName],
  ...rest,
});

export const PROVIDERS: readonly ProviderEntry[] = [
  entry("anthropic", "Anthropic", {
    keysUrl: "https://console.anthropic.com/settings/keys",
    keyName: "ANTHROPIC_API_KEY",
  }),
  entry("byteplus", "BytePlus", {
    keyName: "BYTEPLUS_API_KEY",
  }),
  entry("cerebras", "Cerebras", {
    keysUrl: "https://cloud.cerebras.ai",
    keyName: "CEREBRAS_API_KEY",
  }),
  entry("chutes", "Chutes", {
    keysUrl: "https://chutes.ai/app/settings/api-keys",
    keyName: "CHUTES_API_KEY",
  }),
  entry("deepinfra", "DeepInfra", {
    keysUrl: "https://deepinfra.com/dash/api_keys",
    keyName: "DEEPINFRA_API_KEY",
  }),
  entry("deepseek", "DeepSeek", {
    keysUrl: "https://platform.deepseek.com/api_keys",
    keyName: "DEEPSEEK_API_KEY",
  }),
  entry("fireworks", "Fireworks", {
    keysUrl: "https://fireworks.ai/account/api-keys",
    keyName: "FIREWORKS_API_KEY",
  }),
  entry("google", "Google Gemini", {
    keysUrl: "https://aistudio.google.com/apikey",
    keyName: "GEMINI_API_KEY",
    envVars: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  }),
  entry("groq", "Groq", {
    keysUrl: "https://console.groq.com/keys",
    keyName: "GROQ_API_KEY",
  }),
  entry("huggingface", "Hugging Face", {
    keysUrl: "https://huggingface.co/settings/tokens",
    keyName: "HF_TOKEN",
    envVars: ["HUGGINGFACE_HUB_TOKEN", "HF_TOKEN"],
  }),
  entry("litellm", "LiteLLM", {
    keyName: "LITELLM_API_KEY",
    address: "http://localhost:4000",
  }),
  entry("elevenlabs", "ElevenLabs", {
    keysUrl: "https://elevenlabs.io/app/settings/api-keys",
    keyName: "ELEVENLABS_API_KEY",
    envVars: ["ELEVENLABS_API_KEY", "XI_API_KEY"],
    speech: true,
  }),
  entry("lmstudio", "LM Studio", {
    keysUrl: "https://lmstudio.ai/download",
    keyName: "LM_API_TOKEN",
    local: true,
    address: "http://localhost:1234",
  }),
  entry("mistral", "Mistral AI", {
    keysUrl: "https://console.mistral.ai/api-keys",
    keyName: "MISTRAL_API_KEY",
  }),
  entry("moonshot", "Moonshot AI", {
    keysUrl: "https://platform.kimi.ai",
    keyName: "MOONSHOT_API_KEY",
    envVars: ["MOONSHOT_API_KEY", "KIMI_API_KEY"],
  }),
  entry("novita", "Novita AI", {
    keysUrl: "https://novita.ai/settings/key-management",
    keyName: "NOVITA_API_KEY",
  }),
  entry("nvidia", "NVIDIA", {
    keysUrl: "https://build.nvidia.com/settings/api-keys",
    keyName: "NVIDIA_API_KEY",
  }),
  entry("ollama", "Ollama", {
    keysUrl: "https://ollama.com/download",
    keyName: "OLLAMA_API_KEY",
    local: true,
    address: "http://127.0.0.1:11434",
  }),
  entry("ollama-cloud", "Ollama Cloud", {
    plugin: "ollama",
    keysUrl: "https://ollama.com/settings/keys",
    keyName: "OLLAMA_API_KEY",
  }),
  entry("openai", "OpenAI", {
    keysUrl: "https://platform.openai.com/api-keys",
    keyName: "OPENAI_API_KEY",
  }),
  entry("opencode-go", "OpenCode", {
    keyName: "OPENCODE_API_KEY",
    envVars: ["OPENCODE_API_KEY", "OPENCODE_ZEN_API_KEY"],
  }),
  entry("openrouter", "OpenRouter", {
    keysUrl: "https://openrouter.ai/keys",
    keyName: "OPENROUTER_API_KEY",
  }),
  entry("openrp", "OpenRP", {
    keysUrl: "https://openrp.ai/settings/api-keys",
    keyName: "OPENRP_API_KEY",
  }),
  entry("qwen", "Qwen Cloud", {
    keysUrl: "https://home.qwencloud.com/api-keys",
    keyName: "QWEN_API_KEY",
    envVars: ["QWEN_API_KEY", "MODELSTUDIO_API_KEY", "DASHSCOPE_API_KEY"],
  }),
  entry("speechcpp", "speech.cpp", {
    plugin: "kazusa",
    keyName: "SPEECHCPP_API_KEY",
    // Kazusa speaks to it itself (`voices/speech-cpp.ts`).
    envVars: [],
    local: true,
    address: "http://127.0.0.1:8080",
    speech: true,
  }),
  entry("synthetic", "Synthetic", {
    keyName: "SYNTHETIC_API_KEY",
  }),
  entry("typesafe", "TypeSafe", {
    plugin: "kazusa",
    keyName: "TYPESAFE_API_KEY",
    // Only Kazusa's Jev calls it, and it reads the auth profile alone.
    envVars: [],
  }),
  entry("together", "Together AI", {
    keysUrl: "https://api.together.ai/settings/api-keys",
    keyName: "TOGETHER_API_KEY",
  }),
  entry("venice", "Venice AI", {
    keysUrl: "https://venice.ai/settings/api",
    keyName: "VENICE_API_KEY",
  }),
  entry("volcengine", "Volcano Engine", {
    keyName: "VOLCANO_ENGINE_API_KEY",
  }),
  entry("xai", "xAI", {
    keysUrl: "https://console.x.ai",
    keyName: "XAI_API_KEY",
  }),
  entry("zai", "Z.AI", {
    keysUrl: "https://z.ai/manage-apikey/apikey-list",
    keyName: "ZAI_API_KEY",
    envVars: ["ZAI_API_KEY", "Z_AI_API_KEY"],
  }),
];

/**
 * One choice for a model role other than chat: the same model through two
 * providers is two choices, picked by whose key pays for it.
 */
export const RoleModelOptionSchema = z.object({
  /** `provider/model`. */
  ref: z.string(),
  provider: z.string(),
  name: z.string(),
  available: z.boolean(),
  unavailableReason: z.enum(["missing-auth"]).optional(),
});
export type RoleModelOption = z.infer<typeof RoleModelOptionSchema>;

/**
 * GET /kazusa/models/decision: who runs Jev, which judges what reaches a
 * character. Kept in Kazusa's selection, not `openclaw.json`.
 */
export const DecisionModelsResponseSchema = z.object({
  /** Absent when none is picked: characters then react to everything. */
  current: z.string().optional(),
  options: z.array(RoleModelOptionSchema),
});
export type DecisionModelsResponse = z.infer<
  typeof DecisionModelsResponseSchema
>;

/**
 * A model role's pick of no model at all, in a select payload's `ref` and in
 * Kazusa's selection: no decisions, memory search by keywords, no pictures, no
 * voices.
 */
export const MODEL_OFF = "off";

/** POST /kazusa/models/decision/select. `MODEL_OFF` picks none. */
export const DecisionModelSelectPayloadSchema = z.object({
  ref: z.string().min(1),
});
export type DecisionModelSelectPayload = z.infer<
  typeof DecisionModelSelectPayloadSchema
>;

/**
 * GET /kazusa/models/picture: who describes the pictures people send, among the
 * catalog's models that take pictures. Without `current`, nobody can send one.
 * Kept in Kazusa's selection, not `openclaw.json`.
 */
export const PictureModelsResponseSchema = z.object({
  current: z.string().optional(),
  /**
   * What runs unpicked: the first of `models.picture` served, else the chat
   * model if it takes pictures.
   */
  configured: z.string().optional(),
  options: z.array(RoleModelOptionSchema),
});
export type PictureModelsResponse = z.infer<typeof PictureModelsResponseSchema>;

/**
 * POST /kazusa/models/picture/select. `null` goes back to `configured`;
 * `MODEL_OFF` picks none, so nobody can send a picture.
 */
export const PictureModelSelectPayloadSchema = z.object({
  ref: z.string().min(1).nullable(),
});
export type PictureModelSelectPayload = z.infer<
  typeof PictureModelSelectPayloadSchema
>;

/** A voice a voice model offers, by its id at the provider or server. */
export const VoiceOptionSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** `ja-JP`, `zh-CN`, … when the provider says. */
  language: z.string().optional(),
  description: z.string().optional(),
});
export type VoiceOption = z.infer<typeof VoiceOptionSchema>;

/**
 * A model that speaks lines: a hosted provider's (OpenClaw's speech providers,
 * with the provider's key) or one speech.cpp serves. A voice is any of three
 * things, and these say which the model takes, as a chat model's say whether it
 * sees pictures: what it can do is what its provider or server says of it.
 */
export const VoiceModelOptionSchema = RoleModelOptionSchema.extend({
  /** The languages it speaks; absent when its server doesn't say. */
  languages: z.array(z.string()).optional(),
  /** It speaks in its provider's voices, picked by id. */
  presets: z.boolean(),
  /** It takes a recording as a voice. */
  clone: z.boolean(),
  /** It makes a voice from words. */
  describe: z.boolean(),
  /**
   * Where its voices are found and heard for free, on its provider's site; a
   * voice's id from there can be picked (`voice/pick`).
   */
  library: z.string().url().optional(),
  /**
   * Where a character's voice on it is kept, when not its provider: a provider
   * whose models are other makers' (OpenRP) keeps one per maker,
   * `openrp/elevenlabs`.
   */
  keptAs: z.string().optional(),
});
export type VoiceModelOption = z.infer<typeof VoiceModelOptionSchema>;

/**
 * GET /kazusa/models/voice: what speaks lines aloud. Without `current`, nobody
 * is heard. Kept in Kazusa's selection, not `openclaw.json`.
 */
export const VoiceModelsResponseSchema = z.object({
  current: z.string().optional(),
  /** The pick, kept while it can't speak; absent when voices are off. */
  picked: z.string().optional(),
  /** Why the pick can't speak now: its server is down, its key is gone. */
  problem: z.string().optional(),
  options: z.array(VoiceModelOptionSchema),
  /**
   * How many characters each model would voice now: a voice picked for it, or a
   * recording it can take. A voice belongs to one model, so switching may leave
   * characters silent until they get one there.
   */
  voiced: z.record(z.string(), z.number()),
  /** Characters with a voice for any model, or a recording. */
  withVoice: z.number(),
});
export type VoiceModelsResponse = z.infer<typeof VoiceModelsResponseSchema>;

/** POST /kazusa/models/voice/select. `MODEL_OFF` turns voices off. */
export const VoiceModelSelectPayloadSchema = z.object({
  ref: z.string().min(1),
});
export type VoiceModelSelectPayload = z.infer<
  typeof VoiceModelSelectPayloadSchema
>;

/**
 * GET /kazusa/voice/settings: how lines are spoken, whatever the model. POST
 * /kazusa/voice/settings/save changes the fields it has and answers with them
 * all; an empty `language` or `translationModel` clears it.
 */
/**
 * When lines are made into voices, each widening the one before: only when
 * someone asks to hear a line; as players watch a scene; as anyone watches,
 * visitors too; or every line said face to face, watched or not. Visitors hear
 * lines, and may ask to, from `anyone` on. A voice is made once and kept.
 */
export const VoiceWhenSchema = z.enum(["asked", "players", "anyone", "always"]);
export type VoiceWhen = z.infer<typeof VoiceWhenSchema>;

export const VoiceSettingsSchema = z.object({
  when: VoiceWhenSchema,
  /**
   * The language lines are translated into before they are spoken, `ja`, `en`,
   * …; absent, they are spoken as written.
   */
  language: z.string().optional(),
  /**
   * The chat model that translates, `provider/model`; absent, the world's chat
   * model.
   */
  translationModel: z.string().optional(),
});
export type VoiceSettings = z.infer<typeof VoiceSettingsSchema>;

export const VoiceSettingsPayloadSchema = z.object({
  when: VoiceWhenSchema.optional(),
  language: z.string().max(20).optional(),
  translationModel: z.string().max(300).optional(),
});
export type VoiceSettingsPayload = z.infer<typeof VoiceSettingsPayloadSchema>;

/** A character's voice on one model. */
export const CharacterVoiceSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  /** One of the model's own voices, their recording, or words. */
  source: z.enum(["preset", "recording", "description"]),
  description: z.string().optional(),
});
export type CharacterVoice = z.infer<typeof CharacterVoiceSchema>;

/** GET /kazusa/voice?id=: their voice on the voice model in force. */
export const VoiceResponseSchema = z.object({
  /** The voice model in force; absent, voices are off. */
  model: VoiceModelOptionSchema.optional(),
  /** Their voice on it; absent, they are silent on it. */
  voice: CharacterVoiceSchema.optional(),
  /** Its voices to pick from. */
  voices: z.array(VoiceOptionSchema),
  /** Their recording, which any model that clones takes. */
  recording: z
    .object({
      /** Recorded or uploaded, or designed from `description`. */
      source: z.enum(["recording", "description"]),
      description: z.string().optional(),
      /** The name of the file it was uploaded as. */
      file: z.string().optional(),
      seconds: z.number(),
      /** When it was saved, ISO 8601. */
      saved: z.string(),
    })
    .optional(),
  /** How they speak, in words, given with every line where a model takes it. */
  style: z.string().optional(),
  /** Their picked voices, by where each is kept (a model's `keptAs`). */
  picks: z.array(z.object({ kept: z.string(), voice: CharacterVoiceSchema })),
});
export type VoiceResponse = z.infer<typeof VoiceResponseSchema>;

/**
 * POST /kazusa/voice/pick: one of the model's own voices, or where the model
 * has a `library`, a voice's id there or a link to it.
 */
export const VoicePickPayloadSchema = z.object({
  id: z.string().min(1),
  voice: z.string().min(1),
});
export type VoicePickPayload = z.infer<typeof VoicePickPayloadSchema>;

/** In `VoiceRemovePayload.remove`: their recording, not a provider's pick. */
export const RECORDING = "recording";

/**
 * POST /kazusa/voice/delete: one of their voices, by where the pick is kept, or
 * `RECORDING`.
 */
export const VoiceRemovePayloadSchema = z.object({
  id: z.string().min(1),
  remove: z.string().min(1),
});
export type VoiceRemovePayload = z.infer<typeof VoiceRemovePayloadSchema>;

/**
 * POST /kazusa/voice/describe: a new voice made from words, saying `sample` so
 * it has something to be heard in; it becomes their recording too.
 */
export const VoiceDescribePayloadSchema = z.object({
  id: z.string().min(1),
  description: z.string().trim().min(1).max(500),
  sample: z.string().trim().max(200).optional(),
});
export type VoiceDescribePayload = z.infer<typeof VoiceDescribePayloadSchema>;

/** POST /kazusa/voice/style. Empty clears it. */
export const VoiceStylePayloadSchema = z.object({
  id: z.string().min(1),
  style: z.string().max(500),
});
export type VoiceStylePayload = z.infer<typeof VoiceStylePayloadSchema>;

/**
 * POST /kazusa/voice/speak: a line in someone's voice, as audio; 204 when it
 * isn't spoken (voices off, or no voice for them on the model in force).
 */
export const VoiceSpeakPayloadSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1).max(2_000),
  /** The face it is said with, a portrait's name: its mood is said. */
  face: z.string().optional(),
  /** A mood to say it with, without a face: `shy`. */
  mood: z.string().max(40).optional(),
  /** It is a voice message, so it is acted (the `voice-acting` skill). */
  message: z.boolean().optional(),
});
export type VoiceSpeakPayload = z.infer<typeof VoiceSpeakPayloadSchema>;

/**
 * GET /kazusa/voice/cast: who this viewer can hear on the voice model in force,
 * so a line offers to be heard only where it can be; empty while voices are
 * off, or for a visitor while only players hear. `auto`: new lines in a scene
 * they watch are heard without asking.
 */
export const VoiceCastResponseSchema = z.object({
  ids: z.array(z.string()),
  auto: z.boolean(),
});
export type VoiceCastResponse = z.infer<typeof VoiceCastResponseSchema>;

export const EmbeddingModelOptionSchema = RoleModelOptionSchema.extend({
  /** Choices with the same value make the same vectors, so they share them. */
  vectors: z.string(),
});
export type EmbeddingModelOption = z.infer<typeof EmbeddingModelOptionSchema>;

/** GET /kazusa/models/embedding: the memory search model and its progress. */
export const EmbeddingModelsResponseSchema = z.object({
  /** Absent when none is picked: memories are found by keywords alone. */
  current: z.string().optional(),
  /**
   * What runs unpicked: a hand-configured `memory.embedding` endpoint, else the
   * first of Kazusa's `models.embedding` a provider with a key serves.
   */
  configured: z.string(),
  options: z.array(EmbeddingModelOptionSchema),
  /** Passages of the loaded wikis with a vector from the current model. */
  progress: z.object({
    embedded: z.number().int(),
    total: z.number().int(),
  }),
});
export type EmbeddingModelsResponse = z.infer<
  typeof EmbeddingModelsResponseSchema
>;

/**
 * POST /kazusa/models/embedding/select. `null` goes back to `configured`;
 * `MODEL_OFF` picks none.
 */
export const EmbeddingModelSelectPayloadSchema = z.object({
  ref: z.string().min(1).nullable(),
});
export type EmbeddingModelSelectPayload = z.infer<
  typeof EmbeddingModelSelectPayloadSchema
>;

/**
 * GET /kazusa/general: the world's own settings, kept in its `package.json`
 * under the same names.
 */
export const GeneralSettingsSchema = z.object({
  /** What people call the world (`displayName`, else `name`). */
  displayName: z.string(),
  description: z.string(),
  /** The release it is: set when the world is published, read-only here. */
  version: z.string().optional(),
  /** Who the system agent appears as; `null`, nobody. Never the one played. */
  systemAgent: z.string().nullable(),
  /** What characters speak and write, as a code (`zh-Hans`). */
  language: z.string().nullable(),
  /** Who a new game plays at first; `null`, nobody. */
  defaultUserCharacter: z.string().nullable(),
  /**
   * Groups whose members start active in a new game: `defaultGroup` and
   * `defaultGroups` together, as a page id or name.
   */
  defaultGroups: z.array(z.string()),
  /** Who else starts active in a new game. */
  defaultCharacters: z.array(z.string()),
  /** The day a new game starts on; `null`, the player's own. */
  defaultStartDate: StartDateSchema.nullable(),
  /**
   * The world's pictures that exist, each by its version, for `GET
   * /kazusa/general/picture?kind=&v=`: `kazusa.cover` and `kazusa.avatar`.
   */
  pictures: z
    .object({ cover: z.string().optional(), avatar: z.string().optional() })
    .default({}),
});
export type GeneralSettings = z.infer<typeof GeneralSettingsSchema>;

/**
 * A world's own pictures: `cover`, what setup shows it by, and `avatar`, its
 * square display picture. Uploaded to `POST
 * /kazusa/general/picture/upload?kind=` as the picture's bytes; removed with
 * `POST /kazusa/general/picture/remove`.
 */
export const WorldPictureKindSchema = z.enum(["cover", "avatar"]);
export type WorldPictureKind = z.infer<typeof WorldPictureKindSchema>;

/** POST /kazusa/general/save: what changes. Answers with all of it. */
export const GeneralSettingsSavePayloadSchema = GeneralSettingsSchema.omit({
  version: true,
  pictures: true,
})
  .extend({
    displayName: z.string().trim().min(1).max(120),
    description: z.string().max(2_000),
    language: z.string().trim().min(1).max(40).nullable(),
    defaultGroups: z.array(z.string().trim().min(1)),
  })
  .partial();
export type GeneralSettingsSavePayload = z.infer<
  typeof GeneralSettingsSavePayloadSchema
>;

/** POST /kazusa/model. Omit `agentId` for world defaults; `null` inherits. */
export const ModelSelectPayloadSchema = z.object({
  agentId: z.string().min(1).optional(),
  ref: ModelRefSchema.nullable(),
});
export type ModelSelectPayload = z.infer<typeof ModelSelectPayloadSchema>;

export const ModelSelectResponseSchema = z.object({
  agentId: z.string().optional(),
  current: ModelRefSchema.optional(),
});
export type ModelSelectResponse = z.infer<typeof ModelSelectResponseSchema>;

/** POST /kazusa/thinking. Omit `agentId` for world defaults; `null` inherits. */
export const ThinkingSelectPayloadSchema = z.object({
  agentId: z.string().min(1).optional(),
  level: ThinkingLevelSchema.nullable(),
});
export type ThinkingSelectPayload = z.infer<typeof ThinkingSelectPayloadSchema>;

export const ThinkingSelectResponseSchema = z.object({
  agentId: z.string().optional(),
  thinking: ThinkingLevelSchema.optional(),
});
export type ThinkingSelectResponse = z.infer<
  typeof ThinkingSelectResponseSchema
>;

/* ========================================================================== */
/* Read model: context (GET /kazusa/context/settings)                         */
/* ========================================================================== */

/**
 * How much a character remembers and sends to its model each turn. The world
 * sets these; a character may override any of them. Kept in Kazusa's store, so
 * a change reloads nothing.
 */
export const ContextSettingsSchema = z.object({
  /**
   * The most one brain call sends, everything included; `"unlimited"` is the
   * model's whole window.
   */
  maxContextTokens: z.union([
    z.number().int().min(16_000),
    z.literal("unlimited"),
  ]),
  /** `On your mind`: recollections each turn brings up, in tokens. */
  onYourMindTokens: z.number().int().min(0).max(32_000),
  /** `People you know`: how many. */
  peopleLimit: z.number().int().min(0).max(200),
  /** `Where you are`: places around them and places they know, each. */
  placesLimit: z.number().int().min(0).max(50),
  /**
   * World only: characters thinking at once, so chat model requests in flight.
   * Others wait in line; a character's own choice is ignored.
   */
  maxConcurrentBrains: z.number().int().min(1).max(200),
  /**
   * Whoever is answering a player goes ahead in that line. The world's alone,
   * too.
   */
  answerPlayersFirst: z.boolean(),
  /**
   * World only, reply timing: how long an idle character takes to react, in
   * seconds, drawn evenly between min and max. With a player in the
   * conversation in person, among characters only in person, and texting (a
   * floor under the model's own delay there). A min above its max is read as
   * the other way round.
   */
  withPlayerMinSeconds: z.number().min(0).max(3600),
  withPlayerMaxSeconds: z.number().min(0).max(3600),
  charactersOnlyMinSeconds: z.number().min(0).max(3600),
  charactersOnlyMaxSeconds: z.number().min(0).max(3600),
  textingMinSeconds: z.number().min(0).max(3600),
  textingMaxSeconds: z.number().min(0).max(3600),
  /**
   * World only: each character beyond two in a conversation adds this much of
   * the delay (0.5 = half), up to `groupDelayMax` times. Players don't count.
   */
  groupDelayPerCharacter: z.number().min(0).max(10),
  groupDelayMax: z.number().min(1).max(20),
  /**
   * World only: with a player there, each recent reply of a character in that
   * conversation multiplies their next delay by this, up to
   * `fatigueWithPlayerMax` times.
   */
  fatigueWithPlayerPerReply: z.number().min(1).max(10),
  fatigueWithPlayerMax: z.number().min(1).max(100),
});
export type ContextSettings = z.infer<typeof ContextSettingsSchema>;

/** One scope's own choices; absent fields inherit. */
export const ContextOverridesSchema = ContextSettingsSchema.partial();
export type ContextOverrides = z.infer<typeof ContextOverridesSchema>;

export const ContextSettingsResponseSchema = z.object({
  agentId: z.string().optional(),
  /** What this scope inherits: the world's for a character, built-in for it. */
  inherited: ContextSettingsSchema,
  overrides: ContextOverridesSchema,
  /** What turns use: `inherited` with `overrides` on top. */
  effective: ContextSettingsSchema,
  /** The model's own window, when a character's session knows it. */
  modelContextTokens: z.number().int().positive().optional(),
});
export type ContextSettingsResponse = z.infer<
  typeof ContextSettingsResponseSchema
>;

/** Replaces one scope's overrides. Omit `agentId` for the world. */
export const ContextSettingsSavePayloadSchema = z.object({
  agentId: z.string().min(1).optional(),
  overrides: ContextOverridesSchema,
});
export type ContextSettingsSavePayload = z.infer<
  typeof ContextSettingsSavePayloadSchema
>;

/** How the whole world's characters are simulated. */
export const SimulationSettingsSchema = z.object({
  /**
   * Hours of world time without hearing from a player before a character slows
   * down; `"never"` keeps everyone at full pace.
   */
  slowAfterHours: z.union([z.number().min(1).max(720), z.literal("never")]),
  /**
   * World minutes after a slowed character's turn before what waits wakes them.
   * The end of an activity never waits.
   */
  slowTurnMinutes: z.number().int().min(10).max(720),
  /** The shortest activity anyone can start, in world minutes. */
  minActivityMinutes: z.number().min(1),
});
export type SimulationSettings = z.infer<typeof SimulationSettingsSchema>;

/** The world's own choices; absent fields inherit. */
export const SimulationOverridesSchema = SimulationSettingsSchema.partial();
export type SimulationOverrides = z.infer<typeof SimulationOverridesSchema>;

export const SimulationSettingsResponseSchema = z.object({
  /** The plugin config's. */
  inherited: SimulationSettingsSchema,
  overrides: SimulationOverridesSchema,
  /** What the world runs on: `inherited` with `overrides` on top. */
  effective: SimulationSettingsSchema,
});
export type SimulationSettingsResponse = z.infer<
  typeof SimulationSettingsResponseSchema
>;

/** Replaces the world's overrides. */
export const SimulationSettingsSavePayloadSchema = z.object({
  overrides: SimulationOverridesSchema,
});
export type SimulationSettingsSavePayload = z.infer<
  typeof SimulationSettingsSavePayloadSchema
>;

/* ========================================================================== */
/* Read model: characters (PROPOSED — replaces GET /kazusa/agents)            */
/* ========================================================================== */

/** Agent = has a workspace + roster entry; npc = World Wiki card only. */
export const CharacterKindSchema = z.enum(["agent", "npc"]);
export type CharacterKind = z.infer<typeof CharacterKindSchema>;

/** How much a person may write about what they are doing. */
export const ACTIVITY_MAX_CHARS = 200;

/**
 * What someone is doing: Taskman's `ActiveTask`, with ISO times converted to
 * epoch-ms sim time, or what the person playing them says.
 */
export const TaskSummarySchema = z.object({
  id: z.string(),
  type: z.string(),
  /** Absent when a person playing them named only the kind. */
  description: z.string().optional(),
  startedAt: z.number(),
  /** Absent for a person's: it stands until they say otherwise. */
  endAt: z.number().optional(),
});
export type TaskSummary = z.infer<typeof TaskSummarySchema>;

/** Perception's read-only brain state. Never derived from task text. */
export const BrainStateSchema = z.enum(["idle", "thinking", "unknown"]);
export type BrainState = z.infer<typeof BrainStateSchema>;

/** Operator stop: target the character's current brain run. */
export const BrainAbortPayloadSchema = z.strictObject({
  agentId: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/),
});
export type BrainAbortPayload = z.infer<typeof BrainAbortPayloadSchema>;
export const BrainAbortResponseSchema = z.object({
  aborted: z.boolean(),
  drained: z.boolean(),
});
export type BrainAbortResponse = z.infer<typeof BrainAbortResponseSchema>;

/** What one model call reported. Absent counters were not reported. */
export const BrainUsageSchema = z.object({
  input: z.number(),
  output: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
  reasoning: z.number().optional(),
  total: z.number(),
  cost: z.number().optional(),
});
export type BrainUsage = z.infer<typeof BrainUsageSchema>;

export const BrainStepSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("thinking"), text: z.string() }),
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("tool"),
    id: z.string(),
    name: z.string(),
    /** Pretty-printed arguments. */
    input: z.string(),
    /** Absent when the transcript holds no result; the call may still have run. */
    result: z.string().optional(),
    isError: z.boolean().optional(),
  }),
]);
export type BrainStep = z.infer<typeof BrainStepSchema>;

/** Why a brain run failed. `at` is real time. */
export const RunFailureSchema = z.object({
  /** The host's own text: written for its tools, not for a player. */
  error: z.string(),
  at: z.number(),
  /**
   * Why, when it's known: OpenClaw's failover reason (`billing`, `auth`,
   * `rate_limit`, `overloaded`, `server_error`, `timeout`, `context_overflow`,
   * `model_not_found`, …), or `no_key` (nothing saved for the provider) or
   * `tool_loop` (stopped repeating a failing tool).
   */
  reason: z.string().optional(),
  /** The provider of the model that failed, by its id. */
  provider: z.string().optional(),
});
export type RunFailure = z.infer<typeof RunFailureSchema>;

/** One LLM call. Times here are real time: this is a debug view of the host. */
export const BrainCallSchema = z.object({
  id: z.string(),
  at: z.number().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  stopReason: z.string().optional(),
  error: z.string().optional(),
  usage: BrainUsageSchema.optional(),
  steps: z.array(BrainStepSchema),
  /**
   * What the text a run ended on was, when it called no tool: a line to
   * themselves, a tool call typed out as text (so what they meant to say or do
   * never happened), or the choice to do nothing.
   */
  closing: z.enum(["note", "typed", "silent"]).optional(),
});
export type BrainCall = z.infer<typeof BrainCallSchema>;

/**
 * A run now: `waiting` was handed to the host and hasn't begun, `thinking` has
 * a model call under way, and `working` is anything between (gathering its
 * context, running a tool). Times are real time.
 */
export const BrainRunSchema = z.object({
  phase: z.enum(["waiting", "working", "thinking"]),
  /** When this phase began; absent when the Gateway restarted since. */
  since: z.number().optional(),
  /** The model being called, while `thinking`. */
  model: z.string().optional(),
});
export type BrainRun = z.infer<typeof BrainRunSchema>;

/** One run of the brain: what woke it, then every LLM call of the chain. */
export const BrainTurnSchema = z.object({
  id: z.string(),
  at: z.number().optional(),
  prompts: z.array(z.string()),
  calls: z.array(BrainCallSchema),
  usage: BrainUsageSchema.optional(),
  /** What its run is doing now. Absent once it's over. */
  run: BrainRunSchema.optional(),
  /** Why the run failed, when no LLM call recorded it. */
  error: z.string().optional(),
  /** Why the run failed, whatever recorded it, when it's the latest failure. */
  failure: RunFailureSchema.optional(),
});
export type BrainTurn = z.infer<typeof BrainTurnSchema>;

/** The brain session's latest turns, newest first. */
export const BrainTraceResponseSchema = z.object({
  turns: z.array(BrainTurnSchema),
  total: z.number(),
});
export type BrainTraceResponse = z.infer<typeof BrainTraceResponseSchema>;

const UsageTotalsSchema = z.object({
  input: z.number(),
  output: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
  totalTokens: z.number(),
  totalCost: z.number(),
  /** Calls with no known price; `totalCost` leaves them out. */
  missingCostEntries: z.number(),
});
export type UsageTotals = z.infer<typeof UsageTotalsSchema>;

/** OpenClaw's own session-derived report (`sessions.usage`), for all agents. */
export const UsageResponseSchema = z.object({
  startDate: z.string(),
  endDate: z.string(),
  totals: UsageTotalsSchema,
  sessionCount: z.number(),
  messages: z.object({
    total: z.number(),
    toolCalls: z.number(),
    errors: z.number(),
  }),
  byAgent: z.array(
    z.object({ agentId: z.string(), totals: UsageTotalsSchema }),
  ),
  byModel: z.array(
    z.object({
      provider: z.string().optional(),
      model: z.string().optional(),
      count: z.number(),
      totals: UsageTotalsSchema,
    }),
  ),
  daily: z.array(
    z.object({ date: z.string(), tokens: z.number(), cost: z.number() }),
  ),
  /** True while OpenClaw is still reading history, so the totals are partial. */
  partial: z.boolean(),
});
export type UsageResponse = z.infer<typeof UsageResponseSchema>;

/** Transient, structured state. Sent as full replacements per character. */
export const CharacterStatusSchema = z.object({
  task: TaskSummarySchema.optional(),
  brain: BrainStateSchema,
  /** Chat ids the character is currently composing in. */
  composingIn: z.array(z.string()),
  /** Pending admitted stimuli. */
  queued: z.number().int().nonnegative(),
  /**
   * Offstage characters are not simulated: no turns, no place in the world.
   * Texts to them wait (counted in `queued`) until they come back.
   */
  onstage: z.boolean(),
  /**
   * Sim time they went offstage, when known. Their desires stand still from
   * then: clients compute levels at this moment, not now.
   */
  offstageSince: z.number().optional(),
  /**
   * The person playing them (`user:<id>`), while one does. They are onstage but
   * think nothing of their own: desires hold still, and `task` is what the
   * person says they are doing.
   */
  playedBy: z.string().optional(),
  /** Why the latest run failed, until one gets through. */
  failure: RunFailureSchema.optional(),
  /**
   * Why their latest decision failed, until one gets through: they carry on
   * without it. Its own reasons beside a run's: `unreachable`, `bad_answer`.
   */
  decisionFailure: RunFailureSchema.optional(),
});
export type CharacterStatus = z.infer<typeof CharacterStatusSchema>;

export const CharacterSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  /** How to refer to this character in passing, independent of name order. */
  shortName: z.string().optional(),
  kind: CharacterKindSchema,
  avatarUrl: z.string().optional(),
  /**
   * The portrait the figure rests in (`GET /kazusa/portrait`), as `default` of
   * the portraits. Absent for a character who isn't drawn.
   */
  portraitUrl: z.string().optional(),
  /** One line about them: their World Wiki page's summary. */
  summary: z.string().optional(),
  /** What their page says they belong to, nearest first. */
  groups: z.array(z.string()).optional(),
  aliases: z.array(z.string()),
  /** Absent for NPCs. */
  status: CharacterStatusSchema.optional(),
});
export type CharacterSummary = z.infer<typeof CharacterSummarySchema>;

/** GET /kazusa/characters */
export const CharactersResponseSchema = z.object({
  characters: z.array(CharacterSummarySchema),
});
export type CharactersResponse = z.infer<typeof CharactersResponseSchema>;

/** GET /kazusa/character?id= — the roster's fields and their page's opening. */
export const CharacterDetailSchema = CharacterSummarySchema.extend({
  /** Their page's opening paragraph, rendered verbatim. */
  bodyMarkdown: z.string().optional(),
});
export type CharacterDetail = z.infer<typeof CharacterDetailSchema>;

export const CharacterDetailResponseSchema = z.object({
  character: CharacterDetailSchema,
});
export type CharacterDetailResponse = z.infer<
  typeof CharacterDetailResponseSchema
>;

/**
 * POST /kazusa/character/stage. Sends characters off or brings them back, one
 * group in one request. Answers with each character's new status.
 */
export const StagePayloadSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(500),
  onstage: z.boolean(),
});
export type StagePayload = z.infer<typeof StagePayloadSchema>;

export const StageResponseSchema = z.object({
  statuses: z.record(z.string(), CharacterStatusSchema),
});
export type StageResponse = z.infer<typeof StageResponseSchema>;

/**
 * POST /kazusa/player. Who the person plays: a character, or `null` to watch.
 * The character they leave goes back to their own model, after looking back on
 * what was said and done as them.
 */
export const PlayPayloadSchema = z.object({
  characterId: z.string().min(1).nullable(),
});
export type PlayPayload = z.infer<typeof PlayPayloadSchema>;

export const PlayResponseSchema = z.object({
  player: ActorSchema.nullable(),
});
export type PlayResponse = z.infer<typeof PlayResponseSchema>;

/**
 * POST /kazusa/player/activity. What the character they play is doing, or
 * `null` for nothing in particular. Going somewhere else ends it too.
 */
export const PlayedActivityPayloadSchema = z.object({
  activity: z
    .object({
      /** One of the world's `activities`. */
      type: z.string(),
      description: z
        .string()
        .max(ACTIVITY_MAX_CHARS)
        // One line: it goes inside one that others read.
        .transform((text) => text.replace(/\s+/gu, " ").trim() || undefined)
        .optional(),
    })
    .nullable(),
});
export type PlayedActivityPayload = z.input<typeof PlayedActivityPayloadSchema>;

export const PlayedActivityResponseSchema = z.object({
  status: CharacterStatusSchema,
});
export type PlayedActivityResponse = z.infer<
  typeof PlayedActivityResponseSchema
>;

/** POST /kazusa/player/release. Ends whoever's play of this character. */
export const ReleasePayloadSchema = z.object({
  characterId: z.string().min(1),
});
export type ReleasePayload = z.infer<typeof ReleasePayloadSchema>;

/** A character's id: a page id, like `airi-kurimura`. */
export const CharacterIdSchema = WikiIdSchema;

/**
 * POST /kazusa/character/create. A new character: their World Wiki page, their
 * workspace, and a place in the cast, offstage until someone brings them on.
 */
export const CharacterCreatePayloadSchema = z.object({
  id: CharacterIdSchema,
  name: z.string().trim().min(1).max(120),
});
export type CharacterCreatePayload = z.infer<
  typeof CharacterCreatePayloadSchema
>;

/**
 * POST /kazusa/character/delete. Deletes a character for good: out of
 * `openclaw.json` and their group chats, their page, workspace and sessions
 * gone. What others heard them say and remember of them stays, as do their
 * chats. Answers with a `WikiEditResult`, as deleting any page does.
 */
export const CharacterDeletePayloadSchema = z.object({ id: CharacterIdSchema });
export type CharacterDeletePayload = z.infer<
  typeof CharacterDeletePayloadSchema
>;

/** GET /kazusa/character/past?id=: what a character, or an id, leaves behind. */
export const CharacterPastResponseSchema = z.object({
  /** Characters who have talked with them, or have a page on them. */
  knownBy: z.array(z.string()),
  /** Someone has this id, or had it: they are known, or have chats. */
  used: z.boolean(),
  /** The name they last spoke under, if they ever did. */
  name: z.string().optional(),
});
export type CharacterPastResponse = z.infer<typeof CharacterPastResponseSchema>;

export const CharacterCreateResponseSchema = z.object({ id: z.string() });
export type CharacterCreateResponse = z.infer<
  typeof CharacterCreateResponseSchema
>;

/* ========================================================================== */
/* Read model: desires (GET /kazusa/desires, SSE `desires`)                   */
/* ========================================================================== */

/** One step of the world's level-to-state mapping (ascending by `min`). */
export const DesireStateDefSchema = z.object({
  name: z.string(),
  /** A level is in the last state whose `min` it reaches. */
  min: z.number(),
  /** Where a task targeting this state settles. */
  level: z.number(),
});
export type DesireStateDef = z.infer<typeof DesireStateDefSchema>;

export const DesireDefinitionSchema = z.object({
  /** Stable key, shown to the LLM verbatim; clients may prettify it. */
  name: z.string(),
  /** The semantic contract given to the LLM. */
  description: z.string(),
  /** Default points lost per simulated hour. */
  drain: z.number().nonnegative(),
});
export type DesireDefinition = z.infer<typeof DesireDefinitionSchema>;

/** The world's desire catalog (`plugins.entries.kazusa.config.desires`). */
export const DesiresConfigSchema = z.object({
  states: z.array(DesireStateDefSchema).min(1),
  /** State an unseen desire starts in. */
  initial: z.string(),
  catalog: z.array(DesireDefinitionSchema),
});
export type DesiresConfig = z.infer<typeof DesiresConfigSchema>;

/** A task's pull on one desire: move toward `target`, then hold there. */
export const DesireEffectSchema = z.object({
  target: z.number(),
  /** Points per simulated hour, always non-negative. */
  rate: z.number().nonnegative(),
});
export type DesireEffect = z.infer<typeof DesireEffectSchema>;

/**
 * One character's desires in closed form, exact at `anchorAt`. Levels at any
 * later sim time are a pure function of this record, so clients compute them
 * locally instead of polling. Changes only on task transitions and operator
 * configuration.
 */
export const DesireRecordSchema = z.object({
  /** Epoch-ms sim time at which `levels` are exact. */
  anchorAt: z.number(),
  /** Levels 0..100 at `anchorAt`, keyed by catalog name. */
  levels: z.record(z.string(), z.number()),
  /** The current task's declared effects, applying until `until`. */
  effects: z
    .object({
      taskId: z.string(),
      until: z.number(),
      byDesire: z.record(z.string(), DesireEffectSchema),
    })
    .optional(),
  /** Sparse per-character drain overrides (points/hour). */
  drain: z.record(z.string(), z.number()),
});
export type DesireRecord = z.infer<typeof DesireRecordSchema>;

/**
 * GET /kazusa/desires. Simulated characters without a record are still in the
 * catalog's `initial` state and do not drain until their first task.
 */
export const DesiresResponseSchema = z.object({
  config: DesiresConfigSchema,
  records: z.record(z.string(), DesireRecordSchema),
});
export type DesiresResponse = z.infer<typeof DesiresResponseSchema>;

/* ========================================================================== */
/* Read model: places + locations (GET /kazusa/places, GET /kazusa/locations) */
/* ========================================================================== */

export const PlaceWaySchema = z.object({
  /** Free-form (`walk`, `bike`, `monorail`); `walk` reads as on foot. */
  by: z.string(),
  minutes: z.number(),
});

/** A World Wiki place. Places form a tree through `parent`. */
export const PlaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  aliases: z.array(z.string()),
  parent: z.string().optional(),
  summary: z.string(),
  /** Walking minutes to the parent's open space. */
  entryMinutes: z.number(),
  /** Two-way; declared once. The first way is the usual one. */
  connections: z.array(
    z.object({
      to: z.string(),
      ways: z.array(PlaceWaySchema),
      note: z.string().optional(),
    }),
  ),
  /**
   * Where it's drawn on the map; absent means automatic. Coordinates are a
   * fraction of the map, and each plane is its own map. Only a picture: travel
   * times come from `connections`, never from here.
   */
  map: z
    .object({
      plane: z.string().optional(),
      x: z.number(),
      y: z.number(),
    })
    .optional(),
  /**
   * The backdrop set it is drawn in front of, a key of
   * `PlacesResponse.backdrops`: its own `backdrop`, else the nearest area's
   * above it. Absent when none up the chain names a set that exists.
   */
  backdrop: z.string().optional(),
  bodyMarkdown: z.string(),
});
export type Place = z.infer<typeof PlaceSchema>;

/**
 * One picture of a backdrop set, named `[<state>-]<time>`. The first word is a
 * state only when the set declares it (`states`).
 */
export const BackdropFileSchema = z.object({
  name: z.string(),
  /** `GET /kazusa/backdrop`; versioned, so cacheable forever. */
  url: z.string(),
  state: z.string().optional(),
  /** The rest of the name: a time of day, by convention one of `times`. */
  time: z.string(),
});
export type BackdropFile = z.infer<typeof BackdropFileSchema>;

/** A backdrop set (`shared/backdrops/<set>/`) with at least one picture. */
export const BackdropSetSchema = z.object({
  /** Sorted by file name. */
  files: z.array(BackdropFileSchema),
  /** State word → what it means, for states some picture shows. */
  states: z.record(z.string(), z.string()).optional(),
});
export type BackdropSet = z.infer<typeof BackdropSetSchema>;

/**
 * A time of day, from `from` (`HH:MM`, sim time, UTC) until the next one's; the
 * last runs past midnight to the first.
 */
export const TimeOfDaySchema = z.object({
  name: z.string(),
  from: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u),
});
export type TimeOfDay = z.infer<typeof TimeOfDaySchema>;

/**
 * Places in tree order: each area, then its places by name. The server picks no
 * backdrop picture: the client picks from `backdrops` and `times` by sim time.
 */
export const PlacesResponseSchema = z.object({
  places: z.array(PlaceSchema),
  /** Every set in the world's library that has a picture, by name. */
  backdrops: z.record(z.string(), BackdropSetSchema),
  /** The world's times of day, sorted by `from`; never empty. */
  times: z.array(TimeOfDaySchema).min(1),
});
export type PlacesResponse = z.infer<typeof PlacesResponseSchema>;

const PlaceIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]*$/u);
const PlaneSchema = z.string().trim().min(1);
const MapPointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});

/**
 * POST /kazusa/places/edit: one save of the map editor, written to the place
 * pages in this order: new places, then fields, then roads, then removals.
 * Edits to a place gone meanwhile are skipped, not refused.
 */
export const PlaceEditSchema = z.object({
  create: z
    .array(
      MapPointSchema.extend({
        id: PlaceIdSchema,
        name: z.string().trim().min(1),
        parent: PlaceIdSchema.optional(),
        /** Only at the top of a map other than the main one. */
        plane: PlaneSchema.optional(),
        /** Walking minutes from its area's open space; 1 when left out. */
        entryMinutes: z.number().finite().min(0).optional(),
      }),
    )
    .default([]),
  update: z
    .record(
      PlaceIdSchema,
      z.object({
        /** The old name stays on as an alias, as the Wiki's form keeps it. */
        name: z.string().trim().min(1).optional(),
        /** `null`: the top of the map. */
        parent: PlaceIdSchema.nullable().optional(),
        entryMinutes: z.number().finite().min(0).optional(),
        /** A `plane` left out stays as it is; `null` takes it off. */
        map: MapPointSchema.extend({
          plane: PlaneSchema.nullable().optional(),
        }).optional(),
      }),
    )
    .default({}),
  /**
   * Each road between `a` and `b` as it is now, written once on `on`'s page;
   * every other declaration of it goes. No ways: the road is gone.
   */
  roads: z
    .array(
      z.object({
        a: PlaceIdSchema,
        b: PlaceIdSchema,
        on: PlaceIdSchema,
        ways: z.array(
          PlaceWaySchema.extend({
            by: z.string().trim().min(1),
            minutes: z.number().finite().min(0),
          }),
        ),
        note: z.string().trim().min(1).optional(),
      }),
    )
    .default([]),
  /** As `wiki/delete` removes a place: what was in it moves up to its area. */
  remove: z.array(PlaceIdSchema).default([]),
});
export type PlaceEdit = z.input<typeof PlaceEditSchema>;

export const PlaceEditResponseSchema = z.object({
  /** Pages written, relative to the world folder. */
  changed: z.array(z.string()),
  /** People put somewhere else because their place went. */
  relocated: z.array(
    z.object({ id: z.string(), from: z.string(), to: z.string() }),
  ),
  /** Places edited here but gone from the map before the save. */
  skipped: z.array(z.string()),
});
export type PlaceEditResponse = z.infer<typeof PlaceEditResponseSchema>;

/**
 * A participant's position. Clients compute it at any sim time: at `placeId`
 * until `trip.departAt`, passing `trip.legs` in order, at `trip.to` from
 * `trip.arriveAt`.
 */
export const LocationRecordSchema = z.object({
  placeId: z.string(),
  /** Sim ms when they got there. */
  since: z.number(),
  trip: z
    .object({
      taskId: z.string(),
      /**
       * A walk over to do something there: what it was for and the minutes
       * planned for it. The lease checks in on arrival.
       */
      purpose: z
        .object({ description: z.string(), minutes: z.number() })
        .optional(),
      to: z.string(),
      departAt: z.number(),
      arriveAt: z.number(),
      legs: z.array(z.object({ placeId: z.string(), at: z.number() })),
      usualMinutes: z.number(),
    })
    .optional(),
  /**
   * People this participant has noticed since getting here; cleared when they
   * move. Observer-only: a Player lens redacts it.
   */
  noticed: z.array(z.string()).optional(),
});
export type LocationRecord = z.infer<typeof LocationRecordSchema>;

/** Every placed character's and the player's record, homes included. */
export const LocationsResponseSchema = z.object({
  records: z.record(z.string(), LocationRecordSchema),
});
export type LocationsResponse = z.infer<typeof LocationsResponseSchema>;

/**
 * POST /kazusa/move: the player goes straight to a place (no trip; the player
 * has no tasks). They leave their huddles where they were, and those there may
 * notice them come and go, as with any move. Who moves comes from config.
 */
export const MovePayloadSchema = z.object({ placeId: z.string().min(1) });
export type MovePayload = z.infer<typeof MovePayloadSchema>;

export const MoveResponseSchema = z.object({ record: LocationRecordSchema });
export type MoveResponse = z.infer<typeof MoveResponseSchema>;

/* ========================================================================== */
/* Read model: scene art (GET /kazusa/portraits|portrait|backdrop)            */
/* ========================================================================== */

/**
 * GET /kazusa/portraits?id=: a character's portrait set. 400 without `id`, 404
 * for an id not on the roster; a character without portraits has an empty set.
 */
export const PortraitsQuerySchema = z.object({ id: z.string().min(1) });
export type PortraitsQuery = z.infer<typeof PortraitsQuerySchema>;

/**
 * One whole-figure picture, named `[<outfit>-]<mood>` like the sticker of the
 * same look. The first word is an outfit only when the character's
 * `stickers/stickers.json` declares it.
 */
export const PortraitSchema = z.object({
  name: z.string(),
  /** `GET /kazusa/portrait`; versioned, so cacheable forever. */
  url: z.string(),
  outfit: z.string().optional(),
  /** The rest of the name, dashes kept. */
  mood: z.string(),
  /** How to stand it in a scene, where `portraits.json` says. */
  placement: z
    .object({
      /**
       * Where the figure is across the picture: 0 its left edge, 1 its right. A
       * scene puts this point on the figure's column. Absent: the middle.
       */
      centre: z.number().optional(),
      /**
       * Where the figure stands down the picture: 0 its top edge, 1 its bottom.
       * A scene puts this row on its floor. Absent: the bottom edge.
       */
      floor: z.number().optional(),
      /**
       * Where its eyes are down the picture, the same way: what a close framing
       * (one figure, from the chest up) is placed by.
       */
      eyes: z.number().optional(),
      /** Drawn this many times its size, about that point. Absent: 1. */
      scale: z.number().optional(),
      /** Moved `[right, down]`, in the picture's own pixels. Absent: none. */
      offset: z.tuple([z.number(), z.number()]).optional(),
    })
    .optional(),
});
export type PortraitPlacement = NonNullable<
  z.infer<typeof PortraitSchema>["placement"]
>;
export type Portrait = z.infer<typeof PortraitSchema>;

export const PortraitsResponseSchema = z.object({
  /** Sorted by file name. */
  portraits: z.array(PortraitSchema),
  /**
   * What the figure rests in: a picture in the usual clothes, `neutral` if
   * there is one, else `calm`, `content` or `happy`, else the first. Absent
   * when no picture is in the usual clothes, and the figure isn't drawn.
   */
  default: z.string().optional(),
  /** `[width, height]` the pictures are drawn at, in pixels. */
  size: z.tuple([z.number(), z.number()]).optional(),
  /** The eyes' height as a fraction of the picture's, from the top (0–1). */
  eyeline: z.number().optional(),
});
export type PortraitsResponse = z.infer<typeof PortraitsResponseSchema>;

/**
 * GET /kazusa/portrait?id=&name=&v=: one portrait's picture (image bytes, not
 * JSON), served like stickers. `v` only keys the cache. 404 for anything not in
 * a roster character's set.
 */
export const PortraitQuerySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  v: z.string().optional(),
});
export type PortraitQuery = z.infer<typeof PortraitQuerySchema>;

/**
 * GET /kazusa/backdrop?set=&name=&v=: one backdrop's picture (image bytes, not
 * JSON) from the world's `shared/backdrops/<set>/`. `v` only keys the cache.
 * 404 for anything not in the library.
 */
export const BackdropQuerySchema = z.object({
  set: z.string().min(1),
  name: z.string().min(1),
  v: z.string().optional(),
});
export type BackdropQuery = z.infer<typeof BackdropQuerySchema>;

/* ========================================================================== */
/* Read model: world journal (PROPOSED — src/journal/, GET /kazusa/timeline)  */
/* ========================================================================== */

const JournalBase = {
  /** What tells one event from another, the same live and reread. */
  id: z.string(),
  /**
   * Orders events: sim time first, stable for the same event live and reread.
   * Two events can share one. Negative before 1970, and past what `int()` takes
   * centuries from it.
   */
  seq: z.number(),
  /** Epoch-ms sim time at the mutation. */
  simTime: z.number(),
  /** Character ids involved (filter key). */
  actors: z.array(z.string()),
  chatId: z.string().optional(),
  placeId: z.string().optional(),
};

export const TaskStartedEventSchema = z.object({
  ...JournalBase,
  kind: z.literal("task.started"),
  payload: z.object({
    taskId: z.string(),
    type: z.string(),
    /** Absent when a person playing them named only the kind. */
    description: z.string().optional(),
    /** Minutes. Absent, with `endAt`, for a person's: it has no planned end. */
    duration: z.number().optional(),
    endAt: z.number().optional(),
    summary: z.string().optional(),
    monologue: z.string().optional(),
    replacedTaskId: z.string().optional(),
    /** Location: the place id where the activity happens (a trip's destination). */
    where: z.string().optional(),
    /** Location: the character's own words for a spot within `where`. */
    spot: z.string().optional(),
    /** Location: a trip toward somewhere off the map; they stayed at `where`. */
    unknown: z.string().optional(),
    /** Location, trips only: origin place id, arrival, and the usual route time. */
    from: z.string().optional(),
    arriveAt: z.number().optional(),
    usualMinutes: z.number().optional(),
  }),
});

export const TaskDelayedEventSchema = z.object({
  ...JournalBase,
  kind: z.literal("task.delayed"),
  payload: z.object({
    taskId: z.string(),
    /** The new end, estimated from the time of the event. */
    endAt: z.number(),
    reason: z.string().optional(),
    monologue: z.string().optional(),
    /** Location, trips only: the new arrival time. */
    arriveAt: z.number().optional(),
  }),
});

/**
 * An activity stopped where it was: a person took the character over, or ended
 * what they had them doing.
 */
export const TaskStoppedEventSchema = z.object({
  ...JournalBase,
  kind: z.literal("task.stopped"),
  payload: z.object({
    taskId: z.string(),
    type: z.string(),
    description: z.string().optional(),
  }),
});

export const MessageSentEventSchema = z.object({
  ...JournalBase,
  kind: z.literal("message.sent"),
  payload: z.object({
    messageId: z.string(),
    sequence: z.number(),
    senderId: z.string(),
    preview: z.string(),
  }),
});

export const ChatCreatedEventSchema = z.object({
  ...JournalBase,
  kind: z.literal("chat.created"),
  payload: z.object({
    type: ChatTypeSchema,
    title: z.string(),
    members: z.array(z.string()),
  }),
});

export const ChatRenamedEventSchema = z.object({
  ...JournalBase,
  kind: z.literal("chat.renamed"),
  payload: z.object({ title: z.string() }),
});

export const ChatMembersChangedEventSchema = z.object({
  ...JournalBase,
  kind: z.literal("chat.members_changed"),
  payload: z.object({
    added: z.array(z.string()),
    removed: z.array(z.string()),
  }),
});

export const ClockChangedEventSchema = z.object({
  ...JournalBase,
  kind: z.literal("clock.changed"),
  payload: z.object({
    speed: z.number().optional(),
    advancedMinutes: z.number().optional(),
  }),
});

/**
 * A text a character left unread or set aside, something the player said in
 * person that went unheard, or a conversation in person they stopped following:
 * why someone didn't answer. Only these attention decisions are kept; overheard
 * talk and what was acted on at once are not. Observer-only; never replayed
 * into any character's context. `chatId` is the chat, when the decision was
 * about one.
 */
export const AttentionDecidedEventSchema = z.object({
  ...JournalBase,
  kind: z.literal("attention.decided"),
  payload: z.object({
    /**
     * What became of `lines`: `ignored`, left unread (or unheard, in person);
     * `deferred`, set aside until the current activity ends.
     */
    outcome: z.enum(["ignored", "deferred"]).optional(),
    /** Oldest first; empty when they only stopped following `tunedOut`. */
    lines: z.array(
      z.object({
        messageId: z.string(),
        chatId: z.string(),
        sender: z.string(),
        /** The start of the line, as the character would have read it. */
        excerpt: z.string(),
        /** Messages of a burst read as one; `messageId` is the first. */
        count: z.number().int().positive().optional(),
      }),
    ),
    /** The conversation in person (its chat id) they stopped following. */
    tunedOut: z.string().optional(),
    /** What they were doing; `endAt` in sim ms. */
    activity: z
      .object({
        type: z.string(),
        description: z.string(),
        endAt: z.number(),
      })
      .optional(),
  }),
});

/**
 * Location's `notice` judgment came out yes: the observer (`actors[0]`) saw
 * `subjects` (a whole group, when they were talking together). Written to the
 * observer's `:tasks` ledger. Word, probability and roll are observer-only.
 */
export const LocationNoticedEventSchema = z.object({
  ...JournalBase,
  kind: z.literal("location.noticed"),
  payload: z.object({
    subjects: z.array(z.string()),
    placeId: z.string(),
    /**
     * `arrive`: the observer walked in on them; `comes`: they walked in on the
     * observer; `cross`: paths crossed here; `meet`: passed going opposite ways
     * between `placeId` and `between`.
     */
    moment: z.enum(["arrive", "comes", "cross", "meet"]),
    between: z.string().optional(),
    /** The subjects' huddle address, when they were talking together. */
    huddle: z.string().optional(),
    word: z.string(),
    probability: z.number(),
    roll: z.number(),
    source: z.string(),
  }),
});

export const MemoryConsolidatedEventSchema = z.object({
  ...JournalBase,
  kind: z.literal("memory.consolidated"),
  payload: z.object({
    runId: z.string(),
    from: z.number(),
    to: z.number(),
    pages: z.array(z.string()),
    newPages: z.array(z.string()),
    notes: z.number(),
    dream: z.string().optional(),
  }),
});

export const JournalEventSchema = z.discriminatedUnion("kind", [
  TaskStartedEventSchema,
  TaskDelayedEventSchema,
  TaskStoppedEventSchema,
  MessageSentEventSchema,
  ChatCreatedEventSchema,
  ChatRenamedEventSchema,
  ChatMembersChangedEventSchema,
  ClockChangedEventSchema,
  AttentionDecidedEventSchema,
  LocationNoticedEventSchema,
  MemoryConsolidatedEventSchema,
]);
export type JournalEvent = z.infer<typeof JournalEventSchema>;
export type JournalKind = JournalEvent["kind"];
export type JournalEventOf<K extends JournalKind> = Extract<
  JournalEvent,
  { kind: K }
>;
export const JOURNAL_KINDS = JournalEventSchema.options.map<JournalKind>(
  (option) => option.shape.kind.value,
);

/**
 * What the timeline filters by: the journal's kinds, with messages told apart
 * by how they were said, in person or in a text chat.
 */
export const TIMELINE_KINDS = [
  ...JOURNAL_KINDS.filter((kind) => kind !== "message.sent"),
  "message.spoken",
  "message.texted",
] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];

export function timelineKindOf(event: {
  readonly kind: JournalKind;
  readonly chatId?: string;
}): TimelineKind {
  if (event.kind !== "message.sent") return event.kind;
  return event.chatId?.startsWith("huddle:")
    ? "message.spoken"
    : "message.texted";
}

/**
 * GET /kazusa/timeline. List params are comma-separated on the wire. `before`
 * pages newest-first; `after` returns ascending for gap catch-up.
 */
export const TimelineQuerySchema = z.object({
  before: z.number().int().optional(),
  after: z.number().int().optional(),
  limit: z.number().int().positive().max(500).optional(),
  actors: z.array(z.string()).optional(),
  kinds: z.array(z.enum(TIMELINE_KINDS)).optional(),
  chats: z.array(z.string()).optional(),
});
export type TimelineQuery = z.infer<typeof TimelineQuerySchema>;

export const TimelineResponseSchema = z.object({
  events: z.array(JournalEventSchema),
  /** Pass as `before` for the next (older) page. */
  nextCursor: z.number().int().optional(),
  hasMore: z.boolean(),
});
export type TimelineResponse = z.infer<typeof TimelineResponseSchema>;

/** GET /kazusa/timeline/histogram (from, to, bucketMinutes + timeline filters). */
export const TimelineHistogramResponseSchema = z.object({
  buckets: z.array(
    z.object({
      start: z.number(),
      counts: z.partialRecord(
        z.enum(JOURNAL_KINDS as [JournalKind, ...JournalKind[]]),
        z.number().int().nonnegative(),
      ),
    }),
  ),
});
export type TimelineHistogramResponse = z.infer<
  typeof TimelineHistogramResponseSchema
>;

/* ========================================================================== */
/* Observer SSE events (PROPOSED — GET /kazusa/events?scope=observer)          */
/* ========================================================================== */

export const StatusStreamEventSchema = z.object({
  type: z.literal("status"),
  characterId: z.string(),
  status: CharacterStatusSchema,
});
export type StatusStreamEvent = z.infer<typeof StatusStreamEventSchema>;

export const JournalStreamEventSchema = z.object({
  type: z.literal("journal"),
  event: JournalEventSchema,
});
export type JournalStreamEvent = z.infer<typeof JournalStreamEventSchema>;

export const ClockStreamEventSchema = z.object({
  type: z.literal("clock"),
  clock: ClockStateSchema,
});
export type ClockStreamEvent = z.infer<typeof ClockStreamEventSchema>;

/** A character's re-anchored desire record (full replacement for that id). */
export const DesiresStreamEventSchema = z.object({
  type: z.literal("desires"),
  characterId: z.string(),
  record: DesireRecordSchema,
});
export type DesiresStreamEvent = z.infer<typeof DesiresStreamEventSchema>;

/**
 * A participant's new closed-form position record (full replacement for that
 * id): on every task-lease move, arrival, operator placement and change to who
 * they have noticed.
 */
export const LocationStreamEventSchema = z.object({
  type: z.literal("location"),
  characterId: z.string(),
  record: LocationRecordSchema,
});
export type LocationStreamEvent = z.infer<typeof LocationStreamEventSchema>;

/** The world's map changed on disk: refetch `GET /kazusa/places`. */
export const PlacesStreamEventSchema = z.object({ type: z.literal("places") });
export type PlacesStreamEvent = z.infer<typeof PlacesStreamEventSchema>;

/**
 * A world update was applied, restored or finished: the world's version and the
 * update it offers changed. Refetch `GET /kazusa/world`.
 */
export const WorldStreamEventSchema = z.object({ type: z.literal("world") });
export type WorldStreamEvent = z.infer<typeof WorldStreamEventSchema>;

/** Someone switched who they play: refetch the world and the cast. */
export const PlayerStreamEventSchema = z.object({ type: z.literal("player") });
export type PlayerStreamEvent = z.infer<typeof PlayerStreamEventSchema>;

/** Something changed between two characters' friends lists. */
export const FriendsStreamEventSchema = z.object({
  type: z.literal("friends"),
  pair: z.array(z.string()),
});
export type FriendsStreamEvent = z.infer<typeof FriendsStreamEventSchema>;

/**
 * What happens in chats the player isn't in, wrapped so it is never applied as
 * the player's own: a message, someone composing, or a change to the chat
 * list.
 */
export const ObservedStreamEventSchema = z.object({
  type: z.literal("observed"),
  event: z.discriminatedUnion("type", [
    MessageStreamEventSchema,
    TypingStreamEventSchema,
    ChatsStreamEventSchema,
  ]),
});
export type ObservedStreamEvent = z.infer<typeof ObservedStreamEventSchema>;

/**
 * `connected` with the observer-scope additions (journal high-water, status
 * seed).
 */
export const ObserverConnectedEventSchema = ConnectedEventSchema.extend({
  journalSeq: z.number().int().optional(),
  statuses: z.record(z.string(), CharacterStatusSchema).optional(),
});

export const StreamEventSchema = z.discriminatedUnion("type", [
  MessageStreamEventSchema,
  TypingStreamEventSchema,
  ReadStreamEventSchema,
  ObserverConnectedEventSchema,
  ChatsStreamEventSchema,
  StatusStreamEventSchema,
  JournalStreamEventSchema,
  ClockStreamEventSchema,
  FriendsStreamEventSchema,
  DesiresStreamEventSchema,
  StatsStreamEventSchema,
  LocationStreamEventSchema,
  PlacesStreamEventSchema,
  WorldStreamEventSchema,
  PlayerStreamEventSchema,
  ObservedStreamEventSchema,
]);
export type StreamEvent = z.infer<typeof StreamEventSchema>;
export type StreamEventType = StreamEvent["type"];
export type StreamEventOf<T extends StreamEventType> = Extract<
  StreamEvent,
  { type: T }
>;

/* ========================================================================== */
/* Client-side Parsing Helpers                                                */
/* ========================================================================== */

export function parseChatStreamEvent(raw: unknown): ChatStreamEvent | null {
  try {
    const result = ChatStreamEventSchema.safeParse(
      typeof raw === "string" ? JSON.parse(raw) : raw,
    );
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/** Parses any scope's SSE payload; unknown or malformed events return null. */
export function parseStreamEvent(raw: unknown): StreamEvent | null {
  try {
    const result = StreamEventSchema.safeParse(
      typeof raw === "string" ? JSON.parse(raw) : raw,
    );
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Read model: wiki (GET /kazusa/wiki, /wiki/page, /wiki/lint)                */
/* -------------------------------------------------------------------------- */

export const WikiListItemSchema = z.object({
  id: z.string(),
  kind: WikiKindSchema,
  name: z.string(),
  shortName: z.string().optional(),
  /** Other names it goes by, so a search finds it by any of them. */
  aliases: z.array(z.string()),
  summary: z.string(),
  /** A place's area, as written. */
  parent: z.string().optional(),
  /** Components: on the map, and something people are in. */
  place: z.boolean().optional(),
  group: z.boolean().optional(),
});
export type WikiListItem = z.infer<typeof WikiListItemSchema>;

/** One wiki's pages: the world's without `agent`, a character's with it. */
export const WikiListResponseSchema = z.object({
  pages: z.array(WikiListItemSchema),
  /**
   * Whether the world is in the current format. One that isn't yet shows who
   * knows its pages but can't edit that until ARONA upgrades it.
   */
  upgraded: z.boolean().optional(),
});
export type WikiListResponse = z.infer<typeof WikiListResponseSchema>;

export const WikiPageSchema = WikiListItemSchema.extend({
  /** The lead, verbatim Markdown. */
  lead: z.string(),
  sections: z.array(
    z.object({
      title: z.string(),
      text: z.string(),
      knownBy: z.array(z.string()),
    }),
  ),
  notes: z.array(
    z.object({
      date: z.string(),
      source: z.string(),
      certainty: z.string(),
      text: z.string(),
    }),
  ),
  history: z.array(
    z.object({ date: z.string(), news: z.boolean(), text: z.string() }),
  ),
  openThreads: z.array(z.string()),
  theyThinkOfMe: z.string().optional(),
  relation: z.string().optional(),
  /** The groups whose members know it, and how well. */
  known: z.array(WikiGroupSchema).optional(),
  /** On a character's page: the groups they are in, and how closely. */
  in: z.array(WikiGroupSchema).optional(),
  /** A person's home place. */
  home: z.string().optional(),
  /** Components: on the map, and something people are in. */
  place: z.boolean().optional(),
  group: z.boolean().optional(),
  /** How well everyone knows it, when everyone has heard of it. */
  everyone: z.enum(["heard of", "knows", "close"]).optional(),
  seen: z.string().optional(),
});
export type WikiPage = z.infer<typeof WikiPageSchema>;

export const KnowledgeSchema = z.object({
  depth: z.enum(["none", "heard of", "familiar", "intimate"]),
  why: z.string(),
});
export type Knowledge = z.infer<typeof KnowledgeSchema>;

/** One thing: canon, what `agent` makes of it, and how well they know it. */
export const WikiPageResponseSchema = z.object({
  world: WikiPageSchema.optional(),
  personal: WikiPageSchema.optional(),
  knowledge: KnowledgeSchema.optional(),
});
export type WikiPageResponse = z.infer<typeof WikiPageResponseSchema>;

/**
 * GET /kazusa/wiki/source?id=&agent=: one page's Markdown as written. A page
 * not written yet has `exists: false`, empty `text` and the path it would get.
 */
export const WikiSourceResponseSchema = z.object({
  id: z.string(),
  /** Relative to the wiki's root, e.g. `entities/places/plaza.md`. */
  path: z.string(),
  text: z.string(),
  exists: z.boolean(),
  /** What the save checks, so a write made meanwhile isn't lost. */
  hash: z.string().nullable(),
});
export type WikiSourceResponse = z.infer<typeof WikiSourceResponseSchema>;

/**
 * POST /kazusa/wiki/save. Answers with the new source, or 409 with `{ error,
 * current }` when the page changed since `base` was read. `base: null` means
 * the page must not exist yet; omitting it overwrites whatever is there. `kind`
 * places a new page; an existing one stays where it is.
 */
export const WikiSavePayloadSchema = z.object({
  id: WikiIdSchema,
  agent: z.string().min(1).optional(),
  kind: WikiKindSchema.optional(),
  text: z.string(),
  base: z.string().nullable().optional(),
});
export type WikiSavePayload = z.infer<typeof WikiSavePayloadSchema>;

/**
 * POST /kazusa/wiki/delete. The page is deleted for good. A World Wiki place
 * takes the map with it: what was in it moves up to its area, connections to it
 * go, homes and people there go to its area. Links to any deleted page become
 * plain text. With `base`, only the version that was read; 409 as for a save.
 */
export const WikiDeletePayloadSchema = WikiSavePayloadSchema.pick({
  id: true,
  agent: true,
  base: true,
});
export type WikiDeletePayload = z.infer<typeof WikiDeletePayloadSchema>;

/** What a delete or rename did besides the page itself. */
export const WikiEditResultSchema = z.object({
  /** The page's id now: the new one after a rename. */
  id: z.string(),
  /** Other pages rewritten, relative to the world folder. */
  changed: z.array(z.string()),
  /** People put somewhere else because their place went. */
  relocated: z.array(
    z.object({ id: z.string(), from: z.string(), to: z.string() }),
  ),
});
export type WikiEditResult = z.infer<typeof WikiEditResultSchema>;

/**
 * Every wiki's problems: the World Wiki's, then each character's own, whose
 * findings name the character (`agent`). `page` is `world/<id>` or
 * `<agent>/<id>`.
 */
export const WikiLintResponseSchema = z.object({
  findings: z.array(
    z.object({
      level: z.enum(["error", "warning"]),
      page: z.string(),
      message: z.string(),
      agent: z.string().optional(),
    }),
  ),
});
export type WikiLintResponse = z.infer<typeof WikiLintResponseSchema>;
