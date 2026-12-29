import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { Readable } from "node:stream";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  BridgeLinkCodeResponseSchema,
  BridgesResponseSchema,
  invitedId,
  VIEWER_PERSON_HEADER,
  VIEWER_ROLE_HEADER,
  WORLD_ACCESS_FILE,
  writePerson,
  type Person,
} from "@kazusa/client";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NotFriends } from "../messaging/friends.ts";
import type { Messaging, MessagingEvent } from "../messaging/messaging.ts";
import type { ProviderKeys } from "../providers/keys.ts";
import { fakePlayers } from "../player-fake.ts";
import { createUserSettings, type UserSettings } from "../user-settings.ts";
import { WATCHING } from "./bridge.ts";
import type {
  BridgeLink,
  BridgeTransport,
  IncomingLine,
  PlatformAccount,
  TransportHandlers,
} from "./bridge.ts";
import { registerBridges, resetSharedBridge } from "./register.ts";

type Handler = (req: unknown, res: unknown) => Promise<boolean>;

afterEach(() => resetSharedBridge());

const worlds: string[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) rmSync(world, { recursive: true });
});

const roster = () => new Set(["sensei", "hina"]);

function setup() {
  const config = { gateway: { auth: { token: "test-service-token" } } };
  const routes: Record<string, Handler> = {};
  const starts: ((
    event: unknown,
    ctx: { abortSignal?: AbortSignal },
  ) => void)[] = [];
  const tokens = new Map<string, string>();
  const keys: ProviderKeys = {
    has: (id) => tokens.has(id),
    read: (id) => tokens.get(id),
    save: async (id, key) => void tokens.set(id, key),
    remove: async (id) => void tokens.delete(id),
  };
  const links = new Map<string, BridgeLink>();
  const playing: Record<string, string> = { "user:sensei": "sensei" };
  const world = mkdtempSync(path.join(tmpdir(), "kazusa-bridges-"));
  worlds.push(world);
  /** Who the owner lets in, as the app keeps it. */
  const letIn = (members: { id: string; role: "play" | "view" }[]) => {
    const file = path.join(world, WORLD_ACCESS_FILE);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        public: false,
        members: members.map((member) => ({
          ...member,
          name: "Mina",
          code: "c".repeat(32),
        })),
      }),
    );
  };
  const left = vi.fn();
  const here = vi.fn((_person: string) => left);
  const settingsRows = new Map<string, UserSettings>();
  const settingsStore = {
    lookup: async (key: string) => settingsRows.get(key),
    register: async (key: string, value: UserSettings) =>
      void settingsRows.set(key, value),
    delete: async (key: string) => settingsRows.delete(key),
    entries: async () =>
      [...settingsRows].map(([key, value]) => ({ key, value, createdAt: 0 })),
  };
  const store = {
    lookup: async (key: string) => links.get(key),
    register: async (key: string, value: BridgeLink) =>
      void links.set(key, value),
    delete: async (key: string) => links.delete(key),
    entries: async () =>
      [...links].map(([key, value]) => ({ key, value, createdAt: 0 })),
  };
  let listener: ((event: MessagingEvent) => void) | undefined;
  const members = new Map<string, string[]>();
  /** What happens while a change waits in Messaging's queue. */
  const queued = vi.fn(async () => {});
  const messaging = {
    postAsGuest: vi.fn(async () => "id"),
    membersOf: vi.fn(async (chatId: string) => members.get(chatId) ?? []),
    hasChat: vi.fn(async (chatId: string) => chatId !== "group:gone"),
    manageChat: vi.fn(
      async (
        agentId: string,
        input: { sessionKey: string },
        assertCurrent?: () => void,
      ) => {
        await queued();
        try {
          assertCurrent?.();
        } catch (cause) {
          // As OpenClaw's store does, asked as the chat is saved.
          throw new Error("Couldn't save.", { cause });
        }
        const chatId = `group:${input.sessionKey.split(":").at(-1)}`;
        if (chatId === "group:closed")
          throw new Error("That chat isn't open to join, so this did not run.");
        members.set(chatId, [...(members.get(chatId) ?? []), agentId]);
        return {};
      },
    ),
    // As Messaging does: the line is a message event, then its id.
    send: vi.fn(
      async (
        sender: string,
        senderName: string,
        input: { sessionKey: string; text: string; requestId: string },
        assertCurrent?: () => void,
      ) => {
        await queued();
        assertCurrent?.();
        const kind = input.sessionKey.startsWith("chat:direct:")
          ? "direct"
          : "group";
        const chatId =
          kind === "direct"
            ? "direct:dm"
            : `group:${input.sessionKey.split(":").at(-1)}`;
        const messageId = `said-${input.requestId}`;
        listener?.({
          type: "message",
          delivery: {
            id: messageId,
            sequence: 1,
            sender,
            senderName,
            chatId,
            audience: [...new Set([sender, ...(members.get(chatId) ?? [])])],
            timestamp: 0,
            copies: [],
            params: { ...input, title: null },
          },
        });
        return { messageId };
      },
    ),
    onAnyEvent: (next: (event: MessagingEvent) => void) => {
      listener = next;
      return () => (listener = undefined);
    },
  };
  let handlers: TransportHandlers | undefined;
  const removed: string[] = [];
  const undelivered: [string, string | undefined][] = [];
  const transport = vi.fn((token: string): BridgeTransport => ({
    start: async (given) => {
      if (token !== "good") throw new Error("Discord refused the token.");
      handlers = given;
      return { name: "Office Bot" };
    },
    post: async () => {},
    remove: async (_channelId, messageId) => void removed.push(messageId),
    typing: async () => {},
    markUndelivered: async (line, reason) =>
      void undelivered.push([line.messageId, reason]),
    stop: async () => {},
    check: async (channelId) =>
      channelId === "333"
        ? { problem: "The bot can't see this channel." }
        : { name: `channel-${channelId}`, server: "Kivotos" },
  }));
  registerBridges(
    {
      config,
      runtime: {
        config: { current: () => config },
        agent: { resolveAgentWorkspaceDir: () => "/nowhere" },
      },
      logger: { warn: vi.fn() },
      on: (name: string, handler: (typeof starts)[number]) => {
        if (name === "gateway_start") starts.push(handler);
      },
      registerHttpRoute: (route: { path: string; handler: Handler }) => {
        routes[route.path] = route.handler;
      },
    } as unknown as OpenClawPluginApi,
    {
      messaging: messaging as unknown as Messaging,
      // Asked each time, as the stage is: who is played changes.
      players: {
        operator: { id: "user:sensei", name: "Sensei" },
        of: (viewer) => fakePlayers(playing).of(viewer),
        playing: (person) => fakePlayers(playing).playing(person),
        playingNow: (person) => fakePlayers(playing).playingNow(person),
      },
      absence: { here },
      userSettings: createUserSettings(settingsStore),
      roster,
      keys,
      transport,
      store,
      world,
    },
  );

  const call = async (route: string, body?: unknown, person?: Person) => {
    const req = Readable.from(
      body === undefined ? [] : [Buffer.from(JSON.stringify(body))],
    ) as unknown as IncomingMessage;
    Object.assign(req, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: "Bearer test-service-token",
        ...(person
          ? {
              [VIEWER_ROLE_HEADER]: "collaborator",
              [VIEWER_PERSON_HEADER]: writePerson(person),
            }
          : {}),
      },
      url: route,
      socket: new Socket(),
    });
    const res = new ServerResponse(req);
    let text = "";
    res.write = ((chunk: string) => ((text += chunk), true)) as never;
    res.end = ((chunk?: string) => {
      if (chunk) text += chunk;
      return res;
    }) as never;
    await routes[route](req, res);
    return { status: res.statusCode, body: JSON.parse(text) as unknown };
  };
  return {
    call,
    tokens,
    links,
    messaging,
    starts,
    write: (line: IncomingLine) => handlers?.line(line),
    link: (code: string, account: PlatformAccount) =>
      handlers?.link(code, account) ?? Promise.resolve(""),
    playing,
    letIn,
    queued,
    here,
    left,
    removed,
    undelivered,
    members,
    settingsRows,
    listening: () => listener !== undefined,
  };
}

