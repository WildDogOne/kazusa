import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  delegateCompactionToRuntime,
  type OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import { readSessionTranscriptCatalogPage } from "openclaw/plugin-sdk/session-transcript-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cachedStore, resetStateCaches } from "../state.ts";
import { ledgerChanged, resetLedgerReads } from "../ledger-reads.ts";
import type { ActiveTask } from "../taskman/types.ts";
import { Clock } from "../clock/clock.ts";
import { stimulusKey } from "../stimulus.ts";
import { ledgerCutoff } from "./context-engine.ts";
import { DIALOGUE } from "./config.ts";
import { registerContextEngine, turnChats } from "./register.ts";

vi.mock("openclaw/plugin-sdk/core", () => ({
  buildMemorySystemPromptAddition: vi.fn(
    () => "Use memory_search for older memories.",
  ),
  delegateCompactionToRuntime: vi.fn(),
}));

vi.mock("openclaw/plugin-sdk/session-transcript-runtime", () => ({
  readSessionTranscriptCatalogPage: vi.fn(),
  readVisibleSessionTranscriptMessageEntries: vi.fn(async () => []),
}));

const SIM_TIME = Date.parse("2026-10-23T08:00:00Z");
const workspaces: string[] = [];
// Context settings are cached in memory, written through; these tests also
// write them behind the cache.
beforeEach(() => {
  resetStateCaches();
  resetLedgerReads();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    workspaces
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function setup(
  contextEngine = {},
  activeTask?: ActiveTask,
  workspace = "/test/workspace",
  deps: Partial<Parameters<typeof registerContextEngine>[1]> = {},
  systemAgent?: string,
  /** The configured cast, besides the system agent. */
  cast: readonly string[] = [],
) {
  const lookupTask = vi.fn(async () => activeTask);
  // Every store but tasks, by namespace.
  const stores = new Map<string, Map<string, unknown>>();
  const storeOf = (namespace: string) => {
    const store = stores.get(namespace) ?? new Map<string, unknown>();
    stores.set(namespace, store);
    return {
      lookup: async (key: string) => store.get(key),
      register: async (key: string, value: unknown) => {
        store.set(key, value);
      },
      clear: async () => store.clear(),
    };
  };
  const register = vi.fn<OpenClawPluginApi["registerContextEngine"]>();
  const on = vi.fn();
  const warn = vi.fn();
  const info = vi.fn();
  const readHistory = vi.mocked(readSessionTranscriptCatalogPage);
  readHistory.mockReset();
  readHistory.mockImplementation(async ({ sessionKey }) => ({
    items: [
      {
        type: "agentMessage",
        timestamp: new Date(SIM_TIME - 1_000).toISOString(),
        text: `experience from ${sessionKey}`,
      },
    ],
  }));
  const assertCurrent = vi.fn();
  const sessionEntry = vi.fn(async () => ({ contextTokens: 1_000_000 }));
  const sessionKeys = [
    "agent:alice:tasks",
    "agent:alice:chat:direct:bob",
    "agent:alice:chat:group:club",
    "agent:bob:tasks",
    "agent:alice:brain",
    "agent:alice:thoughts",
    "agent:alice:chat:legacy",
  ];
  // This partial host test double cannot satisfy the entire SDK structurally.
  // The assertion is confined to tests; production uses the actual SDK types.
  const api = {
    id: "kazusa",
    config: systemAgent
      ? {
          agents: {
            defaults: { systemAgent: { agentId: systemAgent } },
            entries: Object.fromEntries(
              [...cast, systemAgent].map((id) => [id, {}]),
            ),
          },
        }
      : {},
    pluginConfig: {
      contextEngine,
      memory: { wikiDir: path.join(workspace, "world-wiki") },
    },
    registerContextEngine: register,
    logger: { warn, info },
    on,
    runtime: {
      state: {
        openKeyedStore: ({ namespace }: { namespace: string }) =>
          namespace === "tasks" ? { lookup: lookupTask } : storeOf(namespace),
      },
      agent: {
        resolveAgentWorkspaceDir: () => workspace,
        session: {
          resolveStorePath: () => "/test/store",
          getSessionEntryAsync: sessionEntry,
          createSessionEntryListReader: async () => async () => ({
            entries: sessionKeys.map((sessionKey) => ({
              sessionKey,
              entry: {
                sessionId: sessionKey,
                updatedAt: Date.now(),
              },
            })),
            assertCurrent,
          }),
        },
      },
    },
  } as unknown as OpenClawPluginApi;
  Object.assign(api, {
    runtime: { ...api.runtime, config: { current: () => api.config } },
  });
  const clock = new Clock({
    initialTime: "2026-10-23T08:00:00Z",
    defaultSpeed: 0,
    store: { lookup: async () => undefined, register: async () => {} },
  });
  const service = registerContextEngine(api, { clock, ...deps });
  const engine = await register.mock.calls[0][1]({});
  return {
    engine,
    clock,
    service,
    register,
    readHistory,
    assertCurrent,
    on,
    lookupTask,
    stores,
    sessionEntry,
    warn,
    info,
  };
}

describe("Native context-engine registration", () => {
  it("uses the authored roleplay prompt for every card-backed brain, the console's as who it wears, and tells who it wears of the console", async () => {
    const workspace = await fs.mkdtemp(path.join(tmpdir(), "kazusa-policy-"));
    workspaces.push(workspace);
    const cards = path.join(workspace, "world-wiki", "characters");
    await fs.mkdir(cards, { recursive: true });
    await fs.writeFile(path.join(cards, "alice.md"), "# Alice");
    await fs.writeFile(
      path.join(workspace, "MEMORY.md"),
      "Authored lasting memory",
    );
    await fs.writeFile(
      path.join(workspace, "package.json"),
      JSON.stringify({ name: "test", kazusa: { systemAgent: "alice" } }),
    );
    vi.spyOn(process, "cwd").mockReturnValue(workspace);
    const { engine } = await setup({}, undefined, workspace, {}, "console", [
      "alice",
      "bob",
    ]);
    const console = await engine.assemble({
      sessionId: "console-brain",
      sessionKey: "agent:console:brain",
      messages: [],
    });
    expect(console.systemPrompt).toContain(
      "You are the character described below",
    );
    expect(console.systemPrompt).toContain("# Alice");
    expect(console.systemPrompt).toContain("this world's system admin");
    expect(console.systemPrompt).toContain("What you remember is Alice's");
    expect(console.systemPrompt).not.toContain("Authored lasting memory");
    expect(console.messages[0]).toMatchObject({
      role: "user",
      content: expect.stringContaining("Authored lasting memory"),
    });
    const alice = await engine.assemble({
      sessionId: "alice-brain",
      sessionKey: "agent:alice:brain",
      messages: [],
    });
    expect(alice.systemPrompt).toContain("# Alice");
    expect(alice.systemPrompt).not.toContain("system admin");
    expect(alice.systemPrompt).toContain("You also run this world's console");
    expect(console.systemPrompt).not.toContain(
      "You also run this world's console",
    );
  });

  it("gives the console wearing nobody its own page and no character to play", async () => {
    const workspace = await fs.mkdtemp(path.join(tmpdir(), "kazusa-policy-"));
    workspaces.push(workspace);
    await fs.mkdir(path.join(workspace, "world-wiki", "characters"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(workspace, "package.json"),
      JSON.stringify({ name: "test", kazusa: {} }),
    );
    vi.spyOn(process, "cwd").mockReturnValue(workspace);
    const { engine } = await setup({}, undefined, workspace, {}, "console", [
      "alice",
    ]);
    const console = await engine.assemble({
      sessionId: "console-brain",
      sessionKey: "agent:console:brain",
      messages: [],
    });
    expect(console.systemPrompt).toContain("You wear no character's face");
    expect(console.systemPrompt).toContain("Never end a job silently");
    expect(console.systemPrompt).not.toContain(
      "You are the character described below",
    );
  });

  it.each(["preflight_required", "manual", "context_overflow"])(
    "owns context management and skips %s compaction without accessing ledgers",
    async (forceReason) => {
      const { engine, readHistory, lookupTask } = await setup();
      expect(engine.info.ownsCompaction).toBe(true);
      const result = await engine.compact({
        sessionId: "brain",
        sessionKey: "agent:alice:brain",
        tokenBudget: 1_000,
        currentTokenCount: 100_000,
        force: true,
        runtimeContext: { forceReason },
      });
      expect(result).toEqual({
        ok: true,
        compacted: false,
        reason: "Nothing to compact: Kazusa selects context during assembly.",
      });
      expect(readHistory).not.toHaveBeenCalled();
      expect(lookupTask).not.toHaveBeenCalled();
    },
  );

  it("leaves only a console run that outgrew its window to OpenClaw's compaction", async () => {
    const { engine } = await setup({}, undefined, undefined, {}, "console", [
      "alice",
    ]);
    const compact = (agentId: string, trigger: string) =>
      engine.compact({
        sessionId: "brain",
        sessionKey: `agent:${agentId}:brain`,
        runtimeContext: { trigger },
      });
    const summarized = { ok: true, compacted: true };
    vi.mocked(delegateCompactionToRuntime).mockResolvedValue(summarized);
    expect(await compact("console", "overflow")).toEqual(summarized);
    expect(await compact("console", "timeout_recovery")).toEqual(summarized);
    expect(delegateCompactionToRuntime).toHaveBeenLastCalledWith(
      expect.objectContaining({
        customInstructions: expect.stringContaining("exact next step"),
      }),
    );
    vi.mocked(delegateCompactionToRuntime).mockClear();
    for (const [agentId, trigger] of [
      ["console", "manual"],
      ["console", "budget"],
      ["alice", "overflow"],
    ] as const)
      expect(await compact(agentId, trigger)).toMatchObject({
        compacted: false,
      });
    expect(delegateCompactionToRuntime).not.toHaveBeenCalled();
  });

  it("lets the console's work outgrow the cap on a character's turn", async () => {
    const { engine } = await setup(
      { maxContextTokens: 16_000 },
      undefined,
      undefined,
      { runOf: () => "run-1" },
      "console",
      ["alice"],
    );
    // What the host leaves of a million once 100k of tool calls are in.
    const build = (agentId: string) =>
      engine.assemble({
        sessionId: "brain",
        sessionKey: `agent:${agentId}:brain`,
        messages: [],
        prompt: "build it",
        tokenBudget: 880_000,
      });
    await expect(build("console")).resolves.toBeDefined();
    await expect(build("alice")).rejects.toThrow("cannot fit");
  });

  it("asks memory with the pending stimulus and who is here, into the situation", async () => {
    const memory = vi.fn(async () => ({
      onYourMind: "Airi `airi` (friend): Likes mint chocolate.",
      roster: "Airi `airi` (friend)",
      ids: ["airi"],
    }));
    const { engine } = await setup({}, undefined, "/test/workspace", {
      memory,
      presence: async () => ["bob", "club_room"],
    });
    const prompt =
      "Incoming chats:\n- [Airi `airi` Fri]: Want to get ice cream?";
    const result = await engine.assemble({
      sessionId: "brain",
      sessionKey: "agent:alice:brain",
      messages: [],
      prompt,
    });
    expect(memory).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: "alice",
        // What they perceived, not the delivery's wording around it.
        stimulus: "- [Airi `airi` Fri]: Want to get ice cream?",
        seeds: ["airi", "bob", "club_room"],
      }),
      // How much comes to mind is the character's context settings'; who is
      // here is in With you, so not in People you know.
      // Earlier episodes come to mind as well: the last three days, fading.
      {
        turn: true,
        maxTokens: 8000,
        rosterLimit: 20,
        exclude: ["bob", "club_room"],
        episodes: {
          count: DIALOGUE.episodeCount,
          tokens: DIALOGUE.episodeTokens,
          hours: 72,
          context: [],
        },
      },
    );
    expect(JSON.stringify(result.messages.at(-1))).toContain(
      "Likes mint chocolate.",
    );
    expect(result.systemPromptAddition).toBe(
      "Use memory_search for older memories.",
    );
    // Guidance comes with the stimulus, from Perception.
    expect(JSON.stringify(result)).not.toContain("Time to decide what's next");
    expect(result.systemPromptAddition).not.toContain("mint chocolate");
  });

  it("uses a character's own context settings from Settings", async () => {
    const { engine, stores, readHistory } = await setup();
    readHistory.mockResolvedValue({
      items: Array.from({ length: 2_000 }, (_, index) => ({
        type: "agentMessage" as const,
        text: `moment ${index} ${"x".repeat(150)}`,
        timestamp: new Date(SIM_TIME - (2_000 - index) * 10_000).toISOString(),
      })),
    });
    stores
      .get("contextSettings")
      ?.set("agent:alice", { maxContextTokens: 16_000 });
    const result = await engine.assemble({
      sessionId: "brain",
      sessionKey: "agent:alice:brain",
      messages: [],
      // What the host leaves of the model's million.
      tokenBudget: 990_000,
    });
    expect(result.estimatedTokens).toBeLessThanOrEqual(6_000);
    expect(JSON.stringify(result.messages)).toContain("moment 1999 ");
  });

  it("asks for as many places and recollections as the character's settings allow", async () => {
    const memory = vi.fn(async () => ({
      onYourMind: "Dorm `dorm`: home.",
      roster: "",
      ids: ["dorm"],
    }));
    const whereabouts = vi.fn(async () => undefined);
    const { engine, stores } = await setup({}, undefined, "/test/workspace", {
      memory,
      whereabouts,
    });
    stores.get("contextSettings")?.set("agent:alice", {
      placesLimit: 3,
      onYourMindTokens: 200,
      peopleLimit: 4,
    });
    await engine.assemble({
      sessionId: "brain",
      sessionKey: "agent:alice:brain",
      messages: [],
    });
    // Places you know leaves out what On your mind already shows.
    expect(whereabouts).toHaveBeenCalledWith("alice", expect.any(Number), "", {
      listLimit: 3,
      exclude: ["dorm"],
    });
    expect(memory).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ maxTokens: 200, rosterLimit: 4, exclude: [] }),
    );
  });

  it("keeps where a character's records start for the next turn", async () => {
    const { engine, stores } = await setup();
    const turn = () =>
      engine.assemble({
        sessionId: "brain",
        sessionKey: "agent:alice:brain",
        messages: [],
      });
    const first = await turn();
    const kept = stores.get("records")?.get("alice") as { from: number };
    expect(kept.from).toBe(
      (first as unknown as { recordsFrom: number }).recordsFrom,
    );
    const second = await turn();
    expect((second as unknown as { recordsFrom: number }).recordsFrom).toBe(
      kept.from,
    );
  });

  it("assembles from the native session key when the harness omits runtimeContext", async () => {
    const { engine, readHistory } = await setup();
    const result = await engine.assemble({
      sessionId: "brain",
      sessionKey: "agent:alice:brain",
      messages: [],
    });
    expect(readHistory).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: "alice" }),
    );
    expect(result.systemPromptAddition).toBe(
      "Use memory_search for older memories.",
    );
  });

  it("uses only the canonical session key for ownership and native store resolution", async () => {
    const { engine, readHistory } = await setup();
    await engine.assemble({
      sessionId: "brain",
      sessionKey: "agent:alice:brain",
      messages: [],
      runtimeContext: {
        sessionTarget: {
          agentId: "bob",
          sessionKey: "agent:bob:brain",
          storePath: "/wrong/store",
        },
      },
    });
    expect(readHistory).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: "alice", storePath: "/test/store" }),
    );
  });

  it("registers a replay-safe engine and reads only the current character's ledgers", async () => {
    const { engine, register, readHistory } = await setup();
    expect(register.mock.calls[0][0]).toBe("kazusa");
    expect(engine.info.transcriptSemantics?.currentTurnFence).toBe(
      "before-current-turn-entry-v1",
    );
    expect(engine.commitTurn).toBeDefined();
    const result = await engine.assemble({
      runtimeContext: { sessionTarget: { agentId: "alice" } },
      sessionId: "brain",
      sessionKey: "agent:alice:brain",
      messages: [],
      prompt: "It is time to choose an activity.",
    });
    // Their activities only: chats come from Messaging.
    expect(readHistory.mock.calls.map(([params]) => params.sessionKey)).toEqual(
      ["agent:alice:tasks"],
    );
    expect(readHistory.mock.calls[0][0]).toMatchObject({
      agentId: "alice",
      sessionKey: "agent:alice:tasks",
      storePath: "/test/store",
      pluginId: "kazusa",
      sourceDomain: "kazusa",
      limit: 200,
    });
    expect(JSON.stringify(result.messages)).toContain(
      "experience from agent:alice:tasks",
    );
    expect(result.systemPromptAddition).toContain("memory_search");
    expect(result.systemPromptAddition).not.toContain("user-invocable");
  });

  it("does not leak private memory into chat or unrelated sessions", async () => {
    const { engine, readHistory, lookupTask } = await setup();
    const messages = [
      { role: "user" as const, content: "Hello", timestamp: Date.now() },
    ];
    for (const sessionKey of [
      "agent:alice:chat:group:club",
      "agent:alice:main",
      "agent:bob:subagent:helper",
    ]) {
      expect(
        (
          await engine.assemble({
            runtimeContext: { sessionTarget: { agentId: "alice" } },
            sessionId: "other",
            sessionKey,
            messages,
          })
        ).messages,
      ).toEqual(messages);
    }
    expect(readHistory).not.toHaveBeenCalled();
    expect(lookupTask).not.toHaveBeenCalled();
  });

  it("does not fabricate a simulation timestamp for undated records", async () => {
    const { engine, readHistory } = await setup();
    readHistory.mockResolvedValue({
      items: [
        { type: "userMessage", text: "undated memory" },
        {
          type: "agentMessage",
          text: "dated memory",
          timestamp: new Date(SIM_TIME).toISOString(),
        },
      ],
    });
    const result = await engine.assemble({
      runtimeContext: { sessionTarget: { agentId: "alice" } },
      sessionId: "brain",
      sessionKey: "agent:alice:brain",
      messages: [],
    });
    expect(JSON.stringify(result.messages)).not.toContain("undated memory");
    expect(JSON.stringify(result.messages)).toContain("dated memory");
  });

  it("starts activities on their grid, in simulation hours, not wall-clock hours", async () => {
    const { engine, readHistory } = await setup({ shortTermHours: 48 });
    const cutoff = ledgerCutoff(SIM_TIME, 16, 4);
    readHistory.mockResolvedValue({
      items: [
        {
          type: "agentMessage",
          text: "future",
          timestamp: new Date(SIM_TIME + 1).toISOString(),
        },
        {
          type: "agentMessage",
          text: "now boundary",
          timestamp: new Date(SIM_TIME).toISOString(),
        },
        {
          type: "agentMessage",
          text: "cutoff boundary",
          timestamp: new Date(cutoff).toISOString(),
        },
        {
          type: "agentMessage",
          text: "too old",
          timestamp: new Date(cutoff - 1).toISOString(),
        },
      ],
      nextCursor: "older-history",
    });
    const result = await engine.assemble({
      runtimeContext: { sessionTarget: { agentId: "alice" } },
      sessionId: "brain",
      sessionKey: "agent:alice:brain",
      messages: [],
    });
    const text = JSON.stringify(result.messages);
    expect(text).toContain("now boundary");
    expect(text).toContain("cutoff boundary");
    expect(text).not.toMatch(/future|too old/);
    expect(readHistory).toHaveBeenCalledTimes(1);
    expect(readHistory.mock.calls[0][0].cursor).toBeUndefined();
  });

  it("pages beyond 200 records and empty pages, preserving same-time append order", async () => {
    const { engine, readHistory } = await setup();
    readHistory.mockImplementation(async ({ sessionKey, cursor }) => {
      if (sessionKey !== "agent:alice:tasks") return { items: [] };
      if (!cursor) return { items: [], nextCursor: "visible" };
      if (cursor === "visible")
        return {
          items: Array.from({ length: 200 }, (_, index) => ({
            type: "agentMessage" as const,
            text: `record-${200 - index}!`,
            timestamp: new Date(SIM_TIME).toISOString(),
          })),
          nextCursor: "older",
        };
      return {
        items: [
          {
            type: "agentMessage",
            text: "oldest record",
            timestamp: new Date(SIM_TIME).toISOString(),
          },
        ],
      };
    });
    const result = await engine.assemble({
      runtimeContext: { sessionTarget: { agentId: "alice" } },
      sessionId: "brain",
      sessionKey: "agent:alice:brain",
      messages: [],
    });
    expect(
      readHistory.mock.calls
        .filter(([params]) => params.sessionKey.endsWith(":tasks"))
        .map(([params]) => params.cursor),
    ).toEqual([undefined, "visible", "older"]);
    const text = JSON.stringify(result.messages);
    expect(text.indexOf("oldest record")).toBeLessThan(
      text.indexOf("record-1!"),
    );
    expect(text.indexOf("record-1!")).toBeLessThan(text.indexOf("record-200!"));
  });

  it("takes the conversation and the inbox from Messaging, leaving out what the turn was handed", async () => {
    const memory = vi.fn(async () => ({ onYourMind: "", roster: "", ids: [] }));
    const handed = stimulusKey({
      id: "m2",
      sessionKey: "agent:alice:chat:direct:bob",
    });
    const chatTail = vi.fn(async () => [
      {
        id: "m0",
        sessionKey: "agent:alice:chat:direct:carol",
        sender: "carol",
        senderName: "Carol",
        timestamp: SIM_TIME - 50 * 60_000,
        text: "An essay. ".repeat(4_000),
      },
      {
        id: "m1",
        sessionKey: "agent:alice:chat:direct:bob",
        sender: "bob",
        senderName: "Bob",
        timestamp: SIM_TIME - 60_000,
        text: "Are you coming?",
      },
      {
        id: "m3",
        sessionKey: "agent:alice:chat:direct:carol",
        sender: "carol",
        senderName: "Carol",
        timestamp: SIM_TIME - 120_000,
        text: "Lunch tomorrow?",
      },
    ]);
    const inbox = vi.fn(async () => [
      {
        sessionKey: "agent:alice:chat:direct:bob",
        kind: "direct" as const,
        title: null,
        others: ["bob"],
        last: {
          id: "m2",
          sender: "bob",
          senderName: "Bob",
          timestamp: SIM_TIME,
          text: "Hello?",
        },
        unread: 1,
      },
      {
        sessionKey: "agent:alice:chat:direct:carol",
        kind: "direct" as const,
        title: null,
        others: ["carol"],
        last: {
          id: "m3",
          sender: "carol",
          senderName: "Carol",
          timestamp: SIM_TIME - 120_000,
          text: "Lunch tomorrow?",
        },
        unread: 0,
        awaiting: {
          sender: "carol",
          senderName: "Carol",
          timestamp: SIM_TIME - 120_000,
        },
      },
    ]);
    // The one they are in, and one that ended ten minutes ago.
    const talkedInPerson = vi.fn(async () => [
      "agent:alice:chat:huddle:club-1",
      "agent:alice:chat:huddle:hall-1",
    ]);
    const { engine } = await setup({}, undefined, "/test/workspace", {
      memory,
      chatTail,
      inbox,
      huddles: async () => ["agent:alice:chat:huddle:club-1"],
      talkedInPerson,
      runInput: async () => ({
        keys: [handed],
        sessionKeys: ["agent:alice:chat:direct:bob"],
      }),
    });
    const result = await engine.assemble({
      sessionId: "brain",
      sessionKey: "agent:alice:brain",
      messages: [],
      prompt: "- [Bob `bob` Fri 2026-10-23 08:00] (chat:direct:bob): Hello?",
    });
    // The chats it is about, then any other with a line in the last hour, a
    // conversation in person that is over among them.
    expect(talkedInPerson).toHaveBeenCalledWith("alice", SIM_TIME - 3_600_000);
    expect(chatTail).toHaveBeenCalledWith(
      "alice",
      [
        "agent:alice:chat:direct:bob",
        "agent:alice:chat:huddle:club-1",
        "agent:alice:chat:direct:carol",
        "agent:alice:chat:huddle:hall-1",
      ],
      SIM_TIME,
      [handed],
    );
    // Recall leaves out what the turn shows, as it was when the turn began.
    expect(turnChats("alice")).toEqual({
      sessionKeys: [
        "agent:alice:chat:direct:bob",
        "agent:alice:chat:huddle:club-1",
        "agent:alice:chat:direct:carol",
        "agent:alice:chat:huddle:hall-1",
      ],
      keys: [handed],
      // A line with no room in the conversation block stays recallable.
      shown: ["m1", "m3"],
    });
    expect(inbox).toHaveBeenCalledWith(
      "alice",
      SIM_TIME - 16 * 3_600_000,
      SIM_TIME - 3_600_000,
    );
    // Whoever waits on them is on their mind.
    expect(memory).toHaveBeenCalledWith(
      expect.objectContaining({ unanswered: ["carol"] }),
      expect.anything(),
    );
    const text = JSON.stringify(result.messages);
    expect(text).toContain("[bob 07:59] Are you coming?");
    // A chat with a line lately shows in the tail, read lines and all; its
    // row stays only because Carol waits on a reply.
    expect(text).toContain("Lunch tomorrow?");
    expect(text).not.toContain("An essay.");
    expect(text).toContain("chat:direct:carol (carol)");
    expect(text).not.toContain("chat:direct:bob (bob)");
  });

  it("gives a check-in only the conversation they are in, if any", async () => {
    const chatTail = vi.fn(async () => []);
    const { engine } = await setup({}, undefined, "/test/workspace", {
      chatTail,
      huddles: async () => [],
      runInput: async () => ({ keys: [], sessionKeys: [] }),
    });
    await engine.assemble({
      sessionId: "brain",
      sessionKey: "agent:alice:brain",
      messages: [],
      prompt: "Activity check-in: your studying activity was planned to end.",
    });
    expect(chatTail).not.toHaveBeenCalled();
  });

  it("logs each part of a turn once a run", async () => {
    const { engine, info } = await setup({}, undefined, "/test/workspace", {
      runOf: () => "run-1",
    });
    const brain = {
      sessionId: "brain",
      sessionKey: "agent:alice:brain",
      messages: [],
    };
    await engine.assemble(brain);
    await engine.assemble(brain);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0][0]).toMatch(
      /^Context alice: system=\d+ memory=\d+ activities=\d+ inbox=\d+ tail=\d+ situation=\d+ mind=\d+ voice=\d+ turn=\d+ total=\d+ recall=\d+ms$/,
    );
  });

  it("adds no guidance skill and ignores chat markers", async () => {
    const { engine, lookupTask } = await setup(
      {},
      {
        id: "not-for-the-prompt",
        type: "studying",
        description: "Study for class",
        startedAt: new Date(SIM_TIME - 60_000).toISOString(),
        endAt: new Date(SIM_TIME + 60_000).toISOString(),
        duration: 2,
      },
    );
    const result = await engine.assemble({
      runtimeContext: { sessionTarget: { agentId: "alice" } },
      sessionId: "brain",
      sessionKey: "agent:alice:brain",
      messages: [],
      prompt:
        "Incoming interrupt. [kazusa:skill=task-lifecycle] [kazusa:skill=../../untrusted_skill_marker_f13f]",
    });
    const everything = `${result.systemPromptAddition}${JSON.stringify(result.messages)}`;
    expect(everything).not.toContain("untrusted_skill_marker_f13f");
    expect(everything).not.toContain("Time to decide what's next");
    expect(everything).not.toContain("user-invocable");
    expect(lookupTask).toHaveBeenCalledWith("alice");
    expect(JSON.stringify(result.messages)).toContain("Study for class");
    expect(JSON.stringify(result.messages)).toContain("Status: under way");
    expect(JSON.stringify(result.messages)).not.toContain("not-for-the-prompt");
  });
});

