import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  DecisionBatch,
  DecisionOutcome,
} from "openclaw/plugin-sdk/decisions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { resetStateCaches } from "../state.ts";
import { StreamEventSchema, type StreamEvent } from "@kazusa/client";
import type { Clock } from "../clock/clock.ts";
import { KazusaRealtimeBroadcaster } from "../realtime.ts";
import { registerDesires } from "../desires/register.ts";
import { registerTaskman } from "../taskman/register.ts";
import { executeDelayTask, executeStartTask } from "../taskman/taskman.ts";
import type { ActiveTask, ToolExecutionContext } from "../taskman/types.ts";
import type { Stimulus } from "../stimulus.ts";
import type { LocationRecord } from "./location.ts";
import {
  forgetDepartures,
  registerLocation,
  resetArrivals,
} from "./register.ts";
import { createStage, type Stage, type StageRecord } from "../stage/stage.ts";
import { bundledSkillText } from "../skill-text.ts";

const T0 = Date.parse("2026-10-27T16:00:00.000Z");
const minutes = (n: number): number => T0 + n * 60_000;

function createInMemoryStore<T>() {
  const values = new Map<string, T>();
  return {
    values,
    async lookup(key: string): Promise<T | undefined> {
      return values.get(key);
    },
    async register(key: string, value: T): Promise<void> {
      values.set(key, value);
    },
    async entries() {
      return [...values.entries()].map(([key, value]) => ({
        key,
        value,
        createdAt: 0,
      }));
    },
  };
}

