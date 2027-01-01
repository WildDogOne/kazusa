import { readFileSync } from "node:fs";
import path from "node:path";
import type {
  DecisionAnswer,
  DecisionBatch,
} from "openclaw/plugin-sdk/decisions";
import { describe, expect, it } from "vitest";
import {
  kazusaSkillsDir,
  parseSkillMarkdown,
} from "../context-engine/skill-loader.ts";
import type { OwnLife, ToldStory, WikiEntry } from "../memory/own-life.ts";
import { openMessageDatabase } from "../messaging/message-database.ts";
import type { MessageDelivery } from "../messaging/messaging.ts";
import { bundledSkillText } from "../skill-text.ts";
import { listen, type Mark, nothingHeard } from "./listen.ts";
import { due, lookBack, type LookDeps, noLooks } from "./look.ts";
import {
  askDecision,
  askModel,
  createPasses,
  registerStories,
} from "./register.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 0, 5, 8);
const NAMES: Record<string, string> = {
  mara: "Mara Vell",
  tobi: "Tobi Lund",
  roof: "The Roof",
};
const RUBRIC = parseSkillMarkdown(
  readFileSync(
    path.join(kazusaSkillsDir(), "story-judgment", "SKILL.md"),
    "utf8",
  ),
);

type Look = Parameters<OwnLife["keep"]>[1];
const entry = (more: Partial<WikiEntry> & { readonly name: string }) => ({
  id: more.name.toLowerCase().replace(/\W+/g, "_"),
  person: false,
  known: false,
  is: "",
  whole: true,
  each: [],
  text: `${more.name} (yours): what I know.`,
  ...more,
});

/** Every score as `level`, and each line where it belongs but for `foreign`. */
const judging =
  (level: number, ...foreign: string[]) =>
  ({ questions }: DecisionBatch): Record<string, DecisionAnswer> =>
    Object.fromEntries(
      Object.entries(questions).map(([id, { type, instructions }]) => [
        id,
        type === "boolean"
          ? {
              type,
              probabilityTrue: foreign.some(
                (name) =>
                  typeof instructions === "string" &&
                  instructions.includes(`Is "${name}"`),
              )
                ? 0.1
                : 0.6,
            }
          : { type: "score" as const, score: level, probabilities: [] },
      ]),
    );

