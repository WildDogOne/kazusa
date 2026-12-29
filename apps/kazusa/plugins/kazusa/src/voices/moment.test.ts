import { AsyncLocalStorage } from "node:async_hooks";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type {
  DecisionBatch,
  DecisionOutcome,
  DecisionRuntimeV1,
} from "openclaw/plugin-sdk/decisions";
import { describe, expect, it, vi } from "vitest";
import {
  createSkillLoader,
  parseSkillMarkdown,
} from "../context-engine/skill-loader.ts";
import type { PerceptionDelivery } from "../perception/perception.ts";
import type { ActiveTask } from "../taskman/types.ts";
import {
  createVoiceMoments,
  questionsOf,
  rubricOf,
  score,
  spacing,
  type Answers,
  type VoiceMomentDeps,
  type VoiceRecord,
} from "./moment.ts";

const skill = parseSkillMarkdown(
  readFileSync(
    fileURLToPath(
      new URL(
        "../../../../shared/skills/voice-judgment/SKILL.md",
        import.meta.url,
      ),
    ),
    "utf8",
  ),
);

const { weights } = questionsOf(skill, ["a"]);
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 24, 12);
const GOOD: Answers = {
  them: "CLOSE",
  news: "LIVELY",
  typing: "HARD",
  around: "FINE",
};
/** What Jev answers when each of `people` is `them` and the rest is shared. */
const about = (answers: Answers, ...others: Answers["them"][]) => {
  const { them, ...moment } = answers;
  return Object.fromEntries([
    ...[them, ...others].map((who, i) => [`them_${"abc"[i]}`, who]),
    ...Object.entries(moment),
  ]) as Record<string, string>;
};

const answered = (answers: Record<string, string>): DecisionOutcome =>
  ({
    status: "ok",
    result: {
      answers: Object.fromEntries(
        Object.entries(answers).map(([id, choice]) => [
          id,
          { type: "choice", choice },
        ]),
      ),
    },
  }) as unknown as DecisionOutcome;

const task = (type: ActiveTask["type"], startedAt = NOW): ActiveTask => ({
  id: "t",
  type,
  description: "Walking to the club room",
  startedAt: new Date(startedAt).toISOString(),
  endAt: new Date(NOW + HOUR).toISOString(),
  duration: 60,
});

const delivery = (
  sessionKeys: string[] = ["agent:alice:chat:direct:bob"],
): PerceptionDelivery => ({
  id: "d",
  agentId: "alice",
  mode: "followup",
  keys: ["k"],
  ids: ["m"],
  sessionKeys,
  message: "Bob: how did it go??",
});

function setup(
  options: {
    answers?: Record<string, string>;
    company?: string[];
    texted?: string[];
    evaluate?: DecisionRuntimeV1["evaluate"];
    voiced?: boolean;
    task?: ActiveTask;
    way?: string;
    sent?: number[];
    timeoutMs?: number;
    rubric?: VoiceMomentDeps["rubric"];
    reads?: Partial<VoiceMomentDeps>;
  } = {},
) {
  const batches: DecisionBatch[] = [];
  const records: VoiceRecord[] = [];
  const deps: VoiceMomentDeps = {
    timeoutMs: options.timeoutMs ?? 10_000,
    now: () => NOW,
    voiced: async () => options.voiced ?? true,
    task: async () => options.task,
    notes: async () => [],
    way: async () => options.way,
    place: async () => "Courtyard",
    company: async () =>
      (options.company ?? []).map((id) => ({ id, name: id })),
    texted: async () => options.texted ?? [],
    sent: async () => options.sent ?? [],
    acquaintance: (_agentId, id) => ({
      you: { name: "Alice" },
      them: { name: id[0].toUpperCase() + id.slice(1) },
    }),
    chat: async () => [],
    aloud: async () => [],
    evaluate: async (batch, context) => {
      batches.push(batch);
      return options.evaluate
        ? options.evaluate(batch, context)
        : answered(options.answers ?? about(GOOD));
    },
    rubric: (agentId) => (options.rubric ?? (() => skill))(agentId),
    record: (_agentId, record) => records.push(record),
    warn: () => {},
    ...options.reads,
  };
  const moments = createVoiceMoments(deps);
  const run = async (input = delivery()) => {
    await moments.prepare(input);
    return moments.offered("alice");
  };
  return { moments, batches, records, run };
}

