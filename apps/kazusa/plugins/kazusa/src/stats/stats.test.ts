import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  StatCatalogSchema,
  StatDefinitionSchema,
  statMoved,
  statStanding,
  statStride,
  type StatCatalog,
  type StatRecord,
} from "@kazusa/client";
import { describe, expect, it } from "vitest";
import { bundledSkillText, describeTool } from "../skill-text.ts";
import { catalogFile, catalogRevision } from "./catalog.ts";
import { StaleCatalogError, createStats } from "./register.ts";
import { WORLD_KEY, changesParameter, statsText } from "./stats.ts";

const OUTFITS = [{ name: "swimsuit", description: "a navy swimsuit" }];

const CATALOG: StatCatalog = StatCatalogSchema.parse([
  {
    name: "gear",
    description: "What you are wearing.",
    on: "character",
    kind: "choice",
    values: [
      { name: "uniform", description: "School uniform" },
      { name: "gym", description: "Gym clothes" },
    ],
    initial: "uniform",
    changedBy: "character",
    shown: "everyone",
  },
  {
    name: "hp",
    description: "Health.",
    on: "character",
    kind: "number",
    min: 0,
    max: 20,
    initial: 20,
    changedBy: "reviewed",
    shown: "self",
  },
  {
    name: "warmth",
    description: "How warmly they regard someone.",
    on: "pair",
    kind: "number",
    min: 0,
    max: 10,
    initial: 3,
    bands: [
      { name: "cold", min: 0 },
      { name: "friendly", min: 3, description: "Glad to see them" },
      { name: "close", min: 7 },
    ],
    changedBy: "reviewed",
    shown: "self",
  },
  {
    name: "chapter",
    description: "Where the story is.",
    on: "world",
    kind: "choice",
    values: [{ name: "one" }, { name: "two" }],
    initial: "one",
    changedBy: "manual",
    shown: "self",
  },
]);

function world(catalog: StatCatalog = CATALOG) {
  const records = new Map<string, StatRecord>();
  let now = 1_000;
  const file = path.join(mkdtempSync(path.join(tmpdir(), "stats-")), "s.json");
  writeFileSync(file, JSON.stringify(catalog));
  const changed: (string | undefined)[] = [];
  const stats = createStats({
    file: catalogFile(file),
    store: {
      lookup: async (key) => records.get(key),
      register: async (key, value) => void records.set(key, value),
      entries: async () =>
        [...records].map(([key, value]) => ({ key, value, createdAt: 0 })),
    },
    now: () => now,
    isPerson: (id) => ["airi", "natsu", "user:sensei"].includes(id),
    outfitsOf: (id) => (id === "natsu" ? OUTFITS : []),
    labelOf: async (id) => id[0].toUpperCase() + id.slice(1),
    text: (ref, values = {}) => `${ref} ${JSON.stringify(values)}`,
    onChange: (id) => changed.push(id),
  });
  return { stats, records, changed, advance: (ms: number) => (now += ms) };
}