/** A small world: what is said, what the models answer, and the clock. */
function world(config: Partial<LookDeps["config"]> = {}) {
  const messages = openMessageDatabase({ path: ":memory:" });
  const prompts: string[] = [];
  const replies: (string | Error)[] = [];
  const batches: DecisionBatch[] = [];
  const verdicts: (ReturnType<typeof judging> | Error | undefined)[] = [];
  const kept: Look[] = [];
  const told: ToldStory[] = [];
  const wiki: WikiEntry[] = [
    entry({ id: "tobi", name: "Tobi Lund", person: true, known: true }),
  ];
  const marks = new Map<string, Mark>();
  let now = START;
  let sequence = 0;
  const cast = new Set(["mara"]);
  const life: OwnLife = {
    self: () => ({ card: "A courier.", lately: "Tired." }),
    stories: (_agentId, most) => told.slice(-most),
    toldThrough: () =>
      Math.max(0, ...told.flatMap(({ said }) => said.map(({ to }) => to))),
    wiki: () => ({ pages: wiki, unknown: [{ id: "guest:9", name: "Zed" }] }),
    find: (_agentId, name) =>
      wiki.find((one) => one.name.toLowerCase() === name.toLowerCase()),
    keep: (_agentId, look) => {
      kept.push(look);
      for (const story of look.stories) {
        const page = told.find(({ id }) => id === story.page);
        const next = {
          id: page?.id ?? `page-${told.length + 1}`,
          title: story.title,
          what: story.what,
          told: [page?.told, story.told].filter(Boolean).join("\n\n"),
          seen: story.seen,
          said: [...(page?.said ?? []), ...story.said],
        };
        if (page) told.splice(told.indexOf(page), 1);
        told.push(next);
      }
    },
  };
  const deps: LookDeps = {
    heard: nothingHeard(),
    looks: noLooks(),
    marks: {
      lookup: async (key) => marks.get(key),
      register: async (key, value) => {
        marks.set(key, value);
      },
      entries: async () =>
        [...marks].map(([key, value]) => ({ key, value, createdAt: 0 })),
    },
    messages,
    config: {
      lookAfterChars: 20_000,
      restHours: 0,
      lookAfterHours: 1,
      ...config,
    },
    characters: () => cast,
    nameOf: (id) => NAMES[id] ?? id,
    namesOf: (id) => [id, ...(NAMES[id]?.split(" ") ?? [])],
    placeName: (id) => NAMES[id] ?? id,
    text: bundledSkillText(),
    ask: async (prompt) => {
      prompts.push(prompt);
      const reply = replies.shift() ?? "LATELY: none\n===";
      if (reply instanceof Error) throw reply;
      // Most tests leave out the line that every whole answer ends with.
      return /^(?:STORY|PAGE):/m.test(reply) && !/^LATELY:/m.test(reply)
        ? `${reply}\n===\nLATELY: none`
        : reply;
    },
    decide: async (_agentId, batch) => {
      batches.push(batch);
      const next = verdicts.length ? verdicts.shift() : judging(2);
      if (next instanceof Error) throw next;
      return next?.(batch);
    },
    rubric: async () => RUBRIC,
    life,
    now: () => now,
  };
  const say = async (
    sender: string,
    text: string,
    {
      chatId = "huddle:a",
      audience = ["mara", "tobi"],
      unread = [] as readonly string[],
      after = MINUTE,
      name = NAMES[sender] ?? sender,
    } = {},
  ) => {
    if (!sequence) await listen(deps);
    now += after;
    sequence += 1;
    const delivery: MessageDelivery = {
      id: `m${sequence}`,
      sequence,
      sender,
      senderName: name,
      chatId,
      audience,
      params: { text, requestId: `r${sequence}` },
      timestamp: now,
      copies: audience.map((agentId) => ({
        agentId,
        sessionKey: `agent:${agentId}:chat:${chatId}`,
        role: agentId === sender ? "assistant" : "user",
        messageId: `${sequence}:${agentId}`,
        published: true,
        notified: true,
        ...(agentId === sender || unread.includes(agentId)
          ? {}
          : { readAt: now }),
      })),
    };
    await messages.register(delivery.id, delivery, { placeId: "roof" });
  };
  /** Time passes, and what was said is read. */
  const pass = async (ms = 2 * HOUR, of = deps) => {
    now += ms;
    await listen(of);
  };
  const waiting = (of = deps, agentId = "mara") =>
    (of.heard.waiting.get(agentId) ?? []).map(({ text }) => text);
  /** The Gateway stops, and starts again with what was kept. */
  const restarted = (): LookDeps => ({
    ...deps,
    heard: nothingHeard(),
    looks: noLooks(),
  });
  return {
    deps,
    cast,
    prompts,
    replies,
    batches,
    verdicts,
    kept,
    told,
    wiki,
    marks,
    say,
    pass,
    waiting,
    restarted,
  };
}

const story = (blocks: string, title: string, more = "", which = "new") =>
  `STORY: ${which}\nBLOCKS: ${blocks}\nTITLE: ${title}\nSHORT: ${title}, in short.\nTOLD: ${title}, all of it.\n${more}`;
const page = (name: string, more: string, which = "new") =>
  `PAGE: ${which}\nNAME: ${name}\nBLOCKS: 1\n${more}`;

