import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chroniclePass,
  chroniclePrompt,
  chronicleStore,
  entryOf,
  messengerOf,
  readOutcomes,
  startChronicle,
  type ChronicleDeps,
  type EndedConversation,
} from "./chronicle.ts";
import { MemoryIndex } from "./index.ts";
import { WorldModel } from "./knowledge.ts";
import { parsePage } from "./page.ts";
import { renderOnYourMind } from "./render.ts";
import { retrieve } from "./retrieve.ts";

const NOW = Date.parse("2026-12-26T07:10:00Z");
let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "kazusa-chronicle-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const world = new WorldModel([
  parsePage(
    "---\ngroup: true\nknown: { everyone: heard of }\naliases: [Task Force]\n---\n# Foreclosure Task Force\n\nAbydos.\n",
    "concepts/foreclosure_task_force.md",
  ),
  parsePage(
    "---\nname: Hoshino Takanashi\n---\n# Hoshino\n",
    "characters/hoshino.md",
  ),
  parsePage("---\nname: Ayane Okusora\n---\n# Ayane\n", "characters/ayane.md"),
  parsePage("---\nname: Arona\n---\n# Arona\n", "characters/arona.md"),
  parsePage("---\nname: Plana\n---\n# Plana\n", "characters/plana.md"),
]);
const cast = new Set(["hoshino", "ayane", "arona", "plana"]);

const line = (sender: string, text: string, minute = 0) => ({
  sender,
  senderName: world.pages.get(sender)?.name ?? sender,
  timestamp: NOW - (30 - minute) * 60_000,
  text,
});
const conversation: EndedConversation = {
  seq: 7,
  chatId: "huddle:classroom",
  place: "shittim_classroom",
  lastAt: NOW,
  audience: ["arona", "plana", "user:sensei"],
  lines: [
    line("plana", "The Task Force is short of fuel.", 0),
    line("arona", "We could send ours!", 1),
    line("user:sensei", "Yeah, let's release the fuel", 2),
    line("plana", "Transfer initiated.", 3),
    line("arona", "Done!", 4),
    line("arona", "Keep watch for 72 hours.", 5),
  ],
};

