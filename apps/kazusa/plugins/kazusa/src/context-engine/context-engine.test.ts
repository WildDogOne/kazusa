import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { formatClock, formatSimTime } from "./format.ts";
import { estimateTokens } from "openclaw/plugin-sdk/agent-core";
import type { SessionCatalogTranscriptItem } from "openclaw/plugin-sdk/session-catalog";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { CONTEXT_ENGINE_CONFIG, DIALOGUE } from "./config.ts";
import {
  prepareContext,
  ledgerCutoff,
  renderLedgerRecords,
  type ContextEngine,
} from "./context-engine.ts";
import type { ChatLine, InboxRow } from "../messaging/messaging.ts";
import type { ActiveTask } from "../taskman/types.ts";
import type { SkillLoader } from "./skill-loader.ts";
import { sharedDir } from "../shared-dir.ts";
import { bundledSkillText } from "../skill-text.ts";

vi.mock("openclaw/plugin-sdk/core", () => ({
  buildMemorySystemPromptAddition: vi.fn(() => ""),
}));

const NOW = Date.parse("2026-10-23T12:00:00Z");
type Message = Parameters<ContextEngine["assemble"]>[0]["messages"][number];

function user(content: string): Message {
  return { role: "user", content, timestamp: NOW };
}

function event(text: string, timestamp = NOW): SessionCatalogTranscriptItem {
  return {
    text,
    timestamp: new Date(timestamp).toISOString(),
    type: "agentMessage",
  };
}

function incoming(
  text: string,
  id: string,
  timestamp = NOW,
): SessionCatalogTranscriptItem {
  return {
    ...event(text, timestamp),
    type: "userMessage",
    sender: {
      identity: {
        type: "observation",
        id,
        pluginId: "kazusa",
        accountId: null,
        senderKind: "bot",
      },
      label: "Display name, not identity",
    },
  };
}

const testSkillLoader: SkillLoader = {
  loadSkill: vi.fn(async () => "Stay in character."),
  loadSkillDocument: vi.fn(async () => ({
    frontmatter: null,
    body: "Stay in character.",
  })),
  // The shared skills hold what code reads by section (`kazusa-deliveries`).
  getCandidateRoots: vi.fn(() => [sharedDir("skills")]),
};

async function assemble(
  overrides: Partial<Parameters<typeof prepareContext>[0]> & {
    messages?: Message[];
    tokenBudget?: number;
    prompt?: string;
    contextWindow?: number;
    recordsFrom?: number;
  } = {},
) {
  const params = {
    agentId: "alice",
    run: {
      sessionId: "brain",
      messages: overrides.messages ?? [],
      tokenBudget: overrides.tokenBudget,
      prompt: overrides.prompt,
    },
    activities: {},
    activeTask: null,
    simTime: NOW,
    config: CONTEXT_ENGINE_CONFIG.parse({}),
    skillLoader: testSkillLoader,
    ...overrides,
  };
  return (await prepareContext(params))(
    params.run,
    overrides.contextWindow,
    overrides.recordsFrom,
  );
}

const assistantBase = {
  role: "assistant",
  timestamp: NOW,
  api: "openai-completions",
  provider: "test",
  model: "test",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
} as const;

const CLOCK = `[${formatSimTime(NOW)}] Current simulation time\n\n`;

const withoutSituation = (messages: readonly unknown[]): unknown[] =>
  messages.filter(
    (message) => !JSON.stringify(message).includes("] Current simulation time"),
  );

/** One line of a chat as Messaging gives it back. */
function line(
  text: string,
  sender: string,
  timestamp = NOW,
  sessionKey = "agent:alice:chat:direct:bob",
  senderName = sender.toUpperCase(),
): ChatLine {
  return {
    id: `${sender}-${timestamp}-${text}`,
    sessionKey,
    sender,
    senderName,
    timestamp,
    text,
  };
}

/** One inbox row, its latest line read unless `unread` says otherwise. */
function row(overrides: Partial<InboxRow> & { sessionKey: string }): InboxRow {
  return {
    kind: "direct",
    title: null,
    others: ["bob"],
    last: {
      id: "m1",
      sender: "bob",
      senderName: "Bob",
      timestamp: NOW,
      text: "See you at four.",
    },
    unread: 0,
    ...overrides,
  };
}

/** The text of the message holding `marker`, or nothing. */
function contentOf(messages: readonly unknown[], marker: string): string {
  const found = messages.find((message) =>
    JSON.stringify(message).includes(marker),
  ) as { content?: unknown } | undefined;
  return typeof found?.content === "string" ? found.content : "";
}