describe("what they heard", () => {
  it("is what they said and took in, as they'd know it", async () => {
    const { deps, say, pass, waiting } = world();
    await say("mara", "Give me  the\nkey!");
    await say("tobi", "Never.");
    await say("tobi", "Psst.", { unread: ["mara"] });
    await say("guest:1", "Hello", { name: "Ann" });
    await pass();
    expect(deps.heard.waiting.get("mara")).toMatchObject([
      { text: "ME: Give me the key!", own: true, place: "The Roof" },
      {
        text: "Tobi Lund: Never.",
        own: false,
        company: [{ id: "tobi", name: "Tobi Lund" }],
      },
      { text: "Ann (visitor): Hello" },
    ]);
    // Only for those whose stories are kept.
    expect(waiting(deps, "tobi")).toEqual([]);
  });

  it("leaves out a crowd, but for their own lines and those naming them", async () => {
    const { say, pass, waiting } = world();
    const crowd = {
      chatId: "group:all",
      audience: ["mara", ...Array.from({ length: 30 }, (_, i) => `p${i}`)],
    };
    await say("p1", "Lunch?", crowd);
    await say("p2", "Ask Mara.", crowd);
    await say("p3", "Maraschino, please.", crowd);
    await say("mara", "Me?", crowd);
    await pass();
    expect(waiting()).toEqual(["p2: Ask Mara.", "ME: Me?"]);
  });

  it("waits until a line had time to be read", async () => {
    const { say, pass, waiting } = world();
    await say("mara", "Hm.");
    await pass(MINUTE);
    expect(waiting()).toEqual([]);
    await pass();
    expect(waiting()).toHaveLength(1);
  });

  it("begins at the present, also after days switched off", async () => {
    const { say, pass, waiting, restarted } = world();
    await say("mara", "Long ago.");
    const again = restarted();
    await pass(72 * HOUR, again);
    await say("mara", "Now.");
    await pass(2 * HOUR, again);
    expect(waiting(again)).toEqual(["ME: Now."]);
  });

  it("is read again after a restart, as far as nobody looked back on it", async () => {
    const { deps, cast, say, pass, waiting, restarted } = world();
    cast.add("tobi");
    await say("mara", "One.");
    await pass();
    await lookBack(deps, "mara");
    await say("mara", "Two.");
    await pass();
    const again = restarted();
    await pass(0, again);
    expect(waiting(again)).toEqual(["ME: Two."]);
    expect(waiting(again, "tobi")).toEqual([
      "Mara Vell: One.",
      "Mara Vell: Two.",
    ]);
  });
});

it("lets go of what one can't look back on, and nobody else's", async () => {
  const { deps, cast, say, pass, waiting, restarted } = world();
  cast.add("tobi");
  await say("mara", "Stuck.");
  await pass();
  await lookBack(deps, "tobi");
  await pass(30 * HOUR);
  await say("tobi", "Hello?");
  await pass(30 * HOUR);
  await say("tobi", "Anyone?");
  await pass();
  // Hers is days old, and a restart still brings back what others heard.
  const again = restarted();
  await pass(0, again);
  expect(waiting(again)).toEqual(["Tobi Lund: Hello?", "Tobi Lund: Anyone?"]);
  expect(waiting(again, "tobi")).toEqual(["ME: Hello?", "ME: Anyone?"]);
});