describe("definitions", () => {
  it("refuses what cannot work", () => {
    const base = CATALOG[0];
    const bad = (change: object) =>
      StatDefinitionSchema.safeParse({ ...base, ...change }).success;
    expect(bad({})).toBe(true);
    expect(bad({ initial: "swimsuit" })).toBe(false);
    expect(bad({ on: "world" })).toBe(false);
    expect(bad({ changedBy: "reviewed" })).toBe(true);
    expect(bad({ on: "pair" })).toBe(false);
    expect(
      StatCatalogSchema.safeParse([{ ...base, name: "outfit" }]).success,
    ).toBe(false);
    expect(bad({ name: "Outfit" })).toBe(false);
    expect(StatCatalogSchema.safeParse([base, base]).success).toBe(false);
  });

  it("gives every value of a number with bands a word, and words one line each", () => {
    const warmth = {
      name: "warmth",
      description: "Warmth.",
      on: "pair",
      kind: "number",
      min: 0,
      max: 10,
      initial: 3,
      changedBy: "reviewed",
      shown: "self",
    };
    const bands = (...from: number[]) => ({
      ...warmth,
      bands: from.map((min, at) => ({ name: `word${at}`, min })),
    });
    expect(StatDefinitionSchema.safeParse(bands(0, 5)).success).toBe(true);
    // Below `min` is fine: the word still covers it.
    expect(StatDefinitionSchema.safeParse(bands(-2, 5)).success).toBe(true);
    expect(StatDefinitionSchema.safeParse(bands(1, 5)).success).toBe(false);
    expect(StatDefinitionSchema.safeParse(bands(0, 11)).success).toBe(false);
    for (const name of ["a: b", "a\nb"])
      expect(
        StatDefinitionSchema.safeParse({
          ...warmth,
          bands: [
            { name, min: 0 },
            { name: "close", min: 5 },
          ],
        }).success,
      ).toBe(false);
  });
  it("reads a broken file as no states", () => {
    const file = path.join(
      mkdtempSync(path.join(tmpdir(), "stats-")),
      "s.json",
    );
    writeFileSync(file, "{ nope");
    const warned: string[] = [];
    expect(catalogFile(file, (m) => warned.push(m)).read()).toEqual([]);
    expect(warned).toHaveLength(1);
    expect(catalogFile(path.join(tmpdir(), "missing.json")).read()).toEqual([]);
  });

  it("leaves out states of the player and keeps the rest", () => {
    const file = path.join(
      mkdtempSync(path.join(tmpdir(), "stats-")),
      "s.json",
    );
    const [mood] = CATALOG;
    writeFileSync(
      file,
      JSON.stringify([
        mood,
        { ...mood, name: "fame", on: "player", changedBy: "manual" },
      ]),
    );
    const warned: string[] = [];
    const read = catalogFile(file, (m) => warned.push(m));
    expect(read.read().map(({ name }) => name)).toEqual(["gear"]);
    expect(read.readable()).toBe(true);
    expect(warned).toEqual([expect.stringContaining('"fame"')]);
  });

  it("won't save over a file it can't read", () => {
    const file = path.join(
      mkdtempSync(path.join(tmpdir(), "stats-")),
      "s.json",
    );
    writeFileSync(file, "{ nope");
    const read = catalogFile(file);
    expect(read.readable()).toBe(false);
    expect(catalogFile(path.join(tmpdir(), "missing.json")).readable()).toBe(
      true,
    );
  });

  it("refuses a save made from states that have changed since", () => {
    const { stats } = world();
    const base = catalogRevision(stats.catalog());
    const [gear, ...rest] = CATALOG;
    stats.saveCatalog(rest, base);
    // Made from the same older states: it would bring `gear` back.
    expect(() => stats.saveCatalog([gear], base)).toThrow(StaleCatalogError);
    expect(stats.catalog()).toEqual(rest);
    stats.saveCatalog([gear], catalogRevision(rest));
    expect(stats.catalog()).toEqual([gear]);
  });
});

describe("setting by hand", () => {
  it("sets, clamps, resets and says what is wrong", async () => {
    const { stats, changed } = world();
    await stats.set({ name: "hp", characterId: "airi", value: 99 }, "user");
    expect((await stats.records()).get("airi")?.own.hp).toEqual({
      value: 20,
      at: 1_000,
      by: "user",
    });
    await stats.set(
      { name: "warmth", characterId: "airi", toward: "natsu", value: 8 },
      "user",
    );
    await stats.set({ name: "chapter", value: "two" }, "system");
    expect((await stats.records()).get(WORLD_KEY)?.own.chapter.value).toBe(
      "two",
    );
    expect(changed).toEqual(["airi", "airi", undefined]);
    await stats.set(
      { name: "warmth", characterId: "airi", toward: "natsu", value: null },
      "user",
    );
    expect((await stats.records()).get("airi")?.toward).toEqual({});
    await expect(
      stats.set(
        { name: "gear", characterId: "airi", value: "swimsuit" },
        "user",
      ),
    ).rejects.toThrow("one of: uniform, gym");
    await expect(stats.set({ name: "hp", value: 3 }, "user")).rejects.toThrow();
    await expect(
      stats.set({ name: "hp", characterId: "nobody", value: 3 }, "user"),
    ).rejects.toThrow("Nobody here");
    await expect(
      stats.set({ name: "mood", characterId: "airi", value: "x" }, "user"),
    ).rejects.toThrow("No state");
  });
});

