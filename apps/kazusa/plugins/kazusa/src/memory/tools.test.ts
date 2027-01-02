import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { materialize, WORLDS } from "./fixtures/worlds.ts";
import { registerMemory, resetQueryVectors } from "./register.ts";
import { skillSections } from "../skill-text.ts";

vi.mock("../ledger.ts", () => ({ appendLedgerEntry: vi.fn(async () => {}) }));
vi.mock("../current-config.ts", () => ({ currentConfig: () => ({}) }));
import { appendLedgerEntry } from "../ledger.ts";

const NOW = Date.parse(WORLDS.saltmere.now);
let root: string;
type Tool = {
  name: string;
  execute: (
    id: string,
    input: unknown,
  ) => Promise<{ content: Array<{ text: string }> }>;
};
let factories: Map<string, unknown>;
let api: unknown;
const call = async (
  name: string,
  agentId: string,
  input: unknown,
): Promise<string> => {
  const factory = factories.get(name) as
    Tool | ((context: { agentId: string }) => Tool);
  const tool = typeof factory === "function" ? factory({ agentId }) : factory;
  return (await tool.execute("id", input)).content[0].text;
};
const page = (agent: string, relative: string): string =>
  readFileSync(path.join(root, "agents", agent, "wiki", relative), "utf8");

beforeEach(() => {
  vi.mocked(appendLedgerEntry).mockClear();
  // Each test gets its own world, not the process-wide index.
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("kazusa.memory")];
  root = materialize(WORLDS.saltmere);
  factories = new Map();
  api = {
    id: "kazusa",
    rootDir: fileURLToPath(new URL("../..", import.meta.url)),
    pluginConfig: {
      memory: {
        wikiDir: path.join(root, "world"),
        embedding: {
          provider: "kazusa-no-key",
          model: "m",
        },
      },
    },
    logger: { warn: () => {} },
    registerHttpRoute: () => {},
    registerTool: (tool: Tool | ((context: unknown) => Tool)) => {
      const shape = typeof tool === "function" ? tool({ agentId: "x" }) : tool;
      factories.set(shape.name, tool);
    },
    runtime: {
      agent: {
        resolveAgentWorkspaceDir: (_config: unknown, id: string) =>
          path.join(root, "agents", id),
      },
      state: {
        openKeyedStore: () => ({
          lookup: async () => undefined,
          register: async () => {},
        }),
      },
      config: { current: () => ({}) },
      modelAuth: {
        isProviderApiKeyConfigured: () => false,
        resolveApiKeyForProvider: async () => ({
          source: "none",
          mode: "api-key",
        }),
      },
    },
  };
  registerMemory(api as never, { clock: { time: () => NOW } });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("who starts as friends", () => {
  const write = (from: string, about: string, front: string) => {
    const folder = path.join(root, "agents", from, "characters");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      path.join(folder, `${about}.md`),
      `---\nname: ${about}\n${front}\n---\n\n# ${about}\n`,
    );
  };
  const service = () =>
    registerMemory(api as never, { clock: { time: () => NOW } });

  it("is those who have always known each other, unless a page says otherwise", () => {
    const known = "learned: always known";
    write("ann/wiki", "bo", known);
    write("bo/wiki", "ann", known);
    write("ann/wiki", "cy", `relation: enemy\n${known}\nfriends: false`);
    write("cy/wiki", "ann", `${known}\nfriends: true`);
    write("ann/wiki", "di", known);
    write("ann/wiki", "ed", "learned: told by bo\nfriends: true");
    const { are } = service().startingFriends;
    expect(are("ann", "bo")).toBe(true);
    expect(are("ann", "cy")).toBe(false);
    expect(are("cy", "ann")).toBe(false);
    // One side has a page.
    expect(are("ann", "di")).toBe(false);
    expect(are("ed", "ann")).toBe(true);
    expect(are("bo", "cy")).toBe(false);
  });

  it("is written on both pages, and on how each started", () => {
    write("ann/wiki", "bo", "relation: enemy\nlearned: always known");
    write("bo/wiki", "ann", "learned: always known");
    write("bo/.start/wiki", "ann", "learned: always known");
    const { are, set } = service().startingFriends;
    // The Gateway registers more than once.
    const another = service().startingFriends;
    expect(another.are("ann", "bo")).toBe(true);
    set("ann", "bo", false);
    expect(are("ann", "bo")).toBe(false);
    expect(another.are("ann", "bo")).toBe(false);
    for (const file of ["ann/wiki/characters/bo", "bo/wiki/characters/ann"])
      expect(
        readFileSync(path.join(root, "agents", `${file}.md`), "utf8"),
      ).toContain("learned: always known\nfriends: false\n---");
    expect(
      readFileSync(
        path.join(root, "agents/bo/.start/wiki/characters/ann.md"),
        "utf8",
      ),
    ).toContain("friends: false");
    set("bo", "ann", true);
    expect(are("ann", "bo")).toBe(true);
    expect(() => set("ann", "zed", true)).toThrow("don't know each other");
  });
});