describe("looking back", () => {
  it("comes when enough was said, or after a while", async () => {
    const { deps, say, pass } = world({
      lookAfterChars: 100,
      restHours: 3,
      lookAfterHours: 24,
    });
    await say("mara", "Morning.");
    await pass();
    expect(due(deps)).toEqual([]);
    await pass(24 * HOUR);
    expect(due(deps)).toEqual(["mara"]);
    await lookBack(deps, "mara");
    expect(due(deps)).toEqual([]);
    await say("mara", "A".repeat(150));
    await pass(HOUR);
    expect(due(deps)).toEqual([]);
    await pass(2 * HOUR);
    expect(due(deps)).toEqual(["mara"]);
  });

  it("is one answer and one judgment, and all of it is kept", async () => {
    const { deps, say, pass, replies, prompts, batches, verdicts, kept } =
      world();
    await say("mara", "I bet my hat on a cherry cola!");
    await say("tobi", "Deal.");
    await pass();
    replies.push(
      [
        story("1", "the bet", "LEARNED: Tobi cheats, so no more bets."),
        page(
          "Tobi Lund",
          "NOW: rival. He has my hat.\nTHINKS: I am slow.",
          "P1",
        ),
        page("cola", "IS: A drink.\nONES:\n- cherry cola: red"),
        "LATELY: Hatless.",
      ].join("\n===\n"),
    );
    verdicts.push(judging(3));
    await lookBack(deps, "mara");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatch(
      /You are Mara Vell\.[^]*A courier\.[^]*Tired\.[^]*P1\. Tobi Lund[^]*No page yet: Zed[^]*in 1 numbered blocks[^]*== 1\. Jan 5 08:01, in person, The Roof, with Tobi Lund\nME: I bet/,
    );
    expect(prompts[0]).not.toMatch(/\{\w+\}|What you remember/);
    expect(batches).toHaveLength(1);
    expect(Object.keys(batches[0].questions)).toEqual([
      "body_a",
      "stake_a",
      "hurt_a",
      "rare_a",
      "known_a",
      "tell_a",
      "belongs_0",
    ]);
    expect(JSON.stringify(batches[0])).not.toMatch(
      /\{(me|story|page|is|name)\}/,
    );
    const said = [{ chatId: "huddle:a", from: 1, to: 2 }];
    expect(kept).toEqual([
      {
        lately: "Hatless.",
        cast: [{ id: "tobi", name: "Tobi Lund" }],
        pages: [
          {
            person: { id: "tobi", name: "Tobi Lund" },
            name: "Tobi Lund",
            whole: true,
            is: "",
            now: "rival. He has my hat.",
            thinks: "I am slow.",
            each: [],
            said,
          },
          {
            name: "cola",
            is: "A drink.",
            now: "",
            each: [["cherry cola", "red"]],
            said,
          },
        ],
        stories: [
          {
            title: "the bet",
            what: "the bet, in short.",
            told: "the bet, all of it.",
            learned: "Tobi cheats, so no more bets.",
            date: "2026-01-05",
            seen: "2026-01-05",
            strength: 78,
            places: ["roof"],
            said,
          },
        ],
      },
    ]);
  });

  it("goes on with a story, and links one to what it came out of", async () => {
    const { deps, say, pass, replies, prompts, batches, kept } = world();
    await say("mara", "I'll steal it.");
    await pass();
    replies.push(story("1", "the theft"));
    await lookBack(deps, "mara");
    await say("mara", "Got it!");
    await say("mara", "Run!", { after: 5 * MINUTE });
    await say("mara", "Tea?", { chatId: "huddle:b" });
    await pass();
    replies.push(
      [
        story("1", "", "", "K1").replace(
          "TOLD: ",
          "TOLD: the theft, all of it. And then a guard came in and shouted at me.\n\n",
        ),
        // Told once, whatever it is told as.
        story("1", "again", "", "K1"),
        story("1", "the chase"),
        story("2", "tea"),
      ].join("\n===\n"),
    );
    await lookBack(deps, "mara");
    expect(prompts[1]).toContain(
      "K1. the theft (last 2026-01-05)\nthe theft, all of it.",
    );
    const [on, chase, tea] = kept[1].stories;
    expect(kept[1].stories).toHaveLength(3);
    expect(on).toMatchObject({ page: "page-1", title: "the theft" });
    expect(on).not.toHaveProperty("cameFrom");
    // Judged as a whole, with what came before.
    expect(batches[1].state).toMatchObject({
      stories: {
        a: { told: expect.stringMatching(/^the theft, all of it\.\n\n/) },
      },
    });
    // It broke out where the theft went on.
    expect(chase.cameFrom).toBe("page-1");
    expect(tea).not.toHaveProperty("cameFrom");
  });

  it("says which story they stopped in the middle of", async () => {
    const { deps, say, pass, replies, prompts } = world();
    await say("mara", "I'll steal it.");
    await say("mara", "Tea?", { chatId: "huddle:b" });
    await pass(11 * MINUTE);
    replies.push([story("1", "the theft"), story("2", "tea")].join("\n"));
    await lookBack(deps, "mara");
    await say("mara", "Quiet...", { chatId: "direct:c" });
    await say("mara", "Got it!");
    await pass();
    await lookBack(deps, "mara");
    expect(prompts[1]).toContain(
      "K1. the theft (last 2026-01-05, not over when you stopped: block 2 goes right on from here)\n",
    );
    expect(prompts[1]).toContain("K2. tea (last 2026-01-05)\n");
    // Hours later it is another time.
    await say("mara", "Another one?");
    await pass();
    await lookBack(deps, "mara");
    expect(prompts[2]).not.toContain("not over when you stopped:");
  });

  it("goes right on however long the talk went on after it", async () => {
    const { deps, say, pass, replies, prompts } = world();
    await say("mara", "I'll steal it.");
    await say("mara", "Got it!", { after: 5 * MINUTE });
    // The second was said too lately to be looked back on.
    await pass(5 * MINUTE + 1);
    replies.push(story("1", "the theft"));
    await lookBack(deps, "mara");
    for (let i = 0; i < 6; i += 1)
      await say("mara", "Run!", { after: 4 * MINUTE });
    await pass();
    await lookBack(deps, "mara");
    expect(prompts[0]).not.toContain("Got it!");
    expect(prompts[1]).toContain("block 1 goes right on from here");
  });

  it("links two stories of one look", async () => {
    const { deps, say, pass, replies, kept } = world();
    await say("mara", "a".repeat(200));
    for (let i = 0; i < 8; i += 1) await say("mara", "b".repeat(220));
    await pass();
    replies.push([story("1", "first"), story("2", "second")].join("\n"));
    await lookBack(deps, "mara");
    expect(kept[0].stories.map(({ cameFrom }) => cameFrom)).toEqual([
      undefined,
      0,
    ]);
  });

  it("tells each story once, and drops what only repeats the page", async () => {
    const { deps, say, pass, replies, kept } = world();
    await say("mara", "I'll steal the old brass bell from the tower tonight.");
    await pass();
    const plan = "I told Tobi I would steal the old brass bell tonight.";
    const as = (told: string, which = "new") =>
      story("1", "the bell", "", which).replace("the bell, all of it.", told);
    replies.push([as(plan), as(plan)].join("\n===\n"));
    await lookBack(deps, "mara");
    expect(kept[0].stories).toHaveLength(1);
    await say("mara", "Got it!");
    await pass();
    replies.push([as(plan, "K1"), as("Then I had it.", "K1")].join("\n===\n"));
    await lookBack(deps, "mara");
    expect(kept[1].stories).toMatchObject([
      { page: "page-1", told: "Then I had it." },
    ]);
  });

  it("links one to the story that went on right before it", async () => {
    const { deps, say, pass, replies, kept } = world();
    await say("mara", "I'll steal it.");
    await pass();
    replies.push(story("1", "the theft"));
    await lookBack(deps, "mara");
    await say("mara", "a".repeat(200));
    for (let i = 0; i < 8; i += 1) await say("mara", "b".repeat(220));
    await pass();
    replies.push(
      [story("1", "", "", "K1"), story("2", "the chase")]
        .join("\n===\n")
        .replace("TOLD: , all of it.", "TOLD: I took it and ran."),
    );
    await lookBack(deps, "mara");
    expect(kept[1].stories).toMatchObject([
      { page: "page-1" },
      { title: "the chase", cameFrom: "page-1" },
    ]);
  });

  it("asks nobody about what they only watched", async () => {
    const { deps, say, pass, prompts } = world();
    await say("tobi", "Look at me!");
    await pass();
    await lookBack(deps, "mara");
    expect(prompts).toEqual([]);
    expect(due(deps)).toEqual([]);
  });

  it("leaves out texts they took no part in when it is too much", async () => {
    const { deps, say, pass, prompts, waiting } = world();
    for (let i = 0; i < 199; i += 1)
      await say("tobi", `${i} ${"x".repeat(400)}`, {
        chatId: "group:b",
        after: 1_000,
      });
    await pass(20 * MINUTE);
    for (let i = 0; i < 150; i += 1)
      await say("mara", `${i} ${"y".repeat(400)}`, { after: 1_000 });
    await pass();
    await pass(0);
    await lookBack(deps, "mara");
    expect(prompts[0]).not.toContain("xxx");
    expect(prompts[0]).toContain("ME: 149 yyy");
    expect(waiting()).toEqual([]);
  });
});