describe("voice moment score", () => {
  const passes = (answers: Partial<Answers>, moving: boolean) =>
    score(weights, { ...GOOD, ...answers }, moving, 1) >= weights.limit;

  it("passes a friend on the move, busy hands with news, and a story at rest", () => {
    expect(passes({ typing: "FREE" }, true)).toBe(true);
    expect(passes({ news: "NOTHING", typing: "FREE" }, true)).toBe(false);
    expect(passes({}, false)).toBe(true);
    expect(passes({ news: "STORY", typing: "FREE" }, false)).toBe(true);
    expect(passes({ news: "NOTHING", typing: "FREE" }, false)).toBe(false);
    expect(passes({ typing: "FREE" }, false)).toBe(false);
  });

  it("asks more of a moment with others in earshot", () => {
    const heard = { around: "SOME", typing: "FREE" } as const;
    expect(passes({ ...heard, news: "NOTHING" }, true)).toBe(false);
    expect(passes(heard, true)).toBe(true);
  });

  it("types a plain answer, even on the move", () => {
    expect(passes({ news: "ONE_LINE", typing: "FREE" }, true)).toBe(false);
  });

  it("is sunk by the wrong person or the wrong place", () => {
    const noes: Partial<Answers>[] = [
      { them: "ABOVE" },
      { them: "DISTANT" },
      { around: "HUSH" },
    ];
    for (const no of noes)
      expect(score(weights, { ...GOOD, news: "STORY", ...no }, true, 1)).toBe(
        0,
      );
  });

  it("cools down after one: none within the hour, the same trip or a fourth in a day", () => {
    expect(spacing(NOW, [])).toBe(1);
    expect(spacing(NOW, [NOW - HOUR / 2])).toBe(0);
    expect(spacing(NOW, [NOW - 2 * HOUR], NOW - 3 * HOUR)).toBe(0);
    expect(spacing(NOW, [NOW - 2 * HOUR], NOW - HOUR)).toBeLessThan(1);
    expect(spacing(NOW, [NOW - 5 * HOUR])).toBe(1);
    expect(
      spacing(NOW, [NOW - 5 * HOUR, NOW - 9 * HOUR, NOW - 12 * HOUR]),
    ).toBe(0);
    // Yesterday's and a loaded save's later ones count for nothing.
    expect(spacing(NOW, [NOW - 25 * HOUR, NOW + HOUR])).toBe(1);
    // On a trip of days, the first one there still counts.
    expect(spacing(NOW, [NOW - 30 * HOUR], NOW - 40 * HOUR)).toBe(0);
  });
});