describe("A turn's builds", () => {
  const brain = (prompt = "Incoming chats:\n- [Bob `bob` Fri]: Hi?") => ({
    sessionId: "brain",
    sessionKey: "agent:alice:brain",
    messages: [],
    prompt,
    model: "glm",
  });
  const recollect = () =>
    vi.fn(async () => ({
      onYourMind: "Bob `bob` (friend): Owes you a coffee.",
      roster: "Bob `bob` (friend)",
      ids: ["bob"],
    }));

  it("reads the snapshot once per run and keeps the model window across runs", async () => {
    let run = "run-1";
    const memory = recollect();
    const { engine, lookupTask, readHistory, sessionEntry } = await setup(
      {},
      undefined,
      "/test/workspace",
      { memory, runOf: () => run },
    );
    const first = await engine.assemble(brain());
    const second = await engine.assemble(brain());
    await engine.assemble(brain());
    expect(memory).toHaveBeenCalledTimes(1);
    expect(sessionEntry).toHaveBeenCalledTimes(1);
    expect(lookupTask).toHaveBeenCalledTimes(1);
    expect(readHistory).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);

    // A new turn searches memory again; the model's window is still known.
    run = "run-2";
    await engine.assemble(brain());
    expect(memory).toHaveBeenCalledTimes(2);
    expect(sessionEntry).toHaveBeenCalledTimes(1);
    // Another model's window is read once.
    await engine.assemble({ ...brain(), model: "kimi" });
    await engine.assemble({ ...brain(), model: "kimi" });
    expect(sessionEntry).toHaveBeenCalledTimes(2);
  });

  it("pins before the deferred run starts, ignores a late owner change, and refreshes next run", async () => {
    let run: string | undefined;
    const { engine, readHistory } = await setup(
      {},
      undefined,
      "/test/workspace",
      { memory: recollect(), runOf: () => run },
    );
    readHistory.mockResolvedValue({ items: [] });
    await engine.assemble({ ...brain(), runId: "host-run-1" });
    readHistory.mockResolvedValue({
      items: [
        {
          type: "agentMessage",
          timestamp: new Date(SIM_TIME).toISOString(),
          text: "CURRENT_SEND_ALREADY_CONFIRMED_IN_TOOL_CHAIN",
        },
      ],
    });
    ledgerChanged("alice", "agent:alice:tasks");
    run = "late-owner";
    expect(
      JSON.stringify(
        (await engine.assemble({ ...brain(), runId: "host-run-1" })).messages,
      ),
    ).not.toContain("CURRENT_SEND_ALREADY_CONFIRMED_IN_TOOL_CHAIN");
    // NakedClaw 0.2.3 supplies runId on the initial call. Its tool-result
    // continuation leaves it out, so use the executing session's ID instead.
    run = "host-run-1";
    expect(
      JSON.stringify((await engine.assemble(brain())).messages),
    ).not.toContain("CURRENT_SEND_ALREADY_CONFIRMED_IN_TOOL_CHAIN");
    expect(
      JSON.stringify(
        (await engine.assemble({ ...brain(), runId: "host-run-2" })).messages,
      ),
    ).toContain("CURRENT_SEND_ALREADY_CONFIRMED_IN_TOOL_CHAIN");
  });

  it("freezes authored text, state and guidance until the next run", async () => {
    const workspace = await fs.mkdtemp(path.join(tmpdir(), "kazusa-snapshot-"));
    workspaces.push(workspace);
    const card = path.join(workspace, "world-wiki", "characters", "alice.md");
    const memoryFile = path.join(workspace, "MEMORY.md");
    await fs.mkdir(path.dirname(card), { recursive: true });
    await fs.writeFile(card, "# Alice\nOriginal character card.");
    await fs.writeFile(memoryFile, "Original plans.");

    let run = "run-1";
    let changed = false;
    const memory = recollect();
    const feelings = vi.fn(async () => (changed ? "Rested" : "Tired"));
    const states = vi.fn(async () => (changed ? "New outfit" : "Old outfit"));
    const whereabouts = vi.fn(async () => (changed ? "Library" : "At home"));
    const { engine, clock } = await setup({}, undefined, workspace, {
      runOf: () => run,
      memory,
      feelings,
      states,
      whereabouts,
    });
    const first = await engine.assemble(brain());
    expect(first.systemPrompt).toContain("Original character card.");
    expect(JSON.stringify(first.messages)).toContain("Original plans.");

    await fs.writeFile(card, "# Alice\nRevised character card.");
    await fs.writeFile(memoryFile, "Revised plans.");
    changed = true;
    await clock.advance(5);
    const task: ActiveTask = {
      id: "alice:task-1",
      type: "studying",
      description: "Reading",
      startedAt: "2026-10-23T08:00:00.000Z",
      endAt: "2026-10-23T09:00:00.000Z",
      duration: 60,
    };
    await cachedStore<ActiveTask>("tasks", {
      lookup: async () => task,
      register: async () => {},
      entries: async () => [],
    }).register("alice", task);

    expect(await engine.assemble(brain("Later stimulus"))).toEqual(first);
    expect(memory).toHaveBeenCalledTimes(1);
    expect(feelings).toHaveBeenCalledTimes(1);
    expect(states).toHaveBeenCalledTimes(1);
    expect(whereabouts).toHaveBeenCalledTimes(1);

    run = "run-2";
    const next = await engine.assemble(brain());
    expect(next.systemPrompt).toContain("Revised character card.");
    const context = JSON.stringify(next.messages);
    for (const text of [
      "Revised plans.",
      "Reading",
      "08:05",
      "Rested",
      "New outfit",
      "Library",
      "Status: under way",
    ])
      expect(context).toContain(text);
  });

  it("repacks frozen ledger history for a smaller continuation budget", async () => {
    const { engine, readHistory } = await setup(
      { maxContextTokens: "unlimited" },
      undefined,
      "/test/workspace",
      { runOf: () => "run-1" },
    );
    readHistory.mockImplementation(async ({ sessionKey }) => ({
      items:
        sessionKey === "agent:alice:tasks"
          ? [
              {
                type: "userMessage",
                timestamp: new Date(SIM_TIME - 120_000).toISOString(),
                text: `Older history ${"some older conversation ".repeat(120)}`,
              },
              {
                type: "userMessage",
                timestamp: new Date(SIM_TIME - 60_000).toISOString(),
                text: "Newest history.",
              },
            ]
          : [],
    }));
    const first = await engine.assemble(brain());
    expect(JSON.stringify(first.messages)).toContain("Older history");
    const continuation = await engine.assemble({
      ...brain(),
      tokenBudget: first.estimatedTokens - 100,
    });
    expect(JSON.stringify(continuation.messages)).not.toContain(
      "Older history",
    );
    expect(JSON.stringify(continuation.messages)).toContain("Newest history.");
    expect(readHistory).toHaveBeenCalledTimes(1);
  });

  it.each(["saved", "write failed"])(
    "keeps the opening ledger start when its records fit the continuation (%s)",
    async (write) => {
      const { engine, readHistory, stores, warn } = await setup({
        maxContextTokens: "unlimited",
      });
      readHistory.mockResolvedValue({ items: [] });
      const baseline = await engine.assemble({ ...brain(), runId: "baseline" });
      const sessionKey = "agent:alice:tasks";
      const previousStart = SIM_TIME - 180_000;
      const records = stores.get("records");
      if (!records) throw new Error("No ledger cursor store");
      records.set("alice", { from: previousStart });
      if (write === "write failed") {
        vi.spyOn(records, "set").mockImplementationOnce(() => {
          throw new Error("cursor save failed");
        });
      }
      readHistory.mockImplementation(async (request) => ({
        items:
          request.sessionKey === sessionKey
            ? [
                `Oldest record ${"a long message ".repeat(105)}`,
                `Middle record ${"some recent conversation ".repeat(32)}`,
                `Newest record ${"some recent conversation ".repeat(32)}`,
              ].map((text, index) => ({
                type: "userMessage",
                timestamp: new Date(
                  previousStart + index * 60_000,
                ).toISOString(),
                text,
              }))
            : [],
      }));
      ledgerChanged("alice", sessionKey);
      const opening = await engine.assemble({
        ...brain(),
        runId: "opening",
        tokenBudget: baseline.estimatedTokens + 740,
      });
      expect(JSON.stringify(opening.messages)).toContain("Middle record");
      expect(JSON.stringify(opening.messages)).not.toContain("Oldest record");
      const continuation = await engine.assemble({
        ...brain(),
        runId: "opening",
        tokenBudget: opening.estimatedTokens + 8,
      });
      expect(continuation).toEqual(opening);
      // Saved, the start moves to the opening's; a failed save keeps the old
      // one and says why.
      const failed = write === "write failed";
      expect(records.get("alice")).toEqual({
        from: failed ? previousStart : previousStart + 60_000,
      });
      expect(
        warn.mock.calls.some(([message]) =>
          String(message).includes("cursor save failed"),
        ),
      ).toBe(failed);
    },
  );

  it("keeps a turn's opening the same from run to run, activities growing at the end", async () => {
    // A provider reads a request from its cache only up to the first changed
    // token: everything before the situation must hold between turns.
    const workspace = await fs.mkdtemp(path.join(tmpdir(), "kazusa-prefix-"));
    workspaces.push(workspace);
    const card = path.join(workspace, "world-wiki", "characters", "alice.md");
    await fs.mkdir(path.dirname(card), { recursive: true });
    await fs.writeFile(card, "# Alice\nA character card.");
    await fs.writeFile(path.join(workspace, "MEMORY.md"), "My plans.");
    let run = "run-1";
    let inboxText = "See you at four.";
    const { engine, readHistory, clock } = await setup(
      {},
      undefined,
      workspace,
      {
        runOf: () => run,
        inbox: async () => [
          {
            sessionKey: "agent:alice:chat:direct:bob",
            kind: "direct" as const,
            title: null,
            others: ["bob"],
            last: {
              id: inboxText,
              sender: "bob",
              senderName: "Bob",
              timestamp: SIM_TIME,
              text: inboxText,
            },
            unread: 1,
          },
        ],
      },
    );
    const record = (text: string, at: number) => ({
      type: "agentMessage" as const,
      text,
      timestamp: new Date(at).toISOString(),
    });
    readHistory.mockResolvedValue({
      items: [record("You start reading.", SIM_TIME - 60_000)],
    });
    const first = await engine.assemble(brain("- [Bob `bob`]: Hi?"));

    run = "run-2";
    inboxText = "Running late, sorry.";
    await clock.advance(10);
    readHistory.mockResolvedValue({
      items: [
        record("You put the book down.", SIM_TIME + 300_000),
        record("You start reading.", SIM_TIME - 60_000),
      ],
    });
    ledgerChanged("alice", "agent:alice:tasks");
    const second = await engine.assemble(brain("- [Carol `carol`]: Lunch?"));

    expect(second.systemPrompt).toBe(first.systemPrompt);
    expect(second.messages[0]).toEqual(first.messages[0]);
    const activities = (result: typeof first): string =>
      String((result.messages[1] as { content: unknown }).content);
    expect(activities(first)).toContain("What you did lately");
    expect(activities(second).startsWith(activities(first))).toBe(true);
    expect(activities(second)).toContain("You put the book down.");
    // What changes every turn comes after.
    expect(JSON.stringify(second.messages.slice(2))).toContain("Running late");
  });

  it("builds fully every time when no turn is under way", async () => {
    const memory = recollect();
    const { engine } = await setup({}, undefined, "/test/workspace", {
      memory,
      runOf: () => undefined,
    });
    await engine.assemble(brain());
    await engine.assemble(brain());
    expect(memory).toHaveBeenCalledTimes(2);
  });
});