describe("what an answer says that can't be so", () => {
  it("is left out: someone who wasn't there, a thing nobody named", async () => {
    const { deps, say, pass, replies, wiki, kept } = world();
    wiki.push(
      entry({ name: "Hope Marrow", id: "hope", person: true, known: true }),
      entry({ name: "gravy", id: "gravy" }),
    );
    await say("mara", "What a glowing pudding.");
    await say("guest:1", "Mine!", { name: "Ann | cook" });
    await pass();
    replies.push(
      [
        page("Hope Marrow", "NOW: friend."),
        page("", "NOW: friend.", "P2"),
        page("Ann", "IS: A cook."),
        page("glowing puddings", "IS: Food.\nONES:\n- blue soup: never seen"),
        page("ghost pepper", "IS: Hot."),
        page("the brown one", "NOW: tasty.", "P3"),
      ].join("\n"),
    );
    await lookBack(deps, "mara");
    expect(kept[0].pages).toMatchObject([
      { person: { id: "guest:1" }, name: "Ann | cook", is: "A cook." },
      { name: "glowing puddings", each: [] },
      { id: "gravy", name: "gravy", now: "tasty." },
    ]);
    expect(kept[0].pages).toHaveLength(3);
  });

  it("never takes a visitor for the character whose name they go by", async () => {
    const { deps, say, pass, replies, kept } = world();
    await say("mara", "Who are you?", { audience: ["mara"] });
    await say("guest:1", "Tobi!", { name: "Tobi Lund", audience: ["mara"] });
    await pass();
    replies.push(page("Tobi Lund", "NOW: friend."));
    await lookBack(deps, "mara");
    expect(kept[0].pages).toEqual([]);
  });

  it("moves a line that belongs elsewhere to a page of its own", async () => {
    const { deps, say, pass, replies, verdicts, wiki, batches, kept } = world();
    wiki.push(
      entry({
        name: "cola",
        id: "cola",
        is: "A black drink.",
        each: [["cherry cola", "red"]],
      }),
    );
    await say("mara", "Cherry cola, plum cola and ginger ale!");
    await pass();
    replies.push(
      page(
        "cola",
        "IS: Drinks with bubbles.\nONES:\n- Cherry Cola: redder\n- plum cola: blue\n- ginger ale: yellow\nNOW: my favourite.",
        "P2",
      ),
    );
    verdicts.push(judging(0, "ginger ale"));
    await lookBack(deps, "mara");
    // Asked only of what is new, against what the page says already.
    expect(
      Object.values(batches[0].questions).map((one) => one.instructions),
    ).toEqual([
      expect.stringContaining('The page "cola" is: A black drink.\n\nIs "plum'),
      expect.stringContaining('Is "ginger ale" (yellow)'),
    ]);
    expect(kept[0].pages).toMatchObject([
      {
        id: "cola",
        is: "",
        now: "",
        each: [
          ["Cherry Cola", "redder"],
          ["plum cola", "blue"],
        ],
      },
      { name: "ginger ale", is: "yellow", each: [] },
    ]);
  });
});