describe("registerBridges", () => {
  it("connects with a saved token, says when Discord refuses one, and never sends it back", async () => {
    const h = setup();
    expect(h.listening()).toBe(true);
    const off = await h.call("/kazusa/bridges");
    expect(BridgesResponseSchema.parse(off.body)).toEqual({
      discord: { hasToken: false, status: { state: "off" } },
      links: [],
    });

    const bad = await h.call("/kazusa/bridges/token", { token: "bad" });
    expect(BridgesResponseSchema.parse(bad.body).discord).toEqual({
      hasToken: true,
      status: { state: "failed", error: "Error: Discord refused the token." },
    });
    const good = await h.call("/kazusa/bridges/token", { token: "good" });
    expect(good.body).toEqual({
      discord: {
        hasToken: true,
        status: { state: "connected", name: "Office Bot" },
      },
      links: [],
    });
    expect(JSON.stringify(good.body)).not.toContain('good"');

    const removed = await h.call("/kazusa/bridges/token", { token: null });
    expect(removed.body).toMatchObject({
      discord: { hasToken: false, status: { state: "off" } },
    });
  });

  it("links one group to one channel, and takes in what is written there", async () => {
    const h = setup();
    h.tokens.set("discord", "good");
    h.links.set("group:office", { platform: "discord", channelId: "111" });
    for (const start of h.starts) start({}, {});
    await vi.waitFor(async () =>
      expect((await h.call("/kazusa/bridges")).body).toMatchObject({
        discord: { status: { state: "connected" } },
        links: [
          { chatId: "group:office", platform: "discord", channelId: "111" },
        ],
      }),
    );

    h.write({
      channelId: "111",
      messageId: "1",
      author: { id: "42", name: "Fan" },
      text: "Hello?",
    });
    await vi.waitFor(() =>
      expect(h.messaging.postAsGuest).toHaveBeenCalledWith(
        expect.objectContaining({
          chatId: "group:office",
          guest: "guest:discord-21iy4g9bqg",
        }),
      ),
    );

    const taken = await h.call("/kazusa/bridges/link", {
      chatId: "group:other",
      channelId: "111",
    });
    expect(taken.status).toBeGreaterThanOrEqual(400);
    const gone = await h.call("/kazusa/bridges/link", {
      chatId: "group:gone",
      channelId: "444",
    });
    expect(gone).toEqual({
      status: 400,
      body: { error: "That chat isn't in this world." },
    });
    // A conversation in person ends, and nobody on Discord is there.
    const huddle = await h.call("/kazusa/bridges/link", {
      chatId: "huddle:abc",
      channelId: "222",
    });
    expect(huddle).toEqual({
      status: 400,
      body: { error: "Only a group or a direct chat can be linked." },
    });

    const moved = await h.call("/kazusa/bridges/link", {
      chatId: "group:office",
      channelId: "222",
    });
    expect(moved.body).toMatchObject({
      links: [{ chatId: "group:office", channelId: "222" }],
    });
    // A channel the bot can't see is refused with why, and the link stays.
    const hidden = await h.call("/kazusa/bridges/link", {
      chatId: "group:office",
      channelId: "333",
    });
    expect(hidden).toEqual({
      status: 400,
      body: { error: "The bot can't see this channel." },
    });
    expect((await h.call("/kazusa/bridges")).body).toMatchObject({
      links: [
        {
          chatId: "group:office",
          channelId: "222",
          channelName: "channel-222",
          server: "Kivotos",
        },
      ],
    });
    const unlinked = await h.call("/kazusa/bridges/link", {
      chatId: "group:office",
      channelId: null,
    });
    expect(unlinked.body).toMatchObject({ links: [] });
  });

  it("links a person's own Discord account, and says what they write as whoever they play", async () => {
    const h = setup();
    expect((await h.call("/kazusa/bridges/account")).body).toEqual({
      account: null,
      bot: null,
    });
    // No bot to send a code to yet.
    expect((await h.call("/kazusa/bridges/account/code", {})).status).toBe(400);

    h.tokens.set("discord", "good");
    h.links.set("group:office", { platform: "discord", channelId: "111" });
    for (const start of h.starts) start({}, {});
    await vi.waitFor(async () =>
      expect((await h.call("/kazusa/bridges/account")).body).toMatchObject({
        bot: "Office Bot",
      }),
    );
    const made = await h.call("/kazusa/bridges/account/code", {});
    const { code } = BridgeLinkCodeResponseSchema.parse(made.body);
    const fan = { id: "42", name: "Flying_Banana" };
    expect(await h.link(code, fan)).toContain("Linked");
    expect((await h.call("/kazusa/bridges/account")).body).toMatchObject({
      account: { name: "Flying_Banana" },
    });

    // Their line is said as Sensei, who joins the open group first.
    h.write({
      channelId: "111",
      messageId: "900",
      author: fan,
      text: "On my way.",
    });
    await vi.waitFor(() => expect(h.removed).toEqual(["900"]));
    expect(h.messaging.manageChat).toHaveBeenCalledWith(
      "sensei",
      { action: "join", sessionKey: "chat:group:office" },
      expect.any(Function),
      roster,
    );
    expect(h.messaging.send).toHaveBeenCalledWith(
      "sensei",
      "Sensei",
      {
        sessionKey: "chat:group:office",
        text: "On my way.",
        requestId: "discord:900",
      },
      expect.any(Function),
      roster,
      true,
    );
    expect(h.messaging.postAsGuest).not.toHaveBeenCalled();

    const unlinked = await h.call("/kazusa/bridges/account/unlink", {});
    expect(unlinked.body).toMatchObject({ account: null });
    expect(h.settingsRows.size).toBe(0);
    // Unlinked, they write as a guest again.
    h.write({ channelId: "111", messageId: "901", author: fan, text: "Hi." });
    await vi.waitFor(() =>
      expect(h.messaging.postAsGuest).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: "discord:901" }),
      ),
    );
  });

  describe("someone invited", () => {
    const MINA = "0b7f3f0e-3d0c-4c55-9a53-6d1f7a5b1c11";
    const mina: Person = { id: invitedId(MINA), name: "Mina" };
    const account = { id: "77", name: "mina.plays" };

    /** Mina, let in to play as Hina, with her account linked. */
    async function linked() {
      const h = setup();
      h.playing[mina.id] = "hina";
      h.letIn([{ id: MINA, role: "play" }]);
      h.tokens.set("discord", "good");
      h.links.set("group:office", { platform: "discord", channelId: "111" });
      h.members.set("group:office", ["sensei", "hina"]);
      for (const start of h.starts) start({}, {});
      await vi.waitFor(async () =>
        expect(
          (await h.call("/kazusa/bridges/account", undefined, mina)).body,
        ).toEqual({ account: null, bot: "Office Bot" }),
      );
      const { code } = BridgeLinkCodeResponseSchema.parse(
        (await h.call("/kazusa/bridges/account/code", {}, mina)).body,
      );
      expect(await h.link(code, account)).toContain("Linked");
      let id = 0;
      return {
        ...h,
        say: (text: string, channelId = "111") =>
          h.write({ channelId, messageId: `${++id}`, author: account, text }),
      };
    }

    it("links their own account, and speaks as whoever they play", async () => {
      const h = await linked();
      expect(
        (await h.call("/kazusa/bridges/account", undefined, mina)).body,
      ).toMatchObject({ account: { name: "mina.plays" } });
      // The owner's is another: neither sees or unlinks the other's.
      expect((await h.call("/kazusa/bridges/account")).body).toMatchObject({
        account: null,
      });
      await h.call("/kazusa/bridges/account/unlink", {});
      expect([...h.settingsRows.keys()]).toEqual([mina.id]);

      h.say("On my way.");
      await vi.waitFor(() => expect(h.removed).toEqual(["1"]));
      expect(h.messaging.send).toHaveBeenCalledWith(
        "hina",
        "Hina",
        expect.objectContaining({ text: "On my way." }),
        expect.any(Function),
        roster,
        true,
      );
      // Writing there counts as being here.
      expect(h.here).toHaveBeenCalledWith(mina.id);
      expect(h.left).toHaveBeenCalledTimes(1);

      await h.call("/kazusa/bridges/account/unlink", {}, mina);
      expect(h.settingsRows.size).toBe(0);
    });

    it.each([
      ["removed", []],
      ["only let to view", [{ id: MINA, role: "view" as const }]],
    ])(
      "is a guest once %s, even while the Gateway has them playing",
      async (_, members) => {
        const h = await linked();
        h.letIn(members);
        h.say("Still me.");
        await vi.waitFor(() =>
          expect(h.messaging.postAsGuest).toHaveBeenCalledWith(
            expect.objectContaining({ name: "mina.plays", text: "Still me." }),
          ),
        );
        expect(h.messaging.send).not.toHaveBeenCalled();
        expect(h.here).not.toHaveBeenCalled();
      },
    );

    it("says nothing when removed between writing and being heard", async () => {
      const h = await linked();
      // The Gateway still has her as Hina, all through.
      Object.defineProperty(h.playing, mina.id, {
        get: () => {
          h.letIn([]);
          return "hina";
        },
      });
      h.say("Look at this.");
      await vi.waitFor(() => expect(h.undelivered).toEqual([["1", WATCHING]]));
      expect(h.messaging.send).not.toHaveBeenCalled();
    });

    it.each([
      ["joining the group", ["sensei"]],
      ["saying the line", ["sensei", "hina"]],
    ])(
      "says nothing when removed while %s waits its turn",
      async (_, members) => {
        const h = await linked();
        h.members.set("group:office", members);
        h.queued.mockImplementationOnce(async () => h.letIn([]));
        h.say("Look at this.");
        await vi.waitFor(() =>
          expect(h.undelivered).toEqual([["1", WATCHING]]),
        );
        expect(h.members.get("group:office")).toEqual(members);
        expect(h.removed).toEqual([]);
      },
    );

    it("links nothing with a code made before they were removed", async () => {
      const h = await linked();
      await h.call("/kazusa/bridges/account/unlink", {}, mina);
      const { code } = BridgeLinkCodeResponseSchema.parse(
        (await h.call("/kazusa/bridges/account/code", {}, mina)).body,
      );
      h.letIn([]);
      expect(await h.link(code, account)).toContain("can't play");
      expect(h.settingsRows.size).toBe(0);
    });

    it("leaves an account one person's when two link it at once", async () => {
      const h = await linked();
      await h.call("/kazusa/bridges/account/unlink", {}, mina);
      const codes = await Promise.all(
        [mina, undefined].map(async (person) =>
          BridgeLinkCodeResponseSchema.parse(
            (await h.call("/kazusa/bridges/account/code", {}, person)).body,
          ),
        ),
      );
      await Promise.all(codes.map(({ code }) => h.link(code, account)));
      expect([...h.settingsRows.keys()]).toEqual(["user:sensei"]);
    });

    it("is told so when they play nobody", async () => {
      const h = await linked();
      delete h.playing[mina.id];
      h.say("Hello?");
      await vi.waitFor(() => expect(h.undelivered).toEqual([["1", WATCHING]]));
      expect(h.messaging.send).not.toHaveBeenCalled();
      expect(h.here).not.toHaveBeenCalled();
    });

    it("says nothing in a chat that is the owner's alone", async () => {
      const h = await linked();
      h.members.set("group:office", ["hina", "user:sensei"]);
      h.say("Hello?");
      await vi.waitFor(() =>
        expect(h.undelivered).toEqual([
          ["1", expect.stringContaining("Only the world's owner")],
        ]),
      );
      expect(h.messaging.send).not.toHaveBeenCalled();
    });
  });

  it("links a direct chat: only a linked account speaks into it", async () => {
    const h = setup();
    h.tokens.set("discord", "good");
    h.links.set("direct:dm", { platform: "discord", channelId: "555" });
    h.members.set("direct:dm", ["hina", "sensei"]);
    for (const start of h.starts) start({}, {});
    await vi.waitFor(async () =>
      expect((await h.call("/kazusa/bridges/account")).body).toMatchObject({
        bot: "Office Bot",
      }),
    );
    const { code } = BridgeLinkCodeResponseSchema.parse(
      (await h.call("/kazusa/bridges/account/code", {})).body,
    );
    await h.link(code, { id: "42", name: "Flying_Banana" });

    // Someone else in the channel: a direct chat is two people's.
    h.write({
      channelId: "555",
      messageId: "1",
      author: { id: "77", name: "Stranger" },
      text: "Hi?",
    });
    h.write({
      channelId: "555",
      messageId: "2",
      author: { id: "42", name: "Flying_Banana" },
      text: "Hina, are you free?",
    });
    await vi.waitFor(() =>
      expect(h.messaging.send).toHaveBeenCalledWith(
        "sensei",
        "Sensei",
        {
          sessionKey: "chat:direct:hina",
          text: "Hina, are you free?",
          requestId: "discord:2",
        },
        expect.any(Function),
        roster,
        true,
      ),
    );
    expect(h.messaging.postAsGuest).not.toHaveBeenCalled();
    expect(h.messaging.manageChat).not.toHaveBeenCalled();
  });

  it("marks a line that can't be said, and tells its writer why", async () => {
    const h = setup();
    h.tokens.set("discord", "good");
    h.links.set("group:closed", { platform: "discord", channelId: "666" });
    for (const start of h.starts) start({}, {});
    await vi.waitFor(async () =>
      expect((await h.call("/kazusa/bridges/account")).body).toMatchObject({
        bot: "Office Bot",
      }),
    );
    const { code } = BridgeLinkCodeResponseSchema.parse(
      (await h.call("/kazusa/bridges/account/code", {})).body,
    );
    await h.link(code, { id: "42", name: "Flying_Banana" });
    h.write({
      channelId: "666",
      messageId: "1",
      author: { id: "42", name: "Flying_Banana" },
      text: "Hello?",
    });
    await vi.waitFor(() =>
      expect(h.undelivered).toEqual([
        [
          "1",
          "Sensei, whom you play in Kazusa, isn't in the chat this channel is linked to, and it isn't open to join, so nobody heard that.",
        ],
      ]),
    );
    expect(h.messaging.send).not.toHaveBeenCalled();
    expect(h.removed).toEqual([]);
  });

  it("tells a linked person when whoever they play isn't friends with the other", async () => {
    const h = setup();
    h.tokens.set("discord", "good");
    h.links.set("direct:dm", { platform: "discord", channelId: "555" });
    h.members.set("direct:dm", ["hina", "sensei"]);
    h.messaging.send.mockRejectedValueOnce(new NotFriends("Not friends."));
    for (const start of h.starts) start({}, {});
    await vi.waitFor(async () =>
      expect((await h.call("/kazusa/bridges/account")).body).toMatchObject({
        bot: "Office Bot",
      }),
    );
    const { code } = BridgeLinkCodeResponseSchema.parse(
      (await h.call("/kazusa/bridges/account/code", {})).body,
    );
    await h.link(code, { id: "42", name: "Flying_Banana" });
    h.write({
      channelId: "555",
      messageId: "1",
      author: { id: "42", name: "Flying_Banana" },
      text: "Hina, are you free?",
    });
    await vi.waitFor(() =>
      expect(h.undelivered).toEqual([
        [
          "1",
          "Sensei, whom you play in Kazusa, isn't friends with hina, so nobody heard that.",
        ],
      ]),
    );
    expect(h.removed).toEqual([]);
  });

  it("lets only one of two link requests claim a channel", async () => {
    const h = setup();
    h.tokens.set("discord", "good");
    for (const start of h.starts) start({}, {});
    await vi.waitFor(async () =>
      expect((await h.call("/kazusa/bridges/account")).body).toMatchObject({
        bot: "Office Bot",
      }),
    );
    const [first, second] = await Promise.all([
      h.call("/kazusa/bridges/link", { chatId: "group:a", channelId: "777" }),
      h.call("/kazusa/bridges/link", { chatId: "group:b", channelId: "777" }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 400]);
    expect(
      [...h.links.values()].filter((link) => link.channelId === "777"),
    ).toHaveLength(1);
  });

  it("connects nothing for a start that was stopped while links loaded", async () => {
    const h = setup();
    h.tokens.set("discord", "good");
    const stopped = new AbortController();
    stopped.abort();
    for (const start of h.starts) start({}, { abortSignal: stopped.signal });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await h.call("/kazusa/bridges")).body).toMatchObject({
      discord: { status: { state: "off" } },
    });
  });
});