const PAGES: Record<string, string> = {
  "places/school.md": `---
place_id: school
name: School
summary: "Marble paths."
connections:
  - to: dorm
    ways:
      - { by: walk, minutes: 10 }
      - { by: bike, minutes: 4 }
---
`,
  "places/club.md": `---
place_id: club
name: Club Room
parent: school
entry_minutes: 3
summary: "Smells of vanilla."
---

# Club Room

A long table, an oven, a fridge of milk cartons.
`,
  "places/library.md": `---
place_id: library
name: Library
parent: school
summary: "Hushed."
---
`,
  "places/dorm.md": `---
place_id: dorm
name: Dorm
summary: "A quiet lounge."
---
`,
  "places/room_kazusa.md": `---
place_id: room_kazusa
name: Kazusa's Room
parent: dorm
summary: "Tidy and dim."
---

# Kazusa's Room

Hers alone; she locks it whenever she leaves.
`,
  "characters/kazusa.md": `---
character_id: kazusa
home: room_kazusa
---
`,
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});
const temporary = (prefix: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

function setup(
  options: {
    readonly stage?: Stage;
    readonly leaving?: (id: string) => Promise<void>;
    readonly rememberedPlaces?: (
      agentId: string,
      text: string,
    ) => readonly { readonly id: string; readonly byName: boolean }[];
  } = {},
) {
  forgetDepartures();
  const wikiDir = temporary("kazusa-wiki-");
  for (const [file, text] of Object.entries(PAGES)) {
    const target = path.join(wikiDir, "entities", file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  const workspaces = temporary("kazusa-workspaces-");
  const stores = new Map<string, ReturnType<typeof createInMemoryStore>>();
  const methods: Record<
    string,
    (options: {
      params: unknown;
      respond: (ok: boolean, payload: unknown, error: unknown) => void;
    }) => Promise<void>
  > = {};
  const tools: Array<{
    name: string;
    parameters: { required: string[]; properties: Record<string, unknown> };
  }> = [];
  // Every judgment gets the same word.
  const evaluate = vi.fn(
    async (batch: DecisionBatch): Promise<DecisionOutcome> => ({
      status: "ok",
      result: {
        model: "jev",
        answers: Object.fromEntries(
          Object.keys(batch.questions).map((question) => [
            question,
            { type: "choice" as const, choice: "certain", probabilities: {} },
          ]),
        ),
      },
      provenance: {
        providerId: "jev",
        rubricVersion: "1",
        runtimeGeneration: "1",
      },
    }),
  );
  let now = T0;
  const hooks: Record<string, (() => void)[]> = {};
  const api = {
    config: {
      agents: {
        entries: { kazusa: {}, "kurimura-airi": {}, "yutori-natsu": {} },
      },
    },
    pluginConfig: { location: { wikiDir } },
    logger: { warn: vi.fn(), info: vi.fn() },
    lifecycle: {},
    on(event: string, handler: () => void) {
      (hooks[event] ??= []).push(handler);
    },
    runtime: {
      agent: {
        resolveAgentWorkspaceDir: (_config: unknown, id: string) =>
          path.join(workspaces, id),
        resolveAgentIdentity: () => undefined,
      },
      decisions: { evaluate },
      state: {
        openKeyedStore: ({ namespace }: { namespace: string }) => {
          if (!stores.has(namespace)) {
            stores.set(namespace, createInMemoryStore());
          }
          return stores.get(namespace);
        },
      },
    },
    registerGatewayMethod: vi.fn((name: string, handler) => {
      methods[name] = handler;
    }),
    registerTool(factory: (ctx: unknown) => (typeof tools)[number]) {
      tools.push(factory({}));
    },
  } as unknown as OpenClawPluginApi;
  Object.assign(api, {
    runtime: { ...api.runtime, config: { current: () => api.config } },
  });
  const clock = {
    init: vi.fn(async () => {}),
    time: () => now,
    // Paused: arrivals are settled by hand (`settle`) in these tests.
    now: () => ({ simTime: now, speed: 0 }),
    onClockChange: () => () => {},
  } as unknown as Clock;
  // Taskman's store, shared: Location reads the current activity from it.
  const tasks = createInMemoryStore<ActiveTask>();
  stores.set("tasks", tasks);
  const desires = registerDesires(api, { clock });
  const sightings: { agentId: string; text: string; metadata: unknown }[] = [];
  const broadcaster = new KazusaRealtimeBroadcaster();
  const broadcasts: StreamEvent[] = [];
  const uses: { agentId: string; ids: readonly string[]; at: number }[] = [];
  broadcaster.subscribe((event) => broadcasts.push(event));
  const location = registerLocation(api, {
    clock,
    broadcaster,
    appendLedger: async ({ agentId, text, metadata }) => {
      sightings.push({ agentId, text, metadata });
    },
    ...(options.stage ? { stage: options.stage } : {}),
    ...(options.leaving ? { leaving: options.leaving } : {}),
    ...(options.rememberedPlaces
      ? { rememberedPlaces: options.rememberedPlaces }
      : {}),
    use: async (agentId, ids, at) => {
      uses.push({ agentId, ids, at });
    },
  });
  const extensions = [desires.taskExtension, location.taskExtension!];
  const ledger: { text: string; metadata: unknown }[] = [];
  const context = (agentId = "kazusa"): ToolExecutionContext => ({
    agentId,
    store: tasks,
    clock: { time: () => now },
    minDuration: 10,
    text: (section, values) =>
      bundledSkillText()(`kazusa-results#${section}`, values),
    prepare: async (transition) =>
      Promise.all(extensions.map((extension) => extension.prepare(transition))),
    appendTaskLedgerEntry: async (text, _timestamp, metadata) => {
      ledger.push({ text, metadata });
    },
  });
  const call = async (name: string, params: unknown) => {
    let result: { ok: boolean; payload: unknown } | undefined;
    await methods[name]?.({
      params,
      respond: (ok, payload) => {
        result = { ok, payload };
      },
    });
    return result;
  };
  const card = (agentId: string, placeId: string): string =>
    path.join(workspaces, agentId, "wiki/concepts", `${placeId}.md`);
  return {
    api,
    hooks,
    wikiDir,
    workspaces,
    clock,
    stores,
    tasks,
    tools,
    location,
    extensions,
    evaluate,
    ledger,
    sightings,
    broadcasts,
    uses,
    context,
    call,
    card,
    setNow: (at: number) => {
      now = at;
    },
  };
}

beforeEach(() => {
  resetStateCaches();
  resetArrivals();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("location registration", () => {
  it("adds a short, required `where` to start_task only", () => {
    const { api, clock, tools, extensions, location } = setup();
    const where = location.taskExtension!.startTaskParameters.where as {
      enum?: string[];
      description: string;
    };
    expect(where.enum).toBeUndefined();
    expect(where.description.length).toBeLessThan(400);
    registerTaskman(api, { clock, extensions });
    const required = (name: string) =>
      tools.find((tool) => tool.name === name)?.parameters.required;
    expect(required("start_task")).toEqual([
      "type",
      "description",
      "duration",
      "afterwards",
      "where",
    ]);
    expect(required("delay_task")).toEqual(["minutesLeft", "afterwards"]);
  });

  it("starts everyone at home, records the trip and settles the arrival", async () => {
    const { context, ledger, location, stores, setNow, card } = setup();
    expect(await location.record("kazusa")).toEqual({
      placeId: "room_kazusa",
      since: 0,
    });
    const result = await executeStartTask(
      {
        type: "traveling",
        description: "Walking to the club",
        duration: 14,
        afterwards: {},
        where: "Club Room",
      },
      context(),
    );
    expect(result.success).toBe(true);
    expect(result.message).toContain(
      "It's 16:00, and you've started traveling: \"Walking to the club\". Traveling from Kazusa's Room to Club Room (usually 14 min on foot, 8 by bike); arriving Tue 2026-10-27 16:14. It lasts until",
    );
    expect(ledger.at(-1)?.metadata).toMatchObject({
      kind: "task.started",
      payload: { where: "club", from: "room_kazusa", usualMinutes: 14 },
    });
    expect(
      (stores.get("location")?.values.get("kazusa") as LocationRecord).trip,
    ).toMatchObject({ to: "club", arriveAt: minutes(14) });
    // Moving on from her room means she took it in: it now has a card.
    expect(existsSync(card("kazusa", "room_kazusa"))).toBe(true);

    // On the way she stands nowhere, but the trip is where she talks to
    // herself.
    setNow(minutes(5));
    expect(await location.placeOf("kazusa")).toBeUndefined();
    expect(await location.wayOf("kazusa")).toEqual({
      placeId: expect.stringMatching(/^way:/),
      title: "On the way to Club Room",
    });
    setNow(minutes(13));
    await location.settle("kazusa");
    expect(await location.record("kazusa")).toHaveProperty("trip");
    setNow(minutes(14));
    await location.settle("kazusa");
    expect(await location.record("kazusa")).toEqual({
      placeId: "club",
      since: minutes(14),
    });
    expect(await location.wayOf("kazusa")).toBeUndefined();
    // On arrival the club is new to her: the whole description, no card yet.
    expect(existsSync(card("kazusa", "club"))).toBe(false);
    expect(await location.whereabouts("kazusa", minutes(14), "")).toContain(
      "New to you; you take it all in:",
    );
  });

  it("walks a character over instead of refusing an activity elsewhere", async () => {
    const { context, stores } = setup();
    const result = await executeStartTask(
      {
        type: "eating",
        description: "Cake at the club",
        duration: 30,
        afterwards: { satiety: "low→full" },
        where: "club",
      },
      context(),
    );
    expect(result.success).toBe(true);
    expect(result.message).toContain(
      "You walk over from Kazusa's Room first (usually 14 min on foot, 8 by bike), arriving Tue 2026-10-27 16:14. It lasts until about 16:30.",
    );
    // The activity goes on past the arrival; what she came for travels with
    // the trip.
    expect(
      (stores.get("location")?.values.get("kazusa") as LocationRecord).trip
        ?.purpose,
    ).toEqual({ description: "Cake at the club", minutes: 16 });
  });

  it("settles a walk over when it gets there, and the activity goes on", async () => {
    vi.useFakeTimers();
    const h = setup();
    // The clock runs: the arrival has a timer of its own.
    Object.assign(h.clock, {
      now: () => ({ simTime: h.clock.time(), speed: 1 }),
    });
    await executeStartTask(
      {
        type: "eating",
        description: "Cake at the club",
        duration: 30,
        afterwards: {},
        where: "club",
      },
      h.context(),
    );
    expect(await h.location.record("kazusa")).toMatchObject({
      placeId: "room_kazusa",
      trip: { to: "club" },
    });
    h.setNow(minutes(14));
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(async () =>
      expect(await h.location.record("kazusa")).toEqual({
        placeId: "club",
        since: minutes(14),
      }),
    );
    // Still eating: the lease runs to its planned end.
    expect(await h.tasks.lookup("kazusa")).toMatchObject({
      endAt: new Date(minutes(30)).toISOString(),
    });
  });

  it("goes to a place they know by their own words, and notes they went", async () => {
    const { context, uses } = setup({
      rememberedPlaces: (_agentId, text) =>
        text.includes("reading") ? [{ id: "library", byName: false }] : [],
    });
    const result = await executeStartTask(
      {
        type: "traveling",
        description: "Off to read",
        duration: 30,
        afterwards: {},
        where: "the reading place",
      },
      context(),
    );
    expect(result.success).toBe(true);
    expect(result.message).toContain("to Library");
    expect(uses).toEqual([
      { agentId: "kazusa", ids: ["library"], at: expect.any(Number) },
    ]);
  });

  it("asks which place when their words could be several", async () => {
    const { context } = setup({
      rememberedPlaces: () => [
        { id: "library", byName: true },
        { id: "club", byName: true },
      ],
    });
    const result = await executeStartTask(
      {
        type: "studying",
        description: "Homework",
        duration: 60,
        afterwards: {},
        where: "the usual room",
      },
      context(),
    );
    expect(result.success).toBe(false);
    expect(result.message).toContain(
      'More than one place you know could be "the usual room": Library `library`',
    );
  });

  it("keeps a spot where they are a spot unless it names a place", async () => {
    const { context } = setup({
      // A word in common with the library's page is not a name for it.
      rememberedPlaces: () => [{ id: "library", byName: false }],
    });
    const result = await executeStartTask(
      {
        type: "studying",
        description: "Homework",
        duration: 60,
        afterwards: {},
        where: "my desk",
      },
      context(),
    );
    expect(result.success).toBe(true);
    expect(result.message).toContain("At my desk, in Kazusa's Room");
  });

  it("writes nothing anywhere when another extension refuses", async () => {
    const { context, stores, tasks } = setup();
    const result = await executeStartTask(
      {
        type: "traveling",
        description: "Walking to the club",
        duration: 14,
        afterwards: "nonsense",
        where: "club",
      },
      context(),
    );
    expect(result.success).toBe(false);
    expect(stores.get("location")?.values.size).toBe(0);
    expect(tasks.values.size).toBe(0);
  });

  it("moves a trip's arrival when the trip is delayed", async () => {
    const { context, location, setNow } = setup();
    const ctx = context();
    await executeStartTask(
      {
        type: "traveling",
        description: "Biking to the club",
        duration: 10,
        afterwards: {},
        where: "club",
      },
      ctx,
    );
    setNow(minutes(5));
    const delayed = await executeDelayTask(
      { minutesLeft: 15, reason: "Flat tyre", afterwards: {} },
      ctx,
    );
    expect(delayed.message).toContain(
      "Still on the way; arriving at Club Room Tue 2026-10-27 16:20.",
    );
    expect(delayed.payload).toMatchObject({ arriveAt: minutes(20) });
    expect((await location.record("kazusa"))?.trip?.arriveAt).toBe(minutes(20));
  });

  it("walks a visitor in without asking the decision model", async () => {
    // Whether the door opens is the visitor's to play out; one call saved.
    const h = setup();
    await h.call("location.place", { id: "kurimura-airi", placeId: "dorm" });
    await executeStartTask(
      {
        type: "socializing",
        description: "Dropping by Kazusa's room",
        duration: 20,
        afterwards: {},
        where: "room_kazusa",
      },
      h.context("kurimura-airi"),
    );
    h.setNow(minutes(1));
    // A walk over arrives with no check-in line: the visit goes on.
    expect(await h.location.settle("kurimura-airi")).toBeUndefined();
    expect(await h.location.record("kurimura-airi")).toEqual({
      placeId: "room_kazusa",
      since: minutes(1),
    });
    // Only noticing is judged: Airi and Kazusa see each other.
    for (const [batch] of h.evaluate.mock.calls)
      expect(Object.keys(batch.questions)).toEqual(["notice"]);
  });

  it("brings known and mentioned places to mind, without the whole map", async () => {
    const { location, card } = setup();
    const write = (file: string, text: string): void => {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
    };
    write(card("kazusa", "room_kazusa"), "---\nplace_id: room_kazusa\n---\n");
    expect(
      await location.whereabouts("kazusa", T0, "Meet me at the library later?"),
    ).toBe(
      [
        "Kazusa's Room `room_kazusa` (Dorm). Tidy and dim.",
        "With you: no one you've noticed.",
        "Around you: Dorm `dorm` 1 min",
        "Places you know: Library `library` 12 min on foot, 6 by bike",
      ].join("\n"),
    );
    // Cards she has, and places in her plans, come to mind unprompted.
    write(card("kazusa", "club"), "---\nplace_id: club\n---\n");
    write(
      path.join(
        path.dirname(path.dirname(path.dirname(card("kazusa", "club")))),
        "MEMORY.md",
      ),
      "## Plans\n- [HARD_BLOCK] 17:00 study at the Library with Airi\n",
    );
    const unprompted = await location.whereabouts("kazusa", T0, "");
    expect(unprompted).toContain("Club Room `club`");
    expect(unprompted).toContain("Library `library`");
    expect(unprompted).not.toContain("School `school` 11");
  });

  it("moves whoever was in a removed place up to its area, and mends the map", async () => {
    const { location, wikiDir } = setup();
    await location.place("kurimura-airi", "club");
    await location.place("yutori-natsu", "library");

    const result = await location.pages.remove("club");
    expect(result.relocated).toEqual([
      { id: "kurimura-airi", from: "club", to: "school" },
    ]);
    expect(await location.record("kurimura-airi")).toMatchObject({
      placeId: "school",
    });
    expect(await location.record("yutori-natsu")).toMatchObject({
      placeId: "library",
    });
    expect(existsSync(path.join(wikiDir, "entities/places/club.md"))).toBe(
      false,
    );
    expect(location.world?.map.places.has("club")).toBe(false);
    expect(location.world?.problems).toEqual([]);
  });

  it("saves a map edit whole: new places, names, roads, then removals", async () => {
    const { location, wikiDir, card } = setup();
    await location.place("kurimura-airi", "club");
    mkdirSync(path.dirname(card("kazusa", "library")), { recursive: true });
    writeFileSync(
      card("kazusa", "library"),
      "---\nplace_id: library\nname: Library\n---\n",
    );

    const result = await location.pages.edit({
      create: [{ id: "garden", name: "Garden", parent: "school", x: 1, y: 1 }],
      update: { library: { name: "Old Library" } },
      roads: [
        {
          a: "garden",
          b: "library",
          on: "garden",
          ways: [{ by: "walk", minutes: 3 }],
        },
      ],
      remove: ["club"],
    });

    expect(result.relocated).toEqual([
      { id: "kurimura-airi", from: "club", to: "school" },
    ]);
    expect(result.skipped).toEqual([]);
    const map = location.world!.map;
    expect(map.places.get("garden")).toMatchObject({ parent: "school" });
    expect(map.places.get("library")?.name).toBe("Old Library");
    expect(map.edges.get("garden")?.map(({ to }) => to)).toContain("library");
    expect(map.places.has("club")).toBe(false);
    expect(readFileSync(card("kazusa", "library"), "utf8")).toContain(
      'name: "Old Library"',
    );
    expect(existsSync(path.join(wikiDir, "entities/places/garden.md"))).toBe(
      true,
    );
    // A later save that moves no one says so, whatever the last one did.
    const next = await location.pages.edit({ remove: ["garden"] });
    expect(next.relocated).toEqual([]);
  });

  it("reports a removal whose page went meanwhile, and does the rest", async () => {
    const { location, wikiDir } = setup();
    rmSync(path.join(wikiDir, "entities/places/club.md"));
    const result = await location.pages.edit({
      remove: ["club", "library"],
    });
    expect(result.skipped).toEqual(["club"]);
    expect(existsSync(path.join(wikiDir, "entities/places/library.md"))).toBe(
      false,
    );
  });

  it("gives someone at home a new home when theirs is removed", async () => {
    const { location, wikiDir } = setup();
    const result = await location.pages.remove("room_kazusa");
    expect(result.changed).toContain(
      path
        .relative(
          process.cwd(),
          path.join(wikiDir, "entities/characters/kazusa.md"),
        )
        .split(path.sep)
        .join("/"),
    );
    expect(location.world?.homes.get("kazusa")).toBe("dorm");
    expect(await location.record("kazusa")).toMatchObject({ placeId: "dorm" });
  });

  it("carries everyone and everything along when a place is renamed", async () => {
    const { location, wikiDir, card } = setup();
    const renamed: [string, string][] = [];
    location.attachConversations({
      renamePlace: async (from, to) => {
        renamed.push([from, to]);
      },
      huddlesAt: async () => [],
      leavePlace: async () => {},
    });
    await location.place("kurimura-airi", "club");
    mkdirSync(path.dirname(card("kurimura-airi", "club")), { recursive: true });
    writeFileSync(
      card("kurimura-airi", "club"),
      "---\nplace_id: club\n---\n\nWhere we bake.\n",
    );
    // As they knew it before their first night, for publishing.
    const start = (id: string) =>
      card("kurimura-airi", id).replace("/wiki/", "/.start/wiki/");
    mkdirSync(path.dirname(start("club")), { recursive: true });
    writeFileSync(start("club"), "---\nplace_id: club\n---\n");

    await location.pages.rename("club", "sweets_club");
    expect(await location.record("kurimura-airi")).toMatchObject({
      placeId: "sweets_club",
    });
    expect(renamed).toEqual([["club", "sweets_club"]]);
    expect(location.world?.map.places.get("sweets_club")?.parent).toBe(
      "school",
    );
    expect(existsSync(path.join(wikiDir, "entities/places/club.md"))).toBe(
      false,
    );
    expect(existsSync(card("kurimura-airi", "sweets_club"))).toBe(true);
    expect(existsSync(card("kurimura-airi", "club"))).toBe(false);
    expect(readFileSync(start("sweets_club"), "utf8")).toContain("sweets_club");
    await expect(location.pages.rename("library", "dorm")).rejects.toThrow(
      "already a place",
    );
  });

  it("removes and renames a page left off the map", async () => {
    const { location, wikiDir } = setup();
    // No summary: it doesn't parse, so it isn't on the map.
    writeFileSync(
      path.join(wikiDir, "entities/places/attic.md"),
      "---\nplace_id: attic\nname: Attic\nparent: dorm\n---\n",
    );
    await location.pages.rename("attic", "loft");
    expect(existsSync(path.join(wikiDir, "entities/places/loft.md"))).toBe(
      true,
    );
    await location.pages.remove("loft");
    expect(existsSync(path.join(wikiDir, "entities/places/loft.md"))).toBe(
      false,
    );
  });

  it("keeps a trip going when only the place it left is removed", async () => {
    const { location, context, setNow } = setup();
    await location.place("kazusa", "club");
    const started = await executeStartTask(
      {
        type: "traveling",
        description: "Head home.",
        duration: 30,
        afterwards: {},
        where: "dorm",
      },
      context(),
    );
    expect(started.success).toBe(true);
    // Past the school, nearer the dorm than anything else.
    setNow(minutes(20));
    const result = await location.pages.remove("club");
    expect(result.relocated).toEqual([]);
    const record = await location.record("kazusa");
    expect(record?.trip?.to).toBe("dorm");
    expect(record?.trip?.legs.map(({ placeId }) => placeId)).toEqual([
      "school",
      "dorm",
    ]);
  });

  it("settles a trip through a place deleted by hand", async () => {
    const { location, wikiDir, context, setNow } = setup();
    await location.place("kazusa", "club");
    const started = await executeStartTask(
      {
        type: "traveling",
        description: "Head home.",
        duration: 30,
        afterwards: {},
        where: "dorm",
      },
      context(),
    );
    expect(started.success).toBe(true);
    setNow(minutes(1));
    rmSync(path.join(wikiDir, "entities/places/school.md"));
    // The watcher sees it; school was the way through, so the trip stops. The
    // OS can drop an event just after a watcher starts: touch a page to retry.
    await vi.waitFor(
      async () => {
        writeFileSync(
          path.join(wikiDir, "entities/places/dorm.md"),
          PAGES["places/dorm.md"],
        );
        expect(await location.record("kazusa")).toMatchObject({
          placeId: "club",
        });
        expect((await location.record("kazusa"))?.trip).toBeUndefined();
      },
      { timeout: 10_000, interval: 500 },
    );
    expect(location.world?.problems.length).toBeGreaterThan(0);
  }, 15_000);

  it("on start, puts whoever stands on a place gone while it was stopped at home", async () => {
    const { location, stores, hooks } = setup();
    // Written by an earlier run, on a map that had a beach.
    await stores.get("location")?.register("kazusa", {
      placeId: "beach",
      since: T0,
    });
    for (const start of hooks.gateway_start ?? []) start();
    await vi.waitFor(async () => {
      expect(await location.record("kazusa")).toMatchObject({
        placeId: "room_kazusa",
      });
    });
  });

  it("places participants through the operator RPC", async () => {
    const { call, location } = setup();
    expect(
      await call("location.place", { id: "kazusa", placeId: "school" }),
    ).toMatchObject({
      ok: true,
      payload: { position: { kind: "at", placeId: "school", since: T0 } },
    });
    expect(await location.record("kazusa")).toMatchObject({
      placeId: "school",
    });
    // A person outside the world is nobody here.
    expect(
      await call("location.place", { id: "user:sensei", placeId: "school" }),
    ).toMatchObject({ ok: false });
    expect(
      await call("location.place", { id: "nobody", placeId: "school" }),
    ).toMatchObject({ ok: false });
    expect(
      await call("location.place", { id: "kazusa", placeId: "nowhere" }),
    ).toMatchObject({ ok: false });
  });

  it("moves a played character straight there, seen arriving, out of the huddles they left", async () => {
    const { call, location } = setup();
    const received: Stimulus[] = [];
    location.attachPerception({
      receive: async (_agentId, stimulus) => {
        received.push(stimulus);
      },
    });
    const left: { who: string; placeId: string }[] = [];
    location.attachConversations({
      renamePlace: async () => {},
      huddlesAt: async () => [],
      leavePlace: async (who, _name, placeId) => {
        left.push({ who, placeId });
      },
    });
    await call("location.place", { id: "kurimura-airi", placeId: "club" });
    received.length = 0;

    const placed = await location.place("yutori-natsu", "club");
    expect(placed).toEqual({ placeId: "club", since: T0 });
    // Airi may notice Natsu come in, and Natsu Airi: the person playing her
    // is shown what she sees.
    expect(received.map(({ id }) => id).sort()).toEqual([
      `sighting|arrive|kurimura-airi|club|${T0}`,
      `sighting|comes|yutori-natsu|club|${T0}`,
    ]);
    // Already there: nothing moves, nobody sees it again.
    expect(await location.place("yutori-natsu", "club")).toBe(placed);
    expect(received).toHaveLength(2);

    await location.place("yutori-natsu", "library");
    expect(left).toEqual([{ who: "yutori-natsu", placeId: "club" }]);
    await expect(location.place("yutori-natsu", "nowhere")).rejects.toThrow(
      "No place called nowhere.",
    );
  });

  it("sights arrivals both ways, a huddle as one group, and a leaver by those who noticed", async () => {
    const { context, location, call, setNow, sightings } = setup();
    const received: Stimulus[] = [];
    location.attachPerception({
      receive: async (_agentId, stimulus) => {
        received.push(stimulus);
      },
    });
    const left: { who: string; placeId: string; toward?: string }[] = [];
    location.attachConversations({
      renamePlace: async () => {},
      huddlesAt: async (placeId) =>
        placeId === "club"
          ? [
              {
                address: "chat:huddle:h1",
                members: ["kurimura-airi", "yutori-natsu"],
              },
            ]
          : [],
      leavePlace: async (who, _name, placeId, { toward }) => {
        left.push({ who, placeId, ...(toward ? { toward } : {}) });
      },
    });
    await call("location.place", { id: "kurimura-airi", placeId: "club" });
    await call("location.place", { id: "yutori-natsu", placeId: "club" });
    received.length = 0;

    const ctx = context();
    await executeStartTask(
      {
        type: "traveling",
        description: "Walking to the club",
        duration: 14,
        afterwards: {},
        where: "club",
      },
      ctx,
    );
    expect(left).toEqual([
      { who: "kazusa", placeId: "room_kazusa", toward: "Dorm" },
    ]);
    setNow(minutes(14));
    await location.settle("kazusa");
    const ids = received.map(({ id }) => id);
    // One sighting of the huddle for her, and each of them may notice her.
    expect(ids).toEqual([
      `sighting|arrive|kurimura-airi|club|${minutes(14)}`,
      `sighting|comes|kazusa|club|${minutes(14)}|room_kazusa`,
      `sighting|comes|kazusa|club|${minutes(14)}|room_kazusa`,
    ]);
    const [arrive, comesAiri] = received;

    const seen = await location.confirm("kazusa", arrive);
    expect(seen?.text).toBe(
      "You see `kurimura-airi` and `yutori-natsu`, talking here.",
    );
    expect(sightings.at(-1)?.metadata).toMatchObject({
      kind: "location.noticed",
      payload: {
        subjects: ["kurimura-airi", "yutori-natsu"],
        moment: "arrive",
        huddle: "chat:huddle:h1",
      },
    });
    // The rest of the group is the same sighting.
    expect(
      await location.confirm("kazusa", {
        ...arrive,
        id: `sighting|arrive|yutori-natsu|club|${minutes(14)}`,
      }),
    ).toBeUndefined();
    expect(await location.whereabouts("kazusa", minutes(14), "")).toContain(
      "With you: `kurimura-airi` (talking); `yutori-natsu` (talking)",
    );
    // Recognition is handed the place too; company is people only.
    expect(await location.company("kazusa", minutes(14))).toEqual([
      "kurimura-airi",
      "yutori-natsu",
    ]);
    expect(await location.presence("kazusa", minutes(14))).toEqual([
      "kurimura-airi",
      "yutori-natsu",
      "club",
    ]);

    // Where she came from goes with her, so nobody has to guess it.
    expect((await location.confirm("kurimura-airi", comesAiri))?.text).toBe(
      "`kazusa` comes in from Kazusa's Room.",
    );

    // Kazusa heads off: Airi, who noticed her, sees her go.
    received.length = 0;
    await executeStartTask(
      {
        type: "traveling",
        description: "Back home",
        duration: 14,
        afterwards: {},
        where: "room_kazusa",
      },
      ctx,
    );
    expect(left.at(-1)).toEqual({
      who: "kazusa",
      placeId: "club",
      toward: "School",
    });
    expect(received).toContainEqual(
      expect.objectContaining({
        id: `departure|kazusa|club|${minutes(14)}`,
        text: "`kazusa` has left, heading toward School.",
      }),
    );
    // For a few minutes, Airi knows she has gone: a line after her is late.
    expect(await location.justLeft("kurimura-airi", minutes(17))).toEqual([
      { id: "kazusa", at: minutes(14), toward: "School" },
    ]);
    expect(await location.justLeft("kurimura-airi", minutes(25))).toEqual([]);
  });

  it("ends what they did here before putting them elsewhere, and only then", async () => {
    let fail = false;
    const left: (string | undefined)[] = [];
    const { location } = setup({
      leaving: async (id) => {
        if (fail) throw new Error("database still starting");
        left.push((await location.record(id))?.placeId);
      },
    });
    await location.place("kazusa", "club");
    left.length = 0;
    await location.place("kazusa", "club");
    expect(left).toEqual([]);
    fail = true;
    await expect(location.place("kazusa", "room_kazusa")).rejects.toThrow();
    expect((await location.record("kazusa"))?.placeId).toBe("club");
    fail = false;
    await location.place("kazusa", "room_kazusa");
    expect(left).toEqual(["club"]);
  });

  it("shows what those in your conversation are doing, a played one included", async () => {
    const stage = createStage(createInMemoryStore<StageRecord>(), {
      defaultOnstage: true,
      cast: [],
    });
    const { call, location, stores, tasks } = setup({ stage });
    const group = ["kazusa", "kurimura-airi"];
    const huddles = [{ address: "chat:huddle:h1", members: group }];
    location.attachConversations({
      renamePlace: async () => {},
      huddlesAt: async () => huddles,
      leavePlace: async () => {},
    });
    for (const id of [...group, "yutori-natsu"])
      await call("location.place", { id, placeId: "club" });
    await stores.get("location")!.register("kazusa", {
      placeId: "club",
      since: T0,
      noticed: ["kurimura-airi", "yutori-natsu"],
    });
    resetStateCaches(); // Written behind the location module's cache.
    const reading = (description: string): ActiveTask => ({
      id: "t1",
      type: "studying",
      description,
      duration: 60,
      startedAt: new Date(T0).toISOString(),
      endAt: new Date(minutes(60)).toISOString(),
    });
    await tasks.register("yutori-natsu", reading("Philosophy of cream"));
    await tasks.register("kurimura-airi", reading("Baking chemistry"));
    const seen = () => location.whereabouts("kazusa", T0, "");
    expect(await seen()).toContain(
      "With you: `kurimura-airi` (studying: Baking chemistry; talking with you); `yutori-natsu` (studying)",
    );
    // In a conversation of her own, what exactly she studies stays there.
    huddles.push({ address: "chat:huddle:h2", members: ["yutori-natsu"] });
    expect(await seen()).toContain("`yutori-natsu` (studying; talking)");
    expect(await seen()).not.toContain("Philosophy of cream");
    huddles.pop();
    // Played, she does what the person says, and nothing until they say so.
    await stage.setPlayer("kurimura-airi", { id: "user:s", name: "S" }, T0);
    expect(await seen()).toContain("`kurimura-airi` (talking with you)");
    await stage.setActivity("kurimura-airi", {
      id: "a1",
      type: "eating",
      description: "Strawberry cake",
      startedAt: T0,
    });
    expect(await seen()).toContain(
      "`kurimura-airi` (eating: Strawberry cake; talking with you)",
    );
  });

  it("takes an offstage character out of the world, seen leaving", async () => {
    const stage = createStage(createInMemoryStore<StageRecord>(), {
      defaultOnstage: true,
      cast: [],
    });
    const { call, location, stores } = setup({ stage });
    const received: Stimulus[] = [];
    location.attachPerception({
      receive: async (_agentId, stimulus) => {
        received.push(stimulus);
      },
    });
    const left: { who: string; placeId: string }[] = [];
    location.attachConversations({
      renamePlace: async () => {},
      huddlesAt: async () => [],
      leavePlace: async (who, _name, placeId) => {
        left.push({ who, placeId });
      },
    });
    await call("location.place", { id: "kurimura-airi", placeId: "club" });
    await call("location.place", { id: "yutori-natsu", placeId: "club" });
    await stores.get("location")!.register("yutori-natsu", {
      placeId: "club",
      since: T0,
      noticed: ["kurimura-airi"],
    });
    resetStateCaches(); // Written behind the location module's cache.
    received.length = 0;
    const sighting: Stimulus = {
      id: `sighting|arrive|kurimura-airi|club|${T0}`,
      sessionKey: "agent:yutori-natsu:tasks",
      sender: "kurimura-airi",
      text: "`kurimura-airi` is here.",
      timestamp: T0,
      foreseen: true,
    };

    await stage.set("kurimura-airi", false, T0);
    await location.exit("kurimura-airi", T0);

    expect(left).toEqual([{ who: "kurimura-airi", placeId: "club" }]);
    expect(received.map(({ id }) => id)).toEqual([
      `departure|kurimura-airi|club|${T0}`,
    ]);
    expect((await location.record("yutori-natsu"))?.noticed).toEqual([]);
    expect(await location.participants()).not.toContain("kurimura-airi");
    expect(await location.placeOf("kurimura-airi")).toBeUndefined();
    expect(await location.confirm("yutori-natsu", sighting)).toBeUndefined();

    // Back on: where she was, and Natsu may notice her come in.
    received.length = 0;
    await stage.set("kurimura-airi", true, T0);
    await location.enter("kurimura-airi", T0);
    expect(await location.participants()).toContain("kurimura-airi");
    expect(received.map(({ id }) => id)).toContain(
      `sighting|comes|kurimura-airi|club|${T0}`,
    );
  });

  it("doesn't have a group brought on together sight each other", async () => {
    // Live: bringing 143 on, paused, held 1802 sightings each time.
    const stage = createStage(createInMemoryStore<StageRecord>(), {
      defaultOnstage: true,
      cast: [],
    });
    const { call, location } = setup({ stage });
    const received: Stimulus[] = [];
    location.attachPerception({
      receive: async (_agentId, stimulus) => {
        received.push(stimulus);
      },
    });
    await call("location.place", { id: "kurimura-airi", placeId: "club" });
    await call("location.place", { id: "yutori-natsu", placeId: "club" });
    await call("location.place", { id: "kazusa", placeId: "club" });
    const group = ["kurimura-airi", "yutori-natsu"];
    for (const id of group) {
      await stage.set(id, false, T0);
      await location.exit(id, T0);
    }
    received.length = 0;

    for (const id of group) {
      await stage.set(id, true, T0);
      await location.enter(id, T0, group);
    }

    // Kazusa was already there: only the sightings between her and each of them.
    expect(received.map(({ id }) => id).sort()).toEqual(
      [
        `sighting|arrive|kazusa|club|${T0}`,
        `sighting|arrive|kazusa|club|${T0}`,
        `sighting|comes|kurimura-airi|club|${T0}`,
        `sighting|comes|yutori-natsu|club|${T0}`,
      ].sort(),
    );
  });

  it("foresees crossings, then confirms and records a sighting when it happens", async () => {
    const { context, location, call, setNow, sightings } = setup();
    const received: Stimulus[] = [];
    location.attachPerception({
      receive: async (_agentId, stimulus) => {
        received.push(stimulus);
      },
    });
    // Airi stands on the school grounds; Kazusa's trip to the club passes them.
    await call("location.place", { id: "kurimura-airi", placeId: "school" });
    received.length = 0;
    await executeStartTask(
      {
        type: "traveling",
        description: "Walking to the club",
        duration: 14,
        afterwards: {},
        where: "club",
      },
      context(),
    );
    const crossing = received.find(
      ({ id }) => id === `sighting|cross|kazusa|school|${minutes(11)}`,
    );
    expect(crossing).toMatchObject({
      sessionKey: "agent:kurimura-airi:tasks",
      timestamp: minutes(11),
      foreseen: true,
    });
    expect(received.map(({ id }) => id)).toContain(
      `sighting|cross|kurimura-airi|school|${minutes(11)}`,
    );

    setNow(minutes(11));
    expect((await location.confirm("kurimura-airi", crossing!))?.text).toBe(
      "`kazusa` passes through School, heading toward Club Room.",
    );
    // A passer-by is seen, not counted as here.
    expect((await location.record("kurimura-airi"))?.noticed ?? []).toEqual([]);
    expect(sightings.at(-1)).toMatchObject({
      agentId: "kurimura-airi",
      metadata: {
        kind: "location.noticed",
        payload: { subjects: ["kazusa"], placeId: "school", word: "certain" },
      },
    });
    // A plan that changed by then does not happen.
    await call("location.place", { id: "kurimura-airi", placeId: "dorm" });
    expect(await location.confirm("kurimura-airi", crossing!)).toBeUndefined();
  });

  it("does not foresee again the crossings an arrival settled late has passed", async () => {
    const { context, location, call, setNow } = setup();
    const received: Stimulus[] = [];
    location.attachPerception({
      receive: async (_agentId, stimulus) => {
        received.push(stimulus);
      },
    });
    await call("location.place", {
      id: "kurimura-airi",
      placeId: "room_kazusa",
    });
    await executeStartTask(
      {
        type: "traveling",
        description: "Walking to school",
        duration: 11,
        afterwards: {},
        where: "school",
      },
      context(),
    );
    const arriveAt = (await location.record("kazusa"))!.trip!.arriveAt;
    // Once Kazusa is there, Airi's walk to the club passes her at school.
    setNow(arriveAt);
    await executeStartTask(
      {
        type: "traveling",
        description: "Walking to the club",
        duration: 14,
        afterwards: {},
        where: "club",
      },
      context("kurimura-airi"),
    );
    const foreseen = received
      .map(({ id }) => id)
      .filter((id) => id.startsWith("sighting|cross|"));
    expect(foreseen).toContain(
      `sighting|cross|kurimura-airi|school|${arriveAt + minutes(11) - T0}`,
    );

    // Kazusa's check-in comes after Airi has gone by.
    setNow(arriveAt + minutes(12) - T0);
    received.length = 0;
    await location.settle("kazusa");
    expect(
      received.filter(({ id }) => id.startsWith("sighting|cross|")),
    ).toEqual([]);
  });

  it("pushes every record write and sighting to observers, wire-valid", async () => {
    const { context, location, call, setNow, broadcasts } = setup();
    const received: Stimulus[] = [];
    location.attachPerception({
      receive: async (_agentId, stimulus) => {
        received.push(stimulus);
      },
    });
    await call("location.place", { id: "kurimura-airi", placeId: "school" });
    expect(broadcasts.at(-1)).toEqual({
      type: "location",
      characterId: "kurimura-airi",
      record: { placeId: "school", since: T0 },
    });

    await executeStartTask(
      {
        type: "traveling",
        description: "Walking to the club",
        duration: 14,
        afterwards: {},
        where: "club",
      },
      context(),
    );
    const moves = broadcasts.filter(
      (event) => event.type === "location" && event.characterId === "kazusa",
    );
    expect(moves.at(-1)).toMatchObject({
      record: { placeId: "room_kazusa", trip: { to: "club" } },
    });

    setNow(minutes(11));
    const crossing = received.find(
      ({ id }) => id === `sighting|cross|kazusa|school|${minutes(11)}`,
    );
    await location.confirm("kurimura-airi", crossing!);
    expect(broadcasts.at(-1)).toMatchObject({
      type: "journal",
      event: {
        kind: "location.noticed",
        simTime: minutes(11),
        actors: ["kurimura-airi"],
        placeId: "school",
        payload: { subjects: ["kazusa"], moment: "cross" },
      },
    });

    setNow(minutes(14));
    await location.settle("kazusa");
    expect(broadcasts.at(-1)).toEqual({
      type: "location",
      characterId: "kazusa",
      record: { placeId: "club", since: minutes(14) },
    });
    for (const event of broadcasts) {
      expect(StreamEventSchema.safeParse(event).success).toBe(true);
    }
  });

  it("foresees two people meeting head-on along one stretch, and confirms it", async () => {
    const { context, location, call, setNow, sightings } = setup();
    const received: Stimulus[] = [];
    location.attachPerception({
      receive: async (_agentId, stimulus) => {
        received.push(stimulus);
      },
    });
    // Airi walks School → Dorm (0–10) while Kazusa walks Dorm → School (1–11):
    // neither passes anywhere the other stands, but they meet on the path.
    await call("location.place", { id: "kurimura-airi", placeId: "school" });
    await executeStartTask(
      {
        type: "traveling",
        description: "Going home",
        duration: 10,
        afterwards: {},
        where: "dorm",
      },
      context("kurimura-airi"),
    );
    received.length = 0;
    await executeStartTask(
      {
        type: "traveling",
        description: "Walking to the club",
        duration: 14,
        afterwards: {},
        where: "club",
      },
      context(),
    );
    const at = minutes(5.5);
    const meeting = received.find(
      ({ id }) => id === `sighting|meet|kurimura-airi|dorm|${at}|school`,
    );
    expect(meeting).toMatchObject({
      sessionKey: "agent:kazusa:tasks",
      timestamp: at,
      foreseen: true,
    });
    expect(received.map(({ id }) => id)).toEqual([
      `sighting|meet|kurimura-airi|dorm|${at}|school`,
      `sighting|meet|kazusa|dorm|${at}|school`,
    ]);

    setNow(at);
    expect((await location.confirm("kazusa", meeting!))?.text).toBe(
      "On the way between Dorm and School, you pass `kurimura-airi` going the other way.",
    );
    expect(sightings.at(-1)).toMatchObject({
      agentId: "kazusa",
      metadata: {
        kind: "location.noticed",
        payload: { moment: "meet", placeId: "dorm", between: "school" },
      },
    });
    // Airi turned back before they met.
    await call("location.place", { id: "kurimura-airi", placeId: "school" });
    expect(await location.confirm("kazusa", meeting!)).toBeUndefined();
  });
});