it("says which pages were not in front of them, and never writes their own", async () => {
  const { deps, say, pass, replies, wiki, kept } = world();
  wiki.push(entry({ name: "gravy", id: "gravy", whole: false }));
  await say("mara", "Gravy!");
  await pass();
  replies.push(
    [page("gravy", "IS: Brown.", "P2"), page("Mara Vell", "IS: Me.")].join(
      "\n",
    ),
  );
  await lookBack(deps, "mara");
  expect(kept[0].pages).toMatchObject([{ id: "gravy", whole: false }]);
  expect(kept[0].pages).toHaveLength(1);
});

describe("a look that is cut off", () => {
  const raced = async () => {
    const made = world();
    await made.say("mara", "Go!");
    await made.pass();
    return made;
  };

  it("isn't answered twice for a decision model out of reach", async () => {
    const { deps, prompts, replies, verdicts, kept } = await raced();
    replies.push(story("1", "the race"));
    verdicts.push(new Error("offline"), judging(1));
    await expect(lookBack(deps, "mara")).rejects.toThrow("offline");
    expect(kept).toEqual([]);
    expect(due(deps)).toEqual(["mara"]);
    await lookBack(deps, "mara");
    expect(prompts).toHaveLength(1);
    expect(kept).toHaveLength(1);
  });

  it("keeps the stories, none strong, where none can judge them", async () => {
    const { deps, replies, verdicts, kept } = await raced();
    replies.push(story("1", "the race"));
    verdicts.push(undefined);
    await lookBack(deps, "mara");
    expect(kept[0].stories[0]).not.toHaveProperty("strength");
  });

  it("comes to the same wherever the Gateway stops and starts again", async () => {
    const stops = ["ask", "decide", "keep", "note"] as const;
    for (const stop of stops) {
      const { deps, say, pass, replies, told, restarted } = await raced();
      const cut = new Error("stopped");
      replies.push(story("1", "the race"), story("1", "the race"));
      const cutOff: LookDeps = {
        ...deps,
        ...(stop === "ask" ? { ask: () => Promise.reject(cut) } : {}),
        ...(stop === "decide" ? { decide: () => Promise.reject(cut) } : {}),
        ...(stop === "keep"
          ? {
              life: {
                ...deps.life,
                keep: () => {
                  throw cut;
                },
              },
            }
          : {}),
        ...(stop === "note"
          ? {
              marks: { ...deps.marks, register: () => Promise.reject(cut) },
            }
          : {}),
      };
      await expect(lookBack(cutOff, "mara")).rejects.toThrow(cut);
      const again = restarted();
      await pass(0, again);
      for (const agentId of due(again)) await lookBack(again, agentId);
      expect(told.map(({ title }) => title)).toEqual(["the race"]);
      await say("mara", "Again!");
      await pass(2 * HOUR, again);
      expect(due(again)).toEqual(["mara"]);
    }
  });

  it("reads less where no answer can be used, and lets go of the least", async () => {
    const { deps, say, pass, replies, prompts, waiting } = world();
    for (let i = 0; i < 20; i += 1)
      await say("mara", `${i} ${"x".repeat(210)}`);
    await pass();
    const no = "I can't help with that.";
    replies.push(no, no, no);
    for (let i = 0; i < 3; i += 1)
      await expect(lookBack(deps, "mara")).rejects.toThrow("none of its parts");
    expect(prompts[1].length).toBeLessThan(prompts[0].length);
    expect(prompts[2].length).toBeLessThan(prompts[1].length);
    const left = waiting().length;
    expect(left).toBeGreaterThan(10);
    expect(left).toBeLessThan(20);
    await lookBack(deps, "mara");
    expect(waiting().length).toBeLessThan(left);
  });
});

