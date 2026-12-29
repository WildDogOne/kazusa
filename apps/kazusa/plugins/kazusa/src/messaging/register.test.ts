import { EventEmitter } from "node:events";
import { beginGatewayLifetime, noteShutdown } from "../shutdown.ts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { Socket } from "node:net";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import path from "node:path";
import type {
  OpenClawPluginApi,
  OpenClawPluginToolContext,
} from "openclaw/plugin-sdk/core";
import {
  appendSessionTranscriptMessageByIdentityStrict,
  publishSessionTranscriptUpdateByIdentity,
} from "openclaw/plugin-sdk/session-transcript-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChatsResponseSchema,
  MessagesResponseSchema,
  ObservedChatsResponseSchema,
  SendResponseSchema,
  StreamEventSchema,
  writePerson,
  type StreamEvent,
} from "@kazusa/client";
import type { Messaging, MessageDelivery } from "./messaging.ts";
import type { ConversationSource } from "../perception/types.ts";
import { KazusaRealtimeBroadcaster } from "../realtime.ts";
import { registerMessaging, speechReply } from "./register.ts";
import { beginTurn } from "../turn.ts";
import { mirroredStore } from "./message-store.fake.ts";
import { fakePlayer, fakePlayers } from "../player-fake.ts";

vi.mock("openclaw/plugin-sdk/session-transcript-runtime", () => ({
  appendSessionTranscriptMessageByIdentityStrict: vi.fn(),
  publishSessionTranscriptUpdateByIdentity: vi.fn(async () => {}),
}));

const directories: string[] = [];
const instances: Messaging[] = [];
const append = vi.mocked(appendSessionTranscriptMessageByIdentityStrict);

async function setup(
  pluginConfig: Record<string, unknown> = {},
  options: Partial<
    Pick<
      Parameters<typeof registerMessaging>[1],
      | "release"
      | "observer"
      | "absence"
      | "players"
      | "broadcaster"
      | "perception"
      | "placeOf"
      | "appendLedger"
      | "wearing"
      | "redescribe"
      | "speechCheck"
      | "voice"
    >
  > = {},
) {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "kazusa-message-"));
  directories.push(workspace);
  // Their name is their World Wiki page's.
  const wiki = path.join(workspace, "wiki-world");
  await mkdir(path.join(wiki, "entities", "characters"), { recursive: true });
  await writeFile(
    path.join(wiki, "entities", "characters", "alice.md"),
    "---\nname: Alice Lin\n---\nCharacter biography.",
  );
  const registerTool = vi.fn();
  const registerService = vi.fn();
  type HttpRoute = Parameters<OpenClawPluginApi["registerHttpRoute"]>[0];
  const routes = new Map<string, HttpRoute>();
  const registerHttpRoute = vi.fn((params: HttpRoute) => {
    routes.set(params.path, params);
  });
  const dispose = vi.fn();
  const retained = new Map<string, MessageDelivery>();
  const chats = new Map<string, unknown>();
  const outbox = new Map<string, unknown>();
  const config = {
    gateway: { auth: { token: "test-service-token" } },
    agents: { entries: { alice: {}, bob: {}, carol: {} } },
  };
  const resolveAgentIdentity = vi.fn(() => undefined);
  const entries = new Map<
    string,
    { sessionId: string; displayName?: string }
  >();
  const patchSessionEntry = vi.fn(async ({ sessionKey, update }) => {
    const current = entries.get(sessionKey) ?? { sessionId: "" };
    const next = { ...current, ...update(current) };
    entries.set(sessionKey, next);
    return next;
  });
  // Partial SDK host, confined to the test boundary.
  const api = {
    config,
    pluginConfig: {
      ...pluginConfig,
      memory: { wikiDir: wiki, ...(pluginConfig.memory as object | undefined) },
    },
    registerTool,
    registerService,
    registerHttpRoute,
    lifecycle: {
      onDispose: dispose,
      runInBackgroundContext: <T>(run: () => T): T => run(),
    },
    logger: { warn: vi.fn() },
    runtime: {
      state: {
        openKeyedStore: ({ namespace }: { namespace: string }) => {
          const map: Map<string, unknown> =
            namespace === "chats"
              ? chats
              : namespace === "outbox"
                ? outbox
                : retained;
          return {
            lookup: async (key: string) => structuredClone(map.get(key)),
            register: async (
              key: string,
              value: unknown,
              options?: { assertCurrent?: () => void },
            ) => {
              options?.assertCurrent?.();
              map.set(key, structuredClone(value));
            },
            delete: async (key: string) => map.delete(key),
            entries: async () =>
              [...map].map(([key, value]) => ({
                key,
                value: structuredClone(value),
                createdAt: Date.now(),
              })),
          };
        },
      },
      agent: {
        resolveAgentIdentity,
        resolveAgentWorkspaceDir: () => workspace,
        session: { patchSessionEntry },
      },
    },
  } as unknown as OpenClawPluginApi;
  Object.assign(api, {
    runtime: { ...api.runtime, config: { current: () => api.config } },
  });
  const receive = vi.fn(async () => {});
  const messaging = registerMessaging(api, {
    // The test clock is paused; nothing here is about holding still.
    release: AbortSignal.abort(),
    clock: {
      init: async () => {},
      time: () => 123456,
      now: () => ({ simTime: 123456, speed: 0, formatted: "" }),
    },
    perception: { receive },
    messages: mirroredStore(retained),
    players: fakePlayer("carol"),
    ...options,
  });
  instances.push(messaging);
  const context: OpenClawPluginToolContext<2> = {
    agentId: "alice",
    sessionKey: "agent:alice:brain",
    sessionId: "alice-brain-session",
    assertInvocationCurrent: vi.fn(),
  };
  let nextCall = 0;
  const executeTool = (
    name: string,
    input: unknown,
    overrides: Partial<OpenClawPluginToolContext<2>> = {},
    toolCallId = `call-${++nextCall}`,
  ) =>
    registerTool.mock.calls[0][0]
      .create({ ...context, ...overrides })
      .find((tool: { name: string }) => tool.name === name)
      .execute(toolCallId, input);
  const execute = (
    input: unknown = {
      sessionKey: "chat:direct:bob",
      text: "Hello Bob",
    },
    overrides: Partial<OpenClawPluginToolContext<2>> = {},
  ) => executeTool("send_message", input, overrides);
  /** Start a group of Alice, Bob and Carol, then say something in it. */
  const inGroup = async (
    title: string,
    lines: readonly string[],
    overrides: Partial<OpenClawPluginToolContext<2>> = {},
  ) => {
    const group = await executeTool(
      "create_group",
      { members: ["bob", "carol"], title },
      overrides,
    );
    return execute(
      { sessionKey: group.details.sessionKey, text: lines.join("\n") },
      overrides,
    );
  };
  return {
    execute,
    inGroup,
    executeTool,
    entries,
    chats,
    api,
    workspace,
    registerService,
    dispose,
    messaging,
    receive,
    retained,
    patchSessionEntry,
    registerTool,
    routes,
  };
}

/** The console is the system agent, wearing `face` in a world of its own. */
async function wearing(h: Awaited<ReturnType<typeof setup>>, face: string) {
  const world = path.join(h.workspace, "world");
  await mkdir(world, { recursive: true });
  await writeFile(
    path.join(world, "package.json"),
    JSON.stringify({ name: "test", kazusa: { systemAgent: face } }),
  );
  vi.spyOn(process, "cwd").mockReturnValue(world);
  Object.assign(h.api.config.agents ?? {}, {
    defaults: { systemAgent: { agentId: "console" } },
    entries: { ...h.api.config.agents?.entries, console: {} },
  });
}

/** The headers of someone the owner invited, `user:<name>`. */
function invited(name: string): Record<string, string> {
  return {
    "x-kazusa-role": "collaborator",
    "x-kazusa-person": writePerson({ id: `user:${name}`, name }),
  };
}

type Harness = Awaited<ReturnType<typeof setup>>;

/** One request, as the owner unless `headers` say otherwise. */
async function ask(
  h: Harness,
  url: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const route = h.routes.get(`/kazusa/${url.split("?")[0]}`);
  if (!route) throw new Error(`Missing route: ${url}`);
  let status = 200;
  let json = "";
  await route.handler(
    Object.assign(
      Readable.from(
        body === undefined ? [] : [Buffer.from(JSON.stringify(body))],
      ),
      {
        method: body === undefined ? "GET" : "POST",
        url: `/kazusa/${url}`,
        headers: { authorization: "Bearer test-service-token", ...headers },
        socket: new Socket(),
      },
    ) as unknown as IncomingMessage,
    {
      writeHead: (code: number) => {
        status = code;
      },
      setHeader: () => {},
      end: (data: string) => {
        json = data;
      },
    } as unknown as ServerResponse,
  );
  return { status, body: JSON.parse(json) as unknown };
}