describe("a character's own changes", () => {
  it("offers only states they set, and none without any", () => {
    expect(changesParameter(CATALOG)).toMatchObject({
      propertyNames: { enum: ["gear"] },
    });
    expect(changesParameter(CATALOG.slice(1))).toBeUndefined();
    const { stats } = world(CATALOG.slice(1));
    expect(stats.taskExtension.startTaskParametersFor?.("airi")).toEqual({});
    expect(stats.taskExtension.startTaskParametersFor?.("natsu")).toMatchObject(
      { changes: { propertyNames: { enum: ["outfit"] } } },
    );
  });

  it("is worded by the tools skill, with the states as its data", () => {
    const tool = describeTool(bundledSkillText(), {
      name: "start_task",
      parameters: {
        type: "object",
        properties: { changes: changesParameter(CATALOG) },
      },
    });
    const { description } = (
      tool.parameters.properties as { changes: { description: string } }
    ).changes;
    expect(description).toContain("`{}` when nothing changes");
    expect(description).toContain(
      "gear: What you are wearing. One of: uniform (School uniform), gym (Gym clothes).",
    );
  });

  it("applies a real change at an activity start and drops the rest", async () => {
    const { stats } = world();
    const prepare = (
      changes: unknown,
      kind: "started" | "delayed" = "started",
    ) =>
      stats.taskExtension.prepare({
        kind,
        agentId: "airi",
        at: 1_000,
        task: {} as never,
        params: { changes },
      });
    const same = await prepare({ gear: "uniform", hp: 3, shoes: "red" });
    expect(same.note).toBeUndefined();
    expect((await prepare({ gear: "gym" }, "delayed")).note).toBeUndefined();
    const changed = await prepare({ gear: "gym" });
    expect(changed.note).toContain('"value":"gym"');
    expect(changed.payload).toEqual({ states: { gear: "gym" } });
    expect((await stats.records()).get("airi")).toBeUndefined();
    await changed.commit({} as never);
    expect((await stats.records()).get("airi")?.own.gear).toMatchObject({
      value: "gym",
      by: "character",
    });
  });
});

describe("a change at an activity start that another change beats", () => {
  it("is reported as written, not as it was expected to land", async () => {
    const { stats } = world(
      StatCatalogSchema.parse([
        {
          name: "money",
          description: "What you have to spend.",
          on: "character",
          kind: "number",
          min: 0,
          max: 50,
          initial: 20,
          changedBy: "character",
          shown: "self",
        },
      ]),
    );
    const prepare = () =>
      stats.taskExtension.prepare({
        kind: "started",
        agentId: "airi",
        at: 1_000,
        task: {} as never,
        params: { changes: { money: "-3" } },
      });
    const alone = await prepare();
    expect(alone.payload).toEqual({ states: { money: 17 } });
    const beaten = await prepare();
    expect(await alone.commit({} as never)).toMatchObject({
      payload: { states: { money: 17 } },
    });
    const report = await beaten.commit({} as never);
    expect((await stats.records()).get("airi")?.own.money?.value).toBe(14);
    expect(report).toMatchObject({ payload: { states: { money: 14 } } });
    expect(report?.note).toContain('"value":"14/50"');
  });

  it("comes to something when written though it came to nothing when checked", async () => {
    const { stats } = world(
      StatCatalogSchema.parse([
        {
          name: "money",
          description: "What you have to spend.",
          on: "character",
          kind: "number",
          min: 0,
          max: 50,
          initial: 0,
          changedBy: "character",
          shown: "self",
        },
      ]),
    );
    const start = (kind: "started" | "delayed") =>
      stats.taskExtension.prepare({
        kind,
        agentId: "airi",
        at: 1_000,
        task: {} as never,
        params: { changes: { money: "-3" } },
      });
    // Nothing to take from 0, so nothing is said yet.
    const spent = await start("started");
    expect(spent.note).toBeUndefined();
    const delayed = await start("delayed");
    await stats.set({ name: "money", characterId: "airi", value: 10 }, "user");
    expect(await delayed.commit({} as never)).toBeUndefined();
    expect((await stats.records()).get("airi")?.own.money?.value).toBe(10);
    expect(await spent.commit({} as never)).toMatchObject({
      payload: { states: { money: 7 } },
    });
    expect((await stats.records()).get("airi")?.own.money?.value).toBe(7);
  });
});