it("moves the world's states once, toward those who were there by any name", async () => {
  const applied: unknown[] = [];
  const { deps, say, pass, replies, prompts, kept } = world();
  const states: LookDeps["states"] = {
    text: async (_agentId, people) => `Toward ${people.join()}: trust: 5`,
    apply: async (...change) => {
      applied.push(change);
      throw new Error("full");
    },
  };
  await say("mara", "Hey.");
  await say("tobi", "Ho.");
  await pass();
  replies.push(
    'LATELY: Fine.\nSTATES: {"own": {"nerve": "+1"}, "toward": {"Tobi Lund `tobi`": {"trust": 3}, "nobody": {"trust": 1}}}',
  );
  await expect(lookBack({ ...deps, states }, "mara")).rejects.toThrow("full");
  expect(prompts[0]).toContain("Toward tobi,user:tobi: trust: 5");
  expect(applied).toEqual([
    [
      "mara",
      ["tobi", "user:tobi"],
      {
        own: { nerve: "+1" },
        toward: { tobi: { trust: 3 }, "user:tobi": { trust: 3 } },
      },
    ],
  ]);
  expect(kept).toHaveLength(1);
  expect(due(deps)).toEqual([]);
});

it("moves a character's states, not those of a visitor by their name", async () => {
  const applied: unknown[] = [];
  const { deps, say, pass, replies } = world();
  const states: LookDeps["states"] = {
    text: async () => "trust: 5",
    apply: async (_agentId, _people, change) => {
      applied.push(change);
      return {} as never;
    },
  };
  await say("mara", "Hey.");
  await say("guest:1", "Ho.", { name: "Tobi Lund" });
  await say("tobi", "Ho.");
  await pass();
  replies.push(
    'STATES: {"toward": {"Tobi Lund": {"trust": 3}}}\nLATELY: Fine.',
  );
  await lookBack({ ...deps, states }, "mara");
  expect(applied).toEqual([
    { toward: { tobi: { trust: 3 }, "user:tobi": { trust: 3 } } },
  ]);
});