describe("deleting a page", () => {
  it("takes its links out of how characters started too", () => {
    const service = registerMemory(api as never, {
      clock: { time: () => NOW },
    });
    writeFileSync(
      path.join(root, "world/concepts/zeppelin.md"),
      "---\nname: Zeppelin\n---\n\n# Zeppelin\n",
    );
    // The one agent of a config with none.
    const start = path.join(root, "agents/main/.start/wiki/characters");
    mkdirSync(start, { recursive: true });
    writeFileSync(
      path.join(start, "zed.md"),
      "# Zed\n\nFlies the [[zeppelin]].\n",
    );
    expect(service.removePage("zeppelin")).toEqual([]);
    expect(readFileSync(path.join(start, "zed.md"), "utf8")).not.toContain(
      "[[",
    );
  });

  it("leaves it there when a page that links to it can't be written", () => {
    const service = registerMemory(api as never, {
      clock: { time: () => NOW },
    });
    const world = path.join(root, "world");
    const gone = path.join(world, "concepts/zeppelin.md");
    const text = "---\nname: Zeppelin\n---\n\n# Zeppelin\n";
    writeFileSync(gone, text);
    writeFileSync(
      path.join(world, "characters/zed.md"),
      "---\nname: Zed\n---\n\nFlies the [[zeppelin]].\n",
    );
    chmodSync(path.join(world, "characters"), 0o555);
    try {
      expect(() => service.removePage("zeppelin")).toThrow("EACCES");
    } finally {
      chmodSync(path.join(world, "characters"), 0o755);
    }
    expect(readFileSync(gone, "utf8")).toBe(text);
    expect(service.removePage("zeppelin")).toHaveLength(1);
    expect(existsSync(gone)).toBe(false);
    expect(
      readFileSync(path.join(world, "characters/zed.md"), "utf8"),
    ).not.toContain("[[");
  });
});

describe("who someone is to them", () => {
  it("gives what the world says of a person only as deep as they know them", () => {
    const service = registerMemory(api as never, {
      clock: { time: () => NOW },
    });
    const person = (id: string, everyone: string) =>
      writeFileSync(
        path.join(root, `world/characters/${id}.md`),
        `---\nname: ${id}\nsummary: Sells rope.\nknown:\n  everyone: ${everyone}\n---\n\nOwes the Regent money.\n`,
      );
    person("rope-seller", "heard of");
    person("rope-maker", "knows");
    expect(service.acquaintance("mara-vell", "rope-seller").them).toEqual({
      name: "rope-seller",
      summary: "Sells rope.",
    });
    expect(service.acquaintance("mara-vell", "rope-maker").them).toMatchObject({
      about: "Owes the Regent money.",
    });
  });
});

