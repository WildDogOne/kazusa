import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageLink } from "../messaging/episodes.ts";
import { storyActivation, wholeStories } from "./familiarity.ts";
import { materialize, WORLDS } from "./fixtures/worlds.ts";
import { parsePage } from "./page.ts";
import type { OwnLife, PageChange, StoryPart } from "./own-life.ts";
import { registerMemory, type MemoryService } from "./register.ts";
import { storyId, withLinks } from "./story-page.ts";

vi.mock("../current-config.ts", () => ({ currentConfig: () => ({}) }));

const NOW = Date.parse(WORLDS.saltmere.now);
const DAY = 86_400_000;
const VISITOR = { id: "guest:discord-abc123", name: "saltyfan" };

let root: string;
let now: number;
let memory: MemoryService;
let stores: Map<string, Map<string, unknown>>;
type Tool = {
  name: string;
  execute: (
    id: string,
    input: unknown,
  ) => Promise<{ content: Array<{ text: string }> }>;
};
const tools = new Map<string, (context: { agentId: string }) => Tool>();
const call = async (name: string, input: unknown): Promise<string> =>
  (await tools.get(name)!({ agentId: "mara-vell" }).execute("id", input))
    .content[0].text;
const wiki = () => path.join(root, "agents/mara-vell/wiki");
const read = (relative: string) =>
  readFileSync(path.join(wiki(), relative), "utf8");