it("tries again later what failed, and goes on with the rest", async () => {
  const { deps, cast, prompts, say, pass, waiting } = world();
  cast.add("tobi");
  await say("mara", "Hey.");
  await say("tobi", "Ho.");
  await pass();
  const warnings: string[] = [];
  const passes = createPasses(
    {
      ...deps,
      ask: (prompt) => {
        prompts.push(prompt);
        return prompt.startsWith("You are Mara")
          ? Promise.reject(new Error("offline"))
          : Promise.resolve("LATELY: none");
      },
    },
    (message) => warnings.push(message),
  );
  for (let i = 0; i < 3; i += 1) {
    await passes();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(prompts).toHaveLength(2);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("mara's look back failed");
  expect(waiting()).toHaveLength(2);
  expect(waiting(deps, "tobi")).toEqual([]);
  // Not begun twice, by this registration of the plugin or another.
  deps.looks.running.add("tobi");
  await say("tobi", "More.");
  await pass();
  await passes();
  expect(prompts).toHaveLength(2);
});

it("asks nothing until the models are ready, and reads on meanwhile", async () => {
  const { deps, prompts, say, waiting } = world();
  await say("mara", "Hey.");
  let ready = false;
  const passes = createPasses(
    // Later, with nobody having read what was said since.
    { ...deps, now: () => deps.now() + 2 * HOUR, modelsReady: () => ready },
    () => {},
  );
  expect(waiting()).toEqual([]);
  await passes();
  expect(waiting()).toHaveLength(1);
  expect(prompts).toEqual([]);
  ready = true;
  await passes();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(prompts).toHaveLength(1);
});

it("does nothing at all while nobody's stories are kept", () => {
  // Nothing of the plugin or the world is there to be touched.
  registerStories(
    { pluginConfig: { stories: { characters: [] } } } as never,
    {} as never,
  );
  expect(() =>
    registerStories(
      { pluginConfig: { stories: { characters: 1 } } } as never,
      {} as never,
    ),
  ).toThrow();
});

it("asks the model without naming an agent, which OpenClaw refuses", async () => {
  const calls: object[] = [];
  const reply = await askModel(
    ((call: object) => {
      calls.push(call);
      return Promise.resolve({ text: "{}" });
    }) as never,
    { model: "some/model", prompt: "What happened?", maxTokens: 9 },
  );
  expect(reply).toBe("{}");
  expect(calls).toMatchObject([
    {
      model: "some/model",
      messages: [{ role: "user", content: "What happened?" }],
      reasoning: "off",
      maxTokens: 9,
      execution: { mode: "isolated-agent-runtime" },
    },
  ]);
  expect(calls[0]).not.toHaveProperty("agentId");
});

it("waits for a decision model it can't reach, not for one that can't answer", async () => {
  const batch = { state: null, questions: {} };
  const ask = (outcome: object) =>
    askDecision(() => Promise.resolve(outcome as never))("mara", batch, "1");
  const answers = { body_a: { type: "score", score: 1, probabilities: [] } };
  expect(await ask({ status: "ok", result: { answers } })).toBe(answers);
  // Without a key for one, the host says so each time.
  for (const reason of ["invalid-response", "credentials-unavailable"])
    expect(await ask({ status: "unavailable", reason })).toBeUndefined();
  await expect(
    ask({ status: "unavailable", reason: "transport" }),
  ).rejects.toThrow("transport");
  // A world without one: no story is strong, and the rest goes on.
  expect(await askDecision(undefined)("mara", batch, "1")).toBeUndefined();
});