describe("changing mid-activity", () => {
  it("changes what is theirs and says what is wrong with the rest", async () => {
    const { stats } = world();
    expect(await stats.change("airi", "gear", "gym")).toContain(
      "state-changed",
    );
    expect((await stats.records()).get("airi")?.own.gear).toMatchObject({
      value: "gym",
      by: "character",
    });
    expect(await stats.change("airi", "gear", "gym")).toContain(
      "state-unchanged",
    );
    await expect(stats.change("airi", "gear", "armour")).rejects.toThrow(
      "one of: uniform, gym",
    );
    await expect(stats.change("airi", "hp", 3)).rejects.toThrow(
      "state-not-yours",
    );
  });

  it("starts each of two changes at once from the other's result", async () => {
    const { stats } = world(
      StatCatalogSchema.parse([
        {
          name: "money",
          description: "What you have to spend.",
          on: "character",
          kind: "number",
          min: 0,
          max: 50,
          initial: 20,
          changedBy: "character",
          shown: "self",
        },
      ]),
    );
    const said = await Promise.all([
      stats.change("airi", "money", "-3"),
      stats.change("airi", "money", "-3"),
    ]);
    expect((await stats.records()).get("airi")?.own.money?.value).toBe(14);
    expect(said[0]).toContain('"value":"17/50"');
    expect(said[1]).toContain('"value":"14/50"');
    // One that can't be taken writes nothing and holds nobody up.
    await expect(stats.change("airi", "money", "lots")).rejects.toThrow();
    expect(await stats.change("airi", "money", "+1")).toContain("15/50");
  });
});

describe("outfits", () => {
  it("is a state of whoever has outfits, worn until changed", async () => {
    const { stats } = world();
    expect(stats.statsOf("airi").map(({ name }) => name)).not.toContain(
      "outfit",
    );
    expect(stats.statsOf("natsu")[0]).toMatchObject({
      name: "outfit",
      initial: "usual",
      values: [{ name: "usual" }, { name: "swimsuit" }],
    });
    expect(stats.wearing("natsu")).toBeUndefined();
    await stats.change("natsu", "outfit", "swimsuit");
    expect(stats.wearing("natsu")).toBe("swimsuit");
    const seen = await stats.situation("airi", ["natsu"], "");
    expect(seen).toContain("Natsu `natsu`: outfit: swimsuit (a navy swimsuit)");
    // A state only someone else has is still said what it is.
    expect(seen).toContain("- outfit: What you are wearing.");
    await stats.set(
      { name: "outfit", characterId: "natsu", value: null },
      "user",
    );
    expect(stats.wearing("natsu")).toBeUndefined();
    await expect(
      stats.set({ name: "outfit", characterId: "airi", value: "x" }, "user"),
    ).rejects.toThrow("no outfits");
  });
});

describe("a state with bands", () => {
  const warmth = CATALOG.find(({ name }) => name === "warmth")!;
  const coarse = StatDefinitionSchema.parse({
    name: "energy",
    description: "How much they have left.",
    on: "character",
    kind: "number",
    min: 0,
    max: 2,
    initial: 1,
    bands: [
      { name: "low", min: 0 },
      { name: "fine", min: 1 },
      { name: "high", min: 2 },
    ],
    changedBy: "reviewed",
    shown: "self",
  });

  it("is close only to a band a move can reach", () => {
    const kept = StatDefinitionSchema.parse({
      name: "heat",
      description: "How warm they are.",
      on: "character",
      kind: "number",
      min: 0,
      max: 10,
      initial: 0,
      bands: [
        { name: "cold", min: -10 },
        { name: "warm", min: 0 },
        { name: "hot", min: 10 },
      ],
      changedBy: "reviewed",
      shown: "self",
    });
    // Down from 0 stays at 0: cold is no closer than it ever is.
    expect(statStanding(kept, 0)).toBe("warm");
    expect(statStanding(kept, 9)).toBe("warm, close to hot");
    expect(statStanding(kept, 10)).toBe("hot, close to warm");
  });

  it("is told how fine it is, and moves a step at a time", () => {
    expect(statStride(warmth)).toBe(4);
    expect(statMoved(warmth, 3, "up")).toBe(4);
    expect(statMoved(warmth, 3, " Down ")).toBe(2);
    expect(statMoved(warmth, 0, "down")).toBe(0);
    expect(statMoved(warmth, 3, 9)).toBeUndefined();
    expect(statMoved(warmth, 3, "close")).toBeUndefined();
  });

  it("says nothing of small steps when its bands are a step apart", () => {
    expect(statStride(coarse)).toBe(1);
    const { stats } = world([coarse]);
    return expect(stats.review.text("airi", ["natsu"])).resolves.toContain(
      'To move it a step, give "up" or "down".',
    );
  });
});