describe("recall", () => {
  it("finds their own memory and labels it", async () => {
    const text = await call("recall", "mara-vell", {
      query: "who is stealing the oil?",
    });
    expect(text).toContain("You remember: My night ledger");
  });

  it("labels what anyone would know", async () => {
    const text = await call("recall", "hope-marrow", {
      query: "the Founding of Saltmere",
    });
    expect(text).toContain("Everyone knows: Founding of Saltmere");
  });

  it("admits when nothing comes", async () => {
    expect(
      await call("recall", "hope-marrow", { query: "zeppelin hangar" }),
    ).toBe("Nothing comes to mind.");
  });

  it("brings up what was said before the wiki, as the chat tail reads", async () => {
    const asked: unknown[] = [];
    const at = Date.parse("2026-11-20T09:00:00Z");
    registerMemory(api as never, {
      clock: { time: () => NOW },
      episodes: (agentId, query) => {
        asked.push({ agentId, query });
        return [
          {
            chatId: "group:dock",
            score: 1,
            lines: [
              {
                id: "m1",
                sessionKey: "agent:mara-vell:chat:group:dock",
                sender: "hope-marrow",
                senderName: "Hope",
                timestamp: at,
                text: "Who keeps the night ledger now?",
              },
              {
                id: "m2",
                sessionKey: "agent:mara-vell:chat:group:dock",
                sender: "mara-vell",
                senderName: "Mara",
                timestamp: at + 60_000,
                text: "I do. I promise to bring it Friday.",
              },
            ],
          },
        ];
      },
    });
    const text = await call("recall", "mara-vell", {
      query: "what did I promise Hope about the night ledger?",
    });
    expect(text).toContain("You remember: My night ledger");
    expect(text.indexOf("What was said, from your chats:")).toBeLessThan(
      text.indexOf("You remember: My night ledger"),
    );
    expect(text).toContain(
      [
        "What was said, from your chats:",
        "### chat:group:dock",
        "# Fri 2026-11-20",
        "[hope-marrow 09:00] Who keeps the night ledger now?",
        "[mara-vell (you)] I do. I promise to bring it Friday.",
      ].join("\n"),
    );
    // The person it names comes with it, to match who spoke.
    expect(asked).toEqual([
      {
        agentId: "mara-vell",
        query: expect.objectContaining({
          speakers: ["hope-marrow", "user:hope-marrow", "guest:hope-marrow"],
        }),
      },
    ]);
  });

  it("searches chats as passive recall does: pages they see, no fading", async () => {
    const asked: Array<{ query: Record<string, unknown> }> = [];
    registerMemory(api as never, {
      clock: { time: () => NOW },
      episodes: (_agentId, query) => {
        asked.push({ query: query });
        return [];
      },
    });
    await call("recall", "mara-vell", {
      query: "who was at Highgate Square about the Tide Tax?",
    });
    const [{ query }] = asked;
    const ids = (key: string) =>
      (query[key] as { id: string }[]).map((entry) => entry.id);
    // Highgate Square is the hill's: only the ward its name holds is hers.
    expect(ids("pages")).toEqual(
      expect.arrayContaining(["highgate", "tide_tax"]),
    );
    expect(ids("pages")).not.toContain("highgate_square");
    // Her chat history is hers to scroll: nothing fades.
    expect(query.recency).toBeUndefined();
  });

  it("does not reach secrets or others' minds", async () => {
    const text = await call("recall", "hope-marrow", {
      query: "crates on stilts, night ledger",
    });
    expect(text).not.toContain("black water");
    expect(text).not.toContain("every lamp that fails");
  });
});