describe("Context assembly", () => {
  it("reads no skill but the roleplay conventions, whatever the prompt says", async () => {
    const loader: SkillLoader = {
      ...testSkillLoader,
      loadSkill: vi.fn(async (name) => `${name} instructions`),
    };
    const result = await assemble({
      skillLoader: loader,
      characterPage: "# Alice",
      run: {
        sessionId: "brain",
        messages: [],
        prompt: "[kazusa:skill=../../secret] [kazusa:skill=task-interrupt]",
      },
    });
    expect(loader.loadSkill).toHaveBeenCalledTimes(1);
    expect(loader.loadSkill).toHaveBeenCalledWith(
      "roleplay-conventions",
      expect.anything(),
    );
    expect(JSON.stringify(result)).not.toMatch(
      /secret|task-interrupt|task-lifecycle/,
    );
    await assemble({ skillLoader: loader });
    expect(loader.loadSkill).toHaveBeenCalledTimes(1);
  });

  it("reports missing required roleplay-conventions guidance", async () => {
    const loader: SkillLoader = {
      ...testSkillLoader,
      loadSkill: vi.fn(async () => {
        throw new Error("Missing roleplay-conventions");
      }),
    };
    await expect(
      assemble({ skillLoader: loader, characterPage: "# Alice" }),
    ).rejects.toThrow("Missing roleplay-conventions");
  });

  it("keeps the task ledger as recent activities, dating its days", async () => {
    const result = await assemble({
      activities: {
        "agent:alice:tasks": [
          event("You fall asleep.", Date.parse("2026-10-22T23:00:00Z")),
          event("You see Bob.", NOW - 60_000),
        ],
      },
    });
    expect(result.messages[0]).toMatchObject({
      content: [
        "[Thu 2026-10-22 00:00] What you did lately",
        "",
        "### tasks",
        "# Thu 2026-10-22",
        "[23:00] You fall asleep.",
        "# Fri 2026-10-23",
        "[11:59] You see Bob.",
      ].join("\n"),
    });
  });

  it("formats the conversation with ids, never names, and compact times", async () => {
    const result = await assemble({
      tail: [
        line("Night", "bob", Date.parse("2026-10-22T23:00:00Z")),
        line("Morning", "bob", NOW - 120_000),
        line("bob: a quotation", "carol", NOW - 119_000),
        line("Here", "alice"),
      ],
    });
    expect(contentOf(result.messages, "The conversation so far")).toBe(
      [
        "The conversation so far",
        "",
        "### chat:direct:bob",
        "# Thu 2026-10-22",
        "[bob 23:00] Night",
        "# Fri 2026-10-23",
        "[bob 11:58] Morning",
        "[carol] bob: a quotation",
        "[alice (you)] Here",
      ].join("\n"),
    );
    expect(JSON.stringify(result.messages)).not.toMatch(/BOB|CAROL/);
  });

  it("keeps each chat of the tail whole, the latest last, and names a guest beside their id", async () => {
    const club = "agent:alice:chat:group:club";
    const result = await assemble({
      tail: [
        line(
          "Anyone on duty?",
          "guest:discord-21iy4g9bqg",
          NOW - 3_000,
          club,
          "Flying_Banana",
        ),
        line("Hi", "bob", NOW - 2_000),
        line("I am.", "carol", NOW - 1_000, club),
      ],
    });
    const tail = contentOf(result.messages, "The conversation so far");
    expect(tail.indexOf("### chat:direct:bob")).toBeLessThan(
      tail.indexOf("### chat:group:club"),
    );
    expect(tail).toContain("Flying_Banana `guest:discord-21iy4g9bqg`");
  });

  it("gives the conversation its own room, the stimulus counted, newest lines kept whole", async () => {
    const lines = Array.from({ length: 400 }, (_, index) =>
      line(
        `line ${index} ${"word ".repeat(10)}`,
        "bob",
        NOW - (400 - index) * 1_000,
      ),
    );
    const tailTokens = (result: { messages: readonly unknown[] }) =>
      estimateTokens(
        user(contentOf(result.messages, "The conversation so far")),
      );
    // Its own room, whatever the card.
    const plain = await assemble({ tail: lines });
    expect(tailTokens(plain)).toBeLessThanOrEqual(DIALOGUE.tailTokens + 20);
    expect(tailTokens(plain)).toBeGreaterThan(DIALOGUE.tailTokens - 100);
    expect(contentOf(plain.messages, "The conversation")).toContain(
      "line 399 ",
    );
    expect(contentOf(plain.messages, "The conversation")).not.toContain(
      "line 0 ",
    );
    const card = `# Alice\n${"Alice is kind. ".repeat(400)}`;
    const carded = await assemble({ tail: lines, characterPage: card });
    expect(tailTokens(carded)).toBe(tailTokens(plain));
    // The stimulus takes its share.
    const prompt = "A long message. ".repeat(300);
    const prompted = await assemble({ tail: lines, prompt });
    expect(tailTokens(prompted)).toBeLessThan(tailTokens(plain));
    // Contiguous: from some line to the newest, none skipped.
    const shown = [
      ...contentOf(prompted.messages, "The conversation").matchAll(
        /line (\d+) /g,
      ),
    ].map((match) => Number(match[1]));
    expect(shown.at(-1)).toBe(399);
    expect(shown).toEqual(
      Array.from({ length: shown.length }, (_, index) => shown[0] + index),
    );
  });

  it("drops the tail for an oversized stimulus, which still arrives whole", async () => {
    const result = await assemble({
      tail: [line("Earlier", "bob", NOW - 1_000)],
      prompt: "An essay. ".repeat(10_000),
    });
    expect(JSON.stringify(result.messages)).not.toContain(
      "The conversation so far",
    );
  });

  it("recalls no piece of the conversation under way, and tells an older one as over", async () => {
    const office = "agent:alice:huddle:office";
    const live = line("nah, not an option", "sensei", NOW, office);
    const justBefore = line(
      "so you're here to do the paperwork for me?",
      "sensei",
      NOW - 20 * 60_000,
      office,
    );
    const longAgo = line(
      "Morning paperwork done.",
      "sensei",
      NOW - 3 * 3_600_000,
      office,
    );
    const elsewhere = line(
      "See you at four.",
      "bob",
      NOW - 20 * 60_000,
      "agent:alice:chat:direct:bob",
    );
    const result = await assemble({
      tail: [live],
      episodes: [
        { lines: [justBefore] },
        { lines: [longAgo] },
        { lines: [elsewhere] },
      ],
    });
    const mind = contentOf(result.messages, "What you remembered");
    expect(mind).not.toContain("paperwork for me");
    expect(mind).toContain("See you at four.");
    expect(mind).toMatch(
      /it's over, not now\.\)\n[^]*Morning paperwork done\./,
    );
    expect(mind.match(/it's over, not now/g)).toHaveLength(1);
  });

  it("leaves out a chat whose latest line came to mind, unless it waits on a reply", async () => {
    const said = line(
      "See you at four.",
      "bob",
      NOW,
      "agent:alice:chat:direct:bob",
    );
    const asked = line(
      "Come by later?",
      "carol",
      NOW,
      "agent:alice:chat:direct:carol",
    );
    const result = await assemble({
      episodes: [{ lines: [said] }, { lines: [asked] }],
      inbox: [
        row({
          sessionKey: "agent:alice:chat:direct:bob",
          last: { ...said, text: said.text },
        }),
        row({
          sessionKey: "agent:alice:chat:direct:carol",
          others: ["carol"],
          last: { ...asked, text: asked.text },
          awaiting: { sender: "carol", senderName: "CAROL", timestamp: NOW },
        }),
      ],
    });
    const inbox = contentOf(result.messages, "Your other chats");
    expect(inbox).not.toContain("chat:direct:bob");
    expect(inbox).toContain("chat:direct:carol");
    // Lines still unread there keep the row: the excerpt doesn't say so.
    const unread = await assemble({
      episodes: [{ lines: [said] }],
      inbox: [
        row({
          sessionKey: "agent:alice:chat:direct:bob",
          last: { ...said, text: said.text },
          unread: 2,
        }),
      ],
    });
    expect(contentOf(unread.messages, "Your other chats")).toContain(
      "chat:direct:bob",
    );
  });

  it("glances at the other chats: newest first, a preview of each, the tail's chats left out", async () => {
    const result = await assemble({
      tailChats: ["agent:alice:chat:direct:bob"],
      inbox: [
        row({ sessionKey: "agent:alice:chat:direct:bob" }),
        row({
          sessionKey: "agent:alice:chat:group:club",
          kind: "group",
          title: "Music Club",
          others: ["bob", "guest:discord-21iy4g9bqg"],
          last: {
            id: "m2",
            sender: "alice",
            senderName: "Alice",
            timestamp: NOW - 60_000,
            text: `Practice moved to Friday ${"and so on ".repeat(60)}`,
          },
        }),
        row({
          sessionKey: "agent:alice:chat:direct:carol",
          others: ["carol"],
          last: {
            id: "m3",
            sender: "carol",
            senderName: "Carol",
            timestamp: NOW - 120_000,
            text: "Are you coming?",
          },
          unread: 3,
        }),
        row({
          sessionKey: "agent:alice:chat:direct:user:sensei",
          others: ["user:sensei"],
          last: {
            id: "m4",
            sender: "user:sensei",
            senderName: "Sensei",
            timestamp: NOW - 180_000,
            text: "Come by later?",
          },
          awaiting: {
            sender: "user:sensei",
            senderName: "Sensei",
            timestamp: NOW - 180_000,
          },
        }),
      ],
    });
    const inbox = contentOf(result.messages, "Your other chats").split("\n");
    expect(inbox[0]).toBe("Your other chats");
    expect(inbox.slice(2)).toEqual([
      expect.stringMatching(
        /^- chat:group:club "Music Club" \(bob, `guest:discord-21iy4g9bqg`\): alice \(you\), just now: Practice moved to Friday (and so on )+.*…$/,
      ),
      "- chat:direct:carol (carol): carol, 2 min ago: Are you coming? (3 unread)",
      "- chat:direct:user:sensei (user:sensei): user:sensei, 3 min ago: Come by later? (unreplied)",
    ]);
    expect(
      estimateTokens(user(inbox[2].split(": ").slice(3).join(": "))),
    ).toBeLessThanOrEqual(DIALOGUE.inboxLineTokens + 10);
    expect(JSON.stringify(result.messages)).not.toContain("See you at four");
  });

  it("lists at most a handful of chats", async () => {
    const result = await assemble({
      inbox: Array.from({ length: 12 }, (_, index) =>
        row({
          sessionKey: `agent:alice:chat:direct:p${index}`,
          others: [`p${index}`],
        }),
      ),
    });
    expect(
      contentOf(result.messages, "Your other chats")
        .split("\n")
        .filter((text) => text.startsWith("- ")),
    ).toHaveLength(DIALOGUE.inboxRows);
  });

  it("orders a turn from slower to faster changing, the situation, what comes to mind and their voice last", async () => {
    const result = await assemble({
      characterPage: "# Alice",
      voice: {
        name: "Alice",
        who: "Alice is calm and dry.",
      },
      authoredMemory: "My plans.",
      activities: { "agent:alice:tasks": [event("A record.", NOW - 60_000)] },
      inbox: [
        row({ sessionKey: "agent:alice:chat:direct:carol", others: ["carol"] }),
      ],
      tail: [line("Hello", "bob", NOW - 1_000)],
      onYourMind: "Bob `bob` (friend): Reliable.",
      roster: "Bob `bob` (friend)",
    });
    const order = result.messages.map((message) => {
      const text = JSON.stringify(message);
      return (
        [
          ["memories", "Your lasting memories"],
          ["activities", "What you did lately"],
          ["inbox", "Your other chats"],
          ["tail", "The conversation so far"],
          ["situation", "Current simulation time"],
          ["mind", "### On your mind"],
          ["voice", "think and act as Alice"],
        ].find(([, marker]) => text.includes(marker))?.[0] ?? text
      );
    });
    expect(order).toEqual([
      "memories",
      "activities",
      "inbox",
      "tail",
      "situation",
      "mind",
      "voice",
    ]);
    expect(JSON.stringify(result.messages.at(-1))).toContain(
      "Alice is calm and dry.",
    );
    expect(result.sections).toEqual({
      system: expect.any(Number),
      memory: expect.any(Number),
      activities: expect.any(Number),
      inbox: expect.any(Number),
      tail: expect.any(Number),
      situation: expect.any(Number),
      mind: expect.any(Number),
      voice: expect.any(Number),
      turn: 0,
    });
    expect(
      Object.values(result.sections)
        .slice(0, -1)
        .every((tokens) => tokens > 0),
    ).toBe(true);
  });

  it("says that they act only through tool calls, right after who they are, even where a world rewords that", async () => {
    const page = {
      characterPage: "# Alice",
      voice: { name: "Alice", who: "Alice is calm and dry." },
    };
    const reminder = "only through tool calls";
    const plain = await assemble(page);
    expect(
      contentOf(plain.messages, "think and act as Alice").split("\n\n").at(-1),
    ).toContain(reminder);

    const world = await mkdtemp(path.join(tmpdir(), "kazusa-skills-"));
    onTestFinished(() => rm(world, { recursive: true }));
    await mkdir(path.join(world, "kazusa-deliveries"));
    await writeFile(
      path.join(world, "kazusa-deliveries", "SKILL.md"),
      "## voice-anchor\n\nYou are {name}. {who}\n",
    );
    const reworded = await assemble({
      ...page,
      skillLoader: {
        ...testSkillLoader,
        getCandidateRoots: () => [world, sharedDir("skills")],
      },
    });
    const own = contentOf(reworded.messages, "You are Alice. Alice is calm");
    expect(own).not.toContain("think and act as Alice");
    expect(own).toContain(reminder);

    const console = await assemble({ ...page, outsideWorld: true });
    const worn = contentOf(console.messages, "think and act as Alice");
    expect(worn).toContain("Alice is calm and dry.");
    expect(worn).not.toContain(reminder);
  });

  it("speaks of voice messages only on a turn offered one, and says whom it is for", async () => {
    const page = {
      characterPage: "# Alice",
      voice: { name: "Alice", who: "Alice is calm and dry." },
    };
    const anchor = async (voiceFor?: string) =>
      contentOf(
        (await assemble({ ...page, voiceFor })).messages,
        "think and act as Alice",
      );
    const offered = await anchor("Bob `bob`");
    expect(offered).toContain("[voice=");
    expect(offered).toContain("Bob `bob`");
    const unheard = await anchor();
    expect(unheard).not.toContain("[voice=");
    // After it, so a world that rewords the reminder keeps voice messages.
    expect(offered.startsWith(`${unheard}\n\n`)).toBe(true);
  });

  it("names the language the world picks, after the conventions and last of all, and nothing where it picks none", async () => {
    const page = {
      characterPage: "# Alice",
      voice: { name: "Alice", who: "Alice is calm and dry." },
    };
    const plain = await assemble(page);
    const chinese = await assemble({ ...page, language: "Simplified Chinese" });

    const prompt = chinese.systemPrompt ?? "";
    expect(prompt).toContain("You speak Simplified Chinese");
    expect(prompt.indexOf("You speak")).toBeLessThan(prompt.indexOf("# Alice"));
    const last = contentOf(chinese.messages, "think and act as Alice");
    expect(last.trim().split("\n\n").at(-1)).toContain(
      "Speak, think and write in Simplified Chinese",
    );

    expect(plain.systemPrompt).not.toContain("You speak");
    expect(contentOf(plain.messages, "think and act as Alice")).not.toContain(
      "Speak, think and write",
    );
  });

  it("puts their voice after a recovery summary, and leaves it out when the turn needs the room", async () => {
    const voice = {
      name: "Alice",
      who: "Alice is calm and dry.",
    };
    const summary: Message = {
      role: "compactionSummary",
      summary: "Unfinished reply to Bob",
      tokensBefore: 100,
      timestamp: NOW,
    };
    const now = user("the delivery now");
    const { messages } = await assemble({ voice, messages: [summary, now] });
    expect(messages.at(-3)).toEqual(summary);
    expect(JSON.stringify(messages.at(-2))).toContain("Alice is calm and dry.");
    expect(messages.at(-1)).toEqual(now);

    const room = await assemble({ voice });
    const needed =
      room.estimatedTokens - room.sections.voice + estimateTokens(now);
    const tight = await assemble({
      voice,
      messages: [now],
      tokenBudget: needed,
    });
    expect(JSON.stringify(tight.messages)).not.toContain("Alice is calm");
    expect(tight.sections.voice).toBe(0);
    expect(tight.messages.at(-1)).toEqual(now);
    const fits = await assemble({
      voice,
      messages: [now],
      tokenBudget: needed + room.sections.voice,
    });
    expect(JSON.stringify(fits.messages.at(-2))).toContain("Alice is calm");
  });

  it("keeps the system prompt the same whatever the state", async () => {
    const task = (endAt: string): ActiveTask => ({
      id: "t",
      type: "studying",
      description: "Reading",
      startedAt: "2026-10-23T11:00:00.000Z",
      endAt,
      duration: 60,
    });
    const due = await assemble({
      characterPage: "# Alice",
      activeTask: task("2026-10-23T11:30:00.000Z"),
    });
    const busy = await assemble({
      characterPage: "# Alice",
      activeTask: task("2026-10-23T13:00:00.000Z"),
      tail: [line("Hello", "bob")],
    });
    expect(busy.systemPrompt).toBe(due.systemPrompt);
    expect(due.systemPrompt).not.toContain(formatSimTime(NOW));
  });

  it("starts the records on the grid, so the start moves once a step", () => {
    expect(ledgerCutoff(Date.parse("2026-10-23T14:34:00Z"), 24, 4)).toBe(
      Date.parse("2026-10-22T12:00:00Z"),
    );
    expect(ledgerCutoff(Date.parse("2026-10-23T14:34:00Z"), 24, 1)).toBe(
      Date.parse("2026-10-22T14:00:00Z"),
    );
  });

  it("keeps a turn under the world's maximum when the model allows far more", async () => {
    const result = await assemble({
      contextWindow: 1_000_000,
      // What the host leaves after its own prompt and the reply.
      tokenBudget: 990_000,
      config: CONTEXT_ENGINE_CONFIG.parse({ maxContextTokens: 64_000 }),
      activities: {
        "agent:alice:tasks": Array.from({ length: 4_000 }, (_, index) =>
          event(
            `moment ${index} ${"x".repeat(150)}`,
            NOW - (4_000 - index) * 10_000,
          ),
        ),
      },
    });
    // 64k less the 10k the host keeps for itself.
    expect(result.estimatedTokens).toBeLessThanOrEqual(54_000);
    // Unlimited records take most of what is left, cut back to leave room.
    expect(result.estimatedTokens).toBeGreaterThan(30_000);
    expect(JSON.stringify(result.messages)).toContain("moment 3999 ");
  });

  it("lets a turn use the model's whole window when the maximum is unlimited", async () => {
    const result = await assemble({
      contextWindow: 1_000_000,
      tokenBudget: 990_000,
      config: CONTEXT_ENGINE_CONFIG.parse({ maxContextTokens: "unlimited" }),
      activities: {
        "agent:alice:tasks": Array.from({ length: 4_000 }, (_, index) =>
          event(
            `moment ${index} ${"x".repeat(150)}`,
            NOW - (4_000 - index) * 10_000,
          ),
        ),
      },
    });
    // All 4,000 records fit the host's budget, far past 64k.
    expect(result.estimatedTokens).toBeGreaterThan(100_000);
    expect(result.estimatedTokens).toBeLessThanOrEqual(990_000);
  });

  describe("records over their budget", () => {
    const text = (section: string): string =>
      bundledSkillText()(`kazusa-deliveries#${section}`);
    const steps = (count: number, from = 0) =>
      Array.from({ length: count }, (_, index) =>
        event(`step ${from + index}`, NOW - (200 - from - index) * 30_000),
      );
    const render = (count: number, keepFrom?: number) =>
      renderLedgerRecords({
        sessionsContext: { "agent:alice:tasks": steps(count) },
        simTime: NOW,
        cutoff: NOW - 86_400_000,
        tokenBudget: 300,
        trimTo: 0.75,
        ...(keepFrom === undefined ? {} : { keepFrom }),
        text,
      });
    const used = (records: { text: string }): number =>
      estimateTokens({ role: "user", content: records.text, timestamp: NOW });

    it("names a guest beside their id, and nobody else by display name", () => {
      const guest = incoming("Anyone on duty?", "guest:discord-21iy4g9bqg");
      const records = renderLedgerRecords({
        sessionsContext: {
          "agent:alice:chat:group:office": [
            { ...guest, sender: { ...guest.sender!, label: "Flying_Banana" } },
            incoming("I am.", "bob", NOW + 60_000),
          ],
        },
        simTime: NOW + 120_000,
        cutoff: NOW - 86_400_000,
        tokenBudget: 10_000,
        trimTo: 0.75,
        text,
      });
      expect(records.text).toContain(
        "Flying_Banana `guest:discord-21iy4g9bqg`",
      );
      expect(records.text).toContain("bob");
      expect(records.text).not.toContain("Display name");
    });

    it("shows older activities as what happened, recent ones and the current one with their words", () => {
      const row = (text: string, at: number) => ({ ...event(text, at) });
      const records = renderLedgerRecords({
        sessionsContext: {
          "agent:alice:tasks": [
            row('Started reading.\n- Now: "Chapter one"', NOW - 9 * 3_600_000),
            row(
              'Finished reading. Started eating.\n- Now: "Lunch"',
              NOW - 7 * 3_600_000,
            ),
            row("Bob comes in.", NOW - 6 * 3_600_000),
            row(
              'Finished eating. Started working.\n- Now: "Letters"',
              NOW - 3_600_000,
            ),
          ],
        },
        simTime: NOW,
        cutoff: NOW - 86_400_000,
        tokenBudget: 10_000,
        trimTo: 0.75,
        text,
        wordsFrom: NOW - 2 * 3_600_000,
      });
      expect(records.text).toContain("Started reading.");
      expect(records.text).not.toContain("Chapter one");
      expect(records.text).not.toContain('"Lunch"');
      expect(records.text).toContain("Bob comes in.");
      expect(records.text).toContain('- Now: "Letters"');
      // The activity they are in shows whole, however long ago it began.
      const long = renderLedgerRecords({
        sessionsContext: {
          "agent:alice:tasks": [
            row('Started reading.\n- Now: "Chapter one"', NOW - 9 * 3_600_000),
            row(
              'Finished reading. Started sleeping.\n- Now: "Bed"',
              NOW - 7 * 3_600_000,
            ),
          ],
        },
        simTime: NOW,
        cutoff: NOW - 86_400_000,
        tokenBudget: 10_000,
        trimTo: 0.75,
        text,
        wordsFrom: NOW - 2 * 3_600_000,
      });
      expect(long.text).not.toContain("Chapter one");
      expect(long.text).toContain('- Now: "Bed"');
    });

    it("shows everything since the cutoff when it fits, whatever was kept", () => {
      const all = render(10, NOW);
      expect(all.text).toContain("step 0");
      expect(all.from).toBe(Date.parse(steps(1)[0].timestamp ?? ""));
    });

    it("cuts back to the trim share, then keeps that start while it fits", () => {
      const first = render(80);
      expect(used(first)).toBeLessThanOrEqual(225);
      expect(used(first)).toBeGreaterThan(200);
      expect(first.text).toContain("step 79");
      // A few more: the same start, so the provider's cached prefix holds.
      const next = render(84, first.from);
      expect(next.from).toBe(first.from);
      expect(used(next)).toBeLessThanOrEqual(300);
      expect(next.text).toContain("step 83");
      // Outgrown: cut back again, further on.
      const later = render(120, first.from);
      expect(later.from).toBeGreaterThan(first.from ?? 0);
      expect(used(later)).toBeLessThanOrEqual(225);
    });
  });

  it("excludes undated, invalid and future records", async () => {
    const result = await assemble({
      activities: {
        "agent:alice:tasks": [
          { type: "agentMessage", text: "undated" },
          { ...event("invalid date"), timestamp: "invalid" },
          event("future", NOW + 1),
          event("at now", NOW),
        ],
      },
    });
    const text = JSON.stringify(result.messages);
    expect(text).not.toMatch(/undated|invalid date|future/u);
    expect(text).toContain("at now");
  });

  it("omits non-conversation catalog items and empty text", async () => {
    const result = await assemble({
      activities: {
        "agent:alice:tasks": [
          { ...event("tool internals"), type: "toolCall" },
          { ...event("hidden reasoning"), type: "reasoning" },
          { type: "agentMessage", timestamp: new Date(NOW).toISOString() },
          event("  "),
          event("Visible experience"),
        ],
      },
    });
    const text = JSON.stringify(result.messages);
    expect(text).not.toMatch(/tool internals|hidden reasoning/);
    expect(text).toContain("Visible experience");
  });

  it("makes tasklessness explicit and supplies simulation time", async () => {
    const result = await assemble();
    expect(result.messages).toEqual([
      user(`${CLOCK}### Current activity\nNo activity has been chosen yet.`),
    ]);
    // The clock stays out of the system prompt so its prefix can be cached.
    expect(result.systemPromptAddition).not.toContain(formatSimTime(NOW));
    expect(result.systemPromptAddition).not.toContain("active_task");
  });

  it("renders desire states verbatim below the current activity", async () => {
    const result = await assemble({ feelings: "energy: fine · satiety: low" });
    expect(result.messages).toEqual([
      user(
        [
          `[${formatSimTime(NOW)}] Current simulation time`,
          "",
          "### Current activity",
          "No activity has been chosen yet.",
          "",
          "### How you feel",
          "energy: fine · satiety: low",
        ].join("\n"),
      ),
    ]);
  });

  it("says who they've talked with during the current activity", async () => {
    const task = {
      id: "t1",
      type: "working" as const,
      description: "Desk shift",
      startedAt: new Date(NOW - 30 * 60_000).toISOString(),
      endAt: new Date(NOW + 30 * 60_000).toISOString(),
      duration: 60,
    };
    const result = await assemble({
      activeTask: task,
      company: "bob (in person), carol (by text)",
    });
    expect(contentOf(result.messages, "Current activity")).toContain(
      `until about ${formatClock(NOW + 30 * 60_000, NOW)}\nTalked with since then: bob (in person), carol (by text).`,
    );
    const noted = await assemble({
      activeTask: task,
      notes: [
        { at: NOW - 29 * 60_000, text: "Bob brought the mail crate." },
        { at: NOW - 20 * 60_000, text: "Sorted it by school." },
        { at: NOW - 5 * 60_000, text: "Lost the soda bet to Bob." },
      ],
    });
    // A time only where a quarter of an hour has passed.
    expect(contentOf(noted.messages, "Current activity")).toContain(
      `What you noted:\n\n- ${formatClock(NOW - 29 * 60_000, NOW)} Bob brought the mail crate.\n- Sorted it by school.\n- ${formatClock(NOW - 5 * 60_000, NOW)} Lost the soda bet to Bob.`,
    );
    const alone = await assemble({ activeTask: task });
    expect(contentOf(alone.messages, "Current activity")).not.toMatch(
      /Talked with|What you noted/,
    );
  });

  it("puts what the person asked lately right before the turn", async () => {
    const result = await assemble({
      asked: [
        {
          sender: "sensei",
          senderName: "Sensei",
          timestamp: NOW - 60_000,
          text: "you here to help?",
        },
      ],
    });
    const at = result.messages.findIndex((message) =>
      JSON.stringify(message).includes("maybe still waiting on an answer"),
    );
    expect(at).toBeGreaterThanOrEqual(0);
    expect(contentOf(result.messages, "maybe still waiting")).toContain(
      `- Sensei \`sensei\` at ${formatClock(NOW - 60_000, NOW)}: "you here to help?"`,
    );
    // Only the turn comes after it.
    expect(
      result.messages
        .slice(at + 1)
        .some((message) =>
          JSON.stringify(message).includes("Current activity"),
        ),
    ).toBe(false);
    const none = await assemble({});
    expect(contentOf(none.messages, "maybe still waiting")).toBe("");
  });

  it("tells who has gone quiet where they talk, right before the turn", async () => {
    // Live: four characters asked a silent Sensei for the same thing in 306
    // lines over three hours (2026-12-24).
    const since = NOW - 2 * 60 * 60_000;
    const result = await assemble({
      quiet: [{ id: "sensei", name: "Sensei", since }],
    });
    const note = contentOf(result.messages, "hasn't said anything here");
    expect(note).toContain(
      `Sensei \`sensei\` hasn't said anything here since ${formatClock(since, NOW)}.`,
    );
    expect(note).toContain("Don't keep asking them");
    const at = result.messages.findIndex((message) =>
      JSON.stringify(message).includes("hasn't said anything here"),
    );
    expect(
      result.messages
        .slice(at + 1)
        .some((message) =>
          JSON.stringify(message).includes("Current activity"),
        ),
    ).toBe(false);
    const none = await assemble({});
    expect(contentOf(none.messages, "hasn't said anything here")).toBe("");
  });

  it("tells a habit in how they talk, right before the turn", async () => {
    // Live: Plana opened 12 of 14 lines with "Query.", Arona ended every
    // bubble on ✧, ♩ or ✨ (2026-12-24).
    const result = await assemble({
      habits: [
        { kind: "opens", word: "Query.", count: 5, of: 6 },
        { kind: "ends", symbols: ["✧", "♩"], count: 7, of: 8 },
        { kind: "sticker", name: "surprised", count: 3, of: 8 },
      ],
    });
    expect(contentOf(result.messages, "People notice a habit")).toContain(
      '5 of your last 6 lines here began with "Query."',
    );
    expect(contentOf(result.messages, "People notice a habit")).toContain(
      "7 of your last 8 lines here ended on ✧ ♩.",
    );
    expect(contentOf(result.messages, "People notice a habit")).toContain(
      "You sent your surprised sticker 3 times in your last 8 messages here.",
    );
    const none = await assemble({});
    expect(contentOf(none.messages, "People notice a habit")).toBe("");
  });

  it("tells an activity set before a talk in person as older than the talk", async () => {
    const task = {
      id: "t1",
      type: "eating" as const,
      description: "Eating ramen at the market stall",
      startedAt: new Date(NOW - 40 * 60_000).toISOString(),
      endAt: new Date(NOW + 20 * 60_000).toISOString(),
      duration: 60,
      describedAt: new Date(NOW - 10 * 60_000).toISOString(),
    };
    const result = await assemble({
      activeTask: task,
      company: "sensei (in person)",
      talkedInPerson: true,
    });
    const activity = contentOf(result.messages, "Current activity");
    expect(activity).toContain("Status: set before your talk");
    expect(activity).toContain(
      `You set this at ${formatClock(NOW - 10 * 60_000, NOW)}, and you've talked with sensei (in person) since.`,
    );
    expect(activity).not.toContain("Talked with since then");
    // Over: deciding what's next is what it says.
    const over = await assemble({
      activeTask: { ...task, endAt: new Date(NOW - 60_000).toISOString() },
      company: "sensei (in person)",
      talkedInPerson: true,
    });
    expect(contentOf(over.messages, "Current activity")).toContain(
      "Status: time to decide what's next",
    );
  });

  it("renders where the character is between the activity and feelings", async () => {
    const result = await assemble({
      whereabouts: "Club Room `club` (School). Smells of vanilla.",
      feelings: "energy: fine",
    });
    expect(result.messages).toEqual([
      user(
        [
          `[${formatSimTime(NOW)}] Current simulation time`,
          "",
          "### Current activity",
          "No activity has been chosen yet.",
          "",
          "### Where you are",
          "Club Room `club` (School). Smells of vanilla.",
          "",
          "### How you feel",
          "energy: fine",
        ].join("\n"),
      ),
    ]);
  });

  it("uses leftover space for newest activities without mutating the source streams", async () => {
    const messages = Array.from({ length: 50 }, (_, index) =>
      event(`event-${index} ${"x".repeat(150)}`, NOW - 50 + index),
    );
    const activities = { "agent:alice:tasks": messages };
    const original = structuredClone(activities);
    const result = await assemble({ activities, tokenBudget: 700 });
    const text = JSON.stringify(result.messages);
    expect(text).toContain("event-49");
    expect(text).not.toContain("event-0 ");
    expect(result.estimatedTokens).toBeLessThanOrEqual(700);
    expect(activities).toEqual(original);
  });

  it.each([100, 1_000, 10_000])(
    "respects a host budget of %i",
    async (tokenBudget) => {
      const result = await assemble({
        tokenBudget,
        activities: {
          "agent:alice:tasks": [event("日本語の記憶 ".repeat(600))],
        },
        tail: [line("日本語の会話 ".repeat(200), "bob")],
      });
      expect(result.estimatedTokens).toBeLessThanOrEqual(tokenBudget);
    },
  );

  it("skips oversized records without clipping them, leaving room for older ones", async () => {
    const result = await assemble({
      tokenBudget: 600,
      activities: {
        "agent:alice:tasks": [
          event("A complete older record.", NOW - 1),
          event("A long experience. ".repeat(600)),
        ],
      },
    });
    expect(result.estimatedTokens).toBeLessThanOrEqual(600);
    const text = JSON.stringify(result.messages);
    expect(text).not.toContain("A long experience");
    expect(text).not.toContain("[truncated]");
    expect(text).toContain("A complete older record.");
  });

  it("keeps what comes to mind with the situation and leaves out the inbox when room runs out", async () => {
    const scene = {
      onYourMind: "Bob `bob` (friend): Reliable.",
      inbox: [
        row({ sessionKey: "agent:alice:chat:direct:carol", others: ["carol"] }),
      ],
      tail: [line("Hello", "bob", NOW - 1_000)],
    };
    const { sections } = await assemble(scene);
    const tight = sections.system + sections.situation + sections.mind;
    const fitted = await assemble({ ...scene, tokenBudget: tight });
    expect(fitted.estimatedTokens).toBeLessThanOrEqual(tight);
    expect(fitted.sections.inbox).toBe(0);
    expect(JSON.stringify(fitted.messages)).toContain("On your mind");
    expect(JSON.stringify(fitted.messages)).not.toContain("Your other chats");
    await expect(
      assemble({ ...scene, tokenBudget: tight - 1 }),
    ).rejects.toThrow("cannot fit current activity");
  });

  it.each([0, 1, 10])(
    "fails clearly rather than chopping mandatory instructions at budget %i",
    async (tokenBudget) => {
      await expect(assemble({ tokenBudget })).rejects.toThrow("cannot fit");
    },
  );

  it("uses the SDK's estimate for everything it sends", async () => {
    const result = await assemble({
      activities: { "agent:alice:tasks": [event("日本語の記憶 🌸")] },
      tail: [line("こんにちは", "bob")],
    });
    expect(result.estimatedTokens).toBe(
      result.messages.reduce(
        (sum, message) => sum + estimateTokens(message),
        0,
      ) + estimateTokens(user(result.systemPromptAddition ?? "")),
    );
  });

  describe("brain history", () => {
    const call: Message = {
      ...assistantBase,
      content: [
        { type: "toolCall", id: "t1", name: "send_message", arguments: {} },
      ],
      stopReason: "toolUse",
    };
    const result: Message = {
      role: "toolResult",
      toolCallId: "t1",
      toolName: "send_message",
      content: [{ type: "text", text: "delivered" }],
      isError: false,
      timestamp: NOW,
    };
    const past = [user("an earlier delivery"), call, result];

    it("replays no past turns when the host appends the current one", async () => {
      const { messages } = await assemble({
        messages: past,
        prompt: "the delivery now",
      });
      expect(JSON.stringify(messages)).not.toContain("an earlier delivery");
      expect(messages).not.toContainEqual(call);
    });

    it("keeps only the turn under way when the messages hold it", async () => {
      const now = user("the delivery now");
      const { messages } = await assemble({
        messages: [...past, now, call, result],
      });
      expect(JSON.stringify(messages)).not.toContain("an earlier delivery");
      expect(messages.slice(-3)).toEqual([now, call, result]);
    });
  });

  it("keeps the situation ahead of the run in progress, so tool results stay last", async () => {
    const call: Message = {
      ...assistantBase,
      content: [
        { type: "toolCall", id: "t1", name: "send_message", arguments: {} },
      ],
      stopReason: "toolUse",
    };
    const result: Message = {
      role: "toolResult",
      toolCallId: "t1",
      toolName: "send_message",
      content: [{ type: "text", text: "delivered" }],
      isError: false,
      timestamp: NOW,
    };
    const now = user("the delivery now");
    const { messages } = await assemble({ messages: [now, call, result] });
    expect(messages.at(-1)).toEqual(result);
    expect(JSON.stringify(messages.at(-4))).toContain(
      "Current simulation time",
    );
  });

  it("shows the console's own run when it is taken up again, not earlier ones", async () => {
    const work = (text: string, at: number): Message => ({
      ...assistantBase,
      content: [{ type: "text", text }],
      stopReason: "stop",
      timestamp: at,
    });
    const summary = (text: string, at: number): Message => ({
      role: "compactionSummary",
      summary: text,
      tokensBefore: 100,
      timestamp: at,
    });
    const run = { runSince: 1_000, prompt: "Continue the task" };
    const { messages } = await assemble({
      ...run,
      messages: [
        summary("an old job", 500),
        work("an old step", 900),
        summary("30 characters written", 3_000),
        work("the latest step", 2_000),
      ],
    });
    const text = JSON.stringify(messages);
    expect(text).toContain("30 characters written");
    expect(text).toContain("the latest step");
    expect(text).not.toContain("an old job");
    expect(text).not.toContain("an old step");

    // OpenClaw hands back what we made for the run's next model call. Stamped
    // with a clock ahead of the real one, it is still not the run's own work.
    const next = await assemble({ ...run, messages });
    expect(next.messages).toEqual(messages);

    // The host sends a stimulus nothing was done about yet again itself.
    const again = await assemble({
      ...run,
      messages: [{ ...user("build it"), timestamp: 2_000 }],
    });
    expect(JSON.stringify(again.messages)).not.toContain("build it");
  });

  it("calls a console run with no room left an overflow, which the host compacts", async () => {
    const full = { characterPage: "x".repeat(8_000), tokenBudget: 1_000 };
    await expect(assemble({ ...full, runSince: 0 })).rejects.toThrow(
      /^Context overflow: /,
    );
    await expect(assemble(full)).rejects.toThrow(/^Kazusa context budget/);
  });

  it("preserves native recovery summaries as whole brain history", async () => {
    const message: Message = {
      role: "compactionSummary",
      summary: "Unfinished reply to Bob",
      tokensBefore: 100,
      timestamp: NOW,
    };
    expect(
      withoutSituation((await assemble({ messages: [message] })).messages),
    ).toEqual([message]);
  });

  it.each([
    [null, "No activity has been chosen yet."],
    [NOW + 60_000, "Status: under way"],
    [NOW, "Status: time to decide what's next"],
    [NOW - 60_000, "Status: time to decide what's next"],
  ])(
    "shows the activity's state at deadline %s, and nothing private",
    async (endAt, status) => {
      const activeTask: ActiveTask | null =
        endAt === null
          ? null
          : {
              id: "private-task-uuid",
              type: "having fun",
              description: "Read the chapter before lunch.",
              startedAt: new Date(NOW - 48 * 3_600_000).toISOString(),
              endAt: new Date(endAt).toISOString(),
              duration: 2_880,
            };
      const result = await assemble({ activeTask });
      const text = JSON.stringify(result.messages);
      expect(text).toContain(status);
      expect(text).not.toContain("private-task-uuid");
      expect(text.includes("Read the chapter before lunch.")).toBe(
        Boolean(activeTask),
      );
    },
  );

  it("puts what comes to mind and the people they know after the situation", async () => {
    const result = await assemble({
      onYourMind: "Bob `bob` (friend): Reliable.",
      roster: "Bob `bob` (friend)",
    });
    expect(result.messages.at(-1)).toEqual(
      user(
        "### On your mind\n\nBob `bob` (friend): Reliable.\n\nThat's what comes to mind. Use `recall` tool to remember something specific.\n\n### People you know\n\nBob `bob` (friend)",
      ),
    );
    expect(JSON.stringify((await assemble({})).messages)).not.toContain(
      "On your mind",
    );
  });

  it("tells earlier episodes in On your mind and the open chunk as the tail", async () => {
    const club = "agent:alice:chat:group:club";
    // Over an hour before the tail's part of the chat: a piece of the same
    // conversation, closer, is no memory but the talk under way.
    const older = line("Bring the kite Saturday?", "bob", NOW - 3 * 3_600_000);
    const promised = line(
      "The red one, promised.",
      "alice",
      NOW - 2 * 3_600_000,
    );
    const newer = line("Still on for Saturday?", "bob", NOW - 5 * 60_000);
    const elsewhere = line(
      "Club meets at four.",
      "carol",
      NOW - 45 * 60_000,
      club,
    );
    const earlier = line("Kites are on sale.", "bob", NOW - 26 * 3_600_000);
    const result = await assemble({
      onYourMind: "Bob `bob` (friend): Reliable.",
      // Closed chunks come back by relevance; the tail is what follows them.
      episodes: [{ lines: [older, promised] }, { lines: [earlier] }],
      tail: [elsewhere, newer],
    });
    const tail = contentOf(result.messages, "The conversation so far");
    expect(tail).toContain("Still on for Saturday?");
    expect(tail).toContain("Club meets at four.");
    expect(tail).not.toContain("Bring the kite Saturday?");
    const mind = contentOf(result.messages, "On your mind");
    expect(mind).toMatch(
      /^### On your mind\n\nBob `bob` \(friend\): Reliable\.\n\nWhat you remembered from your chats\. These are memories, not what's happening now: bring one up only if it fits this moment, and what was answered then stays answered\.\n\n\(From long before the part of this chat above: it's over, not now\.\)\n### chat:direct:bob\n/,
    );
    // Best first, but told in the order they happened.
    expect(mind.indexOf("[bob 10:00] Kites are on sale.")).toBeGreaterThan(0);
    expect(mind.indexOf("Kites are on sale.")).toBeLessThan(
      mind.indexOf("The red one, promised."),
    );
    const all = result.messages
      .map((message) => JSON.stringify(message))
      .join("");
    for (const text of [older, promised, newer, elsewhere, earlier].map(
      (item) => item.text,
    ))
      expect(all.split(text).length - 1).toBe(1);
  });

  it("says how long ago a remembered piece of another chat was", async () => {
    const office = "agent:alice:chat:huddle:office";
    const cafe = "agent:alice:chat:huddle:cafe";
    // Hours old, from a talk that isn't the one under way: a memory, with its
    // age, so it isn't answered again as if just said.
    const ramen = line(
      "Ramen for breakfast.",
      "bob",
      NOW - 4 * 3_600_000,
      office,
    );
    // Minutes old elsewhere: still close to now, left as it is.
    const coffee = line("Coffee's ready.", "carol", NOW - 10 * 60_000, cafe);
    const here = line("Forms are done.", "bob", NOW - 2 * 60_000);
    const result = await assemble({
      episodes: [{ lines: [ramen] }, { lines: [coffee] }],
      tail: [here],
    });
    const mind = contentOf(result.messages, "On your mind");
    expect(mind).toContain(
      "(From 4 h ago: a memory, not now.)\n### chat:huddle:office\n",
    );
    expect(mind).not.toMatch(/a memory, not now\.\)\n### chat:huddle:cafe/);
    expect(mind).not.toContain("From long before");
  });

  it("still accepts the retired records window, and rejects unknown config", () => {
    expect(
      CONTEXT_ENGINE_CONFIG.parse({ shortTermHours: 48 }).maxContextTokens,
    ).toBe(64_000);
    expect(() =>
      CONTEXT_ENGINE_CONFIG.parse({ ledgerMaxTokens: 100 }),
    ).toThrow();
    expect(() => CONTEXT_ENGINE_CONFIG.parse({ unusedOption: true })).toThrow();
  });

  it("loads a configured roleplay skill name", async () => {
    const loader = {
      loadSkill: vi.fn(async (name: string) => `Skill content for ${name}`),
      loadSkillDocument: vi.fn(),
      getCandidateRoots: vi.fn(() => [sharedDir("skills")]),
    };
    const result = await assemble({
      characterPage: "# Alice",
      skillLoader: loader,
      config: CONTEXT_ENGINE_CONFIG.parse({
        skills: { roleplay: "my-roleplay" },
      }),
    });
    expect(result.systemPrompt).toContain("Skill content for my-roleplay");
  });
});

describe("roleplay-owned character context", () => {
  it("heads each day of plans as it reads today, keeping the date", async () => {
    const result = await assemble({
      characterPage: "# Alice",
      simTime: Date.parse("2026-11-21T05:14:00Z"),
      authoredMemory:
        "# Memory\n\n## Plans recorded for 2026-11-21\n\n- [HARD_BLOCK] 06:00 shift\n\n## Plans recorded for 2026-11-22\n\n- [HARD_BLOCK] 06:00 shift",
    });
    expect(result.messages[0]).toMatchObject({
      content:
        "Your lasting memories and plans\n\n# Memory\n\n## Plans for today, Sat 2026-11-21\n\n- [HARD_BLOCK] 06:00 shift\n\n## Plans for tomorrow, Sun 2026-11-22\n\n- [HARD_BLOCK] 06:00 shift",
    });
  });

  it("keeps the card in the system prompt and puts mutable memory ahead of existing context", async () => {
    const authored =
      "---\nname: Alice\ncustom: keep\n---\n# Alice\nKnown by: alice\nA full biography with [[club]].\n## User section\nAll the user wrote.";
    const context = {
      whereabouts: "Music Room `room_music`",
      feelings: "energy: fine",
      onYourMind: "Mira offered to help.",
      tail: [line("Hello Alice", "bob")],
    };
    const owned = {
      ...context,
      characterPage: authored,
      pageName: (id: string) => (id === "club" ? "Music Club" : undefined),
      skillLoader: {
        ...testSkillLoader,
        loadSkill: async (name: string) =>
          name === "roleplay-conventions"
            ? "Use your own voice."
            : "Stay in character.",
      },
    };
    const result = await assemble({
      ...owned,
      authoredMemory: "My [[club]] plans.",
    });
    expect(result.systemPrompt).toBe(
      `Use your own voice.\n\n${authored.replace("[[club]]", "Music Club")}`,
    );
    expect(result.systemPromptAddition).toBeUndefined();
    expect(result.messages[0]).toMatchObject({
      role: "user",
      content: "Your lasting memories and plans\n\nMy Music Club plans.",
    });
    expect(result.messages.slice(1)).toEqual(
      (await assemble(context)).messages,
    );

    const changed = await assemble({ ...owned, authoredMemory: "New plans." });
    expect(changed.systemPrompt).toBe(result.systemPrompt);
    expect(changed.messages[0]).toMatchObject({
      content: "Your lasting memories and plans\n\nNew plans.",
    });
  });
});