beforeEach(() => {
  for (const shared of [
    Symbol.for("kazusa.memory"),
    Symbol.for("kazusa.state-caches"),
  ])
    delete (globalThis as Record<symbol, unknown>)[shared];
  root = materialize(WORLDS.saltmere);
  now = NOW;
  visitor = VISITOR;
  tools.clear();
  searched.length = 0;
  stores = new Map();
  memory = registerMemory(
    {
      id: "kazusa",
      rootDir: fileURLToPath(new URL("../..", import.meta.url)),
      pluginConfig: {
        memory: {
          wikiDir: path.join(root, "world"),
          embedding: { provider: "kazusa-no-key", model: "m" },
        },
      },
      logger: { warn: () => {} },
      registerHttpRoute: () => {},
      registerTool: (tool: unknown) => {
        if (typeof tool === "function") {
          const make = tool as (context: { agentId: string }) => Tool;
          tools.set(make({ agentId: "x" }).name, make);
        }
      },
      runtime: {
        agent: {
          resolveAgentWorkspaceDir: (_config: unknown, id: string) =>
            path.join(root, "agents", id),
        },
        state: {
          openKeyedStore: ({ namespace }: { namespace: string }) => {
            const values = stores.get(namespace) ?? new Map<string, unknown>();
            stores.set(namespace, values);
            return {
              lookup: async (key: string) => values.get(key),
              register: async (key: string, value: unknown) => {
                values.set(key, value);
              },
            };
          },
        },
        modelAuth: { isProviderApiKeyConfigured: () => false },
      },
    } as never,
    {
      clock: { time: () => now },
      episodes: (_agentId, query) => {
        searched.push(query);
        return [];
      },
      visitor: (_agentId, name) =>
        [VISITOR.id, VISITOR.name].includes(name.toLowerCase())
          ? visitor
          : undefined,
    },
  );
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

type Look = Parameters<OwnLife["keep"]>[1];
const TOBIN = { id: "tobin-vell", name: "Tobin Vell" };
const storyFiles = (): string[] =>
  existsSync(path.join(wiki(), "stories"))
    ? readdirSync(path.join(wiki(), "stories")).map((file) =>
        file.replace(/\.md$/, ""),
      )
    : [];
/** A page that changes, with nothing on it unless it says so. */
const change = (
  more: Partial<Look["pages"][number]> & { readonly name: string },
): Look["pages"][number] => ({
  is: "",
  now: "",
  each: [],
  said: [{ chatId: "huddle:pier", from: 7, to: 9 }],
  ...more,
});
const lookBack = (more: Partial<Look> = {}) =>
  memory.life.keep("mara-vell", {
    lately: "",
    cast: [VISITOR, TOBIN],
    pages: [],
    stories: [],
    ...more,
  });
/** Keeps a story, whose visitor has a page, and gives the id of its page. */
const keep = ({
  cast = [VISITOR, TOBIN],
  pages = cast
    .filter(({ id }) => id.startsWith("guest:"))
    .map((person) => change({ person, name: person.name })),
  ...more
}: Partial<StoryPart> & Partial<Pick<Look, "cast" | "pages">> = {}): string => {
  const before = storyFiles();
  lookBack({
    cast,
    pages,
    stories: [
      {
        strength: 80,
        title: "The stolen lantern",
        what: "Somebody stole my lantern, and I won it back on the pier.",
        told: "saltyfan bet me I'd never catch the thief. I chased him down the pier with Tobin Vell and won the lantern back.",
        date: "2026-03-08",
        seen: "2026-03-08",
        places: ["lamp_hall"],
        said: [{ chatId: "huddle:pier", from: 7, to: 9 }],
        ...more,
      },
    ],
  });
  return more.page ?? storyFiles().find((id) => !before.includes(id))!;
};

/** Whoever goes by a visitor's name now. */
let visitor = VISITOR;
/** What was looked for in their chats. */
const searched: { readonly pages?: readonly PageLink[] }[] = [];

const said = (text: string) => ({
  agentId: "mara-vell",
  stimulus: `- [Hope \`hope-marrow\` 09:00] (chat:direct:hope-marrow): ${text}`,
  now,
});

describe("a story's page", () => {
  it("tells it with links, and dates it", () => {
    const id = keep();
    expect(id).toBe("2026-03-08-the-stolen-lantern");
    const text = read(`stories/${id}.md`);
    expect(text).toContain("[[discord-abc123|saltyfan]] bet me");
    expect(text).toContain("with [[tobin-vell|Tobin Vell]] and");
    expect(parsePage(text, `stories/${id}.md`)).toMatchObject({
      kind: "story",
      name: "The stolen lantern",
      lead: "Somebody stole my lantern, and I won it back on the pier.",
      date: "2026-03-08",
      strength: 80,
      touched: ["discord-abc123", "tobin-vell", "lamp_hall"],
      sections: [{ title: "Mar 8" }],
      problems: [],
    });
    // Another that day about the same is another page.
    expect(keep()).toBe(`${id}-2`);
    expect(read(`stories/${id}.md`)).toBe(text);
  });

  it("goes on with what came later, and keeps what people wrote", () => {
    const id = keep();
    const file = path.join(wiki(), `stories/${id}.md`);
    writeFileSync(
      file,
      `${readFileSync(file, "utf8").replace("strength: 80", "strength: 90")}\n## Notes\n\n- 2026-03-08 (my guess, think so): He let me win.\n`,
    );
    keep({ page: id, told: "I hid it under the bed." });
    keep({
      page: id,
      what: "I won my lantern back, and lost it to Hope.",
      told: "# Hope Marrow took it while I slept.",
      date: "2026-03-10",
      seen: "2026-03-10",
      cast: [{ id: "hope-marrow", name: "Hope Marrow" }],
      places: [],
    });
    const page = parsePage(read(`stories/${id}.md`), `stories/${id}.md`);
    expect(page).toMatchObject({
      name: "The stolen lantern",
      date: "2026-03-08",
      seen: "2026-03-10",
      strength: 90,
      touched: ["discord-abc123", "tobin-vell", "lamp_hall", "hope-marrow"],
      notes: [{ text: "He let me win." }],
      problems: [],
    });
    expect(page.lead).toMatch(/^I won my lantern back, and lost it to /);
    // One day is one part, however often it was gone back to.
    expect(page.sections.map(({ title }) => title)).toEqual([
      "Mar 8",
      "Mar 10",
    ]);
    expect(page.sections[0].text).toMatch(
      /chased him down the pier[^]*\n\nI hid it under the bed\.$/,
    );
  });

  it("links a story with the one it came out of, on both pages", () => {
    const from = keep();
    const id = keep({ title: "Tobin's [boat]", cameFrom: from });
    keep({ page: id, title: "Tobin's [boat]", cameFrom: from });
    expect(
      parsePage(read(`stories/${id}.md`), "stories/x.md").sections.at(-1),
    ).toEqual({
      title: "Linked stories",
      text: `- came out of [[${from}|The stolen lantern]]`,
      knownBy: [],
    });
    expect(
      parsePage(read(`stories/${from}.md`), "stories/x.md").sections.at(-1),
    ).toMatchObject({ text: `- led to [[${id}|Tobin's boat]]` });
    // One that is gone is not linked to, nor is another of the same look.
    expect(
      read(`stories/${keep({ title: "x", cameFrom: "gone" })}.md`),
    ).not.toContain("came out of");
    const part: StoryPart = {
      title: "first",
      what: "One.",
      told: "One.",
      date: "2026-03-09",
      seen: "2026-03-09",
      places: [],
      said: [],
    };
    lookBack({ stories: [part, { ...part, title: "second", cameFrom: 0 }] });
    expect(read("stories/2026-03-09-second.md")).toContain(
      "came out of [[2026-03-09-first|first]]",
    );
  });

  it("links only to those who have a page", () => {
    const id = keep({ pages: [] });
    expect(read(`stories/${id}.md`)).toContain("saltyfan bet me");
    expect(existsSync(path.join(wiki(), "characters/discord-abc123.md"))).toBe(
      false,
    );
  });

  it("knows a visitor by the short of the name they go by", () => {
    const as = (name: string, told: string) =>
      read(
        `stories/${keep({ told, cast: [{ id: VISITOR.id, name }] })}.md`,
      ).includes("[[discord-abc123|");
    expect(as("ann (night courier) 🌙", "Thanks to Ann-san's key!")).toBe(true);
    expect(as("Ann 🌙 | Chess Club", "Ann laughed.")).toBe(true);
    // Not in another name or word, nor as a character's.
    expect(as("ann (night courier)", "Mary-Ann ran by Annex 2.")).toBe(false);
    expect(as("Safe", "I got home safe.")).toBe(false);
    expect(as("Tobin | fan", "Tobin laughed.")).toBe(false);
  });

  it("takes no visitor for a character by a name they share", () => {
    const cast = [{ id: VISITOR.id, name: "Tobin | fan" }, TOBIN];
    const told = (text: string) =>
      read(`stories/${keep({ cast, told: text })}.md`);
    expect(told("Tobin laughed.")).not.toContain("[[discord-abc123|");
    expect(told("Tobin | fan laughed.")).toContain("[[discord-abc123|");
  });

  it("links whatever a visitor calls themselves", () => {
    expect(
      withLinks("I beat [x]|Ann today.", [{ id: "a", names: ["[x]|Ann"] }]),
    ).toBe("I beat [[a|x Ann]] today.");
  });

  it("goes by its date where its words have no Latin letters", () => {
    const taken = new Set(["2026-03-08-story", "2026-03-08-story-2"]);
    expect(storyId("2026-03-08", "盗まれた灯り", (id) => taken.has(id))).toBe(
      "2026-03-08-story-3",
    );
  });

  it("links whole names only, each once, the longest it goes by", () => {
    expect(
      withLinks("Marathon day. Mara Vell ran, Mara won.", [
        { id: "mara", names: ["Mara", "Mara Vell"] },
        { id: "vell", names: ["Vell"] },
      ]),
    ).toBe("Marathon day. [[mara|Mara Vell]] ran, Mara won.");
    expect(
      withLinks("Ann Lee came. Ann went.", [
        { id: "a", names: ["Ann"] },
        { id: "b", names: ["Ann Lee"] },
      ]),
    ).toBe("[[b|Ann Lee]] came. [[a|Ann]] went.");
  });
});

describe("recalling a story", () => {
  it("comes to mind when what is said is near it, told as they'd tell it", async () => {
    keep();
    const { onYourMind } = await memory.prefetch(
      said("Did anyone catch that lantern thief on the pier?"),
      { turn: true },
    );
    expect(onYourMind).toContain("The stolen lantern (Mar 8)");
    expect(onYourMind).toContain("I won it back on the pier.");
    const other = await memory.prefetch(said("What about the Tide Tax?"));
    expect(other.onYourMind).not.toContain("lantern");
    expect(await call("recall", { query: "stolen lantern" })).toContain(
      "chased him down the pier",
    );
  });

  const cue = () => said("Did anyone catch that lantern thief on the pier?");
  const long =
    "It began with a thief to catch at breakfast. Hope Marrow had hidden the oil.\n\nI fell off the crane, twice.\n\nA gull took the coins at noon.";

  it("comes back in full while it stands out among their own", async () => {
    const id = keep({ told: long });
    expect(read(`stories/${id}.md`)).toContain(
      "[[hope-marrow|Hope Marrow]] had hidden the oil.\n\n",
    );
    const whole = /breakfast[^]*crane, twice[^]*gull/;
    expect((await memory.prefetch(cue())).onYourMind).toMatch(whole);
    // Behind three bigger ones it is a sentence, and what it is linked with.
    for (const title of ["the storm", "the wedding", "the fire"])
      keep({
        title,
        what: `I saw ${title}.`,
        told: "It was loud.",
        strength: 95,
        cameFrom: title === "the fire" ? id : undefined,
        said: [],
      });
    const { onYourMind } = await memory.prefetch(cue());
    expect(onYourMind).toContain("I won it back on the pier");
    expect(onYourMind).toContain("led to the fire");
    expect(onYourMind).not.toMatch(/breakfast|crane|gull/);
    // Asked about by its name, or looked for, all of it is there again.
    expect(
      (await memory.prefetch(said("Tell me of the stolen lantern!")))
        .onYourMind,
    ).toMatch(whole);
    expect(await call("recall", { query: "The stolen lantern" })).toMatch(
      whole,
    );
    expect(await call("recall", { query: "gull coins noon" })).toMatch(whole);
  });

  it("has a place in what they look for, whoever else the words name", async () => {
    keep();
    const names =
      "Hope Marrow, Oswin Hale, Tobin Vell, Ilse Dray, Jun Hoshi, Tide Tax";
    const found = async (query: string) =>
      (await call("recall", { query: `${names}: ${query}` })).match(
        /^(?:You remember|Everyone knows): .*/gm,
      );
    // Near to it, or by its name.
    for (const query of [
      "I won my stolen lantern back",
      "the stolen lantern",
    ]) {
      const asked = await found(query);
      expect(asked).toHaveLength(5);
      expect(asked?.at(-1)).toContain("The stolen lantern (Mar 8)");
    }
    expect((await found("the thief"))?.join()).not.toContain("lantern");
  });

  it("tells one in full at a time", async () => {
    keep({ title: "the lantern thief", told: long });
    keep({ title: "the lantern thief again", told: long, strength: 70 });
    const { onYourMind, ids } = await memory.prefetch(cue());
    expect(ids.filter((id) => id.startsWith("2026-"))).toHaveLength(2);
    expect(onYourMind.match(/breakfast/g)).toHaveLength(1);
  });

  it("keeps in full about a third, the strongest and least faded", () => {
    const stories = Array.from({ length: 12 }, (_, i) => ({
      id: `s${i}`,
      strength: 90 - i,
    }));
    const ease = (faded: readonly string[] = []) =>
      new Map(
        stories.map(({ id, strength }) => [
          id,
          faded.includes(id) ? -9 : strength,
        ]),
      );
    const whole = (...args: Parameters<typeof wholeStories>) =>
      [...wholeStories(...args)].sort();
    expect(whole(stories, {}, ease())).toEqual(["s0", "s1", "s2", "s3"]);
    // A faded one is only a sentence, and what they keep coming back to isn't.
    expect(whole(stories, {}, ease(["s1"]))).toEqual(["s0", "s2", "s3"]);
    const used = { count: 3, recent: [now], first: now, since: now };
    expect(whole(stories, { s6: used }, new Map(ease()).set("s6", 99))).toEqual(
      ["s0", "s1", "s2", "s6"],
    );
    // Someone with a few has them all.
    expect(whole(stories.slice(9), {}, ease())).toEqual(["s10", "s11", "s9"]);
  });

  it("puts the strong before the weak, and shows two at most", async () => {
    for (const [n, strength] of [40, 95, 41, 70].entries())
      keep({ title: `lantern chase number ${n}`, strength });
    const { ids } = await memory.prefetch(
      said("Remember the lantern chase with the thief on the pier?"),
    );
    expect(ids.filter((id) => id.startsWith("2026-"))).toEqual([
      "2026-03-08-lantern-chase-number-1",
      "2026-03-08-lantern-chase-number-3",
    ]);
  });

  it("brings back first what was recalled since, of two as strong", async () => {
    const dawn = keep({ title: "the lantern in the dawn frost" });
    const dusk = keep({ title: "the lantern in the dusk rain" });
    const first = async () =>
      (await memory.prefetch(said("the lantern on the pier?"))).ids.find((id) =>
        [dawn, dusk].includes(id),
      );
    expect(await first()).toBe(dusk);
    for (let day = 1; day <= 3; day += 1) {
      now = NOW + day * DAY;
      const found = await call("recall", { query: "dawn frost" });
      expect(found).toContain("the lantern in the dawn frost (Mar 8)");
      expect(found).not.toContain("dusk");
    }
    expect(await first()).toBe(dawn);
  });

  it("counts what came to mind in a turn, not what was only looked at", async () => {
    const id = keep();
    const cue = said("Did anyone catch that lantern thief on the pier?");
    const counted = () =>
      (
        stores.get("familiarity")?.get("mara-vell") as
          Record<string, { count: number }> | undefined
      )?.[id]?.count;
    expect((await memory.prefetch(cue)).ids).toContain(id);
    expect(counted()).toBeUndefined();
    await memory.prefetch(cue, { turn: true });
    await vi.waitFor(() => expect(counted()).toBe(1));
    // Once a day, however often it comes up.
    now = NOW + 3_600_000;
    await memory.prefetch({ ...cue, now }, { turn: true });
    now = NOW + 2 * DAY;
    await memory.prefetch({ ...cue, now }, { turn: true });
    await vi.waitFor(() => expect(counted()).toBe(2));
  });

  it("fades by how strong it was, and holds when it is thought of again", () => {
    const at = (days: number) => NOW + days * DAY;
    const how = (strength: number, days: number, again?: number) =>
      storyActivation(
        { date: new Date(NOW).toISOString().slice(0, 10), strength },
        again === undefined
          ? undefined
          : {
              recent: [at(again)],
              count: 1,
              first: at(again),
              since: at(again),
            },
        at(days),
        0.5,
      );
    // Counted from the last of it.
    expect(
      storyActivation(
        {
          date: "2026-01-01",
          seen: new Date(NOW).toISOString().slice(0, 10),
          strength: 60,
        },
        undefined,
        NOW,
        0.5,
      ),
    ).toBe(how(60, 0));
    // 25 points more last ten times as long.
    expect(how(65, 100)).toBeCloseTo(how(40, 10), 1);
    expect(how(40, 30, 28)).toBeGreaterThan(how(40, 10));
  });
});

describe("a visitor", () => {
  it("gets a person's page under their id, never someone else's", async () => {
    expect(
      await call("remember", {
        about: "saltyfan",
        note: "Bets on everything.",
        source: "told by saltyfan",
      }),
    ).toBe("Noted, about saltyfan.");
    expect(read("characters/discord-abc123.md")).toContain(
      'peer_id: "guest:discord-abc123"',
    );
    // They come to mind when they write, and are nobody to go looking for.
    const { onYourMind, roster } = await memory.prefetch({
      agentId: "mara-vell",
      stimulus: `- [saltyfan \`${VISITOR.id}\` 09:00] (chat:group:dock): Bets?`,
      seeds: [VISITOR.id],
      now,
    });
    expect(onYourMind).toContain("Bets on everything.");
    expect(onYourMind).toContain(VISITOR.id);
    expect(roster).not.toContain("saltyfan");

    // Someone else goes by that name now.
    visitor = { id: "guest:discord-new", name: "saltyfan" };
    await call("remember", { about: "saltyfan", note: "Hates bets." });
    expect(read("characters/discord-new.md")).toContain("Hates bets.");
    await call("remember", { about: "discord-abc123", note: "Gone quiet." });
    expect(read("characters/discord-abc123.md")).toContain("Gone quiet.");
    expect(read("characters/discord-abc123.md")).not.toContain("Hates bets.");
  });
});

describe("someone's page", () => {
  const ann = { id: "guest:discord-ann", name: "Ann (night courier)" };

  it("changes how things stand and leaves the rest as it was", () => {
    const page = () =>
      parsePage(read("characters/tobin-vell.md"), "characters/x.md");
    const before = page();
    expect(before.lead).not.toBe("");
    const now = "sworn enemy: We are not talking. He owes me a lantern.";
    lookBack({
      pages: [
        change({
          person: TOBIN,
          name: TOBIN.name,
          whole: true,
          // What anyone can look up stays the world's to say.
          is: "A man on the pier.",
          now,
          thinks: "That I am loud.",
        }),
      ],
    });
    expect(page()).toMatchObject({
      lead: before.lead,
      relation: "sworn enemy",
      theyThinkOfMe: "That I am loud.",
      openThreads: [],
      notes: before.notes,
      problems: [],
    });
    expect(read("characters/tobin-vell.md")).toContain(
      "## Lately\n\nWe are not talking. He owes me a lantern.\n",
    );
    // Left empty, it stays.
    lookBack({ pages: [change({ person: TOBIN, name: TOBIN.name })] });
    expect(page()).toMatchObject({ relation: "sworn enemy" });
  });

  it("is begun for someone new, and shows when they are there", async () => {
    lookBack({
      pages: [
        change({
          person: ann,
          name: ann.name,
          is: "They bring me things at night.",
          now: "courier. They come on Sundays.",
        }),
        change({
          person: { id: "hope-marrow", name: "Hope Marrow" },
          name: "Hope Marrow",
          now: "She hides from me.",
        }),
      ],
    });
    expect(
      parsePage(read("characters/discord-ann.md"), "characters/x.md"),
    ).toMatchObject({
      kind: "person",
      name: ann.name,
      personId: ann.id,
      relation: "courier",
      lead: "They bring me things at night.",
      problems: [],
    });
    // A visitor has no page in the world, which is no mistake.
    expect(
      memory.lint("mara-vell").filter(({ page }) => page.includes("discord")),
    ).toEqual([]);
    expect((await memory.prefetch(said("Hello!"))).onYourMind).toContain(
      "Lately: She hides from me.",
    );
  });

  it("is never begun for whoever plays", () => {
    const before = readdirSync(path.join(wiki(), "characters"));
    const player = { id: "user:operator", name: "J" };
    lookBack({ pages: [change({ person: player, name: "J", now: "boss." })] });
    expect(readdirSync(path.join(wiki(), "characters"))).toEqual(before);
  });
});

describe("a thing's page", () => {
  const cola = (more: Partial<PageChange> = {}) =>
    lookBack({ pages: [change({ name: "fizzy cola", ...more })] });

  it("is about the whole kind, with a line for each they came across", async () => {
    cola({
      is: "A sweet black drink.",
      now: "favourite. I want more.",
      each: [
        ["cherry cola", "red"],
        ["plum cola", "blue"],
      ],
    });
    cola({ id: "fizzy_cola", each: [["Cherry Cola", "red, and flat"]] });
    const text = read("concepts/fizzy_cola.md");
    expect(text).toContain(
      "## The ones I know\n\n- cherry cola: red, and flat\n- plum cola: blue\n",
    );
    expect(parsePage(text, "concepts/x.md")).toMatchObject({
      kind: "concept",
      name: "fizzy cola",
      lead: "A sweet black drink.",
      aliases: ["cherry cola", "plum cola"],
      problems: [],
    });
    // By any of their names it comes to mind.
    const { onYourMind } = await memory.prefetch(said("A plum cola, please."));
    expect(onYourMind).toContain("A sweet black drink.");
    expect(onYourMind).toContain("Lately: favourite. I want more.");
  });

  it("keeps what they didn't have in front of them, and what people wrote", () => {
    cola({ is: "A sweet black drink.", each: [["plum cola", "blue"]] });
    const file = path.join(wiki(), "concepts/fizzy_cola.md");
    writeFileSync(
      file,
      `${readFileSync(file, "utf8").replace("- plum cola: blue", "- plum cola: blue\n  - ask Hope\n\nBest cold.")}\n## Open threads\n\n- Buy more.\n`,
    );
    const more = { id: "fizzy_cola", is: "Fizz.", now: "All right." };
    cola({ ...more, whole: false, each: [["lime cola", "green"]] });
    const text = () => read("concepts/fizzy_cola.md");
    expect(text()).toMatch(
      /A sweet black drink[^]*plum cola: blue\n {2}- ask Hope\n+Best cold\.\n- lime cola: green\n/,
    );
    expect(text()).toContain("Buy more.");
    expect(text()).toContain("All right.");
    // A name added by hand stays one it goes by.
    writeFileSync(file, text().replace("aliases: [", 'aliases: ["pop", '));
    cola({ ...more, whole: true, each: [["lemon cola", "sour"]] });
    expect(parsePage(text(), "concepts/x.md").aliases).toEqual([
      "pop",
      "plum cola",
      "lime cola",
      "lemon cola",
    ]);
    expect(text()).toContain("Fizz.");
    expect(text()).not.toMatch(/sweet black|Buy more/);
  });

  it("tells ones named by an emoji apart, and leaves other lines alone", () => {
    cola({ each: [["☕", "hot"]] });
    const file = path.join(wiki(), "concepts/fizzy_cola.md");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace("- ☕: hot", "Best cold.\n- ☕: hot"),
    );
    cola({
      id: "fizzy_cola",
      each: [
        ["🍵", "green"],
        ["☕", "too hot"],
      ],
    });
    expect(read("concepts/fizzy_cola.md")).toContain(
      "Best cold.\n- ☕: too hot\n- 🍵: green\n",
    );
  });

  it("of the world only says what it is to them", () => {
    lookBack({
      pages: [
        change({
          id: "tide_tax",
          name: "Tide Tax",
          is: "A tax on tides.",
          now: "I still owe it.",
          each: [["spring tax", "due"]],
        }),
      ],
    });
    const text = read("concepts/tide_tax.md");
    expect(text).toContain("## Lately\n\nI still owe it.");
    expect(text).not.toMatch(/A tax on tides|spring tax/);
  });
});

describe("what they know, as they look back", () => {
  const wikiFor = (words: string, people = [TOBIN, VISITOR]) =>
    memory.life.wiki("mara-vell", people, words);

  it("is who was there and what came up, theirs and everybody's", () => {
    lookBack({
      pages: [
        change({
          name: "fizzy cola",
          is: "A drink.",
          each: [["plum", "blue"]],
        }),
      ],
    });
    const { pages, unknown } = wikiFor("Pay your tide tax! And the hall?");
    expect(unknown).toEqual([VISITOR]);
    const by = new Map(pages.map((page) => [page.id, page]));
    expect([...by.keys()][0]).toBe("tobin-vell");
    expect(by.get("tobin-vell")).toMatchObject({ person: true, known: true });
    expect(by.get("tobin-vell")!.text).toMatch(/^Tobin Vell \(known\): /);
    expect(by.has("tide_tax")).toBe(true);
    expect(by.has("lamp_hall")).toBe(true);
    expect(by.has("drowned_bell")).toBe(false);
    expect(by.get("fizzy_cola")).toMatchObject({
      known: false,
      is: "A drink.",
      each: [["plum", "blue"]],
      text: "fizzy cola (yours): A drink.\n   - plum: blue",
    });
    expect(memory.life.find("mara-vell", "The Fizzy Cola")?.id).toBe(
      "fizzy_cola",
    );
    expect(memory.life.find("mara-vell", "nothing like it")).toBeUndefined();
  });

  it("has what someone is to them after who they are, as it is written", () => {
    const is = "A racer in a hat.";
    const now = "sworn enemy. We race again on Friday.";
    lookBack({
      pages: [change({ person: VISITOR, name: VISITOR.name, is, now })],
    });
    expect(wikiFor("", [VISITOR]).pages[0]).toMatchObject({
      is,
      text: expect.stringMatching(
        /\): A racer in a hat\. Now: sworn enemy\. We race again on Friday\./,
      ),
    });
  });

  it("is what everybody knows of someone they never wrote about", () => {
    const { pages } = wikiFor("", [{ id: "hope-marrow", name: "Hope" }]);
    rmSync(path.join(wiki(), "characters/hope-marrow.md"), { force: true });
    expect(pages[0].text).toMatch(/^Hope Marrow \(known\): /);
    expect(
      wikiFor("", [{ id: "hope-marrow", name: "Hope" }]).pages[0].text,
    ).toMatch(/^Hope Marrow \(known\): Nothing of your own yet\. Everybody/);
  });

  it("shows only the nearest of many things of their own", () => {
    lookBack({
      pages: Array.from({ length: 40 }, (_, i) =>
        change({
          name: `gadget ${String.fromCharCode(97 + (i % 26))}${i}`,
          is: "Whirrs.",
        }),
      ),
    });
    const own = wikiFor("My gadget n39 broke!", []).pages.filter(
      ({ known }) => !known,
    );
    expect(own).toHaveLength(25);
    expect(own[0].name).toBe("gadget n39");
  });

  it("gives back the stories as told, the last to move at the end", () => {
    const first = keep();
    const second = keep({
      title: "the gull",
      said: [{ chatId: "huddle:pier", from: 20, to: 22 }],
    });
    expect(memory.life.toldThrough("mara-vell")).toBe(22);
    expect(memory.life.stories("mara-vell", 9).map(({ id }) => id)).toEqual([
      first,
      second,
    ]);
    keep({
      page: first,
      told: "Then it broke.",
      cameFrom: second,
      said: [{ chatId: "huddle:pier", from: 30, to: 31 }],
    });
    const [last] = memory.life.stories("mara-vell", 1);
    expect(last).toMatchObject({ id: first, title: "The stolen lantern" });
    // One written by hand may say no day.
    writeFileSync(
      path.join(wiki(), "stories/by-hand.md"),
      "# By hand\n\nHm.\n",
    );
    expect(memory.life.stories("mara-vell", 9)[0]).toMatchObject({
      id: "by-hand",
      seen: "",
    });
    // Without the links and what it is linked with.
    expect(last.told).toMatch(/^saltyfan bet me[^]*\n\nThen it broke\.$/);
  });
});