describe("passive recall", () => {
  it("searches their chats on the wiki's concerns, alongside the wiki", async () => {
    const asked: unknown[] = [];
    const episode = {
      chatId: "group:dock",
      score: 1,
      lines: [
        {
          id: "m1",
          sessionKey: "agent:mara-vell:chat:group:dock",
          sender: "hope-marrow",
          senderName: "Hope",
          timestamp: NOW - 3_600_000,
          text: "The tide tax doubles next week.",
        },
      ],
    };
    const service = registerMemory(api as never, {
      clock: { time: () => NOW },
      episodes: (agentId, query, options) => {
        asked.push({ agentId, query, options });
        return [episode];
      },
    });
    const request = {
      agentId: "mara-vell",
      stimulus: [
        "- [Hope `hope-marrow` 09:00] (chat:group:dock): What about the Tide Tax, Saltmere? Highgate Square?",
        "- [Oswin `oswin-hale` 09:01] (chat:direct:oswin-hale): Crates at noon.",
        "- [Hope `hope-marrow` 09:02] (chat:group:dock): And the bell?",
      ].join("\n"),
      background: "Counting crates at the dock",
      seeds: ["hope-marrow", "user:alex", "oswin-hale"],
      now: NOW,
    };
    const found = await service.prefetch(request, {
      episodes: { count: 3, tokens: 900, hours: 72 },
    });
    expect(found.episodes).toEqual([episode]);
    expect(asked).toEqual([
      {
        agentId: "mara-vell",
        query: {
          // Each chat's lines, newest first, and what they are doing, each
          // on its own: a long chat can't take the words of a short one.
          texts: [
            "And the bell?\nWhat about the Tide Tax, Saltmere? Highgate Square?",
            "Crates at noon.",
            "Counting crates at the dock",
          ],
          // Who spoke last, and where: what they said lately counts.
          speakers: ["hope-marrow"],
          chatId: "group:dock",
          // What it names, of what they can see, followed to their chats
          // too (§5).
          pages: expect.arrayContaining([
            expect.objectContaining({ id: "saltmere" }),
            expect.objectContaining({ id: "tide_tax" }),
          ]),
          recency: { now: NOW, since: NOW - 72 * 3_600_000 },
          limits: { maxEpisodes: 3 },
        },
        options: { budget: 900 },
      },
    ]);
    // Highgate Square is the hill's: she knows only of the ward its name
    // holds, so the square's name never searches her chats.
    const { query } = asked[0] as { query: { pages: { id: string }[] } };
    expect(query.pages.map((page) => page.id)).toContain("highgate");
    expect(query.pages.map((page) => page.id)).not.toContain("highgate_square");
    // Only a brain turn asks: no option, no search.
    asked.length = 0;
    expect((await service.prefetch(request)).episodes).toBeUndefined();
    expect(asked).toEqual([]);
  });
});

describe("embedding in the background", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("waits for the models however it is asked for, then does it once", async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        const { input } = JSON.parse(init.body) as { input: string[] };
        asked.push(...input);
        return new Response(
          JSON.stringify({
            data: input.map((_, index) => ({ index, embedding: [1, 0] })),
          }),
        );
      }),
    );
    const runtime = (api as { runtime: Record<string, unknown> }).runtime;
    const waiting: Array<() => void> = [];
    const service = registerMemory(
      {
        ...(api as object),
        runtime: {
          ...runtime,
          modelAuth: {
            isProviderApiKeyConfigured: () => true,
            resolveApiKeyForProvider: async () => ({ apiKey: "test-key" }),
          },
        },
      } as never,
      {
        clock: { time: () => NOW },
        onceModelsReady: (run) => waiting.push(run),
      },
    );
    const settled = () => new Promise((resolve) => setTimeout(resolve, 50));
    service.fillIn();
    service.fillIn();
    await settled();
    expect(asked).toEqual([]);
    for (const run of waiting) run();
    await vi.waitFor(() => expect(asked).not.toEqual([]));
    await settled();
    expect(new Set(asked).size).toBe(asked.length);
  });
});

describe("a turn's query embeddings", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetQueryVectors();
  });

  it("are one request at handoff and one for the moment in its context", async () => {
    resetQueryVectors();
    const asked: string[][] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        const { input } = JSON.parse(init.body) as { input: string[] };
        asked.push(input);
        return new Response(
          JSON.stringify({
            data: input.map((text, index) => ({
              index,
              embedding: [text.length, 1],
            })),
          }),
        );
      }),
    );
    const searched: unknown[] = [];
    const runtime = (api as { runtime: Record<string, unknown> }).runtime;
    const service = registerMemory(
      {
        ...(api as object),
        runtime: {
          ...runtime,
          modelAuth: {
            isProviderApiKeyConfigured: () => true,
            resolveApiKeyForProvider: async () => ({ apiKey: "test-key" }),
          },
        },
      } as never,
      {
        clock: { time: () => NOW },
        episodes: (_agentId, query) => {
          searched.push(query.vectors);
          return [];
        },
      },
    );
    const request = {
      agentId: "mara-vell",
      stimulus: [
        "- [Hope `hope-marrow` 09:00] (chat:group:dock): What about the Tide Tax?",
        "- [Oswin `oswin-hale` 09:01] (chat:direct:oswin-hale): Crates at noon.",
      ].join("\n"),
      background: "Counting crates at the dock",
      now: NOW,
    };
    const concerns = [
      "What about the Tide Tax?",
      "Crates at noon.",
      "Counting crates at the dock",
    ];
    const isQuery = (input: string[]) =>
      input.some((text) => text.includes("Tide Tax") || text.includes("noon"));
    service.warm(request);
    await vi.waitFor(() => expect(asked.filter(isQuery)).toHaveLength(1));
    // Each concern's words, for the wiki and the chats.
    const handoff = concerns;
    expect(asked.filter(isQuery)).toEqual([handoff]);
    await service.prefetch(request, {
      episodes: {
        count: 3,
        tokens: 900,
        hours: 72,
        context: ["Mara: The bell rang twice."],
      },
    });
    // The turn asks only for what warm couldn't know: the moment in context.
    const moment = "Mara: The bell rang twice.\nHope: What about the Tide Tax?";
    expect(asked.filter(isQuery)).toEqual([handoff, [moment]]);
    // And the chats search by the concerns warm started.
    expect(searched).toEqual([
      {
        model: "m",
        byText: concerns.map((text) => Float32Array.from([text.length, 1])),
        extra: [Float32Array.from([moment.length, 1])],
      },
    ]);
  });
});