describe("chronicle", () => {
  it("reads outcomes, dropping malformed ones", () => {
    expect(
      readOutcomes(
        'ok {"outcomes": [{"about": " Task Force ", "text": "Sent fuel.", "public": false, "tell": ["Hoshino", 3]}, {"about": "x", "text": "  "}]}',
      ),
    ).toEqual([
      {
        about: "Task Force",
        text: "Sent fuel.",
        public: false,
        tell: ["Hoshino"],
      },
    ]);
    expect(readOutcomes('{"outcomes": []}')).toEqual([]);
    expect(readOutcomes("nothing")).toBeUndefined();
  });

  it("puts an outcome on the page it concerns, told only to the absent cast", () => {
    const entry = entryOf(
      {
        about: "Task Force",
        text: "Sensei sent SCHALE's emergency fuel to the Task Force.",
        public: false,
        tell: ["Hoshino Takanashi", "Arona", "Ayane", "Nobody"],
      },
      conversation,
      world,
      cast,
    );
    expect(entry).toMatchObject({
      page: "foreclosure_task_force",
      date: "2026-12-26",
      news: false,
      to: ["hoshino", "ayane"],
      chat: "huddle:classroom",
    });
    // Word for nobody but those present: they remember it themselves.
    expect(
      entryOf(
        { about: "Task Force", text: "x", public: false, tell: ["Plana"] },
        conversation,
        world,
        cast,
      ),
    ).toBeUndefined();
    // News needs nobody told; a page nothing names falls to the one told.
    expect(
      entryOf(
        { about: "Somewhere", text: "x", public: true, tell: [] },
        conversation,
        world,
        cast,
      ),
    ).toBeUndefined();
    expect(
      entryOf(
        { about: "Somewhere", text: "x", public: false, tell: ["Hoshino"] },
        conversation,
        world,
        cast,
      )?.page,
    ).toBe("hoshino");
  });

  it("asks the character who spoke most to carry word, never the player", () => {
    expect(messengerOf(conversation, cast)).toBe("arona");
    expect(
      chroniclePrompt({
        present: ["Arona", "Plana"],
        where: "Classroom",
        people: ["Hoshino Takanashi"],
        lines: conversation.lines,
      }),
    ).toContain("] Arona: We could send ours!");
  });

  it("starts from now, keeps its checkpoint, and tells once per entry", async () => {
    const store = chronicleStore(path.join(root, "chronicle.json"));
    const complete = vi.fn(async () => ({
      text: JSON.stringify({
        outcomes: [
          {
            about: "Foreclosure Task Force",
            text: "Sensei sent SCHALE's emergency fuel to the Task Force.",
            public: false,
            tell: ["Hoshino"],
          },
        ],
      }),
      model: "m",
    }));
    const tell = vi.fn(async () => {});
    const short = {
      ...conversation,
      seq: 8,
      lines: conversation.lines.slice(0, 3),
    };
    const ended = vi.fn(() => [conversation, short]);
    const deps: ChronicleDeps = {
      store,
      ended,
      lastClose: () => 6,
      world: () => world,
      cast: () => [...cast],
      nameOf: (id) => world.pages.get(id)?.name ?? id,
      complete,
      model: async () => "m",
      tell,
      info: () => {},
      warn: () => {},
    };
    expect(await chroniclePass(deps)).toBe(0);
    expect(store.through()).toBe(6);
    expect(ended).not.toHaveBeenCalled();
    expect(await chroniclePass(deps)).toBe(1);
    expect(ended).toHaveBeenCalledWith(6, 3);
    // The short one is read past without a call.
    expect(complete).toHaveBeenCalledOnce();
    expect(store.through()).toBe(8);
    expect(tell).toHaveBeenCalledWith(
      "arona",
      expect.stringContaining(
        "concerns Hoshino Takanashi (`chat:direct:hoshino`)",
      ),
      "chronicle:7:foreclosure_task_force",
    );
    expect(store.lines().get("foreclosure_task_force")).toEqual([
      {
        date: "2026-12-26",
        news: false,
        text: "Sensei sent SCHALE's emergency fuel to the Task Force.",
        to: ["hoshino"],
      },
    ]);
  });

  it("brings word to mind for those it reached, and only them", () => {
    const write = (relative: string, content: string) => {
      const file = path.join(root, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    };
    write(
      "world/concepts/foreclosure_task_force.md",
      "---\ngroup: true\nknown: { everyone: heard of }\n---\n# Foreclosure Task Force\n\nAbydos.\n",
    );
    write(
      "world/characters/hoshino.md",
      "---\nname: Hoshino\n---\n# Hoshino\n",
    );
    write("world/characters/serika.md", "---\nname: Serika\n---\n# Serika\n");
    const store = chronicleStore(path.join(root, "seen.json"));
    store.add([], 0);
    const index = new MemoryIndex({
      worldDir: path.join(root, "world"),
      workspaceDir: (agentId) => path.join(root, "agents", agentId),
      worldRefreshMs: 0,
      chronicle: () => {
        const lines = store.lines();
        return { version: store.version, lines };
      },
    });
    const history = (agentId: string) =>
      retrieve(index, { agentId, stimulus: "Good morning.", now: NOW }).find(
        ({ id }) => id === "foreclosure_task_force",
      )?.history;
    expect(history("hoshino")).toBeUndefined();
    store.add(
      [
        {
          page: "foreclosure_task_force",
          date: "2026-12-26",
          news: false,
          text: "SCHALE sent its emergency fuel.",
          to: ["hoshino"],
          chat: "huddle:classroom",
          at: NOW,
        },
      ],
      1,
    );
    const entities = retrieve(index, {
      agentId: "hoshino",
      stimulus: "Good morning.",
      now: NOW,
    });
    expect(
      entities.find(({ id }) => id === "foreclosure_task_force")?.history,
    ).toHaveLength(1);
    expect(
      renderOnYourMind(entities, {
        maxTokens: 8000,
        estimate: (text) => Math.ceil(text.length / 4),
        nameOf: () => undefined,
      }).text,
    ).toContain("word reached you: SCHALE sent its emergency fuel.");
    expect(history("serika") ?? []).toEqual([]);
  });

  it("reads an entry taken out by hand, not writing it back", () => {
    const file = path.join(root, "chronicle.json");
    const store = chronicleStore(file);
    store.add(
      [
        {
          page: "hoshino",
          date: "2026-12-26",
          news: false,
          text: "Wrong.",
          chat: "huddle:x",
          at: 1,
        },
      ],
      5,
    );
    expect(store.entries()).toHaveLength(1);
    writeFileSync(file, JSON.stringify({ through: 5, entries: [] }));
    const later = new Date(Date.now() + 5_000);
    utimesSync(file, later, later);
    expect(store.entries()).toEqual([]);
    store.add([], 6);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      through: 6,
      entries: [],
    });
  });
});

describe("startChronicle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const gone = () => new Error('Plugin "kazusa" runtime is no longer active.');
  /** Deps whose first pass only asks where to start: `lastClose`. */
  const registration = (lastClose: () => number) => {
    let live = true;
    const deps = {
      store: { through: () => -1, add: () => {} },
      lastClose: vi.fn(lastClose),
      warn: vi.fn(),
      live: () => live,
      forget: vi.fn(() => {
        live = false;
      }),
    } as unknown as ChronicleDeps & {
      lastClose: ReturnType<typeof vi.fn>;
      forget: ReturnType<typeof vi.fn>;
      warn: ReturnType<typeof vi.fn>;
    };
    return deps;
  };

  it("passes with the oldest registration still live, not the newest", async () => {
    const gateway = registration(() => 1);
    const turn = registration(() => {
      throw gone();
    });
    const stopGateway = startChronicle(gateway);
    const stopTurn = startChronicle(turn);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gateway.lastClose).toHaveBeenCalledOnce();
    expect(turn.lastClose).not.toHaveBeenCalled();
    stopTurn();
    stopGateway();
  });

  it("moves to another registration when its own is gone", async () => {
    const first = registration(() => {
      throw gone();
    });
    const second = registration(() => 1);
    const stopFirst = startChronicle(first);
    const stopSecond = startChronicle(second);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(first.forget).toHaveBeenCalledOnce();
    expect(first.warn).toHaveBeenCalledWith(
      expect.stringContaining("moves to another registration"),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(second.lastClose).toHaveBeenCalledOnce();
    expect(first.lastClose).toHaveBeenCalledOnce();
    stopFirst();
    stopSecond();
    // Both stopped: no more passes.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(second.lastClose).toHaveBeenCalledOnce();
  });
});