describe("a night's review", () => {
  it("shows the reviewed states and where they stand", async () => {
    const { stats } = world();
    expect(await stats.review.text("airi", ["natsu", "airi", "ghost"]))
      .toBe(`hp: Health. A number from 0 to 20: give the new number, or a change like "-3".
warmth: How warmly they regard someone. From lowest to highest: cold, friendly (Glad to see them), close. It moves in small steps, about 4 from one of these to the next: give "up" or "down" for a step.
Yours now: hp: 20/20
Toward Natsu \`natsu\`: warmth: friendly, close to cold`);
    const none = world(CATALOG.filter(({ name }) => name === "gear"));
    expect(await none.stats.review.text("airi", ["natsu"])).toBeUndefined();
  });

  it("applies what the night changed, among the people of the day", async () => {
    const { stats } = world();
    expect(
      await stats.review.apply("airi", ["natsu"], {
        own: { hp: 14, gear: "gym" },
        toward: { natsu: { warmth: "up" }, "user:sensei": { warmth: "up" } },
      }),
    ).toEqual({ moved: ["hp: 14/20", "warmth: friendly"], left: ["gear"] });
    const record = (await stats.records()).get("airi");
    expect(record?.own.hp).toMatchObject({ value: 14, by: "reviewed" });
    expect(record?.own.gear).toBeUndefined();
    expect(record?.toward).toEqual({
      natsu: { warmth: { value: 4, at: 1_000, by: "reviewed" } },
    });
    await stats.review.apply("airi", ["natsu"], "nonsense");
    await stats.review.apply("airi", ["natsu"], { own: { hp: 14 } });
    expect((await stats.records()).get("airi")?.own.hp.at).toBe(1_000);
  });

  it("moves a state with bands a step at a time, and a plain number by a change", async () => {
    const { stats } = world();
    const night = (answer: unknown) =>
      stats.review.apply("airi", ["natsu"], answer);
    // A number is how far, which a model judges badly: only the way counts.
    await night({ toward: { natsu: { warmth: 9 } } });
    expect((await stats.records()).get("airi")).toBeUndefined();
    await night({ toward: { natsu: { warmth: " Down " } } });
    await night({ own: { hp: "-3" } });
    await night({ own: { hp: "+1" } });
    const record = (await stats.records()).get("airi");
    expect(record?.toward.natsu.warmth.value).toBe(2);
    expect(record?.own.hp.value).toBe(18);
    // A change is a change with or without its leading zero.
    await night({ own: { hp: "-.5" } });
    expect((await stats.records()).get("airi")?.own.hp.value).toBe(17.5);
    await night({ own: { hp: "+.5" } });
    // It stops at its ends.
    for (let times = 0; times < 5; times++)
      await night({ toward: { natsu: { warmth: "down" } } });
    expect((await stats.records()).get("airi")?.toward.natsu.warmth.value).toBe(
      0,
    );
  });
});

describe("what a character reads", () => {
  it("shows their own, toward those at hand, others' that stand out, the world's", async () => {
    const { stats } = world();
    await stats.set(
      { name: "gear", characterId: "natsu", value: "gym" },
      "user",
    );
    await stats.set(
      { name: "warmth", characterId: "airi", toward: "user:sensei", value: 9 },
      "user",
    );
    expect(
      await stats.situation(
        "airi",
        ["natsu", "library"],
        "- `user:sensei`: hi",
      ),
    ).toBe(`gear: uniform (School uniform); hp: 20/20
Toward Natsu \`natsu\`: warmth: friendly, close to cold (Glad to see them)
Toward User:sensei \`user:sensei\`: warmth: close
Natsu \`natsu\`: gear: gym (Gym clothes)
The world: chapter: one
What these are:
- gear: What you are wearing.
- hp: Health.
- warmth: How warmly they regard someone.
- chapter: Where the story is.`);
  });

  it("shows where they stand toward someone named whom nothing is set toward", async () => {
    const { stats } = world();
    // Not `library`, which is nobody, however it is written.
    expect(await stats.situation("airi", [], "- `natsu`: hi, at `library`"))
      .toBe(`gear: uniform (School uniform); hp: 20/20
Toward Natsu \`natsu\`: warmth: friendly, close to cold (Glad to see them)
The world: chapter: one
What these are:
- gear: What you are wearing.
- hp: Health.
- warmth: How warmly they regard someone.
- chapter: Where the story is.`);
  });

  it("says nothing when nothing is shown", () => {
    expect(
      statsText({
        catalog: CATALOG.map((stat) => ({ ...stat, shown: "nobody" as const })),
        record: undefined,
        world: undefined,
        toward: [],
        present: [],
      }),
    ).toBeUndefined();
  });
});