describe("remember", () => {
  it("does not treat a world short name alone as a known subject", async () => {
    const file = "characters/robert-smith.md";
    writeFileSync(
      path.join(root, "world", file),
      "---\nname: Robert Smith\nshort_name: Bob\n---\nA stranger.\n",
    );
    await call("remember", "mara-vell", { about: "Bob", note: "He arrived." });
    expect(page("mara-vell", "concepts/bob.md")).toContain("He arrived.");
    expect(existsSync(path.join(root, "agents/mara-vell/wiki", file))).toBe(
      false,
    );
  });

  it("adds a note to an existing page, resolved by name", async () => {
    await call("remember", "mara-vell", {
      about: "Tobin",
      note: "He looks thin.",
    });
    const notes = page("mara-vell", "characters/tobin-vell.md");
    expect(notes).toMatch(
      /- 2026-03-10 \(seen it, sure\): He looks thin\.\n- 2026-03-08/,
    );
  });

  it("keeps how they started before their first note, for publishing", async () => {
    rmSync(path.join(root, "agents/mara-vell/wiki/days"), {
      recursive: true,
      force: true,
    });
    await call("remember", "mara-vell", {
      about: "Tobin",
      note: "He looks thin.",
    });
    await call("remember", "mara-vell", { about: "me", note: "Buy flour." });
    const start = path.join(root, "agents/mara-vell/.start");
    expect(
      readFileSync(path.join(start, "wiki/characters/tobin-vell.md"), "utf8"),
    ).not.toContain("He looks thin.");
    expect(readFileSync(path.join(start, "MEMORY.md"), "utf8")).not.toContain(
      "Buy flour.",
    );
  });

  it("starts a page for someone in the world, in the right place", async () => {
    await call("remember", "tobin-vell", {
      about: "Bram Stokes",
      note: "Paid in new coin.",
      source: "told by Oswin Hale",
      certainty: "suspect",
    });
    expect(page("tobin-vell", "characters/bram-stokes.md")).toContain(
      "- 2026-03-10 (told by oswin-hale, suspect): Paid in new coin.",
    );
  });

  it("starts a concept for something new, once they have seen their closest pages", async () => {
    const file = path.join(
      root,
      "agents/mara-vell/wiki/concepts/oil_prices.md",
    );
    // `new` on a first try proves nothing: models send it unprompted.
    const first = await call("remember", "mara-vell", {
      about: "Oil Prices!",
      note: "Up again.",
      new: true,
    });
    expect(first).toContain("Nothing kept under Oil Prices! yet.");
    expect(first).toMatch(/\(`[a-z_-]+`\)/);
    expect(existsSync(file)).toBe(false);
    await call("remember", "mara-vell", {
      about: "Oil Prices!",
      note: "Up again.",
      new: true,
    });
    expect(page("mara-vell", "concepts/oil_prices.md")).toContain("Up again.");
  });

  it("files plans under the day they happen", async () => {
    await call("remember", "mara-vell", {
      about: "me",
      note: "[HARD_BLOCK] 09:00 Meet Ilse.",
      on: "2026-03-12",
    });
    expect(
      readFileSync(path.join(root, "agents/mara-vell/MEMORY.md"), "utf8"),
    ).toContain(
      "## Plans recorded for 2026-03-12\n\n- [HARD_BLOCK] 09:00 Meet Ilse.",
    );
  });

  it("crosses off what a note settles, in the plans and with them", async () => {
    const memory = () =>
      readFileSync(path.join(root, "agents/mara-vell/MEMORY.md"), "utf8");
    const promise = "Promised Tobin a plum cake this afternoon.";
    await call("remember", "mara-vell", { about: "me", note: promise });
    await call("remember", "mara-vell", {
      about: "Tobin",
      note: promise,
      open: true,
    });
    const done = { about: "Tobin", note: "We ate the plum cake at noon." };
    await expect(
      call("remember", "mara-vell", { ...done, settled: "the regatta" }),
    ).rejects.toThrow(/nothing open is "the regatta"[\s\S]*plum cake/);
    expect(page("mara-vell", "characters/tobin-vell.md")).not.toContain(
      done.note,
    );

    const said = await call("remember", "mara-vell", {
      ...done,
      settled: "plum cake",
    });
    expect(said).toContain(`crossed off: "${promise}"`);
    expect(memory()).not.toContain("plum cake");
    const open = page("mara-vell", "characters/tobin-vell.md").split(
      "## Open threads",
    )[1];
    expect(open.split("\n## ")[0]).not.toContain("plum cake");
    expect(page("mara-vell", "characters/tobin-vell.md")).toContain(done.note);
  });

  it("crosses off a plan of their own without writing another", async () => {
    const memory = () =>
      readFileSync(path.join(root, "agents/mara-vell/MEMORY.md"), "utf8");
    await call("remember", "mara-vell", { about: "me", note: "Buy flour." });
    await call("remember", "mara-vell", {
      about: "me",
      note: "Bought it.",
      settled: "buy flour",
    });
    expect(memory()).not.toMatch(/Buy flour|Bought it/);
  });

  it("refuses a made-up source or teller", async () => {
    await expect(
      call("remember", "mara-vell", {
        about: "Tobin",
        note: "x",
        source: "the stars",
      }),
    ).rejects.toThrow(/source must be/);
    await expect(
      call("remember", "mara-vell", {
        about: "Tobin",
        note: "x",
        source: "told by Nobody Real",
      }),
    ).rejects.toThrow(/don't know anyone/);
  });

  it("what it writes comes back in the next recall", async () => {
    await call("remember", "mara-vell", {
      about: "Tobin",
      note: "Keeps a hidden flask.",
    });
    expect(
      await call("recall", "mara-vell", { query: "hidden flask" }),
    ).toContain("Keeps a hidden flask.");
  });
});

describe("the manifest", () => {
  it("declares every tool, or the host refuses it", () => {
    const manifest = JSON.parse(
      readFileSync(
        new URL("../../openclaw.plugin.json", import.meta.url),
        "utf8",
      ),
    ) as { contracts: { tools: string[] } };
    expect(manifest.contracts.tools).toEqual(
      expect.arrayContaining([...factories.keys()]),
    );
  });
});

describe("admin tools", () => {
  it("lint and explain are available", async () => {
    expect(JSON.parse(await call("wiki_lint", "arona", {}))).toEqual(
      expect.any(Array),
    );
    expect(
      JSON.parse(
        await call("knowledge_explain", "arona", {
          agent: "mara-vell",
          page: "lamp_hall",
        }),
      ),
    ).toMatchObject({ depth: "intimate" });
  });
});

describe("tool schemas", () => {
  it("take every field their tool text describes", () => {
    const sections = skillSections(
      readFileSync(
        fileURLToPath(
          new URL(
            "../../../../shared/skills/kazusa-tools/SKILL.md",
            import.meta.url,
          ),
        ),
        "utf8",
      ),
    );
    for (const name of ["recall", "remember"]) {
      const factory = factories.get(name) as
        Tool | ((context: { agentId: string }) => Tool);
      const tool = (
        typeof factory === "function" ? factory({ agentId: "x" }) : factory
      ) as Tool & { parameters: { properties: Record<string, unknown> } };
      const described = [...sections.keys()]
        .filter((key) => key.startsWith(`${name}.`))
        .map((key) => key.slice(name.length + 1));
      expect(described.length).toBeGreaterThan(0);
      for (const field of described)
        expect(Object.keys(tool.parameters.properties)).toContain(field);
    }
  });
});