describe("voice moment", () => {
  it("asks the four questions in one call, offers whom it is for and records it", async () => {
    const h = setup();
    expect(await h.run()).toMatchObject({ to: expect.stringContaining("Bob") });
    expect(h.batches).toHaveLength(1);
    expect(h.batches[0].questions).toEqual(questionsOf(skill, ["a"]).questions);
    expect(Object.keys(h.batches[0].questions)).toEqual([
      "them_a",
      "news",
      "typing",
      "around",
    ]);
    expect(h.records[0]).toMatchObject({
      people: ["bob"],
      answers: [GOOD],
      scores: [0.75],
      passed: ["bob"],
      moving: false,
    });
  });

  it("records a moment that doesn't pass and offers nothing", async () => {
    const h = setup({ answers: about({ ...GOOD, around: "HUSH" }) });
    expect(await h.run()).toBeUndefined();
    expect(h.records[0]).toMatchObject({ passed: [], scores: [0] });
  });

  it("asks about the latest three they text, the one being answered first, and offers those who pass", async () => {
    const h = setup({
      answers: about(GOOD, "ABOVE", "CLOSE"),
      texted: ["carol", "bob", "dave", "erin"].map(
        (id) => `agent:alice:chat:direct:${id}`,
      ),
    });
    expect(await h.run()).toMatchObject({ to: "Bob `bob` or Dave `dave`" });
    expect(h.records[0]).toMatchObject({
      people: ["bob", "carol", "dave"],
      passed: ["bob", "dave"],
    });
    expect(h.moments.use("alice", "agent:alice:chat:direct:carol")).toBe(false);
    expect(h.moments.use("alice", "agent:alice:chat:direct:dave")).toBe(true);
    expect(h.moments.use("alice", "agent:alice:chat:direct:bob")).toBe(false);
  });

  it("offers one on a turn nobody texted them for, but none for someone beside them", async () => {
    const texted = ["agent:alice:chat:direct:bob"];
    expect(await setup({ texted }).run(delivery([]))).toBeDefined();
    const h = setup({ texted, company: ["bob"] });
    expect(await h.run(delivery([]))).toBeUndefined();
    expect(h.batches).toHaveLength(0);
  });

  it("holds the offer for the turn: one voice line, in the chat it was for", async () => {
    const h = setup();
    const offer = await h.run();
    expect(h.moments.use("alice", "agent:alice:chat:direct:carol")).toBe(false);
    expect(h.moments.use("alice", "agent:alice:chat:direct:bob")).toBe(true);
    expect(h.moments.use("alice", "agent:alice:chat:direct:bob")).toBe(false);
    expect(h.moments.offered("alice")).toBe(offer);
  });

  it("judges one delivery once, and drops the offer at the next turn", async () => {
    const h = setup();
    const first = delivery();
    await h.moments.prepare(first);
    await h.moments.prepare(first);
    expect(h.batches).toHaveLength(1);
    // Nor by another registration, which may be the one to start the turn.
    const other = setup();
    await other.moments.prepare(first);
    expect(other.batches).toHaveLength(0);
    expect(other.moments.offered("alice")).toBeDefined();
    await h.moments.prepare(delivery(["agent:alice:chat:group:club"]));
    expect(h.moments.offered("alice")).toBeUndefined();
  });

  it("offers a turn nothing that was judged for another, or once it is over", async () => {
    const answers: ((outcome: DecisionOutcome) => void)[] = [];
    const h = setup({
      evaluate: () => new Promise((resolve) => answers.push(resolve)),
    });
    const judged = async (index: number) => {
      await vi.waitFor(() => expect(answers).toHaveLength(index + 1));
      return () => answers[index](answered(about(GOOD)));
    };
    const first = h.moments.prepare(delivery());
    const answerFirst = await judged(0);
    const second = h.moments.prepare(delivery());
    const answerSecond = await judged(1);
    answerFirst();
    await first;
    expect(h.moments.offered("alice")).toBeUndefined();
    answerSecond();
    await second;
    expect(h.moments.offered("alice")).toBeDefined();
    h.moments.over("alice");
    expect(h.moments.offered("alice")).toBeUndefined();

    // Its turn never started: the answer comes to nothing.
    const third = h.moments.prepare(delivery());
    const answerThird = await judged(2);
    h.moments.over("alice");
    answerThird();
    await third;
    expect(h.moments.offered("alice")).toBeUndefined();
    expect(h.records.map(({ passed }) => passed)).toEqual([[], ["bob"], []]);
  });

  it("looks back to where a long trip began", async () => {
    const sent = vi.fn(async () => [NOW - 30 * HOUR]);
    const h = setup({
      way: "Way",
      task: task("traveling", NOW - 40 * HOUR),
      reads: { sent },
    });
    expect(await h.run()).toBeUndefined();
    expect(sent).toHaveBeenCalledWith("alice", NOW - 40 * HOUR);
    expect(h.batches).toHaveLength(0);
  });

  it("asks nothing when code already knows the answer is no", async () => {
    for (const options of [
      { voiced: false },
      { task: task("sleeping") },
      { sent: [NOW - HOUR / 2] },
      {
        way: "Way",
        task: task("traveling", NOW - 3 * HOUR),
        sent: [NOW - 2 * HOUR],
      },
    ]) {
      const h = setup(options);
      expect(await h.run()).toBeUndefined();
      expect(h.batches).toHaveLength(0);
    }
    for (const sessionKeys of [
      [],
      ["agent:alice:chat:group:club"],
      ["agent:alice:chat:huddle:x"],
      ["agent:alice:chat:direct:user:someone"],
    ]) {
      const h = setup();
      expect(await h.run(delivery(sessionKeys))).toBeUndefined();
      expect(h.batches).toHaveLength(0);
    }
  });

  it("asks about the turn they wake in", async () => {
    const slept = { ...task("sleeping"), endAt: new Date(NOW).toISOString() };
    const h = setup({ task: slept });
    expect(await h.run()).toBeDefined();
  });

  it("offers nothing when Jev is unavailable, unusable or throws", async () => {
    const failures: DecisionRuntimeV1["evaluate"][] = [
      async () => ({ status: "unavailable", reason: "circuit-open" }),
      async () => answered({ them_a: "CLOSE" }),
      async () => answered({ ...about(GOOD), news: "MAYBE" }),
      async () => {
        throw new Error("boom");
      },
    ];
    for (const evaluate of failures) {
      const h = setup({ evaluate });
      expect(await h.run()).toBeUndefined();
      expect(h.records[0]).toMatchObject({ passed: [] });
      expect(h.records[0].note).toBeTruthy();
    }
  });

  it("offers by the limit the rubric gives", async () => {
    const strict = structuredClone(skill.frontmatter) as {
      weights: { limit: number };
    };
    strict.weights.limit = 0.8;
    const h = setup({ rubric: () => ({ ...skill, frontmatter: strict }) });
    expect(await h.run()).toBeUndefined();
    expect(h.records[0]).toMatchObject({ scores: [0.75], passed: [] });
  });

  it("waits out a busy main thread, its reads together", async () => {
    vi.useFakeTimers();
    try {
      const slow = <T>(value: T) =>
        new Promise<T>((resolve) => setTimeout(() => resolve(value), 2_000));
      const h = setup({
        reads: {
          way: () => slow(undefined),
          sent: () => slow([]),
          company: () => slow([]),
          texted: () => slow([]),
        },
      });
      const offer = h.run();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await offer).toBeDefined();
      expect(h.records[0].ms).toBeGreaterThanOrEqual(2_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops waiting for a slow answer, and a late one offers nothing", async () => {
    let answer: (outcome: DecisionOutcome) => void = () => {};
    const h = setup({
      timeoutMs: 20,
      evaluate: () => new Promise((resolve) => (answer = resolve)),
    });
    expect(await h.run()).toBeUndefined();
    answer(answered(about(GOOD)));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.moments.offered("alice")).toBeUndefined();
    expect(h.records[0]).toMatchObject({ passed: [] });
  });

  it("stops waiting when told to, before or during", async () => {
    const h = setup({ evaluate: () => new Promise(() => {}) });
    const stop = new AbortController();
    const waiting = h.moments.prepare(delivery(), stop.signal);
    stop.abort();
    await waiting;
    await h.moments.prepare(delivery(), stop.signal);
    expect(h.moments.offered("alice")).toBeUndefined();
  });

  // `AbortSignal.any` with the plugin's own signal kept each turn until the
  // Gateway ran out of heap.
  it("lets go of a turn once it is over, while the plugin lives on", async () => {
    setFlagsFromString("--expose-gc");
    const collect = runInNewContext("gc") as () => void;
    const h = setup();
    const lifetime = new AbortController();
    let alive = 0;
    const registry = new FinalizationRegistry(() => {
      alive -= 1;
    });
    // What a turn carries along its async context, its run among it.
    const storage = new AsyncLocalStorage<object>();
    for (let turn = 0; turn < 20; turn += 1) {
      const context = { turn };
      registry.register(context, undefined);
      alive += 1;
      await storage.run(context, () =>
        h.moments.prepare(delivery(), lifetime.signal),
      );
      h.moments.over("alice");
    }
    expect(h.records).toHaveLength(20);
    for (let round = 0; round < 10 && alive > 2; round += 1) {
      collect();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // The last turn or two may still be on the stack.
    expect(alive).toBeLessThanOrEqual(2);
    expect(lifetime.signal.aborted).toBe(false);
  });
});

describe("the voice rubric's copies", () => {
  const source = readFileSync(
    fileURLToPath(
      new URL(
        "../../../../shared/skills/voice-judgment/SKILL.md",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const limit = (value: number) =>
    source.replace("limit: 0.5", `limit: ${value}`);

  it("takes their own over the world's, rereads both, and offers nothing it can't read", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "kazusa-voice-"));
    const world = path.join(dir, "world");
    const workspace = path.join(dir, "alice");
    const own = path.join(workspace, "skills", "voice-judgment", "SKILL.md");
    const shared = path.join(world, "voice-judgment", "SKILL.md");
    const write = (file: string, content: string) => {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    };
    const skills = createSkillLoader({
      worldDir: world,
      defaultsDir: fileURLToPath(
        new URL("../../../../shared/skills", import.meta.url),
      ),
      workspaceOf: (id) => (id === "alice" ? workspace : undefined),
    });
    const rubric = (agentId: string) => rubricOf(skills, agentId);
    const offered = async () => {
      const h = setup({ rubric });
      return { offer: await h.run(), calls: h.batches.length };
    };
    const refused = async () => {
      expect((await offered()).offer).toBeUndefined();
    };
    try {
      write(shared, limit(1));
      await refused();
      write(own, limit(0.5));
      expect((await offered()).offer).toBeDefined();
      expect(questionsOf(rubric("bob"), []).weights.limit).toBe(1);
      write(own, limit(1));
      write(shared, limit(0.5));
      await refused();
      // There, but not a file that can be read, or not one that parses.
      rmSync(own);
      mkdirSync(own);
      expect(await offered()).toEqual({ offer: undefined, calls: 0 });
      rmSync(own, { recursive: true });
      write(own, "---\nweights: [\n---\n");
      expect(await offered()).toEqual({ offer: undefined, calls: 0 });
      rmSync(own);
      expect((await offered()).offer).toBeDefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