describe("what they learned", () => {
  const own = () =>
    readFileSync(path.join(root, "agents/mara-vell/MEMORY.md"), "utf8");
  const learn = (learned: string, more: Parameters<typeof keep>[0] = {}) =>
    keep({ learned, ...more });

  it("is on the page of whom it is about, linked to the story behind it", async () => {
    lookBack({
      pages: [
        change({
          person: { id: "hope-marrow", name: "Hope Marrow" },
          name: "Hope Marrow",
          now: "friend. We talk.",
        }),
      ],
    });
    const story = learn("Hope Marrow knows who took it: ask her first.", {
      title: "The [stolen] lantern",
    });
    const page = parsePage(
      read("characters/hope-marrow.md"),
      "characters/x.md",
    );
    expect(page.problems).toEqual([]);
    expect(page.links).toContain(story);
    // With them there, it is there to go by.
    expect((await memory.prefetch(said("Hello!"))).onYourMind).toContain(
      "knows who took it: ask her first. (from The stolen lantern)",
    );
  });

  it("is theirs to go by when it names nobody, once, the latest few", () => {
    writeFileSync(
      path.join(root, "agents/mara-vell/MEMORY.md"),
      "# Me\n\n## Plans recorded for 2020-01-01\n\n- Tea.\n\n## What I learned\n\nIn my own words:\n\n- Look twice.\n  - Always.\n",
    );
    learn("I brag too soon.");
    learn("I brag too soon.");
    lookBack({ lately: "Tired, and glad of it." });
    expect(own().match(/I brag too soon/g)).toHaveLength(1);
    expect(own()).toContain("In my own words:\n\n- Look twice.\n  - Always.");
    expect(own()).toContain("## Lately\n\nTired, and glad of it.");
    // Plans of days gone by leave.
    expect(own()).not.toContain("Tea.");
    expect(memory.life.self("mara-vell").lately).toBe(
      "Tired, and glad of it.\nLearned: I brag too soon.",
    );
    for (let i = 0; i < 9; i += 1) learn(`Lesson ${i}.`);
    expect(own()).not.toContain("I brag too soon");
    expect(own().match(/Lesson \d/g)).toEqual(
      [8, 7, 6, 5, 4, 3].map((i) => `Lesson ${i}`),
    );
  });

  it("leaves a copy of how they started, before the first of it", () => {
    const workspace = path.join(root, "agents/mara-vell");
    const start = path.join(workspace, ".start");
    rmSync(path.join(workspace, "wiki/days"), { recursive: true, force: true });
    const before = read("characters/tobin-vell.md");
    lookBack({
      pages: [change({ person: TOBIN, name: TOBIN.name, now: "We made up." })],
    });
    keep();
    expect(
      readFileSync(path.join(start, "wiki/characters/tobin-vell.md"), "utf8"),
    ).toBe(before);
    expect(existsSync(path.join(start, "wiki/stories"))).toBe(false);
  });
});

