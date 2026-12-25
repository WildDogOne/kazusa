import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import type { Clock } from "../clock/clock.ts";
import { registerTaskman } from "./register.ts";
import { executeDelayTask, executeStartTask } from "./taskman.ts";
import {
  TASK_CATEGORIES,
  type ActiveTask,
  type TaskStore,
  type ToolExecutionContext,
} from "./types.ts";
import { bundledSkillText } from "../skill-text.ts";

function createInMemoryTaskStore(): TaskStore {
  const tasks = new Map<string, ActiveTask>();
  return {
    async lookup(key: string): Promise<ActiveTask | undefined> {
      return tasks.get(key);
    },
    async register(key: string, value: ActiveTask): Promise<void> {
      tasks.set(key, value);
    },
    async entries() {
      return [...tasks.entries()].map(([key, value]) => ({
        key,
        value,
        createdAt: 0,
      }));
    },
  };
}

function makeContext(): {
  readonly context: ToolExecutionContext;
  readonly messages: string[];
  readonly timestamps: number[];
} {
  const messages: string[] = [];
  const timestamps: number[] = [];
  return {
    messages,
    timestamps,
    context: {
      agentId: "alice",
      store: createInMemoryTaskStore(),
      clock: {
        time: (): number => new Date("2026-10-21T08:00:00.000Z").getTime(),
      },
      minDuration: 15,
      text: (section, values) =>
        bundledSkillText()(`kazusa-results#${section}`, values),
      async appendTaskLedgerEntry(
        message: string,
        timestamp: number,
      ): Promise<void> {
        messages.push(message);
        timestamps.push(timestamp);
      },
    },
  };
}