/** An open event stream, and what it has said since it connected. */
async function openStream(h: Harness, headers: Record<string, string> = {}) {
  const route = h.routes.get("/kazusa/events");
  if (!route) throw new Error("Missing route: /kazusa/events");
  let events: StreamEvent[] = [];
  const res = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    writableLength: 0,
    setHeader: () => {},
    writeHead: () => {},
    write: (chunk: string) => {
      events.push(
        StreamEventSchema.parse(JSON.parse(chunk.split("data: ")[1])),
      );
      return true;
    },
    end: () => {},
    destroy: () => {},
  });
  await route.handler(
    Object.assign(Readable.from([]), {
      method: "GET",
      url: "/kazusa/events",
      headers: { authorization: "Bearer test-service-token", ...headers },
      socket: new Socket(),
    }) as unknown as IncomingMessage,
    res as unknown as ServerResponse,
  );
  events = [];
  return {
    events: () => events,
    clear: () => {
      events = [];
    },
    close: () => res.emit("close"),
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  // Each test is a fresh process: no world state left from the last one.
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for("kazusa.messaging.state")
  ];
  append.mockImplementation(async ({ message }) => ({
    kind: "result",
    result: { messageId: message.idempotencyKey ?? "" },
  }));
});

afterEach(async () => {
  for (const instance of instances.splice(0)) instance.dispose();
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("send_message SDK integration", () => {
  it("holds back a send into a chat they let go", async () => {
    const holdBack = vi.fn(async () => false);
    const h = await setup(
      {},
      { perception: { receive: vi.fn(async () => {}), holdBack } },
    );
    await h.execute();
    holdBack.mockResolvedValue(true);
    await expect(h.execute()).rejects.toThrow("Not sent yet");
    expect(holdBack).toHaveBeenLastCalledWith(
      "alice",
      "chat:direct:bob",
      expect.any(Number),
    );
  });

  it("routes the console's chat to its brain, where it speaks as who it wears, paused or not", async () => {
    const release = new AbortController();
    const h = await setup({}, { release: release.signal });
    await wearing(h, "alice");
    const console = {
      agentId: "console",
      sessionKey: "agent:console:brain",
      sessionId: "console-brain",
    };
    // The operator writes first: their line reaches the console, not Alice.
    // Unpaced: the test's clock is paused, and pacing isn't what this is about.
    await h.messaging.speak(
      "user:sensei",
      "Sensei",
      { members: ["alice"], messages: ["Hi"], requestId: "operator" },
      undefined,
      undefined,
      true,
    );
    await vi.waitFor(() =>
      expect(h.receive).toHaveBeenCalledWith(
        "console",
        expect.objectContaining({
          sessionKey: "agent:alice:chat:direct:user:sensei",
        }),
      ),
    );
    // A character's line to Alice reaches Alice.
    await h.messaging.speak(
      "bob",
      "Bob",
      { members: ["alice"], messages: ["Hey"], requestId: "bob" },
      undefined,
      undefined,
      true,
    );
    await vi.waitFor(() =>
      expect(h.receive).toHaveBeenCalledWith(
        "alice",
        expect.objectContaining({ sessionKey: "agent:alice:chat:direct:bob" }),
      ),
    );
    // Paused, the console still answers, and as Alice.
    const sent = await h.execute(
      { sessionKey: "chat:direct:user:sensei", text: "Hello" },
      console,
    );
    expect(sent.details.said).toEqual(["Hello"]);
    expect(
      [...h.retained.values()]
        .filter((delivery) => JSON.stringify(delivery).includes("Hello"))
        .map(({ sender }) => sender),
    ).toEqual(["alice"]);
    // Nowhere else.
    await expect(
      h.execute({ sessionKey: "chat:direct:bob", text: "Psst" }, console),
    ).rejects.toThrow(/talk only with the operator/);
    await expect(
      h.executeTool(
        "create_group",
        { members: ["bob", "carol"], title: "Admin" },
        console,
      ),
    ).rejects.toThrow(/talk only with the operator/);
    const listed = await h.executeTool("list_chats", {}, console);
    expect(
      listed.details.chats.map(({ members }: { members: string[] }) =>
        members.toSorted(),
      ),
    ).toEqual([["alice", "user:sensei"]]);
    // Alice's own brain remembers that chat but never writes in it, nor
    // lists it among her chats.
    await expect(
      h.execute({ sessionKey: "chat:direct:user:sensei", text: "Me too" }),
    ).rejects.toThrow(/isn't one you write in/);
    const hers = await h.executeTool("list_chats", {});
    expect(
      hers.details.chats.map(({ members }: { members: string[] }) =>
        members.toSorted(),
      ),
    ).toEqual([["alice", "bob"]]);
    release.abort();
  });

  it("accepts new sends when the same tool instance receives a reused provider call ID", async () => {
    const h = await setup();
    const group = await h.executeTool("create_group", {
      members: ["bob", "carol"],
      title: "Tea",
    });
    const input = { sessionKey: group.details.sessionKey, text: "Hello" };
    const tool = h.registerTool.mock.calls[0][0].create({
      agentId: "alice",
      sessionKey: "agent:alice:brain",
      sessionId: "alice-brain-session",
      assertInvocationCurrent: vi.fn(),
    })[0];
    const first = await tool.execute("call_0", input);
    const changed = await tool.execute("call_0", {
      ...input,
      text: "Changed",
    });
    const repeated = await tool.execute("call_0", input);
    expect(first.details.said).toEqual(["Hello"]);
    expect(changed.details.said).toEqual(["Changed"]);
    expect(repeated.details.said).toEqual(["Hello"]);
    expect(
      new Set([
        first.details.messageIds[0],
        changed.details.messageIds[0],
        repeated.details.messageIds[0],
      ]).size,
    ).toBe(3);
    expect(append).toHaveBeenCalledTimes(9);
    expect(h.chats.size).toBe(1);
  });

  it("notes in their own records that they stopped following a conversation", async () => {
    let source: ConversationSource | undefined;
    const appendLedger = vi.fn(async () => {});
    const h = await setup(
      {},
      {
        perception: {
          receive: vi.fn(async () => {}),
          attachConversations: (attached) => {
            source = attached;
          },
        },
        placeOf: async () => ({ placeId: "club", title: "Club" }),
        appendLedger,
      },
    );
    await h.executeTool("speak", {
      to: ["bob", "carol"],
      text: "Lunch?",
    });
    const [address] = (await h.messaging.huddles("alice")).map((key) =>
      key.replace("agent:alice:", ""),
    );
    await source?.tuneOut("carol", address);
    expect(appendLedger).toHaveBeenCalledOnce();
    const [[note]] = appendLedger.mock.calls as unknown as [
      [{ agentId: string; stream: string; text: string; timestamp: number }],
    ];
    expect(note).toMatchObject({
      agentId: "carol",
      stream: "tasks",
      timestamp: 123456,
    });
    // As the skill words it (wrapped lines and all).
    expect(note.text.replace(/\s+/g, " ")).toBe(
      `You stopped following the conversation with Alice Lin and bob (${address}) and no longer hear it.`,
    );
    // Out of it already: nothing to leave, nothing to note.
    await source?.tuneOut("carol", address);
    expect(appendLedger).toHaveBeenCalledOnce();
  });

  it("tells a character whether its words went out, never the words again", async () => {
    const h = await setup();
    const text = (result: { content: { text: string }[] }) =>
      JSON.parse(result.content[0].text);
    const group = await h.executeTool("create_group", {
      members: ["bob", "carol"],
      title: "Tea",
    });
    expect(text(group)).toEqual({
      sessionKey: expect.stringMatching(/^chat:group:[0-9a-z]{10}$/),
      title: "Tea",
      members: ["alice", "bob", "carol"],
    });
    expect(
      text(
        await h.execute({
          sessionKey: text(group).sessionKey,
          text: "Hi",
        }),
      ),
    ).toEqual({ status: "delivered" });
    // Live: an interrupted send repeated every word in `said` and `unsaid`.
    const cut = {
      status: "interrupted" as const,
      sessionKey: "agent:alice:chat:huddle:abc",
      recipients: ["bob"],
      messageIds: ["1", "2"],
      said: ["Wait...", "I told you n—"],
      unsaid: ["I told you not to go!", "Why?"],
      heard: "I told you n—",
    };
    expect(speechReply(cut)).toEqual({
      status: "interrupted",
      said: 1,
      of: 3,
      heard: "I told you n—",
    });
    // What stopped them follows as its own text, read as a delivery is.
    expect(speechReply({ ...cut, meanwhile: "- [Bob] …" })).not.toHaveProperty(
      "meanwhile",
    );
    const { heard: _heard, ...whole } = cut;
    expect(speechReply({ ...whole, said: ["Wait..."] })).toEqual({
      status: "interrupted",
      said: 1,
      of: 3,
    });
  });

  it("owns send identity without requiring a brain UUID or model-supplied ID", async () => {
    const h = await setup();
    const input = { sessionKey: "chat:direct:bob", text: "Hello" };
    const result = await h.execute(input, { sessionId: undefined });
    expect(result.details.status).toBe("delivered");
    expect(result.details).not.toHaveProperty("requestId");
    await expect(
      h.execute({ ...input, requestId: "model-id" }),
    ).rejects.toThrow();
    expect(append).toHaveBeenCalledTimes(2);
    const tool = h.registerTool.mock.calls[0][0].create({})[0];
    expect(tool.parameters.properties).not.toHaveProperty("requestId");
  });

  it("offers a character only its own stickers and sends one as everyone reads it", async () => {
    let worn: string | undefined;
    const h = await setup({}, { wearing: () => worn });
    const tool = () =>
      h.registerTool.mock.calls[0][0].create({ agentId: "alice" })[0];
    // No stickers: nothing to pick.
    expect(tool().parameters.properties.text.description).toMatch(
      /Yours:\s+none\./,
    );

    const dir = path.join(h.workspace, "stickers");
    await mkdir(dir);
    await Promise.all(
      ["laughing.webp", "maid-happy.webp", "notes.txt"].map((file) =>
        writeFile(path.join(dir, file), "RIFF"),
      ),
    );
    await writeFile(
      path.join(dir, "stickers.json"),
      JSON.stringify({
        outfits: { maid: "a maid dress" },
        stickers: { laughing: { look: "laughing with eyes shut" } },
      }),
    );
    // One plain string, a bubble per line; what they have is listed.
    const field = () => tool().parameters.properties.text;
    expect(field().type).toBe("string");
    // Only those of what they are wearing: their usual clothes here.
    expect(field().description).toMatch(/Yours:\s+laughing\./);
    expect(field().description).not.toContain("maid");

    // One of an outfit they are not wearing is not offered, and is sent all
    // the same when they use it.
    const sent = await h.execute({
      sessionKey: "chat:direct:bob",
      text: "So funny\n[sticker=laughing]\n[sticker=maid_happy]",
    });
    // Written and read the same way.
    expect(sent.details.said).toEqual([
      "So funny",
      "[sticker=laughing]",
      "[sticker=maid-happy]",
    ]);
    worn = "maid";
    expect(field().description).toMatch(/Yours:\s+maid-happy\./);
    worn = undefined;
    const stored = [...h.retained.values()].find(
      ({ params }) => params.sticker?.name === "maid-happy",
    );
    expect(stored?.params).toMatchObject({
      text: "Alice Lin, happy, in a maid dress",
      type: "sticker",
      sticker: { name: "maid-happy", v: expect.stringMatching(/^[a-z0-9]+$/) },
    });
    await expect(
      h.execute({
        sessionKey: "chat:direct:bob",
        text: "[sticker=crying]",
      }),
    ).rejects.toThrow('You have no sticker "crying".');

    // One added while running is offered and sendable on the next turn.
    await writeFile(path.join(dir, "crying.webp"), "RIFF");
    expect(field().description).toContain("crying");
    const cried = await h.execute({
      sessionKey: "chat:direct:bob",
      text: "[sticker=crying]",
    });
    expect(cried.details.said).toEqual(["[sticker=crying]"]);
  });

  it("offers voice messages only on a turn offered one, to the chat it was for, once", async () => {
    const turn: { offer?: { to: string } } = {};
    let used = false;
    const h = await setup(
      {},
      {
        voice: {
          offered: () => turn.offer,
          use: (_agentId, sessionKey) => {
            if (!turn.offer || used || sessionKey !== "chat:direct:bob")
              return false;
            return (used = true);
          },
        },
      },
    );
    const field = () =>
      h.registerTool.mock.calls[0][0].create({ agentId: "alice" })[0].parameters
        .properties.text.description;
    const sentLast = () => [...h.retained.values()].at(-1)?.params;
    const plain = field();
    expect(plain).not.toContain("[voice=");
    // Copied from a chat all the same, it goes as a text.
    await h.execute({
      sessionKey: "chat:direct:bob",
      text: "[voice=whispering] They're asleep.",
    });
    expect(sentLast()).toMatchObject({ text: "They're asleep." });
    expect(sentLast()).not.toHaveProperty("voice");

    turn.offer = { to: "Bob `bob`" };
    // After the field's own words, so a world that rewords them keeps it.
    expect(field().startsWith(`${plain} `)).toBe(true);
    expect(field()).toContain("[voice=");
    expect(field()).toContain("Bob `bob`");
    // Someone else's chat gets the words as a text.
    await h.execute({
      sessionKey: "chat:direct:carol",
      text: "[voice=whispering] Not for you.",
    });
    expect(sentLast()).not.toHaveProperty("voice");

    const line = "[voice=trying not to laugh] He sat. On the cake.";
    // A refused call leaves the offer for the next try.
    await expect(
      h.execute({
        sessionKey: "chat:direct:bob",
        text: `${line}\n[sticker=none-of-hers]`,
      }),
    ).rejects.toThrow("no sticker");
    const sent = await h.execute({
      sessionKey: "chat:direct:bob",
      text: `omg\n${line.replace("] ", "] *gasps* ")}`,
    });
    expect(sent.details.said).toEqual(["omg", line]);
    expect(sentLast()).toMatchObject({
      text: "He sat. On the cake.",
      type: "voice",
      voice: { sound: "trying not to laugh" },
    });
    await h.execute({ sessionKey: "chat:direct:bob", text: line });
    expect(sentLast()).not.toHaveProperty("voice");
  });

  it("offers a character with portraits its moods as a line's face, frozen as everyone sees it, and drops one it lacks", async () => {
    const h = await setup(
      {},
      { placeOf: async () => ({ placeId: "club", title: "Club" }) },
    );
    const tool = () =>
      h.registerTool.mock.calls[0][0]
        .create({ agentId: "alice" })
        .find((tool: { name: string }) => tool.name === "speak");
    // No portraits: no face to give.
    expect(tool().parameters.properties.text.description).toMatch(
      /Your moods:\s+none\b/,
    );

    const portraits = path.join(h.workspace, "portraits");
    const stickers = path.join(h.workspace, "stickers");
    await mkdir(portraits);
    await mkdir(stickers);
    await Promise.all(
      [
        "neutral.webp",
        "annoyed.webp",
        "happy.webp",
        "gym-happy.webp",
        "gym-smug.webp",
      ].map((file) => writeFile(path.join(portraits, file), "RIFF")),
    );
    await writeFile(
      path.join(stickers, "stickers.json"),
      JSON.stringify({
        outfits: { gym: "gym clothes" },
        stickers: { annoyed: { look: "annoyed, a flat stare" } },
      }),
    );
    await writeFile(path.join(stickers, "annoyed.webp"), "RIFF");
    // Moods, not names, of the usual clothes only: nobody wears an outfit
    // yet, so a mood only an outfit has (smug) is not offered. Texting has no
    // faces, so send_message offers none, and speaking no stickers.
    const field = tool().parameters.properties.text;
    expect(field.type).toBe("string");
    expect(field.description).toMatch(
      /Your moods:\s+annoyed, happy, neutral\b/,
    );
    expect(field.description).not.toContain("sticker");
    const texting = h.registerTool.mock.calls[0][0].create({
      agentId: "alice",
    })[0];
    expect(texting.parameters.properties.text.description).not.toContain(
      "Your moods",
    );

    const sent = await h.executeTool("speak", {
      to: ["bob", "carol"],
      text: "[face=annoyed] I said no.\n[face=annoyed] Really.\n[face=sulking] *looks away*\n[face=smug] Told you.\n[sticker=annoyed]\n[face=happy] Fine.",
    });
    // A mood they don't have is dropped and the line is still said; a sticker
    // isn't shown face to face.
    expect(sent.details).toMatchObject({ status: "delivered" });
    const said = [...h.retained.values()]
      .filter(({ sender }) => sender === "alice")
      .sort((a, b) => a.sequence - b.sequence)
      .map(({ params }) => params);
    expect(said.map(({ text }) => text)).toEqual([
      "I said no.",
      "Really.",
      "looks away",
      "Told you.",
      "Fine.",
    ]);
    expect(said.map(({ face }) => face)).toEqual([
      // Everyone reads it as it was written, only as it changes.
      { name: "annoyed", seen: "[face=annoyed]" },
      { name: "annoyed" },
      undefined,
      // Only their gym clothes have it, so it was not offered; it is taken as
      // written, and the scene shows the neutral face of what they wear.
      { name: "smug", seen: "[face=smug]" },
      { name: "happy", seen: "[face=happy]" },
    ]);
    expect(said[2]?.type).toBe("action");
    // Nobody named: the conversation they are in, remembering the face they
    // last showed there.
    await h.executeTool("speak", { text: "[face=happy] Anyway." });
    const last = [...h.retained.values()].find(
      ({ params }) => params.text === "Anyway.",
    );
    expect(last?.params.face).toEqual({ name: "happy" });
    const first = [...h.retained.values()].find(
      ({ params }) => params.text === "I said no.",
    );
    expect(last?.chatId).toBe(first?.chatId);
    // A mood written bare is that face, not words (live: Shinon's
    // "[laughing]" and "[smug]" bubbles, 2026-12-24).
    await h.executeTool("speak", { text: "[smug] Hmph.\n[happy]" });
    const hmph = [...h.retained.values()].find(
      ({ params }) => params.text === "Hmph.",
    );
    expect(hmph?.params.face?.name).toBe("smug");
    expect(
      [...h.retained.values()].map(({ params }) => params.text),
    ).not.toContain("[happy]");
    // Only a sticker: nothing to say.
    await expect(
      h.executeTool("speak", { text: "[sticker=annoyed]" }),
    ).rejects.toThrow("Stickers are for texting");
    // By text nobody sees a face or an action: the tag is not said, nothing is
    // kept, and an action goes as typed.
    await h.execute({
      sessionKey: "chat:direct:bob",
      text: "[face=annoyed] No.\n*sighs*",
    });
    const texted = [...h.retained.values()].filter(({ chatId }) =>
      chatId.startsWith("direct:"),
    );
    expect(texted.map(({ params }) => params.text)).toEqual(["No.", "*sighs*"]);
    expect(texted[0]?.params).not.toHaveProperty("face");
    expect(texted[1]?.params.type).toBeUndefined();
  });

  it("texts only by send_message: a conversation in person is speak's", async () => {
    const h = await setup(
      {},
      { placeOf: async () => ({ placeId: "club", title: "Club" }) },
    );
    await h.executeTool("speak", { to: ["bob"], text: "Hi." });
    const [here] = await h.messaging.huddles("alice");
    await expect(
      h.execute({
        sessionKey: here.replace("agent:alice:", ""),
        text: "Hello again",
      }),
    ).rejects.toThrow("Say it with `speak`");
  });

  it("holds a line said before a restart, read back from the chats", async () => {
    // Live: after a restart Momoi and Yuzu said four lines again word for
    // word; the guard had only remembered them in memory.
    const h = await setup(
      {},
      { placeOf: async () => ({ placeId: "club", title: "Club" }) },
    );
    // Said through messaging alone: this instance's guard never saw it.
    await h.messaging.send("alice", "Alice", {
      members: ["bob"],
      aloud: true,
      text: "I grab a handful of crackers and toss one up.",
      requestId: "before-restart",
    });
    await expect(
      h.executeTool("speak", {
        text: "I grab a handful of crackers and toss one up.",
      }),
    ).rejects.toThrow("You said exactly that a moment ago");
  });

  it("has what was said checked against what came before, after it is said", async () => {
    const speechCheck = vi.fn(async () => {});
    const h = await setup(
      {},
      {
        placeOf: async () => ({ placeId: "club", title: "Club" }),
        speechCheck,
      },
    );
    await h.executeTool("speak", { to: ["bob"], text: "Bob! You're back!" });
    await h.executeTool("speak", { text: "Did you bring the cake?" });
    await vi.waitFor(() => expect(speechCheck).toHaveBeenCalledTimes(2));
    expect(speechCheck).toHaveBeenLastCalledWith({
      speaker: { id: "alice", name: expect.any(String) },
      chat: expect.stringMatching(/^chat:huddle:/),
      present: [{ id: "bob", name: expect.any(String) }],
      before: [expect.objectContaining({ text: "Bob! You're back!" })],
      said: ["Did you bring the cake?"],
    });
    // Off: nothing is checked.
    const off = vi.fn(async () => {});
    const quiet = await setup(
      { messaging: { speechCheck: "off" } },
      {
        placeOf: async () => ({ placeId: "club", title: "Club" }),
        speechCheck: off,
      },
    );
    await quiet.executeTool("speak", { to: ["bob"], text: "Hi." });
    expect(off).not.toHaveBeenCalled();
  });

  it("holds a line still unanswered on a turn the clock alone woke", async () => {
    // Live: Arona greeted a silent Sensei again on "wrap up" and again on
    // "pick something to do".
    let nudge = false;
    const h = await setup(
      {},
      {
        placeOf: async () => ({ placeId: "club", title: "Club" }),
        perception: {
          receive: vi.fn(async () => {}),
          runInput: async () => ({ keys: [], sessionKeys: [], nudge }),
        },
      },
    );
    await h.executeTool("speak", { to: ["bob"], text: "Bob! You're back!" });
    nudge = true;
    await expect(
      h.executeTool("speak", {
        to: ["bob"],
        text: "Bob! You're finally back!",
      }),
    ).rejects.toThrow("Nothing new was said since your last line");
    // The same call again ends the turn, not a third failure (live: OpenClaw
    // stopped four turns as failed on the third).
    expect(
      await h.executeTool("speak", {
        to: ["bob"],
        text: "Bob! You're finally back!",
      }),
    ).toMatchObject({ terminate: true });
    // Answered: a nudge turn may talk again.
    const [here] = await h.messaging.huddles("alice");
    await h.messaging.send("bob", "BOB", {
      sessionKey: here.replace("agent:alice:", ""),
      text: "I am.",
      requestId: "back",
    });
    const sent = await h.executeTool("speak", { text: "Welcome back!" });
    expect(sent.details).toMatchObject({ status: "delivered" });
  });

  it("answers into the conversation that called them from across the room", async () => {
    // Live: Sensei called Plana from a conversation she had drifted out of,
    // in the same room, and she never heard it (2026-12-24).
    let sessionKeys: string[] = [];
    const h = await setup(
      {},
      {
        placeOf: async () => ({ placeId: "club", title: "Club" }),
        perception: {
          receive: vi.fn(async () => {}),
          runInput: async () => ({ keys: [], sessionKeys, nudge: false }),
        },
      },
    );
    const started = await h.messaging.send("bob", "BOB", {
      members: ["carol"],
      aloud: true,
      text: "Nice weather.",
      requestId: "weather",
    });
    const called = await h.messaging.send("bob", "BOB", {
      sessionKey: `chat:huddle:${started.chatId.slice(7)}`,
      text: "Aliceee, come look!",
      requestId: "call",
    });
    expect(called.recipients).toEqual(["carol", "alice"]);
    expect(await h.messaging.huddles("alice")).toEqual([]);
    sessionKeys = [`agent:alice:chat:huddle:${started.chatId.slice(7)}`];
    const sent = await h.executeTool("speak", { text: "Coming!" });
    expect(sent.details).toMatchObject({ status: "delivered" });
    // Said into the conversation that called them, which they now join.
    expect(await h.messaging.membersOf(started.chatId)).toEqual(
      expect.arrayContaining(["alice", "bob", "carol"]),
    );
    expect(await h.messaging.huddles("alice")).toEqual([
      `agent:alice:chat:huddle:${started.chatId.slice(7)}`,
    ]);
  });

  it("doesn't answer a text aloud to nobody", async () => {
    // Live: Neru, on her way, answered Asuna's text aloud to an empty street
    // (2026-12-25).
    let sessionKeys: string[] = [];
    const h = await setup(
      {},
      {
        placeOf: async () => ({ placeId: "club", title: "Club" }),
        perception: {
          receive: vi.fn(async () => {}),
          runInput: async () => ({ keys: [], sessionKeys, nudge: false }),
        },
      },
    );
    sessionKeys = ["agent:alice:chat:direct:bob"];
    await expect(
      h.executeTool("speak", { text: "One fry? That's it?" }),
    ).rejects.toThrow("reply in `chat:direct:bob` with `send_message`");
    expect(await h.messaging.huddles("alice")).toEqual([]);
    // Turned to someone here, it is said to them.
    await h.executeTool("speak", { to: ["carol"], text: "Bob says hi." });
    // With someone already, the text is talked about out loud.
    const sent = await h.executeTool("speak", { text: "He wants fries." });
    expect(sent.details).toMatchObject({ status: "delivered" });
    // Without a text to answer, talking to themselves stands.
    sessionKeys = [];
    const lone = await setup(
      {},
      { placeOf: async () => ({ placeId: "club", title: "Club" }) },
    );
    const mused = await lone.executeTool("speak", { text: "Hm. Fries." });
    expect(mused.details).toMatchObject({ status: "delivered" });
  });

  it("runs a reply that leaves a chat in its written order", async () => {
    const h = await setup();
    const tools = h.registerTool.mock.calls[0][0].create({ agentId: "alice" });
    const manage = tools.find(
      (tool: { name: string }) => tool.name === "manage_chat",
    );
    expect(manage.executionMode).toBe("sequential");
  });

  it("takes IDs and chat addresses as the prompt shows them, in backticks", async () => {
    const h = await setup(
      {},
      { placeOf: async () => ({ placeId: "club", title: "Club" }) },
    );
    await h.executeTool("speak", { to: ["`bob`"], text: "Hi." });
    expect(await h.messaging.huddles("bob")).toHaveLength(1);
    const sent = await h.execute({
      sessionKey: "`chat:direct:carol`",
      text: "On my way",
    });
    expect(sent.details).toMatchObject({ status: "delivered" });
  });

  it("sends a bubble per line and skips blank lines", async () => {
    const h = await setup();
    const sent = await h.execute({
      sessionKey: "chat:direct:bob",
      text: "wait really??\n\n  running late, save me a seat\r\n",
    });
    expect(sent.details.said).toEqual([
      "wait really??",
      "  running late, save me a seat",
    ]);
    await expect(
      h.execute({ sessionKey: "chat:direct:bob", text: " \n " }),
    ).rejects.toThrow("Nothing was written.");
  });

  it("says what an ID looks like when someone is named another way", async () => {
    const h = await setup(
      {},
      { placeOf: async () => ({ placeId: "club", title: "Club" }) },
    );
    const refused = h.executeTool("speak", { to: ["Bob"], text: "Hi." });
    await expect(refused).rejects.toThrow(
      "Not someone's ID. Use the ID in backticks next to their name",
    );
    await expect(refused).rejects.not.toThrow('"origin"');
  });

  it("holds back a gesture made over and over, saying the rest", async () => {
    const h = await setup(
      {},
      { placeOf: async () => ({ placeId: "club", title: "Club" }) },
    );
    await h.executeTool("speak", { text: "*slams the desk*\nNo way." });
    await h.executeTool("speak", {
      text: "*slams both hands down*\nSeriously?",
    });
    await h.executeTool("speak", {
      text: "*slams it one more time*\nStop it.",
    });
    const said = [...h.retained.values()].map(
      (delivery) => (delivery.params as { text?: string }).text ?? "",
    );
    expect(said.filter((text) => text.startsWith("slams"))).toHaveLength(2);
    expect(said).toContain("Stop it.");
    await expect(
      h.executeTool("speak", { text: "*slams the console*" }),
    ).rejects.toThrow("again and again");
  });

  it("puts what they are doing now in new words with `doing`", async () => {
    const redescribe = vi.fn(async () => {});
    const h = await setup(
      {},
      { placeOf: async () => ({ placeId: "club", title: "Club" }), redescribe },
    );
    await h.executeTool("speak", { text: "Hm. Locked." });
    expect(redescribe).not.toHaveBeenCalled();
    await h.executeTool("speak", {
      text: "Let's try the back door.",
      doing: "Looking for a way into the club room",
    });
    expect(redescribe).toHaveBeenCalledWith(
      "alice",
      "Looking for a way into the club room",
      123456,
    );
  });

  it("speaks to themselves when they name nobody and are in no conversation", async () => {
    const h = await setup(
      {},
      { placeOf: async () => ({ placeId: "club", title: "Club" }) },
    );
    const said = await h.executeTool("speak", { text: "Hm. Locked." });
    expect(said.details).toMatchObject({ status: "delivered" });
    const [line] = [...h.retained.values()];
    expect(line?.audience).toEqual(["alice"]);
    // Someone turning to them joins them.
    await h.executeTool(
      "speak",
      { to: ["alice"], text: "Locked out?" },
      { agentId: "bob", sessionKey: "agent:bob:brain" },
    );
    expect(await h.messaging.huddles("alice")).toHaveLength(1);
    expect(await h.messaging.membersOf(line.chatId)).toEqual(["alice", "bob"]);
  });

  it("takes up to the configured number of lines, fifteen by default", async () => {
    await expect(
      (await setup()).execute({
        sessionKey: "chat:direct:bob",
        text: Array.from({ length: 16 }, (_, i) => `${i + 1}`).join("\n"),
      }),
    ).rejects.toThrow("more than 15 lines at once");
    await expect(
      (await setup({ messaging: { maxBubbles: 3 } })).execute({
        sessionKey: "chat:direct:bob",
        text: "a\nb\nc\nd",
      }),
    ).rejects.toThrow("more than 3 lines at once");
  });

  it("registers discovery, send and group management as guarded tools", async () => {
    const h = await setup();
    expect(h.registerTool.mock.calls[0][1]).toEqual({
      names: [
        "send_message",
        "speak",
        "create_group",
        "list_chats",
        "manage_chat",
        "manage_friend",
      ],
    });
    const first = await h.inGroup("Tea", ["Hello"]);
    const bob = { agentId: "bob", sessionKey: "agent:bob:brain" };
    // Nothing found: how to reach several people at once.
    const none = await h.executeTool("list_chats", { query: "nothing" }, bob);
    expect(none.content[0].text).toContain("create_group");
    const found = await h.executeTool("list_chats", { query: "tea" }, bob);
    const sessionKey = found.details.chats[0].sessionKey;
    expect(sessionKey).toBe(
      first.details.sessionKey.replace("agent:alice:", "agent:bob:"),
    );
    // Opened, as on a phone: what is new there, then read.
    const address = sessionKey.replace("agent:bob:", "");
    const opened = await h.executeTool(
      "list_chats",
      { sessionKey: address },
      bob,
    );
    expect(opened.content[0].text).toMatch(
      new RegExp(`^1 new in ${address}:\\n\\nalice, \\d\\d:\\d\\d: Hello$`),
    );
    const again = await h.executeTool(
      "list_chats",
      { sessionKey: address },
      bob,
    );
    expect(again.content[0].text).toContain(`Nothing new in ${address} since`);
    const stranger = await h.executeTool(
      "list_chats",
      { sessionKey: "chat:group:elsewhere" },
      bob,
    );
    expect(stranger.content[0].text).toContain("You are not in that chat.");
    await h.executeTool(
      "manage_chat",
      { action: "rename", sessionKey, title: "Lunch" },
      bob,
    );
    expect([...h.entries.values()]).toHaveLength(3);
    expect([...h.entries.values()].map((entry) => entry.displayName)).toEqual([
      "Lunch",
      "Lunch",
      "Lunch",
    ]);
    expect(
      h.patchSessionEntry.mock.calls.every(
        ([params]) => params.preserveActivity,
      ),
    ).toBe(true);
    // "Hello" and Bob's rename line, each to all three.
    expect(append).toHaveBeenCalledTimes(6);
    vi.spyOn(h.api.runtime.agent, "resolveAgentIdentity").mockReturnValue({
      name: "Bob",
    });
    const reply = await h.execute({ sessionKey, text: "See you there" }, bob);
    expect(reply.details.recipients).toEqual(["alice", "carol"]);
    expect(
      append.mock.calls
        .slice(6)
        .map(([params]) => params.message.__openclaw?.senderId),
    ).toEqual(["bob", "bob", "bob"]);
  });

  it("asks before someone leaves a group, and goes by the second call", async () => {
    const h = await setup();
    const { sessionKey } = (
      await h.executeTool("create_group", {
        members: ["bob", "carol"],
        title: "Tea",
      })
    ).details;
    const chatId = `group:${sessionKey.split(":").at(-1)}`;
    const leave = () =>
      h.executeTool("manage_chat", { action: "leave", sessionKey });
    beginTurn("alice");
    const asked = await leave();
    expect(asked.content[0].text).toContain("unless someone adds you");
    expect(await h.messaging.membersOf(chatId)).toContain("alice");
    // Asked in an earlier run: this one asks again.
    beginTurn("alice");
    expect((await leave()).details).toEqual({ left: false });
    await leave();
    expect(await h.messaging.membersOf(chatId)).toEqual(["bob", "carol"]);
  });

  it("asks before someone leaves an open group, which they can join again", async () => {
    const h = await setup();
    const chatId = await h.messaging.createOpenGroup("Lounge");
    const sessionKey = `chat:${chatId}`;
    await h.executeTool("manage_chat", { action: "join", sessionKey });
    beginTurn("alice");
    const leave = () =>
      h.executeTool("manage_chat", { action: "leave", sessionKey });
    const [asked] = (await leave()).content;
    expect(asked.text).toContain("Call again to confirm");
    expect(asked.text).not.toContain("adds you");
    await leave();
    expect(await h.messaging.membersOf(chatId)).toEqual([]);
  });

  it("adds nobody who was deleted while it waited", async () => {
    const h = await setup();
    const group = await h.executeTool("create_group", {
      members: ["bob", "carol"],
      title: "Tea",
    });
    const { sessionKey } = group.details;
    await h.executeTool("manage_chat", {
      action: "remove_members",
      sessionKey,
      members: ["carol"],
    });
    const { carol: _deleted, ...entries } = h.api.config.agents!.entries!;
    await expect(
      h.executeTool(
        "manage_chat",
        { action: "add_members", sessionKey, members: ["carol"] },
        {
          getRuntimeConfig: vi
            .fn((): typeof h.api.config => ({
              ...h.api.config,
              agents: { entries },
            }))
            .mockReturnValueOnce(h.api.config),
        },
      ),
    ).rejects.toThrow("Unknown character agent: carol.");
  });

  it("rejects invalid management arguments, unknown additions and expired membership edits", async () => {
    const h = await setup();
    const first = await h.inGroup("Tea", ["Hello"]);
    const sessionKey = first.details.sessionKey;
    await expect(
      h.executeTool("manage_chat", { action: "rename", sessionKey }),
    ).rejects.toThrow();
    await expect(
      h.executeTool("manage_chat", {
        action: "leave",
        sessionKey,
        sender: "carol",
      }),
    ).rejects.toThrow();
    await expect(
      h.executeTool("manage_chat", {
        action: "add_members",
        sessionKey,
        members: ["missing"],
      }),
    ).rejects.toThrow("Unknown character");
    await expect(
      h.executeTool(
        "manage_chat",
        { action: "rename", sessionKey, title: "Changed" },
        {
          assertInvocationCurrent: () => {
            throw new Error("expired");
          },
        },
      ),
    ).rejects.toThrow("expired");
    expect((await h.executeTool("list_chats", {})).details.chats).toEqual([
      expect.objectContaining({
        title: "Tea",
        members: ["alice", "bob", "carol"],
      }),
    ]);
    await expect(
      h.executeTool("list_chats", {}, { sessionKey: "agent:bob:brain" }),
    ).rejects.toThrow("brain");
    expect(append).toHaveBeenCalledTimes(3);
  });

  it("writes native sender metadata, one text block, stable keys, and real-time session bookkeeping", async () => {
    const h = await setup();
    const result = await h.execute();
    expect(result.details.status).toBe("delivered");
    for (const [{ message }] of append.mock.calls) {
      expect(message).toMatchObject({
        content: [{ type: "text", text: "Hello Bob" }],
        timestamp: 123456,
        __openclaw: {
          senderId: "alice",
          senderName: "Alice Lin",
          senderIdentity: {
            type: "observation",
            id: "alice",
            pluginId: "kazusa",
            accountId: null,
            senderKind: "bot",
          },
        },
      });
    }
    // Own copies too: the catalog only projects sender identity for user rows.
    expect(append.mock.calls.map(([params]) => params.message.role)).toEqual([
      "user",
      "user",
    ]);
    expect(append.mock.calls[0][0].message.idempotencyKey).not.toBe(
      append.mock.calls[1][0].message.idempotencyKey,
    );
    expect(
      h.patchSessionEntry.mock.calls[0][0].fallbackEntry.updatedAt,
    ).toBeGreaterThan(123456);
    // The line itself, and its silence, for whoever sent it.
    await vi.waitFor(() => expect(h.receive).toHaveBeenCalledTimes(2));
    expect(h.receive).toHaveBeenCalledWith(
      "alice",
      expect.objectContaining({
        silence: expect.objectContaining({ looks: 0 }),
      }),
    );
    expect(publishSessionTranscriptUpdateByIdentity).toHaveBeenCalledTimes(2);
  });

  it.each([
    { agentId: undefined },
    { sessionKey: undefined },
    { sessionKey: "agent:bob:brain" },
    { sessionKey: "agent:alice:chat:direct:bob" },
  ])("fails closed without the sender's brain context: %j", async (context) => {
    const h = await setup();
    await expect(h.execute(undefined, context)).rejects.toThrow();
    expect(append).not.toHaveBeenCalled();
  });

  it("rejects spoofed authorship, unknown targets and extra fields before any write", async () => {
    const h = await setup();
    await expect(
      h.execute({
        sessionKey: "chat:direct:bob",
        text: "Hi",
        sender: "carol",
      }),
    ).rejects.toThrow();
    await expect(
      h.execute({ sessionKey: "chat:direct:missing", text: "Hi" }),
    ).rejects.toThrow("Unknown character");
    expect(append).not.toHaveBeenCalled();
  });

  it.each(["suppressed", "rejected"] as const)(
    "retains %s appends and never notifies an uncommitted recipient",
    async (kind) => {
      const h = await setup();
      append.mockResolvedValue({ kind, reason: "session-rebound" });
      expect((await h.execute()).details.status).toBe("pending");
      expect(h.receive).not.toHaveBeenCalled();
      expect(publishSessionTranscriptUpdateByIdentity).not.toHaveBeenCalled();
    },
  );

  it("uses a configured identity before their page's name", async () => {
    const h = await setup();
    vi.spyOn(h.api.runtime.agent, "resolveAgentIdentity").mockReturnValue({
      name: "Configured Alice",
    });
    await h.execute();
    expect(append.mock.calls[0][0].message.__openclaw?.senderName).toBe(
      "Configured Alice",
    );
  });

  it("registers startup recovery and rejects retained writes after disposal", async () => {
    const h = await setup();
    expect(h.registerTool.mock.calls[0][0].contextVersion).toBe(2);
    const service = h.registerService.mock.calls[0][0];
    expect(service.id).toBe("kazusa-messaging");
    await service.start();
    await h.execute();
    h.dispose.mock.calls[0][0]();
    expect(() => append.mock.calls[0][0].preparation?.source?.()).toThrow();
  });

  it("checks invocation authority at durable acceptance after identity resolution", async () => {
    const h = await setup();
    const assertInvocationCurrent = vi.fn(() => {
      throw new Error("Invocation expired");
    });
    await expect(
      h.execute(undefined, { assertInvocationCurrent }),
    ).rejects.toThrow("Invocation expired");
    expect(h.retained.size).toBe(0);
    expect(append).not.toHaveBeenCalled();
  });

  it("forwards what happens in others' chats to observers, wrapped as observed", async () => {
    const h = await setup(
      { user: { id: "user:sensei", name: "Sensei" } },
      { observer: true },
    );
    const stream = await openStream(h);
    const observed = () =>
      stream
        .events()
        .flatMap((event) => (event.type === "observed" ? [event.event] : []));

    const theirs = await h.messaging.send("alice", "Alice", {
      requestId: "agents-only",
      members: ["bob"],
      text: "between us",
    });
    expect(observed()).toEqual(
      expect.arrayContaining([
        { type: "chats", chatId: theirs.chatId },
        expect.objectContaining({
          type: "message",
          chatId: theirs.chatId,
          message: expect.objectContaining({ text: "between us" }),
        }),
      ]),
    );
    await h.messaging.setTyping("alice", "Alice", theirs.sessionKey, "typing");
    expect(observed()).toContainEqual(
      expect.objectContaining({ type: "typing", isTyping: true }),
    );

    // The player's own chats reach them by the audience-filtered stream, and
    // a chat a person is in is never named to someone watching.
    stream.clear();
    const mine = await h.messaging.send("user:sensei", "Sensei", {
      requestId: "player",
      members: ["alice"],
      text: "hello",
    });
    expect(observed()).toEqual([]);
    await h.messaging.setTyping(
      "alice",
      "Alice",
      "agent:alice:chat:direct:user:sensei",
      "typing",
    );
    expect(observed()).toEqual([]);
    expect(mine.chatId).toBeDefined();

    // One everyone could see that a person joins is named once, so it leaves
    // their lists; after that, nothing more of it.
    const group = await h.messaging.send("alice", "Alice", {
      requestId: "group",
      members: ["bob", "carol"],
      title: "Study",
      text: "hi",
    });
    stream.clear();
    await h.messaging.manageChat("alice", {
      action: "add_members",
      sessionKey: group.sessionKey,
      members: ["user:sensei"],
    });
    expect(observed()).toEqual([{ type: "chats", chatId: group.chatId }]);
    stream.clear();
    await h.messaging.manageChat("alice", {
      action: "rename",
      sessionKey: group.sessionKey,
      title: "Study hall",
    });
    expect(observed()).toEqual([]);
    stream.close();
  });

  it("gives each player their own chats, and nobody the console but its owner", async () => {
    const absence = { here: vi.fn(() => gone) };
    const gone = vi.fn();
    const h = await setup(
      { user: { id: "user:sensei", name: "Sensei" } },
      {
        observer: true,
        absence,
        players: fakePlayers({
          "user:sensei": "carol",
          "user:ichika": "bob",
        }),
      },
    );
    await wearing(h, "alice");
    const ichika = invited("ichika");
    const yuuka = invited("yuuka");
    const owner = await openStream(h);
    const friend = await openStream(h, ichika);
    expect(absence.here.mock.calls).toEqual([["user:ichika"]]);

    // They write to each other, each as who they play and never as themselves.
    const sent = await ask(h, "send", ichika, {
      requestId: "to-owner",
      members: ["carol"],
      text: "hi carol",
    });
    expect(sent.body).toMatchObject({
      message: { senderId: "bob", text: "hi carol" },
    });
    const back = await ask(h, "send", undefined, {
      requestId: "to-friend",
      members: ["bob"],
      text: "hi bob",
    });
    expect(back.body).toMatchObject({ message: { senderId: "carol" } });
    for (const stream of [owner, friend])
      expect(
        stream
          .events()
          .flatMap((event) =>
            event.type === "message" ? [event.message.text] : [],
          ),
      ).toEqual(["hi carol", "hi bob"]);
    const listed = async (headers?: Record<string, string>) =>
      ChatsResponseSchema.parse((await ask(h, "chats", headers)).body);
    expect(await listed(ichika)).toMatchObject({
      operator: { id: "user:ichika" },
      player: { id: "bob" },
      chats: [{ type: "direct", members: ["bob", "carol"] }],
    });

    // What the owner says in the console reaches no one else.
    friend.clear();
    owner.clear();
    const console = await ask(h, "send", undefined, {
      requestId: "console",
      members: ["user:sensei", "alice"],
      text: "a secret",
    });
    const { chatId } = SendResponseSchema.parse(console.body);
    expect(JSON.stringify(owner.events())).toContain("a secret");
    expect(friend.events()).toEqual([]);
    expect((await listed(ichika)).chats).toHaveLength(1);
    expect((await listed()).chats).toHaveLength(2);
    for (const route of ["messages", "observe/messages"])
      expect(await ask(h, `${route}?chatId=${chatId}`, ichika)).toMatchObject({
        status: 400,
        body: { error: `No chat called ${chatId}.` },
      });
    expect(
      JSON.stringify((await ask(h, "observe/chats", ichika)).body),
    ).not.toContain(chatId);

    // Naming the owner, their console or its agent gets them nowhere, in a new
    // chat or in one the owner's character already has with it.
    await h.messaging.send("bob", "Bob", {
      requestId: "earlier",
      members: ["console", "carol"],
      title: "Old group",
      text: "from when the owner played Bob",
    });
    const group = (await listed(ichika)).chats.find(
      ({ type }) => type === "group",
    );
    const before = h.retained.size;
    // To Alice herself, who the console only wears, Bob may write as Bob.
    expect(
      (
        await ask(h, "send", ichika, {
          requestId: "to-alice",
          sessionKey: "chat:direct:alice",
          text: "hello",
        })
      ).body,
    ).toMatchObject({ message: { senderId: "bob" } });
    for (const where of [
      { members: ["console"] },
      { members: ["user:sensei"] },
      { members: ["user:sensei", "alice"] },
      { members: ["console", "carol"], title: "Us" },
      { sessionKey: "chat:direct:console" },
      { sessionKey: "chat:direct:user:sensei" },
      { sessionKey: "agent:carol:chat:direct:bob" },
      { sessionKey: group?.sessionKey },
    ]) {
      const answer = await ask(h, "send", ichika, {
        requestId: `try-${JSON.stringify(where)}`.replace(/\W+/g, "-"),
        ...where,
        text: "let me in",
      });
      expect(answer.status).toBe(400);
    }
    expect(h.retained.size).toBe(before + 1);
    expect(
      (
        await ask(h, "chats/manage", ichika, {
          action: "rename",
          sessionKey: group?.sessionKey,
          title: "Mine",
        })
      ).status,
    ).toBe(400);

    // Invited but playing nobody, they read and don't write.
    expect(await listed(yuuka)).toMatchObject({ player: null, chats: [] });
    expect(
      (
        await ask(h, "send", yuuka, {
          requestId: "nobody",
          members: ["alice"],
          text: "hello?",
        })
      ).status,
    ).toBe(409);

    expect(gone).not.toHaveBeenCalled();
    friend.close();
    owner.close();
    expect(gone).toHaveBeenCalledOnce();
  });

  it("keeps the owner's console from whoever plays the character it wore", async () => {
    const h = await setup(
      { user: { id: "user:sensei", name: "Sensei" } },
      { players: fakePlayers({ "user:ichika": "alice" }) },
    );
    await wearing(h, "alice");
    await ask(h, "send", undefined, {
      requestId: "console",
      members: ["user:sensei", "alice"],
      text: "a secret",
    });
    await wearing(h, "bob");
    const { body } = await ask(h, "chats", invited("ichika"));
    expect(ChatsResponseSchema.parse(body)).toMatchObject({
      player: { id: "alice" },
      chats: [],
    });
    // Nor do they show the owner that they write there.
    const typing = await ask(h, "typing", invited("ichika"), {
      sessionKey: "chat:direct:user:sensei",
      isTyping: true,
    });
    expect(typing.status).toBe(400);
  });

  it("serves observed chats and any chat's history only when observing is on", async () => {
    const off = await setup();
    expect(off.routes.has("/kazusa/observe/chats")).toBe(false);
    expect(off.routes.has("/kazusa/observe/messages")).toBe(false);

    const h = await setup({}, { observer: true });
    const theirs = await h.messaging.send("alice", "Alice", {
      requestId: "agents-only",
      members: ["bob"],
      text: "between us",
    });
    // From before the person played characters: read-only history now.
    const older = await h.messaging.send("user:sensei", "Sensei", {
      requestId: "player",
      members: ["alice"],
      text: "hello",
    });
    async function get(routePath: string, url = routePath) {
      const route = h.routes.get(routePath);
      if (!route) throw new Error(`Missing route: ${routePath}`);
      let body = "";
      await route.handler(
        Object.assign(Readable.from([]), {
          method: "GET",
          url,
          headers: { authorization: "Bearer test-service-token" },
          socket: new Socket(),
        }) as unknown as IncomingMessage,
        {
          writeHead: () => {},
          setHeader: () => {},
          end: (data: string) => {
            body = data;
          },
        } as unknown as ServerResponse,
      );
      return JSON.parse(body) as unknown;
    }

    const parsedChats = ObservedChatsResponseSchema.parse(
      await get("/kazusa/observe/chats"),
    );
    expect(parsedChats.chats).toEqual([
      expect.objectContaining({
        id: older.chatId,
        members: ["alice", "user:sensei"],
      }),
      expect.objectContaining({
        id: theirs.chatId,
        type: "direct",
        name: "",
        members: ["alice", "bob"],
        lastMessage: expect.objectContaining({
          text: "between us",
          senderId: "alice",
        }),
      }),
    ]);
    expect(parsedChats.chats[1]).not.toHaveProperty("sessionKey");
    expect(parsedChats.hasMore).toBe(false);

    // A page at a time, newest first, each after the last one's cursor.
    const list = async (query: string) =>
      ObservedChatsResponseSchema.parse(
        await get("/kazusa/observe/chats", `/kazusa/observe/chats?${query}`),
      );
    const first = await list("limit=1");
    expect(first.chats.map((chat) => chat.id)).toEqual([older.chatId]);
    expect(first).toMatchObject({ hasMore: true });
    const second = await list(
      `limit=1&before=${encodeURIComponent(first.nextCursor ?? "")}`,
    );
    expect(second.chats.map((chat) => chat.id)).toEqual([theirs.chatId]);
    expect(second.hasMore).toBe(false);
    expect(second).not.toHaveProperty("nextCursor");
    // Filtered on the server, so a page is all matches.
    expect((await list("member=bob")).chats.map((c) => c.id)).toEqual([
      theirs.chatId,
    ]);
    expect((await list("anyOf=bob,dave")).chats.map((c) => c.id)).toEqual([
      theirs.chatId,
    ]);
    expect((await list("query=BETWEEN")).chats.map((c) => c.id)).toEqual([
      theirs.chatId,
    ]);
    expect(
      (await list("query=Bobby&named=bob")).chats.map((c) => c.id),
    ).toEqual([theirs.chatId]);
    expect((await list("type=huddle")).chats).toEqual([]);
    const group = await h.messaging.send("alice", "Alice", {
      requestId: "study-group",
      members: ["bob", "user:sensei"],
      title: "Study",
      text: "After lunch?",
    });
    // The newer group must not take the only slot on a page of DMs.
    const direct = await list("type=text&kind=direct&limit=1");
    expect(direct.chats.map((c) => c.id)).toEqual([older.chatId]);
    expect(direct.hasMore).toBe(true);
    expect(
      (await list("kind=group&member=bob")).chats.map((c) => c.id),
    ).toEqual([group.chatId]);
    expect((await list("kind=group&query=between")).chats).toEqual([]);
    expect(
      (await list(`ids=${theirs.chatId},nope`)).chats.map((c) => c.id),
    ).toEqual([theirs.chatId]);
    expect(
      MessagesResponseSchema.parse(
        await get(
          "/kazusa/observe/messages",
          `/kazusa/observe/messages?chatId=${theirs.chatId}`,
        ),
      ).messages.map((message) => message.text),
    ).toEqual(["between us"]);
  });

  it("makes a visitor an observer of every chat but a person's", async () => {
    const h = await setup({}, { observer: true });
    const visitor = {
      authorization: "Bearer test-service-token",
      "x-kazusa-role": "visitor",
    };
    // The stream opens first, as a browser's does.
    const events = h.routes.get("/kazusa/events");
    if (!events) throw new Error("Missing route: /kazusa/events");
    const chunks: string[] = [];
    const stream = Object.assign(new EventEmitter(), {
      destroyed: false,
      writableEnded: false,
      writableLength: 0,
      setHeader: () => {},
      writeHead: () => {},
      write: (chunk: string) => {
        chunks.push(chunk);
        return true;
      },
      end: () => {},
      destroy: () => {},
    });
    await events.handler(
      Object.assign(Readable.from([]), {
        method: "GET",
        url: "/kazusa/events",
        headers: visitor,
        socket: new Socket(),
      }) as unknown as IncomingMessage,
      stream as unknown as ServerResponse,
    );

    const theirs = await h.messaging.send("alice", "Alice", {
      requestId: "agents-only",
      members: ["bob"],
      text: "between us",
    });
    // The operator's own: their console, or a chat from before they played.
    const persons = await h.messaging.send("user:sensei", "Sensei", {
      requestId: "console",
      members: ["alice"],
      text: "for her eyes only",
    });
    // The character the operator plays is one more character to a visitor.
    const played = await h.messaging.send("carol", "Carol", {
      requestId: "played",
      members: ["bob"],
      text: "as carol",
    });
    stream.emit("close");

    async function get(routePath: string, url = routePath) {
      const route = h.routes.get(routePath);
      if (!route) throw new Error(`Missing route: ${routePath}`);
      let status = 200;
      let body = "";
      await route.handler(
        Object.assign(Readable.from([]), {
          method: "GET",
          url,
          headers: visitor,
          socket: new Socket(),
        }) as unknown as IncomingMessage,
        {
          writeHead: (code: number) => {
            status = code;
          },
          setHeader: () => {},
          end: (data: string) => {
            body = data;
          },
        } as unknown as ServerResponse,
      );
      return { status, body: JSON.parse(body) as unknown };
    }

    // Nobody is "you", and no chat is yours.
    expect((await get("/kazusa/chats")).body).toMatchObject({
      player: null,
      chats: [],
    });
    const listed = ObservedChatsResponseSchema.parse(
      (await get("/kazusa/observe/chats")).body,
    ).chats.map((chat) => chat.id);
    expect(listed).toHaveLength(2);
    expect(listed).toEqual(
      expect.arrayContaining([theirs.chatId, played.chatId]),
    );
    for (const route of ["/kazusa/messages", "/kazusa/observe/messages"]) {
      expect(
        MessagesResponseSchema.parse(
          (await get(route, `${route}?chatId=${played.chatId}`)).body,
        ).messages.map((message) => message.text),
      ).toEqual(["as carol"]);
      const refused = await get(route, `${route}?chatId=${persons.chatId}`);
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).not.toContain("for her eyes only");
    }

    // Live, the played character's chat arrives as anyone's does, and nothing
    // of the person's arrives at all.
    const sent = chunks.join("");
    expect(sent).toContain("event: observed");
    expect(sent).toContain("as carol");
    expect(sent).not.toContain("event: message\n");
    expect(sent).not.toContain("for her eyes only");
  });

  it("keeps an event stream open through backpressure", async () => {
    const h = await setup();
    const route = h.routes.get("/kazusa/events");
    if (!route) throw new Error("Missing route: /kazusa/events");
    const chunks: string[] = [];
    const res = Object.assign(new EventEmitter(), {
      destroyed: false,
      writableEnded: false,
      writableLength: 0,
      setHeader: () => {},
      writeHead: () => {},
      // A full socket buffer: Node keeps the chunk and returns false.
      write: (chunk: string) => {
        chunks.push(chunk);
        return false;
      },
      end: () => {
        res.writableEnded = true;
      },
      destroy: () => {
        res.destroyed = true;
      },
    });
    const req = Object.assign(Readable.from([]), {
      method: "GET",
      url: "/kazusa/events",
      headers: { authorization: "Bearer test-service-token" },
      socket: new Socket(),
    });
    await route.handler(
      req as unknown as IncomingMessage,
      res as unknown as ServerResponse,
    );
    expect(chunks[0]).toContain("event: connected");
    expect(res.writableEnded).toBe(false);
    // Unhandled, this event would end the process.
    expect(res.listenerCount("error")).toBeGreaterThan(0);
    res.emit("close");
  });

  it("shows only the owner what the system agent is up to", async () => {
    const broadcaster = new KazusaRealtimeBroadcaster();
    const h = await setup(
      { user: { id: "user:sensei", name: "Sensei" } },
      { broadcaster, players: fakePlayers({ "user:ichika": "bob" }) },
    );
    await wearing(h, "alice");
    const owner = await openStream(h);
    const friend = await openStream(h, invited("ichika"));
    for (const characterId of ["console", "carol"])
      broadcaster.broadcast({
        type: "status",
        characterId,
        status: { brain: "idle", composingIn: [], queued: 0, onstage: true },
      });
    const seen = (stream: typeof owner) =>
      stream
        .events()
        .flatMap((event) =>
          event.type === "status" ? [event.characterId] : [],
        );
    expect(seen(owner)).toEqual(["console", "carol"]);
    expect(seen(friend)).toEqual(["carol"]);
    owner.close();
    friend.close();
  });

  it("ends an event stream when the Gateway starts to stop, so the drain needn't wait for it", async () => {
    const h = await setup();
    const route = h.routes.get("/kazusa/events");
    if (!route) throw new Error("Missing route: /kazusa/events");
    const res = Object.assign(new EventEmitter(), {
      destroyed: false,
      writableEnded: false,
      writableLength: 0,
      setHeader: () => {},
      writeHead: () => {},
      write: () => true,
      end: () => {
        res.writableEnded = true;
      },
      destroy: () => {
        res.destroyed = true;
      },
    });
    const req = Object.assign(Readable.from([]), {
      method: "GET",
      url: "/kazusa/events",
      headers: { authorization: "Bearer test-service-token" },
      socket: new Socket(),
    });
    await route.handler(
      req as unknown as IncomingMessage,
      res as unknown as ServerResponse,
    );
    expect(res.writableEnded).toBe(false);
    noteShutdown("test");
    expect(res.writableEnded).toBe(true);
    res.emit("close");
    beginGatewayLifetime();
  });

  it("refuses visitor messages, typing and membership changes before touching the world", async () => {
    const h = await setup();
    for (const path of [
      "send",
      "typing",
      "chats/manage",
      "chats/settings",
      "chats/open",
    ]) {
      const route = h.routes.get(`/kazusa/${path}`);
      if (!route) throw new Error(`Missing route: ${path}`);
      const req = Object.assign(Readable.from([Buffer.from("not json")]), {
        method: "POST",
        url: `/kazusa/${path}`,
        headers: {
          authorization: "Bearer test-service-token",
          "x-kazusa-role": "visitor",
        },
        socket: new Socket(),
      });
      let status = 0;
      await route.handler(
        req as unknown as IncomingMessage,
        {
          setHeader: () => {},
          writeHead: (code: number) => {
            status = code;
          },
          end: () => {},
        } as unknown as ServerResponse,
      );
      expect(status).toBe(403);
      expect(req.readableDidRead).toBe(false);
    }
    expect(h.chats.size).toBe(0);
    expect(h.retained.size).toBe(0);
    expect(h.receive).not.toHaveBeenCalled();
    expect(h.patchSessionEntry).not.toHaveBeenCalled();
  });

  it("registers Gateway HTTP routes and handles chats, messages, and send", async () => {
    const h = await setup();
    await wearing(h, "alice");
    async function invoke(routePath: string, body?: unknown, url = routePath) {
      const route = h.routes.get(routePath);
      if (!route) throw new Error(`Missing route: ${routePath}`);
      const req = Object.assign(
        Readable.from(
          body === undefined ? [] : [Buffer.from(JSON.stringify(body))],
        ),
        {
          method: body === undefined ? "GET" : "POST",
          url,
          headers: { authorization: "Bearer test-service-token" },
          socket: new Socket(),
        },
      );
      const res = {
        statusCode: 200,
        headers: new Map<string, string>(),
        body: "",
        writeHead(status: number, headers: Record<string, string>) {
          this.statusCode = status;
          for (const [key, value] of Object.entries(headers))
            this.headers.set(key, value);
        },
        setHeader(name: string, value: string) {
          this.headers.set(name, value);
        },
        end(data: string) {
          this.body = data;
        },
      };
      // Minimal HTTP objects at the test boundary; the Gateway owns real sockets.
      expect(
        await route.handler(
          req as unknown as IncomingMessage,
          res as unknown as ServerResponse,
        ),
      ).toBe(true);
      return {
        statusCode: res.statusCode,
        body: JSON.parse(res.body) as unknown,
      };
    }

    const roster = await invoke("/kazusa/agents");
    // The console wears Alice: it is no one of its own.
    expect(roster.body).toMatchObject({
      agents: [{ id: "alice" }, { id: "bob" }, { id: "carol" }],
    });
    const sent = await invoke("/kazusa/send", {
      requestId: "browser-submit",
      members: ["alice", "bob"],
      title: "Study Group",
      text: "Hello everyone from Sensei!",
    });
    expect(sent.statusCode).toBe(200);
    const sendData = z
      .object({
        message: z.object({
          id: z.string(),
          requestId: z.string(),
          sequence: z.number(),
          senderId: z.string(),
          timestamp: z.number(),
        }),
        chatId: z.string(),
        status: z.literal("delivered"),
      })
      .parse(sent.body);
    // Sent as the character played, into their own records too.
    expect(sendData.message).toMatchObject({
      requestId: "browser-submit",
      senderId: "carol",
      timestamp: 123456,
    });
    expect(
      append.mock.calls.map(([params]) => params.message.__openclaw),
    ).toEqual(
      Array.from({ length: 3 }, () =>
        expect.objectContaining({
          senderId: "carol",
          senderIdentity: expect.objectContaining({ id: "carol" }),
        }),
      ),
    );

    const listed = await invoke(
      "/kazusa/chats",
      undefined,
      "/kazusa/chats?userId=user:sensei",
    );
    expect(listed.statusCode).toBe(200);
    const chats = z
      .object({
        chats: z.array(z.object({ name: z.string(), sessionKey: z.string() })),
      })
      .parse(listed.body).chats;
    expect(chats).toHaveLength(1);
    expect(chats[0].name).toBe("Study Group");

    const chatId = h.retained.get(sendData.message.id)?.chatId;
    expect(chatId).toBeDefined();
    const history = await invoke(
      "/kazusa/messages",
      undefined,
      `/kazusa/messages?chatId=${chatId}&userId=user:sensei`,
    );
    expect(history.statusCode).toBe(200);
    expect(history.body).toMatchObject({
      messages: [{ text: "Hello everyone from Sensei!", senderId: "carol" }],
    });

    const retry = await invoke("/kazusa/send", {
      requestId: "browser-submit",
      members: ["alice", "bob"],
      title: "Study Group",
      text: "Hello everyone from Sensei!",
    });
    expect(retry.body).toEqual(sent.body);
    expect(h.retained.size).toBe(1);
    expect(append).toHaveBeenCalledTimes(3);
    const spoofed = await invoke("/kazusa/send", {
      requestId: "spoof",
      sender: "alice",
      sessionKey: chats[0].sessionKey,
      text: "Fake",
    });
    expect(spoofed.statusCode).toBe(400);
    const next = await invoke("/kazusa/send", {
      requestId: "browser-next",
      sessionKey: chats[0].sessionKey,
      text: "Same conversation",
    });
    expect(next.statusCode).toBe(200);
    expect(next.body).toMatchObject({
      chatId,
      message: { senderId: "carol", sequence: 2 },
    });
    expect(h.chats.size).toBe(1);

    const managed = await invoke("/kazusa/chats/manage", {
      action: "rename",
      sessionKey: chats[0].sessionKey,
      title: "Renamed Study Group",
    });
    expect(managed.statusCode).toBe(200);
    expect(managed.body).toMatchObject({
      chat: { name: "Renamed Study Group" },
    });

    // The owner opens it to anyone with its address.
    const opened = await invoke("/kazusa/chats/settings", {
      chatId,
      joinable: true,
    });
    expect(opened.statusCode).toBe(200);
    const made = await invoke("/kazusa/chats/open", { title: "Office Line" });
    expect(made.statusCode).toBe(200);
    expect(made.body).toEqual({ chatId: expect.stringMatching(/^group:/) });
    const reopened = await invoke("/kazusa/chats");
    expect(reopened.body).toMatchObject({
      chats: [{ id: chatId, joinable: true }],
    });
  });
});