it("knows who they are by the world's page about them", () => {
  const { card } = memory.life.self("mara-vell");
  expect(card.length).toBeGreaterThan(40);
  expect(card).not.toMatch(/\[\[|## Profile/);
});

it("lists what was said that a page comes from, each stretch once", () => {
  const id = keep();
  const listed = () => parsePage(read(`stories/${id}.md`), "stories/x.md").said;
  expect(listed()).toEqual([{ chatId: "huddle:pier", from: 7, to: 9 }]);
  const later = { chatId: "huddle:pier", from: 20, to: 24 };
  keep({ page: id, said: [later, { chatId: "huddle:pier", from: 7, to: 9 }] });
  expect(listed()).toEqual([{ chatId: "huddle:pier", from: 7, to: 9 }, later]);
  // Someone met every day keeps the latest.
  lookBack({
    pages: [
      change({
        person: TOBIN,
        name: TOBIN.name,
        now: "Always here.",
        said: Array.from({ length: 50 }, (_, i) => ({
          ...later,
          from: i,
          to: i,
        })),
      }),
    ],
  });
  const { said: kept, problems } = parsePage(
    read("characters/tobin-vell.md"),
    "characters/x.md",
  );
  expect(problems).toEqual([]);
  expect(kept).toHaveLength(40);
  expect(kept[0].from).toBe(10);
});

it("brings what was said in a story when they recall it, not in passing", async () => {
  const id = keep();
  const saidIn = () =>
    searched.at(-1)?.pages?.flatMap((page) => page.said ?? []);
  await call("recall", { query: "the stolen lantern" });
  expect(saidIn()).toEqual([{ chatId: "huddle:pier", from: 7, to: 9 }]);
  expect(searched.at(-1)?.pages?.map((page) => page.id)).toContain(id);
  await memory.prefetch(said("Your stolen lantern!"), {
    episodes: { hours: 24, count: 4, tokens: 900 },
  });
  expect(searched).toHaveLength(2);
  expect(saidIn() ?? []).toEqual([]);
});