describe("Taskman", () => {
  it("assigns distinct IDs at the same simulation instant and preserves identity on delay", async () => {
    const { context } = makeContext();
    const first = await executeStartTask(
      { type: "having fun", description: "Book", duration: 20 },
      context,
    );
    const next = await executeStartTask(
      { type: "having fun", description: "Book", duration: 20 },
      context,
    );
    if (!first.success || !next.success)
      throw new Error("Expected task starts");
    expect(first.task.startedAt).toBe(next.task.startedAt);
    expect(first.task.id).not.toBe(next.task.id);
    expect(first.task.id).toMatch(/^[\da-f-]{36}$/);
    const delayed = await executeDelayTask({ minutesLeft: 30 }, context);
    expect(delayed.task?.id).toBe(next.task.id);
    expect(delayed.task?.endAt).not.toBe(next.task.endAt);
  });

  it("lets a trip be as short as the way", async () => {
    const { context } = makeContext();
    const walk = await executeStartTask(
      { type: "traveling", description: "Down the hall", duration: 2 },
      context,
    );
    if (!walk.success) throw new Error("Expected the trip to start");
    expect(walk.task.duration).toBe(2);
    const chore = await executeStartTask(
      { type: "working", description: "Dishes", duration: 2 },
      context,
    );
    if (!chore.success) throw new Error("Expected the task to start");
    expect(chore.task.duration).toBe(15);
  });

  it("creates one durable task lease", async () => {
    const { context, messages, timestamps } = makeContext();
    const result = await executeStartTask(
      {
        type: "eating",
        description: "Eating scones and tea",
        duration: 5,
      },
      context,
    );

    expect(result.success).toBe(true);
    if (!result.success) throw new Error("Expected the task to start");
    expect(result.task).toMatchObject({
      duration: 15,
      startedAt: "2026-10-21T08:00:00.000Z",
      endAt: "2026-10-21T08:15:00.000Z",
    });
    expect(messages).toEqual([
      'Started eating.\n- Now: "Eating scones and tea"',
    ]);
    expect(timestamps).toEqual([Date.parse(result.task.startedAt)]);
  });

  it("logs who they talked with during the activity it ends", async () => {
    const { context, messages } = makeContext();
    const asked: [number, number][] = [];
    const noted: string[] = [];
    const withCompany: ToolExecutionContext = {
      ...context,
      company: async (from, to) => {
        asked.push([from, to]);
        return "mira (in person)";
      },
      notes: async (taskId) => {
        noted.push(taskId);
        return [{ runId: "r1", at: 1, text: "Mira laughed at chapter 3." }];
      },
    };
    const first = await executeStartTask(
      { type: "having fun", description: "Reading a book", duration: 30 },
      withCompany,
    );
    if (!first.success) throw new Error("Expected the first task to start");
    expect(asked).toEqual([]);
    const next = await executeStartTask(
      {
        type: "working",
        description: "Writing a letter",
        duration: 30,
        summary: "Got through the last chapter.",
      },
      withCompany,
    );
    const now = Date.parse("2026-10-21T08:00:00.000Z");
    expect(asked).toEqual([[Date.parse(first.task.startedAt), now]]);
    expect(noted).toEqual([first.task.id]);
    expect(messages.at(-1)).toBe(
      'Finished having fun. With mira (in person). Started working.\n- How it went: "Got through the last chapter."\n- Now: "Writing a letter"',
    );
    expect(next).toMatchObject({
      payload: {
        company: "mira (in person)",
        notes: [{ at: 1, text: "Mira laughed at chapter 3." }],
      },
    });
  });

  it("replaces the active task and logs what was done, not the monologue", async () => {
    const { context, messages } = makeContext();
    const first = await executeStartTask(
      { type: "having fun", description: "Reading a book", duration: 30 },
      context,
    );
    if (!first.success) throw new Error("Expected the first task to start");
    const replacement = await executeStartTask(
      {
        type: "working",
        description: "Writing a letter",
        duration: 30,
        summary: "Finished the final chapter.",
        monologue: "  What an ending. I need to tell Mira about it.  ",
      },
      context,
    );

    expect(replacement).toMatchObject({
      success: true,
      task: { type: "working" },
    });
    await expect(context.store.lookup("alice")).resolves.toMatchObject({
      type: "working",
    });
    expect(messages).toHaveLength(2);
    expect(messages.at(-1)).toBe(
      'Finished having fun. Started working.\n- How it went: "Finished the final chapter."\n- Now: "Writing a letter"',
    );
    expect(replacement).toMatchObject({
      payload: {
        monologue: "  What an ending. I need to tell Mira about it.  ",
      },
    });
    expect(replacement.message).toContain("Finished having fun");
    expect(replacement.message).toContain("Finished the final chapter.");
    expect(replacement.message).not.toContain("What an ending.");
    // This reflection belongs to the historical event, not the new active task.
    await expect(context.store.lookup("alice")).resolves.not.toHaveProperty(
      "monologue",
    );
  });

  it("delays a task and logs nothing a character reads", async () => {
    const { context, messages } = makeContext();
    await executeStartTask(
      { type: "studying", description: "Studying counterpoint", duration: 60 },
      context,
    );
    const delayed = await executeDelayTask(
      {
        minutesLeft: 75,
        reason: "The last exercise needs more work",
        monologue:
          "I can hear the melody, but the harmony keeps slipping away.",
      },
      context,
    );
    expect(delayed.task).toMatchObject({
      duration: 75,
      endAt: "2026-10-21T09:15:00.000Z",
    });
    expect(messages.at(-1)).toBe("");
    expect(delayed.message).toBe(
      "It's 08:00; you carry on until about 09:15. The last exercise needs more work.",
    );
    expect(delayed.message).not.toContain("I can hear the melody");
  });

  it("extends an activity that ran over from now, not from its planned end", async () => {
    const { context } = makeContext();
    await context.store.register("alice", {
      id: "lunch",
      type: "eating",
      description: "Lunch",
      startedAt: "2026-10-21T06:00:00.000Z",
      endAt: "2026-10-21T07:00:00.000Z",
      duration: 60,
    });
    const delayed = await executeDelayTask({ minutesLeft: 20 }, context);
    expect(delayed.task).toMatchObject({
      id: "lunch",
      endAt: "2026-10-21T08:20:00.000Z",
      duration: 140,
    });
    expect(delayed.message).toBe("It's 08:00; you carry on until about 08:20.");
  });

  it("never brings an activity's end forward", async () => {
    const { context } = makeContext();
    await executeStartTask(
      { type: "traveling", description: "Bus to town", duration: 60 },
      context,
    );
    const delayed = await executeDelayTask({ minutesLeft: 10 }, context);
    expect(delayed.task?.endAt).toBe("2026-10-21T09:00:00.000Z");
    expect(delayed.message).toBe("It's 08:00; you carry on until about 09:00.");
  });

  it("refuses an extension with no estimate, writing nothing", async () => {
    const { context, messages } = makeContext();
    await executeStartTask(
      { type: "studying", description: "Studying", duration: 60 },
      context,
    );
    const before = await context.store.lookup("alice");
    const delayed = await executeDelayTask(
      {} as Parameters<typeof executeDelayTask>[0],
      context,
    );
    expect(delayed).toMatchObject({
      success: false,
      message: expect.stringContaining("minutesLeft"),
    });
    expect(await context.store.lookup("alice")).toEqual(before);
    expect(messages).toHaveLength(1);
  });

  it("ends a delay's reason with one stop, whatever the model wrote", async () => {
    const { context } = makeContext();
    await executeStartTask(
      { type: "studying", description: "Studying", duration: 60 },
      context,
    );
    const delayed = await executeDelayTask(
      { minutesLeft: 5, reason: "Nearly done." },
      context,
    );
    expect(delayed.message).toMatch(/until about \d\d:\d\d\. Nearly done\.$/);
  });

  it("does not record a monologue when there is no task to delay", async () => {
    const { context, messages } = makeContext();
    const result = await executeDelayTask(
      { minutesLeft: 10, monologue: "I need more time." },
      context,
    );

    expect(result.success).toBe(false);
    expect(messages).toEqual([]);
  });
});

describe("Task ledger entries", () => {
  it("keep no monologue, travel notes or end time", async () => {
    const { context, messages } = makeContext();
    const result = await executeStartTask(
      {
        type: "having fun",
        description: "Reading",
        duration: 30,
        monologue: "What an ending. I need to tell Mira about it.",
      },
      context,
    );
    expect(result.message).toContain("until about 08:30");
    expect(messages).toEqual(['Started having fun.\n- Now: "Reading"']);
  });

  it("log a finish with no summary and the next activity", async () => {
    const { context, messages } = makeContext();
    await executeStartTask(
      { type: "having fun", description: "Reading", duration: 30 },
      context,
    );
    await executeStartTask(
      { type: "eating", description: "Lunch", duration: 30 },
      context,
    );
    expect(messages.at(-1)).toBe(
      'Finished having fun. Started eating.\n- Now: "Lunch"',
    );
  });

  it("log an extension with no text", async () => {
    const { context, messages } = makeContext();
    await executeStartTask(
      { type: "working", description: "Night shift", duration: 60 },
      context,
    );
    await executeDelayTask({ minutesLeft: 20, reason: "Nearly done" }, context);
    expect(messages).toHaveLength(2);
    expect(messages.at(-1)).toBe("");
  });
});

describe("Configurable task categories", () => {
  it("names custom categories in start_task's type", () => {
    const registeredTools: Array<{
      name: string;
      parameters?: { properties?: { type?: { description?: string } } };
    }> = [];
    const mockApi = {
      pluginConfig: {
        taskman: {
          categories: ["questing", "feasting", "crafting"],
        },
      },
      runtime: {
        config: { current: () => ({}) },
        state: {
          openKeyedStore: () => createInMemoryTaskStore(),
        },
      },
      lifecycle: {},
      registerTool(
        factory: (ctx: unknown) => {
          name: string;
          parameters?: { properties?: { type?: { description?: string } } };
        },
      ) {
        registeredTools.push(factory({}));
      },
      on() {},
    } as unknown as OpenClawPluginApi;

    const mockClock = {
      init: vi.fn(),
      time: () => 0,
      onClockChange: () => () => {},
    } as unknown as Clock;

    registerTaskman(mockApi, { clock: mockClock });

    const startTaskTool = registeredTools.find((t) => t.name === "start_task");
    expect(startTaskTool).toBeDefined();
    expect(startTaskTool?.parameters?.properties?.type?.description).toContain(
      "One of: questing, feasting, crafting.",
    );
  });

  it("defaults to canonical TASK_CATEGORIES when categories are omitted", () => {
    const registeredTools: Array<{
      name: string;
      parameters?: { properties?: { type?: { description?: string } } };
    }> = [];
    const mockApi = {
      pluginConfig: {},
      runtime: {
        config: { current: () => ({}) },
        state: {
          openKeyedStore: () => createInMemoryTaskStore(),
        },
      },
      lifecycle: {},
      registerTool(
        factory: (ctx: unknown) => {
          name: string;
          parameters?: { properties?: { type?: { description?: string } } };
        },
      ) {
        registeredTools.push(factory({}));
      },
      on() {},
    } as unknown as OpenClawPluginApi;

    const mockClock = {
      init: vi.fn(),
      time: () => 0,
      onClockChange: () => () => {},
    } as unknown as Clock;

    registerTaskman(mockApi, { clock: mockClock });

    const startTaskTool = registeredTools.find((t) => t.name === "start_task");
    expect(startTaskTool).toBeDefined();
    expect(startTaskTool?.parameters?.properties?.type?.description).toContain(
      `One of: ${TASK_CATEGORIES.join(", ")}.`,
    );
  });
});

describe("What an extension says with the result alone", () => {
  it("reaches the result and never the records", async () => {
    // Going to bed shows the day's pages once; kept, every turn would reread
    // them.
    const { context, messages } = makeContext();
    const result = await executeStartTask(
      { type: "sleeping", description: "In bed", duration: 480 },
      {
        ...context,
        prepare: async () => [
          { aside: "Before sleep takes you…", commit: async () => {} },
        ],
      },
    );
    if (!result.success) throw new Error("Expected a start");
    expect(result.aside).toBe("Before sleep takes you…");
    expect(result.message).not.toContain("Before sleep");
    expect(messages.join("\n")).not.toContain("Before sleep");
  });
});

describe("Taskman check-ins", () => {
  it("reports what a commit wrote in place of what was prepared", async () => {
    const { context } = makeContext();
    const result = await executeStartTask(
      { type: "eating", description: "Lunch at the cafeteria", duration: 60 },
      {
        ...context,
        prepare: async () => [
          {
            note: "You have 17 left.",
            payload: { states: { money: 17 } },
            commit: async () => ({
              note: "You have 14 left.",
              payload: { states: { money: 14 } },
            }),
          },
          { note: "You walk over first.", commit: async () => {} },
        ],
      },
    );
    if (!result.success) throw new Error("Expected a start");
    expect(result.message).toContain("You have 14 left. You walk over first.");
    expect(result.message).not.toContain("17");
  });
});
