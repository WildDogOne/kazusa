import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { KeyedAsyncQueue } from "openclaw/plugin-sdk/core";
type BackgroundWork = <T>(run: () => Promise<T>) => Promise<T>;
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import { stimulusKey } from "../stimulus.ts";
import { bundledSkillText } from "../skill-text.ts";
import type { DecisionContextRequest } from "../context-engine/decision-context.ts";
import {
  assembleDecisionBatch,
  parsePerceptionSkill,
  textTokens,
} from "../context-engine/decision-context.ts";
import {
  kazusaSkillsDir,
  readSkillFile,
} from "../context-engine/skill-loader.ts";
import path from "node:path";
import type { DecisionBatch } from "openclaw/plugin-sdk/decisions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveTask } from "../taskman/types.ts";
import {
  PERCEPTION_CONFIG,
  latencyMs,
  type PerceptionConfig,
  type PerceptionDecisionRecord,
  type SpeechSource,
  type Stimulus,
} from "./types.ts";
import {
  Perception,
  type PerceptionDeps,
  type PerceptionDelivery,
  type PerceptionState,
} from "./perception.ts";
import { BrainSlots } from "./brain-slots.ts";
import { REPLY_RUBRIC, type Habit } from "./reply-score.ts";
import type { DecisionStore } from "./decision-database.ts";

const NOW = Date.parse("2026-10-24T12:00:00Z");

/** Something said in person; `texted` is the same as a text from Bob. */
function stimulus(
  id: string,
  agentId = "alice",
  text = `Message ${id}`,
): Stimulus {
  return {
    id,
    sessionKey: `agent:${agentId}:chat:huddle:hall`,
    // Distinct senders, so only the burst tests fold messages together.
    sender: `sender-${id}`,
    text,
    timestamp: NOW,
  };
}

const texted = (item: Stimulus): Stimulus => ({
  ...item,
  sessionKey: "agent:alice:chat:direct:bob",
});

type SetupOptions = Partial<PerceptionConfig> & {
  backgroundWork?: BackgroundWork;
  assembleDecisionContext?: PerceptionDeps["assembleDecisionContext"];
  confirm?: PerceptionDeps["confirm"];
  onstage?: PerceptionDeps["onstage"];
  played?: PerceptionDeps["played"];
  realtime?: PerceptionDeps["realtime"];
  company?: PerceptionDeps["company"];
  replyTiming?: PerceptionDeps["replyTiming"];
  simulation?: PerceptionDeps["simulation"];
  systemAgentId?: string;
};

type Judged = Parameters<NonNullable<PerceptionDeps["onDecision"]>>[1];

/** Most tests steer at once; the reaction delay has tests of its own. */
const NO_REACTION_DELAY = {
  inPerson: { minMs: 0, maxMs: 0 },
  unattended: { minMs: 0, maxMs: 0 },
  remote: { minMs: 0, maxMs: 0 },
};

function setup(options: SetupOptions = {}) {
  // The inbox namespace, and kept decisions keyed `<agentId>:decision:<n>`.
  const states = new Map<string, PerceptionState>();
  const decisions = new Map<string, PerceptionDecisionRecord>();
  /** Every decision, kept or not. */
  const judged: Judged[] = [];
  const tasks = new Map<string, ActiveTask>();
  let simTime = NOW;
  let speed = 1;
  const deliveries: PerceptionDelivery[] = [];

  const deliver = vi.fn<NonNullable<PerceptionDeps["deliver"]>>(
    async (d, lifecycle) => {
      deliveries.push(structuredClone(d));
      await lifecycle.onAdopted();
    },
  );

  const evaluateDecision = vi.fn();
  const assertCurrent = vi.fn();

  const stateStore = {
    lookup: async (key: string) => structuredClone(states.get(key)),
    register: async (key: string, value: PerceptionState) => {
      z.json().parse(value);
      states.set(key, structuredClone(value));
    },
    entries: async () =>
      [...states].map(([key, value]) => ({
        key,
        createdAt: NOW,
        value: structuredClone(value),
      })),
  };
  const decisionStore: DecisionStore = {
    record: (agentId, record) => {
      z.json().parse(record);
      decisions.set(
        `${agentId}:decision:${decisions.size}`,
        structuredClone(record),
      );
    },
    // Newest first, as the database answers.
    window: ({ before, after, actors }) =>
      [...decisions]
        .map(([key, record]) => ({
          agentId: key.slice(0, key.indexOf(":decision:")),
          record: structuredClone(record),
        }))
        .filter(
          ({ agentId, record }) =>
            (before === undefined || record.simTime < before) &&
            (after === undefined || record.simTime > after) &&
            (!actors || actors.includes(agentId)),
        )
        .reverse(),
  };

  const {
    backgroundWork = async (run) => run(),
    confirm,
    onstage,
    played,
    realtime,
    company,
    replyTiming,
    simulation,
    systemAgentId,
    ...configOptions
  } = options;
  const config = PERCEPTION_CONFIG.parse({
    coalesceWindowMs: 0, // synchronous draining for most tests
    midTurnGatherMs: 0,
    reactionDelayMs: NO_REACTION_DELAY,
    ...configOptions,
  });

  const assembleDecisionContext: NonNullable<
    PerceptionDeps["assembleDecisionContext"]
  > =
    options.assembleDecisionContext ??
    vi.fn(async (id: string, params: DecisionContextRequest) => ({
      state: {
        character: { id },
        currentActivity: params.activeTask
          ? {
              type: params.activeTask.type,
              description: params.activeTask.description,
            }
          : null,
        brainStatus: params.brainStatus,
        recentChannelContext: [],
        pendingQueue: params.pendingQueue.map((item) => ({
          id: item.id,
          sender: item.sender,
          channel: item.sessionKey,
          time: String(item.timestamp),
          text: item.text,
        })),
        incomingBundle: params.incomingBundle.map((item) => ({
          id: item.id,
          sender: item.sender,
          channel: item.sessionKey,
          time: String(item.timestamp),
          text: item.text,
        })),
      },
      questions: {
        [params.brainStatus === "busy_thinking"
          ? "attention_allocation"
          : "wake_decision"]: {
          type: "choice" as const,
          instructions: "Judge attention",
          criteria: {},
        },
      },
    }));

  const deps = {
    stateStore,
    decisionStore,
    onDecision: (_agentId: string, decision: Judged) => {
      judged.push(decision);
    },
    clock: {
      time: () => simTime,
      now: () => ({ simTime, speed, formatted: "" }),
    },
    tasks: { lookup: async (id: string) => tasks.get(id) },
    config,
    assertCurrent,
    deliver,
    evaluateDecision,
    assembleDecisionContext,
    ...(confirm ? { confirm } : {}),
    ...(onstage ? { onstage } : {}),
    ...(played ? { played } : {}),
    ...(realtime ? { realtime } : {}),
    ...(company ? { company } : {}),
    ...(replyTiming ? { replyTiming } : {}),
    ...(simulation ? { simulation } : {}),
    api: {
      lifecycle: { runInBackgroundContext: backgroundWork },
      runtime: {
        agent: { resolveAgentWorkspaceDir: () => undefined },
        config: {
          current: () => ({
            agents: {
              defaults: {
                ...(systemAgentId
                  ? { systemAgent: { agentId: systemAgentId } }
                  : {}),
              },
            },
          }),
        },
      },
      logger: { info: vi.fn(), warn: vi.fn() },
    } as unknown as OpenClawPluginApi,
  };

  const router = new Perception(deps);

  const snapshot = (id = "alice"): PerceptionState => {
    const state = states.get(id);
    if (!state) throw new Error(`No state for ${id}`);
    return structuredClone(state);
  };

  return {
    router,
    states,
    decisions,
    judged,
    tasks,
    deliveries,
    deliver,
    evaluateDecision,
    snapshot,
    restart: (extra: Partial<PerceptionDeps> = {}) =>
      new Perception({ ...deps, ...extra }),
    setTime: (value: number) => {
      simTime = value;
    },
    setSpeed: (value: number) => {
      speed = value;
    },
  };
}

/** Jev wants every stimulus seen now: woken at once, or steered into a turn. */
function setupWake(options: SetupOptions = {}) {
  const h = setup(options);
  h.evaluateDecision.mockResolvedValue({
    status: "ok",
    result: {
      answers: {
        wake_decision: { type: "choice", choice: "WAKE" },
        attention_allocation: { type: "choice", choice: "STEER" },
        response_latency: { type: "score", score: 0 },
      },
    },
  });
  return h;
}

describe("Brain slots", () => {
  it("lets a waiting character start as soon as Settings raises the limit", async () => {
    const h = setupWake({ maxConcurrentBrains: 1 });
    const slots = new BrainSlots();
    const router = h.restart({ slots });
    h.deliver.mockImplementationOnce(async (delivery, lifecycle) => {
      h.deliveries.push(structuredClone(delivery));
      await lifecycle.onAdopted();
      await new Promise<void>(() => {});
    });
    await router.receive("bob", {
      ...stimulus("bob-1"),
      sessionKey: "agent:bob:tasks",
    });
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(1));
    await router.receive("alice", stimulus("first"));
    await vi.waitFor(() =>
      expect(h.snapshot().pending.map((item) => item.id)).toEqual(["first"]),
    );
    expect(h.deliveries).toHaveLength(1);

    // Bob is still thinking; no restart.
    slots.choose(2, 1);
    expect(slots.limit(1)).toBe(2);
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(2));
    expect(h.deliveries[1].agentId).toBe("alice");
  });

  it("merges what arrives while waiting into one turn when a slot opens", async () => {
    const h = setupWake({ maxConcurrentBrains: 1 });
    let finishBob = (): void => {};
    h.deliver.mockImplementationOnce(async (delivery, lifecycle) => {
      h.deliveries.push(structuredClone(delivery));
      await lifecycle.onAdopted();
      await new Promise<void>((resolve) => {
        finishBob = resolve;
      });
    });
    await h.router.receive("bob", {
      ...stimulus("bob-1"),
      sessionKey: "agent:bob:tasks",
    });
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(1));

    await h.router.receive("alice", stimulus("first"));
    await h.router.receive("alice", stimulus("second"));
    await vi.waitFor(() =>
      expect(h.snapshot().pending.map((item) => item.id)).toEqual([
        "first",
        "second",
      ]),
    );
    expect(h.deliveries).toHaveLength(1);
    expect(h.snapshot().deliveries).toBeUndefined();

    finishBob();
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(2));
    expect(h.deliveries[1].agentId).toBe("alice");
    expect(h.deliveries[1].ids).toEqual(["first", "second"]);
  });

  it.each([
    { answerPlayersFirst: true, order: ["dave", "carol", "alice"] },
    { answerPlayersFirst: false, order: ["alice", "carol", "dave"] },
  ])(
    "answers players first: $answerPlayersFirst",
    async ({ answerPlayersFirst, order }) => {
      const h = setupWake({ maxConcurrentBrains: 1, answerPlayersFirst });
      const finish: (() => void)[] = [];
      h.deliver.mockImplementation(async (delivery, lifecycle) => {
        h.deliveries.push(structuredClone(delivery));
        await lifecycle.onAdopted();
        await new Promise<void>((resolve) => finish.push(resolve));
      });
      const says = async (
        agentId: string,
        player?: { readonly oneToOne: boolean },
      ): Promise<void> => {
        await h.router.receive(agentId, {
          ...stimulus(`to-${agentId}`),
          sessionKey: `agent:${agentId}:chat:group:lounge`,
          ...(player ? { byPlayer: true, ...player } : {}),
        });
        await vi.waitFor(() =>
          expect(
            h.deliveries.some((sent) => sent.agentId === agentId) ||
              h.snapshot(agentId).pending[0]?.action,
          ).toBeTruthy(),
        );
      };
      await says("bob");
      await says("alice");
      await says("carol", { oneToOne: false });
      await says("dave", { oneToOne: true });
      for (let turn = 1; turn <= order.length; turn++) {
        finish[turn - 1]();
        await vi.waitFor(() => expect(h.deliveries).toHaveLength(turn + 1));
      }
      expect(h.deliveries.map((sent) => sent.agentId)).toEqual([
        "bob",
        ...order,
      ]);
    },
  );

  it("keeps a player's line in the turn when more is waiting than fits", async () => {
    const h = setupWake({ maxConcurrentBrains: 1, maxBatchSize: 2 });
    let finishBob = (): void => {};
    h.deliver.mockImplementationOnce(async (delivery, lifecycle) => {
      h.deliveries.push(structuredClone(delivery));
      await lifecycle.onAdopted();
      await new Promise<void>((resolve) => {
        finishBob = resolve;
      });
    });
    await h.router.receive("bob", {
      ...stimulus("bob-1"),
      sessionKey: "agent:bob:tasks",
    });
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(1));
    for (const id of ["first", "second", "third"])
      await h.router.receive("alice", stimulus(id));
    await h.router.receive("alice", {
      ...stimulus("player"),
      byPlayer: true,
      oneToOne: true,
    });
    await vi.waitFor(() =>
      expect(h.snapshot().pending.map((item) => Boolean(item.action))).toEqual([
        true,
        true,
        true,
        true,
      ]),
    );

    finishBob();
    await vi.waitFor(() =>
      expect(h.deliveries[1]?.ids).toEqual(["first", "player"]),
    );
  });

  it("keeps a player's line in the turn when newer lines are being judged", async () => {
    const h = setupWake({ maxConcurrentBrains: 1, maxBatchSize: 2 });
    let finishBob = (): void => {};
    h.deliver.mockImplementationOnce(async (delivery, lifecycle) => {
      h.deliveries.push(structuredClone(delivery));
      await lifecycle.onAdopted();
      await new Promise<void>((resolve) => {
        finishBob = resolve;
      });
    });
    await h.router.receive("bob", {
      ...stimulus("bob-1"),
      sessionKey: "agent:bob:tasks",
    });
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(1));
    await h.router.receive("alice", {
      ...stimulus("player"),
      byPlayer: true,
      oneToOne: true,
    });
    await vi.waitFor(() =>
      expect(h.snapshot().pending[0]?.action).toBe("QUEUE_NEXT"),
    );

    // Two more arrive, and her place opens while she is still judging them.
    const judge = h.evaluateDecision.getMockImplementation();
    let judged = (): void => {};
    const judging = new Promise<void>((resolve) => {
      judged = resolve;
    });
    h.evaluateDecision.mockImplementation(async (...args) => {
      await judging;
      return await judge!(...args);
    });
    const calls = h.evaluateDecision.mock.calls.length;
    const arriving = [
      h.router.receive("alice", stimulus("fourth")),
      h.router.receive("alice", stimulus("fifth")),
    ];
    await vi.waitFor(() =>
      expect(h.evaluateDecision.mock.calls.length).toBeGreaterThan(calls),
    );
    finishBob();
    judged();
    await Promise.all(arriving);
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(2));
    expect(h.deliveries[1].ids).toContain("player");
    expect(h.deliveries[1].ids).toHaveLength(2);
    // The one left out keeps what was decided of it.
    expect(h.snapshot().pending.map((item) => item.action)).toContain(
      "QUEUE_NEXT",
    );
  });

  it("gives the slot back when there is nothing to hand over", async () => {
    const slots = new BrainSlots();
    expect(slots.acquire("a", 1, () => {})).toBe(true);
    const granted = vi.fn();
    expect(slots.acquire("b", 1, granted)).toBe(false);
    expect(slots.acquire("b", 1, granted)).toBe(false);
    slots.release("a", 1);
    expect(granted).toHaveBeenCalledTimes(1);
    expect(slots.acquire("b", 1, granted)).toBe(true);
    slots.release("b", 1);
    expect(slots.acquire("c", 1, () => {})).toBe(true);
  });
});

describe("Decision fallback", () => {
  const group = (id: string): Stimulus => ({
    ...stimulus(id),
    sessionKey: "agent:alice:chat:group:guild",
  });

  it("defers a group chat when the decision fails", async () => {
    const h = setup();
    h.tasks.set("alice", {
      id: "work",
      summary: "Working",
      startAt: new Date(NOW).toISOString(),
      endAt: new Date(NOW + 3_600_000).toISOString(),
    } as unknown as ActiveTask);
    h.evaluateDecision.mockRejectedValue(new Error("overloaded"));
    await h.router.receive("alice", group("a"));
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.snapshot().pending[0].action).toBe("QUEUE_NEXT");
  });

  it("still admits a direct chat when the decision fails", async () => {
    const h = setup();
    h.evaluateDecision.mockRejectedValue(new Error("overloaded"));
    await h.router.receive("alice", stimulus("a"));
    expect(h.deliveries[0].ids).toEqual(["a"]);
  });
});

describe("Wanting the floor", () => {
  const facts = {
    sessionKey: "agent:alice:chat:huddle:club",
    medium: "speaking" as const,
    floor: { speaking: ["bob"], turn: "bob", waiting: 0 },
  };
  /** The real assembler's question, without its file reads. */
  const withFloorQuestion = () =>
    vi.fn(async (_id: string, params: DecisionContextRequest) => ({
      state: { brainStatus: params.brainStatus, incomingBundle: [] },
      questions: {
        floor: {
          type: "choice" as const,
          instructions: "How badly?",
          criteria: { CUT_IN: "c", NEXT: "n", WAIT: "w" },
        },
      },
    }));

  it("asks how badly they want in", async () => {
    const assembleDecisionContext = withFloorQuestion();
    const h = setup({ assembleDecisionContext });
    h.evaluateDecision.mockResolvedValue({
      status: "ok",
      result: { answers: { floor: { type: "choice", choice: "CUT_IN" } } },
    });
    expect(await h.router.judgeSpeech("alice", facts)).toEqual({
      floor: "CUT_IN",
    });
    expect(h.evaluateDecision).toHaveBeenCalledOnce();
    expect(h.evaluateDecision.mock.calls[0][1]).toMatchObject({
      agentId: "alice",
      purpose: "perception.speech",
    });
    expect(assembleDecisionContext.mock.calls[0][1]).toMatchObject({
      brainStatus: "busy_thinking",
      incomingBundle: [],
      speech: facts,
    });
    // Their own impulse, not attention: nothing is recorded or queued.
    expect(h.decisions.size).toBe(0);
    expect(h.states.size).toBe(0);
  });

  it("takes the next pause when the answer is unusable", async () => {
    const h = setup({ assembleDecisionContext: withFloorQuestion() });
    h.evaluateDecision.mockResolvedValueOnce({
      status: "ok",
      result: { answers: { floor: { type: "choice", choice: "SHOUT" } } },
    });
    expect(await h.router.judgeSpeech("alice", facts)).toEqual({
      floor: "NEXT",
    });
    h.evaluateDecision.mockResolvedValueOnce({
      status: "unavailable",
      reason: "overloaded",
    });
    expect(await h.router.judgeSpeech("alice", facts)).toEqual({
      floor: "NEXT",
    });
    h.evaluateDecision.mockRejectedValueOnce(new Error("timeout"));
    expect(await h.router.judgeSpeech("alice", facts)).toEqual({
      floor: "NEXT",
    });
  });
});

describe("Scoring private texts", () => {
  const rubric = REPLY_RUBRIC.omit({ questions: true, group: true }).parse({});
  type Scores = Record<string, string>;
  const talk = { need: "TALK", pull: "FRIEND", free: "YES", spark: "NO" };

  /** Each batch is scored by `scores`, from its chat and what it says. */
  const phone = (
    scores: (texts: string[], sessionKey: string) => Scores,
    options: SetupOptions = {},
    habit: Habit = "ORDINARY",
  ) => {
    const batches: string[][] = [];
    const h = setup({
      confirm: async (_agentId, item) => ({ ...item, text: "still nothing" }),
      assembleDecisionContext: async (_agentId, request) => {
        const [first] = request.incomingBundle;
        batches.push(request.incomingBundle.map((item) => item.text));
        const idle = request.brainStatus === "idle";
        return {
          state: { key: first.sessionKey },
          questions: {},
          ...(idle
            ? {
                reply: {
                  about: first.silence ? "silence" : "text",
                  habit,
                  counts: {
                    texts: 2,
                    live: 0,
                    ago: 5,
                    minutesLeft: 30,
                    asleep: false,
                    player: false,
                    outsider: first.sender?.startsWith("guest:") ?? false,
                    ...(first.sessionKey.includes(":group:")
                      ? { group: { named: true, mine: 0 } }
                      : {}),
                  },
                  weights: rubric.weights,
                  again: rubric.again,
                },
              }
            : {}),
        };
      },
      ...options,
    });
    h.evaluateDecision.mockImplementation(
      async ({ state }: { state: { key: string } }) => ({
        status: "ok",
        result: {
          answers: Object.fromEntries(
            Object.entries(scores(batches.at(-1) ?? [], state.key)).map(
              ([name, choice]) => [name, { type: "choice", choice }],
            ),
          ),
        },
      }),
    );
    return { ...h, batches };
  };
  const from = (who: string, text: string, at = NOW): Stimulus => ({
    id: `${who}-${text}`,
    sessionKey: `agent:alice:chat:direct:${who}`,
    sender: who,
    text,
    timestamp: at,
  });
  const silence = (looks = 0): Stimulus => ({
    ...from("bob", "nothing new", NOW + 3 * 60_000),
    id: `silence:m1:${looks}`,
    foreseen: true,
    silence: { messageId: "m1", looks, since: NOW },
  });

  it("scores each chat by itself, and one look shows them all of it", async () => {
    const h = phone((_texts, key) =>
      key.endsWith("carol") ? { ...talk, need: "ASK", free: "NO" } : talk,
    );
    h.tasks.set("alice", {
      id: "lesson",
      type: "studying",
      description: "In a lesson",
      startedAt: new Date(NOW).toISOString(),
      endAt: new Date(NOW + 30 * 60_000).toISOString(),
    } as unknown as ActiveTask);
    await h.router.receive("alice", from("carol", "lol"));
    expect(h.deliveries).toEqual([]);
    await h.router.receive("alice", from("bob", "hey"));
    expect(h.batches).toEqual([["lol"], ["hey"]]);
    expect(h.judged.map((item) => item.choice)).toEqual(["BREAK", "NOW"]);
    // Bob's is answered after 15 seconds; Carol's is on the same screen.
    h.setTime(NOW + 15_000);
    await h.router.drain("alice");
    expect(h.deliveries).toHaveLength(1);
    expect(h.deliveries[0].ids).toEqual(["carol-lol", "bob-hey"]);
  });

  it("keeps what they let go as read, and holds one send back there", async () => {
    let need = "TALK";
    const h = phone(() => ({
      ...talk,
      pull: need === "ASK" ? "FRIEND" : "NONE",
      need,
    }));
    const read: string[] = [];
    h.router.onRead(({ keys }) => {
      read.push(...keys);
    });
    const held = (chat = "bob", spokeAt: number | null = null) =>
      h.router.holdBack("alice", `chat:direct:${chat}`, spokeAt);
    await h.router.receive("alice", from("bob", "haha"));
    expect(h.deliveries).toEqual([]);
    expect(read).toHaveLength(1);
    expect(await held("carol")).toBe(false);
    // Reminded once; sent again, it goes.
    expect(await held()).toBe(true);
    expect(await held()).toBe(false);

    // Long after, nothing is held.
    await h.router.receive("alice", from("bob", "heh", NOW + 1));
    h.setTime(NOW + 60_000);
    await h.router.drain("alice");
    expect(read).toHaveLength(2);
    h.setTime(NOW + 92 * 60_000);
    expect(await held()).toBe(false);

    // A real question is never held back, nor by what follows it.
    need = "ASK";
    await h.router.receive("alice", from("bob", "free later?", NOW + 2));
    h.setTime(NOW + 93 * 60_000);
    await h.router.drain("alice");
    need = "TALK";
    await h.router.ended("alice", "external", false);
    await h.router.receive("alice", from("bob", "lol", NOW + 3));
    expect(await held()).toBe(false);
    // Once they have written since, it can be again.
    expect(await held("bob", NOW + 4)).toBe(true);
  });

  it("scores a group's lines too", async () => {
    const h = phone(() => ({ ...talk, need: "NOTHING" }));
    await h.router.receive("alice", {
      ...from("bob", "lol"),
      sessionKey: "agent:alice:chat:group:club",
    });
    expect(h.judged.map((item) => item.choice)).toEqual(["REST"]);
    expect(await h.router.holdBack("alice", "chat:group:club", null)).toBe(
      true,
    );
  });

  it("never holds a send back from a visitor, and keeps their question owed", async () => {
    let need = "NOTHING";
    const h = phone(() => ({ ...talk, need }));
    const say = (text: string, at: number) =>
      h.router.receive("alice", {
        ...from("guest:discord-1", text, at),
        sessionKey: "agent:alice:chat:group:club",
      });
    const held = () => h.router.holdBack("alice", "chat:group:club", null);
    await say("lol", NOW);
    expect(h.judged.map((item) => item.choice)).toEqual(["REST"]);
    expect(await held()).toBe(false);

    // A character's line closes the chat; a real question of theirs opens it.
    await h.router.receive("alice", {
      ...from("bob", "lol", NOW + 1),
      sessionKey: "agent:alice:chat:group:club",
    });
    need = "ASK";
    await say("alice, open today?", NOW + 2);
    h.setTime(NOW + 5 * 60_000);
    await h.router.drain("alice");
    expect(h.snapshot().owed).toMatchObject({ "chat:group:club": NOW + 2 });
    expect(await held()).toBe(false);
  });

  it("owes the newest question, though an older one comes after it", async () => {
    const h = phone(() => ({ ...talk, need: "ASK" }));
    let now = NOW;
    for (const [text, sent] of [
      ["free later?", NOW + 2],
      ["you there?", NOW + 1],
    ] as const) {
      await h.router.receive("alice", from("bob", text, sent));
      for (let i = 0; i < 2; i += 1) {
        h.setTime((now += 5 * 60_000));
        await h.router.drain("alice");
      }
      await h.router.started("alice", text);
      await h.router.ended("alice", text, false);
    }
    expect(h.deliveries).toHaveLength(2);
    expect(h.snapshot().owed).toEqual({ "chat:direct:bob": NOW + 2 });
  });

  it("owes a question as of its last bubble", async () => {
    const h = phone(() => ({ ...talk, need: "ASK" }));
    await h.router.started("alice", "run");
    await h.router.receive("alice", from("bob", "hey", NOW + 1));
    await h.router.receive("alice", from("bob", "free later?", NOW + 3));
    h.setTime(NOW + 5 * 60_000);
    await h.router.ended("alice", "run", false);
    expect(h.batches).toEqual([["hey\nfree later?"]]);
    expect(h.snapshot().owed).toEqual({ "chat:direct:bob": NOW + 3 });
  });

  it("asks nothing mid-turn, and scores what came once the turn is over", async () => {
    const h = phone(() => ({ ...talk, need: "NOTHING" }));
    await h.router.started("alice", "run");
    await h.router.receive("alice", from("bob", "ok"));
    await h.router.receive("alice", from("carol", "night!"));
    expect(h.evaluateDecision).not.toHaveBeenCalled();
    await h.router.ended("alice", "run", false);
    expect(h.batches).toEqual([["ok"], ["night!"]]);
    expect(h.snapshot().pending).toEqual([]);
    expect(h.deliveries).toEqual([]);
  });

  it("lets someone who floods look again after 3 and 6 minutes, then leave it", async () => {
    const h = phone(
      () => ({ left: "TALK", pull: "FRIEND", free: "YES" }),
      {},
      "FLOODS",
    );
    await h.router.receive("alice", silence());
    const looked: number[] = [];
    for (let minute = 1; minute <= 40; minute++) {
      h.setTime(NOW + minute * 60_000);
      const before = h.deliveries.length;
      await h.router.drain("alice");
      if (h.deliveries.length > before) {
        looked.push(minute);
        await h.router.ended("alice", "external", false);
      }
    }
    expect(looked).toEqual([3, 9]);
    expect(h.deliveries[0].message).toContain(
      "- (chat:direct:bob): still nothing",
    );
    expect(h.snapshot().pending).toEqual([]);
  });

  it("makes an ordinary person wait longer for an answer, and not at all after a goodbye", async () => {
    let left = "ASK";
    const h = phone(() => ({ left, pull: "FRIEND", free: "YES" }));
    await h.router.receive("alice", silence());
    h.setTime(NOW + 3 * 60_000);
    await h.router.drain("alice");
    expect(h.judged).toEqual([]);
    expect(h.deliveries).toEqual([]);
    h.setTime(NOW + 30 * 60_000);
    await h.router.drain("alice");
    expect(h.deliveries).toHaveLength(1);

    left = "NOTHING";
    await h.router.ended("alice", "external", false);
    h.setTime(NOW + 90 * 60_000);
    await h.router.drain("alice");
    expect(h.deliveries).toHaveLength(1);
    expect(h.snapshot().pending).toEqual([]);
  });

  it("waits for a lesson to end before looking again, and asks only once", async () => {
    let free = "NO";
    const h = phone(
      () => ({ left: "ASK", pull: "FRIEND", free }),
      {},
      "FLOODS",
    );
    h.tasks.set("alice", {
      id: "lesson",
      type: "studying",
      description: "In a lesson",
      startedAt: new Date(NOW).toISOString(),
      endAt: new Date(NOW + 60 * 60_000).toISOString(),
    } as unknown as ActiveTask);
    await h.router.receive("alice", silence());
    for (let minute = 3; minute < 60; minute += 3) {
      h.setTime(NOW + minute * 60_000);
      await h.router.drain("alice");
    }
    expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
    expect(h.deliveries).toEqual([]);
    free = "YES";
    h.setTime(NOW + 60 * 60_000);
    await h.router.drain("alice");
    expect(h.deliveries).toHaveLength(1);
  });

  it("drops a look that waited for a free slot once an answer came", async () => {
    let answered = false;
    const h = phone(() => ({ left: "ASK", pull: "FRIEND", free: "YES" }), {
      confirm: async (_agentId, item) => (answered ? undefined : item),
    });
    await h.router.receive("alice", silence());
    const state = h.snapshot();
    state.pending = [
      { ...state.pending[0], action: "QUEUE_NEXT", foreseen: undefined },
    ];
    h.states.set("alice", state);
    answered = true;
    h.setTime(NOW + 15 * 60_000);
    await h.router.drain("alice");
    expect(h.deliveries).toEqual([]);
    expect(h.snapshot().pending).toEqual([]);
  });

  it("leaves a look that waited for a slot out of a turn its answer came before", async () => {
    let answered = false;
    const h = setupWake({
      confirm: async (_agentId, item) => (answered ? undefined : item),
    });
    await h.router.receive("alice", silence());
    const state = h.snapshot();
    const { foreseen: _, ...look } = state.pending[0];
    state.pending = [{ ...look, action: "QUEUE_NEXT" }];
    h.states.set("alice", state);
    const wake = h.evaluateDecision.getMockImplementation();
    h.evaluateDecision.mockImplementation(async (...args: unknown[]) => {
      answered = true;
      return (await wake?.(...args)) as unknown;
    });
    h.setTime(NOW + 15 * 60_000);
    await h.router.receive("alice", {
      ...from("carol", "hey", NOW + 15 * 60_000),
      sessionKey: "agent:alice:chat:group:club",
    });
    expect(h.deliveries.map((item) => item.ids)).toEqual([["carol-hey"]]);
    expect(h.snapshot().pending.map((item) => item.id)).not.toContain(
      "silence:m1:0",
    );
  });

  it("stops looking at an unanswered text when slowed too", async () => {
    const h = phone(() => ({ left: "STUCK", pull: "COMPELS", free: "YES" }), {
      simulation: () => ({
        slowAfterHours: 6,
        slowTurnMinutes: 90,
        minActivityMinutes: 10,
      }),
    });
    h.states.set("alice", {
      pending: [],
      playerAt: NOW - 24 * 3_600_000,
      turnAt: NOW,
    });
    await h.router.receive("alice", silence());
    for (let minutes = 10; minutes < 24 * 60; minutes += 10) {
      h.setTime(NOW + minutes * 60_000);
      await h.router.drain("alice");
      if (h.states.get("alice")?.brainRun)
        await h.router.ended("alice", "external", false);
    }
    expect(h.deliveries.map(({ ids }) => ids)).toEqual([
      ["silence:m1:0"],
      ["silence:m1:1"],
    ]);
    expect(h.snapshot().pending).toEqual([]);
  });

  it("plans the next look only once this one gets its slot", async () => {
    const slots = new BrainSlots();
    const h = phone(() => ({ left: "STUCK", pull: "FRIEND", free: "YES" }), {
      maxConcurrentBrains: 1,
    });
    const router = h.restart({ slots });
    slots.acquire("bob", 1, () => {}, 0);
    slots.dispatch("bob");
    await router.receive("alice", silence());
    for (const minute of [3, 6, 9, 30]) {
      h.setTime(NOW + minute * 60_000);
      await router.drain("alice");
      expect(h.snapshot().pending.map((item) => item.id)).toEqual([
        "silence:m1:0",
      ]);
    }
    expect(h.deliveries).toEqual([]);
    slots.release("bob", 1);
    await vi.waitFor(() =>
      expect(h.deliveries.map((item) => item.ids)).toEqual([["silence:m1:0"]]),
    );
    expect(h.snapshot().pending.map((item) => item.id)).toContain(
      "silence:m1:1",
    );
    router.dispose();
  });

  it("drops a look when the answer comes while it is scored", async () => {
    let answered = false;
    const h = phone(
      () => {
        answered = true;
        return { left: "ASK", pull: "FRIEND", free: "YES" };
      },
      { confirm: async (_agentId, item) => (answered ? undefined : item) },
      "FLOODS",
    );
    await h.router.receive("alice", silence());
    h.setTime(NOW + 15 * 60_000);
    await h.router.drain("alice");
    expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
    expect(h.deliveries).toEqual([]);
    expect(h.snapshot().pending).toEqual([]);
  });

  it("drops a silence that an answer ended", async () => {
    const answered = phone(() => talk, { confirm: async () => undefined });
    await answered.router.receive("alice", silence());
    answered.setTime(NOW + 3 * 60_000);
    await answered.router.drain("alice");
    expect(answered.evaluateDecision).not.toHaveBeenCalled();
    expect(answered.snapshot().pending).toEqual([]);
  });

  it("lets a text rest only once its sender is done typing", async () => {
    const h = phone((texts) => ({
      ...talk,
      need: texts.join(" ").includes("where") ? "ASK" : "NOTHING",
    }));
    let typing = true;
    h.router.attachSpeech({
      current: () => undefined,
      interrupt: () => false,
      peerTyping: () => typing,
    });
    await h.router.receive("alice", from("bob", "ok"));
    expect(h.batches).toEqual([["ok"]]);
    expect(h.snapshot().pending).toHaveLength(1);
    typing = false;
    await h.router.receive("alice", from("bob", "where are you?", NOW + 5_000));
    h.setTime(NOW + 6_000);
    await h.router.drain("alice");
    expect(h.batches).toEqual([["ok"], ["ok\nwhere are you?"]]);
    expect(h.judged.map((item) => item.choice)).toEqual(["NOW"]);
  });

  it("reads a text that came before their own last one, and looks for an answer after it", async () => {
    const h = phone(
      (texts): Scores =>
        texts.includes("are you coming?")
          ? { ...talk, need: "ASK" }
          : { left: "NOTHING", pull: "FRIEND", free: "YES" },
      {
        // As the plugin's own: only a silence, or something seen, is confirmed.
        confirm: async (_agentId, item) => (item.silence ? item : undefined),
      },
    );
    await h.router.started("alice", "run");
    await h.router.receive("alice", from("bob", "are you coming?"));
    // They write there without having seen it, and the turn goes on.
    await h.router.receive("alice", silence());
    h.setTime(NOW + 4 * 60_000);
    await h.router.ended("alice", "run", false);
    expect(h.batches).toEqual([["are you coming?"], ["nothing new"]]);
    expect(h.judged.map((item) => item.choice)).toEqual(["NOW", "LEAVE_IT"]);
    h.setTime(NOW + 5 * 60_000);
    await h.router.drain("alice");
    expect(h.deliveries.map((item) => item.ids)).toEqual([
      ["bob-are you coming?"],
    ]);
  });

  it("looks at the phone after everything else there is to take in", async () => {
    const h = phone(
      (texts): Scores =>
        texts.includes("lol")
          ? talk
          : { left: "STUCK", pull: "FRIEND", free: "YES" },
      { coalesceWindowMs: 60_000 },
    );
    await h.router.receive("alice", silence());
    await h.router.receive("alice", from("carol", "lol", NOW + 60_000));
    h.setTime(NOW + 3 * 60_000);
    await h.router.drain("alice");
    expect(h.deliveries.map((item) => item.ids)).toEqual([
      ["silence:m1:0", "carol-lol"],
    ]);
    h.router.dispose();
  });

  it("plans one later look, however often a look has to be handed over", async () => {
    const h = phone(() => ({ left: "STUCK", pull: "FRIEND", free: "YES" }));
    h.deliver.mockRejectedValueOnce(new Error("refused"));
    await h.router.receive("alice", silence());
    h.setTime(NOW + 3 * 60_000);
    await expect(h.router.drain("alice")).rejects.toThrow("refused");
    // Nothing reached the brain: found so after a restart, it is handed over.
    const restarted = h.restart({ adopted: async () => false });
    await restarted.recover();
    expect(h.deliveries.map((item) => item.ids)).toEqual([["silence:m1:0"]]);
    expect(h.snapshot().pending.map((item) => item.id)).toEqual([
      "silence:m1:1",
    ]);
  });

  it("holds a text for the next bubble from when it was judged, however long that took", async () => {
    let typing = true;
    let late: Promise<void> | undefined;
    const h = phone((texts) => {
      // At 10x, a second of judging is ten in the world.
      if (!late) {
        h.setTime(NOW + 10_000);
        typing = false;
        late = h.router.receive(
          "alice",
          from("bob", "where are you?", NOW + 9_000),
        );
      }
      return {
        ...talk,
        need: texts.join(" ").includes("where") ? "ASK" : "NOTHING",
      };
    });
    h.router.attachSpeech({
      current: () => undefined,
      interrupt: () => false,
      peerTyping: () => typing,
    });
    await h.router.receive("alice", from("bob", "ok"));
    await late;
    h.setTime(NOW + 16_000);
    await h.router.drain("alice");
    expect(h.batches).toEqual([["ok"], ["ok\nwhere are you?"]]);
  });

  it("chases nobody when the scores can't be had", async () => {
    const h = phone(() => talk);
    h.evaluateDecision.mockResolvedValue({
      status: "unavailable",
      reason: "timeout",
    });
    await h.router.receive("alice", silence());
    h.setTime(NOW + 3 * 60_000);
    await h.router.drain("alice");
    expect(h.deliveries).toEqual([]);
    expect(h.snapshot().pending).toEqual([]);
  });
});

describe("Tuning out", () => {
  const lunch = "agent:alice:chat:huddle:lunch";
  const line = (id: string): Stimulus => ({
    ...stimulus(id),
    sessionKey: lunch,
    text: "Anyway, the vending machine ate my coins again.",
  });
  /** Asks `still_following` whenever lunch talk is among what they hear. */
  const asking = vi.fn(async (id: string, params: DecisionContextRequest) => {
    const quiet = params.incomingBundle.some(
      (item) => item.sessionKey === lunch,
    );
    return {
      state: {
        character: { id },
        incomingBundle: params.incomingBundle.map((item) => item.id),
        ...(quiet
          ? { quietIn: { conversation: "chat:huddle:lunch", quietMinutes: 12 } }
          : {}),
      },
      questions: {
        wake_decision: {
          type: "choice" as const,
          instructions: "Judge attention",
          criteria: {},
        },
        ...(quiet
          ? {
              still_following: {
                type: "choice" as const,
                instructions: "Still following?",
                criteria: {},
              },
            }
          : {}),
      },
    };
  });
  const answer = (
    following: "FOLLOWING" | "TUNED_OUT",
    wake: "WAKE" | "IGNORE" = "IGNORE",
  ) => ({
    status: "ok",
    result: {
      answers: {
        wake_decision: { type: "choice", choice: wake },
        response_latency: { type: "score", score: 0 },
        still_following: { type: "choice", choice: following },
      },
    },
  });

  it("leaves a conversation they stopped following, and never hears what was said there", async () => {
    const h = setup({ assembleDecisionContext: asking });
    const tuneOut = vi.fn(async () => ["bob"] as const);
    h.router.attachConversations({ tuneOut });
    h.evaluateDecision.mockResolvedValue(answer("TUNED_OUT"));
    await h.router.receive("alice", line("lunch-1"));
    await vi.waitFor(() =>
      expect(tuneOut).toHaveBeenCalledWith("alice", "chat:huddle:lunch"),
    );
    expect(h.deliveries).toEqual([]);
    const state = h.snapshot();
    expect(state.pending).toEqual([]);
    expect(state.tunedOut).toEqual([
      { conversation: "chat:huddle:lunch", at: NOW },
    ]);
    expect(h.judged).toEqual([
      expect.objectContaining({
        action: "IGNORE",
        tunedOut: "chat:huddle:lunch",
      }),
    ]);
    // Kept for the timeline: the conversation they left, not its lines.
    expect([...h.decisions.values()]).toEqual([
      {
        simTime: NOW,
        wallTime: expect.any(Number),
        lines: [],
        tunedOut: "huddle:lunch",
      },
    ]);

    // A line said there before they left, arriving late, goes unheard too.
    h.evaluateDecision.mockClear();
    await h.router.receive("alice", { ...line("lunch-2"), timestamp: NOW - 1 });
    expect(h.evaluateDecision).not.toHaveBeenCalled();
    expect(h.snapshot().pending).toEqual([]);

    // Anything else still reaches them, without the conversation they left.
    h.evaluateDecision.mockResolvedValue(answer("FOLLOWING", "WAKE"));
    await h.router.receive("alice", stimulus("text-1"));
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(1));
    expect(h.deliveries[0].ids).toEqual(["text-1"]);
    expect(tuneOut).toHaveBeenCalledOnce();
  });

  it("never lets a line calling them by name pass, nor leaves over it", async () => {
    // Live: Gemma 4 let Plana drift out of a long talk while Arona and Sensei
    // called her by name three times (2026-12-24).
    const h = setup({ assembleDecisionContext: asking });
    const tuneOut = vi.fn(async () => ["bob"] as const);
    h.router.attachConversations({ tuneOut });
    h.evaluateDecision.mockResolvedValue(answer("TUNED_OUT"));
    await h.router.receive("alice", {
      ...line("lunch-1"),
      text: "Alice, did you hear that?",
    });
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(1));
    expect(h.deliveries[0].ids).toEqual(["lunch-1"]);
    expect(tuneOut).not.toHaveBeenCalled();
    expect(h.judged[0]).toMatchObject({
      action: "STEER",
      choice: "IGNORE",
      note: "called by name, not let pass",
    });
    expect(h.judged[0]).not.toHaveProperty("tunedOut");
  });

  it("still lets them drift off from talk that only has a name like theirs", async () => {
    const h = setup({ assembleDecisionContext: asking });
    const tuneOut = vi.fn(async () => ["bob"] as const);
    h.router.attachConversations({ tuneOut });
    h.evaluateDecision.mockResolvedValue(answer("TUNED_OUT"));
    await h.router.receive("alice", {
      ...line("lunch-1"),
      text: "Malice is a strong word.",
    });
    await vi.waitFor(() =>
      expect(tuneOut).toHaveBeenCalledWith("alice", "chat:huddle:lunch"),
    );
    expect(h.deliveries).toEqual([]);
  });

  describe("a long talk among characters only", () => {
    // Live: Momoi and Aris argued in circles for 50 minutes, every line
    // naming the other, and the model never let either drift out (2026-12-24).
    const long = vi.fn(async (id: string, params: DecisionContextRequest) => {
      const batch = await asking(id, params);
      const state = batch.state as { quietIn?: object };
      return state.quietIn
        ? {
            ...batch,
            state: {
              ...state,
              quietIn: { ...state.quietIn, minutesIn: 45 },
            },
          }
        : batch;
    });

    it("leaves it, even named there, with nobody a person plays listening", async () => {
      const h = setup({
        assembleDecisionContext: long,
        company: async () => ({ characters: 2, attended: false }),
      });
      const tuneOut = vi.fn(async () => ["bob"] as const);
      h.router.attachConversations({ tuneOut });
      h.evaluateDecision.mockResolvedValue(answer("FOLLOWING", "WAKE"));
      await h.router.receive("alice", {
        ...line("lunch-1"),
        text: "Alice! The cleanliness stat is at zero!",
      });
      await vi.waitFor(() =>
        expect(tuneOut).toHaveBeenCalledWith("alice", "chat:huddle:lunch"),
      );
      expect(h.deliveries).toEqual([]);
      expect(h.judged[0]).toMatchObject({
        action: "IGNORE",
        tunedOut: "chat:huddle:lunch",
        note: "talked long enough among characters",
      });
    });

    it("rests from those characters after, even in a new huddle, until a person speaks", async () => {
      const h = setup({
        assembleDecisionContext: long,
        company: async () => ({ characters: 2, attended: false }),
        played: async (id) => id === "sensei",
      });
      const tuneOut = vi.fn(async () => ["bob"] as const);
      h.router.attachConversations({ tuneOut });
      h.evaluateDecision.mockResolvedValue(answer("FOLLOWING", "WAKE"));
      await h.router.receive("alice", {
        ...line("lunch-1"),
        sender: "bob",
        text: "Alice! The cleanliness stat is at zero!",
      });
      await vi.waitFor(() => expect(tuneOut).toHaveBeenCalled());
      const heard = () =>
        (h.states.get("alice")?.pending ?? []).map((item) => item.id);
      // The talk regrouped under a new huddle: Bob is still not heard.
      await h.router.receive("alice", {
        ...stimulus("again-1"),
        sessionKey: "agent:alice:chat:huddle:lunch2",
        sender: "bob",
        timestamp: NOW + 60_000,
        text: "Alice, the speedrun!",
      });
      expect(heard()).not.toContain("again-1");
      // Sensei speaks there: heard, and Bob is heard again after.
      await h.router.receive("alice", {
        ...stimulus("sensei-1"),
        sessionKey: "agent:alice:chat:huddle:lunch2",
        sender: "sensei",
        timestamp: NOW + 90_000,
        text: "How's the art coming along?",
      });
      expect(heard()).toContain("sensei-1");
      await h.router.receive("alice", {
        ...stimulus("again-2"),
        sessionKey: "agent:alice:chat:huddle:lunch2",
        sender: "bob",
        timestamp: NOW + 120_000,
        text: "Alice, it's coming along great!",
      });
      expect(heard()).toContain("again-2");
    });

    it("stays while a person is there listening", async () => {
      const h = setup({
        assembleDecisionContext: long,
        company: async () => ({ characters: 2, attended: true }),
      });
      const tuneOut = vi.fn(async () => ["bob"] as const);
      h.router.attachConversations({ tuneOut });
      h.evaluateDecision.mockResolvedValue(answer("FOLLOWING", "WAKE"));
      await h.router.receive("alice", line("lunch-1"));
      await vi.waitFor(() => expect(h.deliveries).toHaveLength(1));
      expect(tuneOut).not.toHaveBeenCalled();
    });

    it("stays when it only just became characters only", async () => {
      // Live: Serika walked with Sensei for 40 minutes, Sensei fell quiet,
      // and Shiroko walking up got her talked out on Shiroko's first line
      // (2026-12-30). In it 45 minutes, but among characters only for 5.
      const h = setup({
        assembleDecisionContext: long,
        company: async () => ({
          characters: 2,
          attended: false,
          charactersOnlySince: NOW - 5 * 60_000,
        }),
      });
      const tuneOut = vi.fn(async () => ["bob"] as const);
      h.router.attachConversations({ tuneOut });
      h.evaluateDecision.mockResolvedValue(answer("FOLLOWING", "WAKE"));
      await h.router.receive("alice", line("lunch-1"));
      await vi.waitFor(() => expect(h.deliveries).toHaveLength(1));
      expect(tuneOut).not.toHaveBeenCalled();
    });

    it("leaves once it has been characters only past the limit", async () => {
      const h = setup({
        assembleDecisionContext: long,
        company: async () => ({
          characters: 2,
          attended: false,
          charactersOnlySince: NOW - 40 * 60_000,
        }),
      });
      const tuneOut = vi.fn(async () => ["bob"] as const);
      h.router.attachConversations({ tuneOut });
      h.evaluateDecision.mockResolvedValue(answer("FOLLOWING", "WAKE"));
      await h.router.receive("alice", line("lunch-1"));
      await vi.waitFor(() =>
        expect(tuneOut).toHaveBeenCalledWith("alice", "chat:huddle:lunch"),
      );
    });

    it("stays when the limit is off", async () => {
      const h = setup({
        assembleDecisionContext: long,
        company: async () => ({ characters: 2, attended: false }),
        longTalkMinutes: 0,
      });
      const tuneOut = vi.fn(async () => ["bob"] as const);
      h.router.attachConversations({ tuneOut });
      h.evaluateDecision.mockResolvedValue(answer("FOLLOWING", "WAKE"));
      await h.router.receive("alice", line("lunch-1"));
      await vi.waitFor(() => expect(h.deliveries).toHaveLength(1));
      expect(tuneOut).not.toHaveBeenCalled();
    });
  });

  it("does not drift out right after speaking there", async () => {
    // Live: Plana left 4 seconds after her own line, on an action of Arona's
    // that didn't name her (2026-12-24).
    const justSpoke = vi.fn(
      async (id: string, params: DecisionContextRequest) => {
        const batch = await asking(id, params);
        const state = batch.state as { quietIn?: object };
        return state.quietIn
          ? {
              ...batch,
              state: {
                ...state,
                quietIn: { ...state.quietIn, quietMinutes: 0 },
              },
            }
          : batch;
      },
    );
    const h = setup({ assembleDecisionContext: justSpoke });
    const tuneOut = vi.fn(async () => ["bob"] as const);
    h.router.attachConversations({ tuneOut });
    h.evaluateDecision.mockResolvedValue(answer("TUNED_OUT"));
    await h.router.receive("alice", line("lunch-1"));
    await vi.waitFor(() => expect(h.judged).toHaveLength(1));
    expect(tuneOut).not.toHaveBeenCalled();
    expect(h.judged[0]).toMatchObject({ action: "IGNORE" });
    expect(h.judged[0]).not.toHaveProperty("tunedOut");
  });

  it("drops lines from there still waiting, not only those just judged", async () => {
    // A line approved earlier, waiting for the next turn, would otherwise wake
    // them for a conversation they had already left.
    const h = setup({ assembleDecisionContext: asking });
    h.router.attachConversations({
      tuneOut: vi.fn(async () => ["bob"] as const),
    });
    h.states.set("alice", {
      pending: [
        { ...line("lunch-0"), timestamp: NOW - 60_000, action: "QUEUE_NEXT" },
        { ...stimulus("text-0"), action: "QUEUE_NEXT" },
      ],
    });
    h.evaluateDecision.mockResolvedValue(answer("TUNED_OUT"));
    await h.router.receive("alice", line("lunch-1"));
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(1));
    expect(h.deliveries[0].ids).toEqual(["text-0"]);
    expect(
      h.snapshot().pending.filter(({ id }) => id.startsWith("lunch")),
    ).toEqual([]);
  });

  it("goes on as before while they still follow it", async () => {
    const h = setup({ assembleDecisionContext: asking });
    const tuneOut = vi.fn(async () => ["bob"] as const);
    h.router.attachConversations({ tuneOut });
    h.evaluateDecision.mockResolvedValue(answer("FOLLOWING", "WAKE"));
    await h.router.receive("alice", line("lunch-1"));
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(1));
    expect(h.deliveries[0].ids).toEqual(["lunch-1"]);
    expect(tuneOut).not.toHaveBeenCalled();
    expect(h.judged[0]).not.toHaveProperty("tunedOut");
    expect(h.decisions.size).toBe(0);
  });

  it("still follows lines it would wake for, whatever the second answer", async () => {
    // Someone named in the conversation is listening, even if the second
    // answer says otherwise.
    const h = setup({ assembleDecisionContext: asking });
    const tuneOut = vi.fn(async () => ["bob"] as const);
    h.router.attachConversations({ tuneOut });
    h.evaluateDecision.mockResolvedValue(answer("TUNED_OUT", "WAKE"));
    await h.router.receive("alice", line("lunch-1"));
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(1));
    expect(tuneOut).not.toHaveBeenCalled();
    expect(h.snapshot().tunedOut).toBeUndefined();
  });

  it("ignores a tuned-out answer to a question it never asked", async () => {
    const h = setup();
    const tuneOut = vi.fn(async () => ["bob"] as const);
    h.router.attachConversations({ tuneOut });
    h.evaluateDecision.mockResolvedValue(answer("TUNED_OUT", "WAKE"));
    await h.router.receive("alice", line("lunch-1"));
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(1));
    expect(tuneOut).not.toHaveBeenCalled();
  });

  it.each([
    ["can't leave", async (): Promise<false> => false],
    [
      "fails to leave",
      async (): Promise<false> => {
        throw new Error("messaging unavailable");
      },
    ],
  ])(
    "hears the conversation as before when they %s, and records no leave",
    async (_case, tuneOut) => {
      const h = setup({ assembleDecisionContext: asking });
      h.router.attachConversations({ tuneOut });
      h.evaluateDecision.mockResolvedValue(answer("TUNED_OUT"));
      await h.router.receive("alice", line("lunch-1"));
      await vi.waitFor(() => expect(h.judged).toHaveLength(1));
      const state = h.snapshot();
      expect(state.tunedOut).toBeUndefined();
      expect(h.judged[0]).not.toHaveProperty("tunedOut");
      // Someone else's line in person, not caught: nothing to show.
      expect(h.decisions.size).toBe(0);
      // Judged as the main answer says: ignored here, like any line.
      expect(state.pending).toEqual([]);
    },
  );
});

describe("Stale conversation", () => {
  const huddle = "agent:alice:chat:huddle:cafe";
  const line = (id: string, minutesAgo: number, sessionKey = huddle) => ({
    ...stimulus(id),
    sessionKey,
    timestamp: NOW - minutesAgo * 60_000,
  });

  it("lets unread lines of a conversation in person go, all but its newest", async () => {
    // Live: two huddles held 2,844 unread lines; most were minutes old.
    const h = setup();
    h.states.set("alice", {
      brainRun: "busy",
      pending: [
        { ...line("old", 5), action: "QUEUE_NEXT" },
        line("older", 3),
        line("recent", 1),
        line("last", 4, "agent:alice:chat:huddle:park"),
        line("text", 30, "agent:alice:chat:direct:bob"),
      ],
    });
    h.evaluateDecision.mockResolvedValue({
      status: "ok",
      result: {
        answers: {
          attention_allocation: { type: "choice", choice: "QUEUE_NEXT" },
        },
      },
    });
    await h.router.drain("alice");
    expect(h.snapshot().pending.map(({ id }) => id)).toEqual([
      "recent",
      "last",
      "text",
    ]);
  });

  it("keeps a line already handed to the brain", async () => {
    const h = setup();
    const held = line("held", 5);
    h.states.set("alice", {
      brainRun: "busy",
      pending: [held, line("newer", 0)],
      deliveries: [
        {
          id: "d",
          agentId: "alice",
          mode: "followup",
          message: "",
          ids: ["held"],
          keys: [stimulusKey(held)],
        },
      ],
    });
    h.evaluateDecision.mockResolvedValue({
      status: "ok",
      result: {
        answers: {
          attention_allocation: { type: "choice", choice: "QUEUE_NEXT" },
        },
      },
    });
    await h.router.drain("alice");
    expect(h.snapshot().pending.map(({ id }) => id)).toEqual(["held", "newer"]);
  });
});

describe("Message bursts", () => {
  const chat = "agent:alice:chat:direct:bob";
  const message = (id: string, timestamp: number, sender = "bob") => ({
    ...stimulus(id),
    sessionKey: chat,
    sender,
    text: `text ${id}`,
    timestamp,
  });

  it("folds a sender's burst into one item and adopts every message", async () => {
    const h = setupWake({ coalesceWindowMs: 60_000 });
    await h.router.receive("alice", message("a", NOW));
    await h.router.receive("alice", message("b", NOW + 30_000));
    await h.router.receive("alice", message("b", NOW + 30_000));
    expect(h.snapshot().pending).toHaveLength(1);
    expect(h.snapshot().pending[0].text).toBe("text a\ntext b");

    await h.router.drain("alice");
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(1));
    expect(h.deliveries[0].keys).toEqual([
      stimulusKey({ id: "a", sessionKey: chat }),
      stimulusKey({ id: "b", sessionKey: chat }),
    ]);
  });

  it("records a burst left unread as all of its texts", async () => {
    const h = setupWake({ coalesceWindowMs: 60_000 });
    h.evaluateDecision.mockResolvedValue({
      status: "ok",
      result: {
        answers: { wake_decision: { type: "choice", choice: "IGNORE" } },
      },
    });
    await h.router.receive("alice", message("a", NOW));
    await h.router.receive("alice", message("b", NOW + 30_000));
    await h.router.receive("alice", message("c", NOW + 40_000));
    await h.router.drain("alice");
    await vi.waitFor(() => expect(h.decisions.size).toBe(1));
    expect([...h.decisions.values()][0].lines).toEqual([
      {
        messageId: "a",
        chatId: expect.stringMatching(/^direct:/),
        sender: "bob",
        excerpt: "text a text b text c",
        count: 3,
      },
    ]);
  });

  it("keeps apart other senders, later messages and sent items", async () => {
    const h = setupWake({ coalesceWindowMs: 60_000 });
    await h.router.receive("alice", message("a", NOW));
    await h.router.receive("alice", message("b", NOW + 1_000, "carol"));
    await h.router.receive("alice", message("c", NOW + 2_000));
    await h.router.receive("alice", message("d", NOW + 200_000));
    expect(h.snapshot().pending.map((item) => item.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });
});

describe("Attention regression cases", () => {
  it("admits newly accepted evidence before an idle backlog fills the batch", async () => {
    const h = setupWake({ maxBatchSize: 1 });
    h.states.set("alice", {
      pending: [
        { ...stimulus("approved"), action: "QUEUE_NEXT" },
        stimulus("new"),
      ],
    });
    await h.router.recover();
    expect(h.deliveries[0].ids).toEqual(["new"]);
    expect(h.snapshot().pending.map((item) => item.id)).toEqual(["approved"]);
    await h.router.ended("alice", "external", false);
    expect(h.deliveries[1].ids).toEqual(["approved"]);
    expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
  });

  it("keeps the complete Jev batch within the budget and grounds the rubric in character evidence", async () => {
    const h = setup({
      assembleDecisionContext: async (agentId, request) =>
        assembleDecisionBatch({
          ...request,
          agentId,
          simTime: NOW,
          sessionsContext: {},
          characterFiles: {
            identity: "Identity ".repeat(4000),
            soul: "Values ".repeat(4000),
            memory: "Promises ".repeat(4000),
          },
          wiki: ["Beliefs ".repeat(4000)],
          rubric: {
            reply: parsePerceptionSkill(
              readSkillFile(
                path.join(kazusaSkillsDir(), "perception", "SKILL.md"),
              )!.document,
            ).reply,
            instructions:
              "Judge attention strictly from this character's identity, values, memories, and evidence.",
            questions: {
              wake_decision: {
                description: "Idle wake decision",
                criteria: { WAKE: "Wake", IGNORE: "Ignore" },
              },
              attention_allocation: {
                description: "Busy attention allocation",
                criteria: {
                  STEER: "Steer",
                  QUEUE_NEXT: "Queue",
                  IGNORE: "Ignore",
                },
              },
              response_latency: {
                criteria: [
                  { minutes: 0, description: "Now" },
                  { minutes: 60, description: "Later" },
                ],
              },
            },
          },
        }),
    });
    h.states.set("alice", {
      brainRun: "busy",
      brainContext: "Working on a reply to Bob",
      pending: Array.from({ length: 16 }, (_, i) =>
        stimulus(String(i), "alice", "A".repeat(32_000)),
      ),
    });
    h.evaluateDecision.mockResolvedValue({
      status: "ok",
      result: {
        answers: {
          attention_allocation: { type: "choice", choice: "IGNORE" },
        },
      },
    });
    await h.router.drain("alice");
    for (const [batch] of h.evaluateDecision.mock.calls) {
      expect(textTokens(JSON.stringify(batch))).toBeLessThanOrEqual(8000);
      expect(batch.state.currentAttention).toContain("reply to Bob");
      expect(batch.questions.attention_allocation.instructions).toContain(
        "character's identity",
      );
    }
    expect(h.snapshot().pending).toEqual([]);
  });

  it("never reclassifies or removes approved items in a mixed idle batch", async () => {
    const h = setup();
    h.states.set("alice", {
      pending: [
        { ...stimulus("approved"), action: "QUEUE_NEXT" },
        stimulus("new"),
      ],
    });
    h.evaluateDecision.mockResolvedValue({
      status: "ok",
      result: {
        answers: { wake_decision: { type: "choice", choice: "IGNORE" } },
      },
    });
    await h.router.recover();
    expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
    expect(
      h.evaluateDecision.mock.calls[0][0].state.incomingBundle.map(
        (item: Stimulus) => item.id,
      ),
    ).toEqual(["new"]);
    expect(h.deliveries[0].ids).toEqual(["approved"]);
    expect(h.snapshot().pending).toEqual([]);
  });

  it("classifies and steers an emergency while a routine handoff is deferred", async () => {
    const h = setupWake();
    h.deliver.mockImplementationOnce(async (_delivery, lifecycle) => {
      lifecycle.onDeferred?.();
    });
    await h.router.receive("alice", stimulus("routine"));
    const routineLifecycle = h.deliver.mock.calls[0][1];
    await h.router.started("alice", "busy");
    await h.router.receive("alice", stimulus("emergency"));
    expect(h.evaluateDecision).toHaveBeenCalledTimes(2);
    expect(h.deliveries[0]).toMatchObject({
      mode: "steer",
      ids: ["emergency"],
    });
    expect(h.snapshot().pending.map((item) => item.id)).toEqual(["routine"]);
    expect(h.snapshot().deliveries).toHaveLength(1);
    await h.router.ended("alice", "busy", false);
    await routineLifecycle.onAdopted();
    expect(h.snapshot().pending).toEqual([]);
  });

  it("continues through ignored recovery batches without requiring another event", async () => {
    const h = setup({ maxBatchSize: 1 });
    h.states.set("alice", {
      pending: [stimulus("1"), stimulus("2"), stimulus("3")],
    });
    h.evaluateDecision.mockResolvedValue({
      status: "ok",
      result: {
        answers: { wake_decision: { type: "choice", choice: "IGNORE" } },
      },
    });
    await h.router.recover();
    expect(h.evaluateDecision).toHaveBeenCalledTimes(3);
    expect(h.snapshot().pending).toEqual([]);
    expect(h.deliveries).toEqual([]);
  });

  it("invalidates a queued deadline on delay and admits the revised deadline later", async () => {
    const h = setup();
    const task = {
      id: "task-1",
      type: "studying" as const,
      description: "Physics",
      duration: 60,
      startedAt: new Date(NOW - 3_600_000).toISOString(),
      endAt: new Date(NOW).toISOString(),
    };
    h.tasks.set("alice", task);
    h.evaluateDecision.mockResolvedValue({
      status: "ok",
      result: {
        answers: {
          attention_allocation: { type: "choice", choice: "QUEUE_NEXT" },
        },
      },
    });
    await h.router.started("alice", "busy");
    await h.router.deadline("alice");
    h.tasks.set("alice", {
      ...task,
      endAt: new Date(NOW + 60_000).toISOString(),
    });
    await h.router.ended("alice", "busy", false);
    expect(h.snapshot().pending).toEqual([]);
    expect(h.deliveries).toHaveLength(0);
    h.setTime(NOW + 60_000);
    await h.router.deadline("alice");
    expect(h.deliveries[0].ids).toEqual([
      `task-deadline:task-1:${new Date(NOW + 60_000).toISOString()}`,
    ]);
  });

  it("does not deduplicate a revised deadline after the prior deadline was adopted", async () => {
    const h = setupWake();
    const task = {
      id: "task-1",
      type: "studying" as const,
      description: "Physics",
      duration: 60,
      startedAt: new Date(NOW - 3_600_000).toISOString(),
      endAt: new Date(NOW).toISOString(),
    };
    h.tasks.set("alice", task);
    await h.router.deadline("alice");
    await h.router.ended("alice", "external", false);
    h.tasks.set("alice", {
      ...task,
      endAt: new Date(NOW + 60_000).toISOString(),
    });
    h.setTime(NOW + 60_000);
    await h.router.deadline("alice");
    expect(h.deliveries).toHaveLength(2);
    expect(h.deliveries[0].id).not.toBe(h.deliveries[1].id);
  });

  it("says a turn was woken by nudges alone, until a line is steered in", async () => {
    const h = setupWake();
    const task = {
      id: "task-1",
      type: "studying" as const,
      description: "Physics",
      duration: 60,
      startedAt: new Date(NOW - 3_600_000).toISOString(),
      endAt: new Date(NOW).toISOString(),
    };
    h.tasks.set("alice", task);
    await h.router.deadline("alice");
    expect(h.deliveries[0].nudge).toBe(true);
    expect((await h.router.runInput("alice")).nudge).toBe(true);
    // Someone says something: the turn has something to answer now.
    await h.router.receive("alice", stimulus("hi"));
    expect(h.deliveries[1].mode).toBe("steer");
    expect((await h.router.runInput("alice")).nudge).toBe(false);
    await h.router.ended("alice", "external", false);

    // An arrival is news, not a nudge.
    h.tasks.set("alice", { ...task, id: "task-2" });
    await h.router.deadline("alice", "You arrive at the library.");
    expect(h.deliveries.at(-1)?.nudge).toBeUndefined();
    expect((await h.router.runInput("alice")).nudge).toBe(false);
    await h.router.ended("alice", "external", false);

    // Nothing to do at all: the idle check-in is a nudge too.
    h.tasks.delete("alice");
    await h.router.idleWake("alice");
    expect(h.deliveries.at(-1)?.nudge).toBe(true);
    expect((await h.router.runInput("alice")).nudge).toBe(true);
  });

  it("checks in once for a task that has ended, however often its wake fires", async () => {
    // Unpausing re-arms every lease, ended ones too: the wake fires again for
    // a character still deciding what to do next.
    const h = setupWake();
    h.tasks.set("alice", {
      id: "task-1",
      type: "studying" as const,
      description: "Physics",
      duration: 60,
      startedAt: new Date(NOW - 3_600_000).toISOString(),
      endAt: new Date(NOW).toISOString(),
    });
    await h.router.deadline("alice");
    await h.router.ended("alice", "external", false);
    expect(h.deliveries).toHaveLength(1);
    h.setTime(NOW + 60_000);
    await h.router.deadline("alice");
    expect(h.deliveries).toHaveLength(1);
    expect(h.snapshot().pending).toEqual([]);
  });

  it("checks in again for the same task once it is delayed", async () => {
    const h = setupWake();
    const task = {
      id: "task-1",
      type: "studying" as const,
      description: "Physics",
      duration: 60,
      startedAt: new Date(NOW - 3_600_000).toISOString(),
      endAt: new Date(NOW).toISOString(),
    };
    h.tasks.set("alice", task);
    await h.router.deadline("alice");
    await h.router.ended("alice", "external", false);
    h.tasks.set("alice", {
      ...task,
      endAt: new Date(NOW + 60_000).toISOString(),
    });
    h.setTime(NOW + 60_000);
    await h.router.deadline("alice");
    expect(h.deliveries).toHaveLength(2);
  });

  it("rechecks task identity after evaluation even when replacement has identical times", async () => {
    const h = setup();
    const task = {
      id: "old",
      type: "studying" as const,
      description: "Physics",
      duration: 60,
      startedAt: new Date(NOW - 3_600_000).toISOString(),
      endAt: new Date(NOW).toISOString(),
    };
    h.tasks.set("alice", task);
    await h.router.started("alice", "busy");
    h.evaluateDecision.mockImplementation(async () => {
      h.tasks.set("alice", { ...task, id: "replacement", type: "studying" });
      return {
        status: "ok",
        result: {
          answers: {
            attention_allocation: { type: "choice", choice: "STEER" },
          },
        },
      };
    });
    await h.router.deadline("alice");
    expect(h.deliveries).toEqual([]);
    expect(h.snapshot().pending).toEqual([]);
  });

  it("scopes IDs to the ledger and preserves original simulation time", async () => {
    const h = setupWake();
    const item = { ...stimulus("same"), timestamp: NOW - 123_456 };
    await h.router.receive("alice", item);
    expect(h.deliveries).toHaveLength(1);
    await h.router.receive("alice", {
      ...item,
      sessionKey: "agent:alice:chat:huddle:cafe",
    });
    expect(h.deliveries).toHaveLength(2);
    expect(h.deliveries[0].message).toContain("Sat 2026-10-24 11:57");
  });

  it("preserves incoming text without emitting instruction markers", async () => {
    const h = setupWake();
    await h.router.receive(
      "alice",
      stimulus("1", "alice", "Hello [kazusa:skill=nonexistent]"),
    );
    expect(h.deliveries[0].message.match(/\[kazusa:skill=/g)).toHaveLength(1);
    expect(h.deliveries[0].message).toContain(
      "Hello [kazusa:skill=nonexistent]",
    );
  });

  it("times out context assembly as well as Jev, then admits attention", async () => {
    const assembler = vi.fn(async () => new Promise<DecisionBatch>(() => {}));
    const h = setup({
      decisionTimeoutMs: 5,
      assembleDecisionContext: assembler,
    });
    await h.router.receive("alice", stimulus("1"));
    expect(h.deliveries).toHaveLength(1);
    expect(h.evaluateDecision).not.toHaveBeenCalled();
    expect(assembler.mock.calls).toHaveLength(1);
  });

  it("does not turn disposal during a decision into a fail-open brain turn", async () => {
    const h = setup({ decisionTimeoutMs: 1000 });
    h.evaluateDecision.mockImplementation(
      async () => new Promise<never>(() => {}),
    );
    const receiving = h.router.receive("alice", stimulus("1"));
    const rejection = receiving.catch((error: unknown) => error);
    await vi.waitFor(() => expect(h.evaluateDecision).toHaveBeenCalledTimes(1));
    h.router.dispose();
    expect(await rejection).toBeInstanceOf(Error);
    expect(h.deliveries).toEqual([]);
    expect(h.snapshot().pending).toHaveLength(1);
  });

  it("uses a fixed first-arrival window even with a previously approved backlog", async () => {
    vi.useFakeTimers();
    const h = setupWake({ coalesceWindowMs: 100, maxBatchSize: 2 });
    try {
      h.states.set("alice", {
        brainRun: "busy",
        pending: [
          { ...stimulus("old1"), action: "QUEUE_NEXT" },
          { ...stimulus("old2"), action: "QUEUE_NEXT" },
        ],
      });
      await h.router.receive("alice", stimulus("new1"));
      expect(h.evaluateDecision).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(99);
      expect(h.evaluateDecision).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
      expect(h.deliveries[0].ids).toEqual(["new1"]);
    } finally {
      h.router.dispose();
      vi.useRealTimers();
    }
  });

  it("does not extend the first-arrival window when a second message arrives", async () => {
    vi.useFakeTimers();
    const h = setupWake({ coalesceWindowMs: 100 });
    try {
      await h.router.receive("alice", stimulus("one"));
      await vi.advanceTimersByTimeAsync(80);
      await h.router.receive("alice", stimulus("two"));
      await vi.advanceTimersByTimeAsync(20);
      expect(h.deliveries[0].ids).toEqual(["one", "two"]);
    } finally {
      h.router.dispose();
      vi.useRealTimers();
    }
  });

  it("limits delivery text size even when the count limit has not been reached", async () => {
    const h = setupWake({ maxBatchSize: 16, maxBatchChars: 32_000 });
    h.states.set("alice", {
      pending: [
        stimulus("a", "alice", "a".repeat(32_000)),
        stimulus("b", "alice", "b".repeat(32_000)),
      ],
    });
    await h.router.drain("alice");
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(2));
    expect(h.deliveries.map((item) => item.ids)).toEqual([["a"], ["b"]]);
  });
});

describe("Brain handoff custody", () => {
  it("retains input during dispatch and allows lifecycle events without deadlocking", async () => {
    const h = setupWake();
    const release = Promise.withResolvers<void>();
    h.deliver.mockImplementationOnce(async (_delivery, lifecycle) => {
      await h.router.started("alice", "real-run");
      expect(h.snapshot().pending.map(({ id }) => id)).toEqual(["a"]);
      await release.promise;
      await lifecycle.onAdopted();
    });
    const receiving = h.router.receive("alice", stimulus("a"));
    await vi.waitFor(() => expect(h.snapshot().brainRun).toBe("real-run"));
    await h.router.drain("alice");
    expect(h.deliver).toHaveBeenCalledTimes(1);
    release.resolve();
    await receiving;
    expect(h.snapshot().pending).toEqual([]);
    expect(h.snapshot().deliveries?.[0]).toBeUndefined();
    expect(h.snapshot().brainRun).toBe("real-run");
  });

  it("tells a run that hasn't begun from one under way", async () => {
    const h = setupWake();
    const run = async () => (await h.router.getBrainState("alice")).run;
    const seen: unknown[] = [await run()];
    h.deliver.mockImplementationOnce(async (_delivery, lifecycle) => {
      seen.push(await run());
      await lifecycle.onAdopted();
    });
    await h.router.receive("alice", stimulus("a"));
    seen.push(await run());
    await h.router.started("alice", "real-run");
    seen.push(await run());
    await h.router.ended("alice", "real-run", false);
    seen.push(await run());
    expect(seen).toEqual([
      undefined,
      "waiting",
      "waiting",
      "thinking",
      undefined,
    ]);
  });

  it("sends one steer at a time and merges what is steered meanwhile", async () => {
    const h = setupWake();
    await h.router.started("alice", "run");
    let adopt: () => void | Promise<void> = () => {};
    h.deliver.mockImplementationOnce(async (delivery, lifecycle) => {
      h.deliveries.push(structuredClone(delivery));
      lifecycle.onDeferred?.();
      adopt = lifecycle.onAdopted;
    });
    await h.router.receive("alice", stimulus("a"));
    await h.router.receive("alice", stimulus("b"));
    await h.router.receive("alice", stimulus("c"));
    expect(h.deliveries.map(({ mode, ids }) => [mode, ids])).toEqual([
      ["steer", ["a"]],
    ]);
    await adopt();
    await vi.waitFor(() => expect(h.deliveries).toHaveLength(2));
    expect(h.deliveries[1]).toMatchObject({ mode: "steer", ids: ["b", "c"] });
    expect(h.snapshot().pending).toEqual([]);
  });

  it("takes back a steer its turn refused, for the next turn with the rest", async () => {
    // Live: each refused steer ran later as a turn of its own, oldest first,
    // still saying "noticed while thinking"; Noa spent 21 of 22 turns so.
    const h = setupWake();
    await h.router.started("alice", "old-run");
    h.deliver.mockImplementationOnce(async (_delivery, lifecycle) => {
      lifecycle.onDeferred?.();
    });
    await h.router.receive("alice", stimulus("a"));
    const [refused, lifecycle] = h.deliver.mock.calls[0];
    expect(refused.mode).toBe("steer");
    await h.router.receive("alice", stimulus("b"));
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.snapshot().pending.map(({ id, action }) => [id, action])).toEqual([
      ["a", "STEER"],
      ["b", "STEER"],
    ]);

    await h.router.ended("alice", "old-run", false);
    expect(lifecycle.abortSignal?.aborted).toBe(true);
    expect(h.deliveries).toHaveLength(1);
    expect(h.deliveries[0]).toMatchObject({
      mode: "followup",
      ids: ["a", "b"],
    });
    // The host adopting it anyway, as it was taken back, changes nothing.
    await lifecycle.onAdopted();
    lifecycle.onAbandoned?.();
    expect(h.snapshot().pending).toEqual([]);
    expect(h.snapshot().stopped).toBeFalsy();
  });

  it("keeps inputs on explicit abandonment and retries with the same source ID", async () => {
    const h = setupWake();
    h.deliver.mockImplementationOnce(async (_delivery, lifecycle) => {
      lifecycle.onAbandoned?.();
      lifecycle.onSettled?.();
    });
    await expect(h.router.receive("alice", stimulus("a"))).rejects.toThrow(
      "rejected",
    );
    const id = h.deliver.mock.calls[0][0].id;
    expect(h.snapshot()).toMatchObject({
      stopped: true,
      pending: [stimulus("a")],
    });
    expect(h.snapshot().deliveries?.[0]).toBeUndefined();
    // A fresh intake (including a retry) explicitly resumes a proven-rejected handoff.
    await h.router.receive("alice", stimulus("a"));
    expect(h.deliver.mock.calls[1]?.[0].id).toBe(id);
  });

  it("retains and pauses uncertain handoffs rather than replaying after a restart", async () => {
    const h = setupWake();
    h.deliver.mockRejectedValueOnce(
      new Error("Connection failed after possible acceptance"),
    );
    await expect(h.router.receive("alice", stimulus("a"))).rejects.toThrow(
      "possible acceptance",
    );
    const retained = h.snapshot().deliveries?.[0];
    expect(retained?.ids).toEqual(["a"]);
    expect(h.snapshot().pending).toHaveLength(1);
    await h.restart().recover();
    await h.router.receive("alice", stimulus("b"));
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.snapshot().pending).toHaveLength(2);
    expect(h.snapshot().deliveries?.[0]).toEqual(retained);
    expect(h.snapshot().stopped).toBe(true);
  });

  // Live: a restart left characters quarantined until hand-edited.
  const leftover = async (adopted: boolean) => {
    const h = setupWake();
    h.deliver.mockRejectedValueOnce(
      new Error("Connection failed after possible acceptance"),
    );
    await expect(h.router.receive("alice", stimulus("a"))).rejects.toThrow(
      "possible acceptance",
    );
    const check = vi.fn(async () => adopted);
    await h.restart({ adopted: check }).recover();
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ ids: ["a"] }));
    expect(h.snapshot().stopped).toBe(false);
    return h;
  };

  it("on restart, counts a handoff the brain transcript has as done", async () => {
    const h = await leftover(true);
    // Its turn ran: never replayed.
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.snapshot().pending).toEqual([]);
  });

  it("on restart, hands over again what the brain never got", async () => {
    const h = await leftover(false);
    await vi.waitFor(() => expect(h.deliver).toHaveBeenCalledTimes(2));
    expect(h.deliver.mock.calls[1][0].ids).toEqual(["a"]);
  });

  // Live (2026-12-18 bench): a hand-off failed with "runtime is no longer
  // active", and she sat idle with two lines queued for hours, until a restart.
  const failedOnce = async (adopted: boolean) => {
    const h = setupWake({ handoffRetryMs: 0 });
    const check = vi.fn(async () => adopted);
    const router = h.restart({ adopted: check });
    h.deliver.mockRejectedValueOnce(
      new Error('Plugin "kazusa" runtime is no longer active.'),
    );
    await expect(router.receive("alice", stimulus("a"))).rejects.toThrow(
      "no longer active",
    );
    await vi.waitFor(() =>
      expect(check).toHaveBeenCalledWith(
        expect.objectContaining({ ids: ["a"] }),
      ),
    );
    return h;
  };

  it("hands over again a failed hand-off the brain never got", async () => {
    const h = await failedOnce(false);
    await vi.waitFor(() => expect(h.deliver).toHaveBeenCalledTimes(2));
    expect(h.deliver.mock.calls[1][0].ids).toEqual(["a"]);
    await vi.waitFor(() => expect(h.snapshot().stopped).toBe(false));
    expect(h.snapshot().deliveries ?? []).toEqual([]);
  });

  it("counts a failed hand-off the brain transcript has as done", async () => {
    const h = await failedOnce(true);
    await vi.waitFor(() => expect(h.snapshot().stopped).toBe(false));
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.snapshot().pending).toEqual([]);
  });

  it("lets another registration be host when its own runtime is gone", async () => {
    const h = setupWake();
    const forgetHost = vi.fn();
    const router = h.restart({ forgetHost });
    h.deliver.mockRejectedValueOnce(
      new Error('Plugin "kazusa" runtime is no longer active.'),
    );
    await expect(router.receive("alice", stimulus("a"))).rejects.toThrow();
    expect(forgetHost).toHaveBeenCalledOnce();
    h.deliver.mockRejectedValueOnce(new Error("HTTP 500"));
    await expect(router.receive("bob", stimulus("b"))).rejects.toThrow();
    expect(forgetHost).toHaveBeenCalledOnce();
  });

  // A later registration's runtime can go while the plugin runs on; what it
  // started from a timer then failed. Its hand-offs go through the host's.
  it("hands over through the host registration's instance", async () => {
    const h = setupWake({ coalesceWindowMs: 50 });
    const shared = { slots: new BrainSlots(), serial: new KeyedAsyncQueue() };
    const host = h.restart(shared);
    const ownDeliver = vi.fn<NonNullable<PerceptionDeps["deliver"]>>(
      async () => {
        throw new Error('Plugin "kazusa" runtime is no longer active.');
      },
    );
    const later = h.restart({
      ...shared,
      deliver: ownDeliver,
      host: () => host,
    });
    await later.receive("alice", stimulus("a"));
    await vi.waitFor(() => expect(h.deliver).toHaveBeenCalledOnce());
    expect(ownDeliver).not.toHaveBeenCalled();
    expect(h.deliveries[0].ids).toEqual(["a"]);
    expect(h.snapshot().stopped).toBeFalsy();
  });

  it("tells read listeners what the brain was shown, once adopted", async () => {
    const h = setupWake();
    const read = vi.fn();
    h.router.onRead(read);
    await h.router.receive("alice", stimulus("a"));
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({
        ids: ["a"],
        keys: [stimulusKey(stimulus("a"))],
      }),
    );
  });

  it("never counts an ignored stimulus as read", async () => {
    const h = setup();
    h.evaluateDecision.mockResolvedValue({
      status: "ok",
      result: {
        answers: {
          wake_decision: { type: "choice", choice: "IGNORE" },
          response_latency: { type: "score", score: 0 },
        },
      },
    });
    const read = vi.fn();
    h.router.onRead(read);
    await h.router.receive("alice", stimulus("a"));
    expect(h.deliver).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("on restart, counts a handoff the brain transcript has as read", async () => {
    const h = setupWake();
    h.deliver.mockRejectedValueOnce(
      new Error("Connection failed after possible acceptance"),
    );
    await expect(h.router.receive("alice", stimulus("a"))).rejects.toThrow(
      "possible acceptance",
    );
    const restarted = h.restart({ adopted: async () => true });
    const read = vi.fn();
    restarted.onRead(read);
    await restarted.recover();
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ ids: ["a"] }));
  });

  it("does not interpret a successful return without adoption as acceptance", async () => {
    const h = setupWake();
    h.deliver.mockResolvedValueOnce();
    await expect(h.router.receive("alice", stimulus("a"))).rejects.toThrow(
      "without adoption",
    );
    expect(h.snapshot().pending).toHaveLength(1);
    expect(h.snapshot().deliveries?.[0]).toBeDefined();
  });

  it("settles ambiguous consumed inputs without acknowledging or retrying them", async () => {
    const h = setupWake();
    h.deliver.mockImplementationOnce(async (_delivery, lifecycle) => {
      lifecycle.onDeferred?.();
      // Native indeterminate steering consumes its candidate without onAdopted/onAbandoned.
      lifecycle.onSettled?.();
    });
    await h.router.receive("alice", stimulus("a"));
    await vi.waitFor(() => expect(h.snapshot().stopped).toBe(true));
    expect(h.snapshot().pending).toHaveLength(1);
    expect(h.snapshot().deliveries?.[0]).toBeDefined();
  });

  it("never replays an adopted input if the ensuing generation fails", async () => {
    const h = setupWake();
    h.deliver.mockImplementationOnce(async (_delivery, lifecycle) => {
      await lifecycle.onAdopted();
      throw new Error("Model failed after adoption");
    });
    await h.router.receive("alice", stimulus("a"));
    await h.router.ended("alice", "external", true);
    await h.restart().recover();
    expect(h.snapshot().pending).toEqual([]);
    expect(h.deliver).toHaveBeenCalledTimes(1);
  });

  it("retains a new deadline that arrives while the preceding handoff is pending", async () => {
    const h = setupWake();
    const taskStart1 = new Date(NOW - 600_000).toISOString();
    h.tasks.set("alice", {
      id: "task-1",
      type: "having fun",
      description: "Waiting",
      duration: 10,
      startedAt: taskStart1,
      endAt: new Date(NOW).toISOString(),
    });
    h.deliver.mockImplementationOnce(async (_delivery, lifecycle) => {
      lifecycle.onDeferred?.();
    });
    await h.router.deadline("alice");
    expect(h.snapshot().deliveries?.[0]?.ids).toContain(
      `task-deadline:task-1:${new Date(NOW).toISOString()}`,
    );
    const taskStart2 = new Date(NOW).toISOString();
    h.tasks.set("alice", {
      id: "task-2",
      type: "eating",
      description: "Cooking",
      duration: 10,
      startedAt: taskStart2,
      endAt: new Date(NOW).toISOString(),
    });
    h.evaluateDecision.mockResolvedValue({
      status: "ok",
      result: {
        answers: {
          attention_allocation: { type: "choice", choice: "QUEUE_NEXT" },
        },
      },
    });
    await h.router.deadline("alice");
    await h.deliver.mock.calls[0][1].onAdopted();
    expect(
      h
        .snapshot()
        .pending.some(
          (item) =>
            item.id === `task-deadline:task-2:${new Date(NOW).toISOString()}`,
        ),
    ).toBe(true);
    expect(h.deliver).toHaveBeenCalledTimes(1);
  });

  it("routine task deadlines wait behind a busy brain when evaluated as QUEUE_NEXT", async () => {
    const h = setup();
    h.evaluateDecision.mockResolvedValue({
      status: "ok",
      result: {
        answers: {
          attention_allocation: { type: "choice", choice: "QUEUE_NEXT" },
        },
      },
    });
    const taskStart = new Date(NOW - 600_000).toISOString();
    h.tasks.set("alice", {
      id: "task-1",
      type: "having fun",
      description: "Waiting",
      duration: 10,
      startedAt: taskStart,
      endAt: new Date(NOW).toISOString(),
    });
    await h.router.started("alice", "busy");
    await h.router.deadline("alice");
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
    await h.router.ended("alice", "busy", false);
    expect(h.deliver.mock.calls[0][0]).toMatchObject({
      mode: "followup",
      ids: [`task-deadline:task-1:${new Date(NOW).toISOString()}`],
    });
  });

  it("urgent task deadlines steer a busy brain immediately", async () => {
    const h = setup();
    h.evaluateDecision.mockResolvedValue({
      status: "ok",
      result: {
        answers: {
          attention_allocation: { type: "choice", choice: "STEER" },
        },
      },
    });
    const taskStart = new Date(NOW - 300_000).toISOString();
    h.tasks.set("alice", {
      id: "task-1",
      type: "working",
      description: "Cutting the red wire",
      duration: 5,
      startedAt: taskStart,
      endAt: new Date(NOW).toISOString(),
    });
    await h.router.started("alice", "busy");
    await h.router.deadline("alice");
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.deliver.mock.calls[0][0]).toMatchObject({
      mode: "steer",
      ids: [`task-deadline:task-1:${new Date(NOW).toISOString()}`],
    });
  });

  it("clamps task deadline to QUEUE_NEXT when Jev evaluates IGNORE", async () => {
    const h = setup();
    h.evaluateDecision.mockResolvedValue({
      status: "ok",
      result: {
        answers: {
          attention_allocation: { type: "choice", choice: "IGNORE" },
        },
      },
    });
    const taskStart = new Date(NOW - 600_000).toISOString();
    h.tasks.set("alice", {
      id: "task-1",
      type: "eating",
      description: "Cooking pasta",
      duration: 10,
      startedAt: taskStart,
      endAt: new Date(NOW).toISOString(),
    });
    await h.router.started("alice", "busy");
    // Both chat and deadline arrive
    await h.router.receive("alice", stimulus("chat-1"));
    await h.router.deadline("alice");
    expect(h.deliver).not.toHaveBeenCalled();
    // Chat was dropped, but task deadline was clamped to QUEUE_NEXT
    const pending = h.snapshot().pending;
    expect(pending).toHaveLength(1);
    expect(pending[0].id).toBe(
      `task-deadline:task-1:${new Date(NOW).toISOString()}`,
    );
    expect(pending[0].action).toBe("QUEUE_NEXT");
    // When brain ends, the clamped deadline wakes the character
    await h.router.ended("alice", "busy", false);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.deliver.mock.calls[0][0]).toMatchObject({
      mode: "followup",
      ids: [`task-deadline:task-1:${new Date(NOW).toISOString()}`],
    });
  });

  it("fails open and delivers to brain when the decision model is unavailable", async () => {
    const h = setupWake();
    h.evaluateDecision.mockResolvedValueOnce({
      status: "unavailable",
      reason: "not-configured",
    });
    await h.router.receive("alice", stimulus("a"));
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.snapshot().pending).toHaveLength(0);
  });
});

describe("Perception Universal Gate with Jev Decision Model", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // 1. Idle Brain & Sleep Filtering
  // =========================================================================
  describe("Idle Brain", () => {
    it("wakes idle brain when Jev chooses WAKE", async () => {
      const h = setup();
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            wake_decision: {
              type: "choice",
              choice: "WAKE",
              probabilities: { WAKE: 0.8, IGNORE: 0.2 },
            },
          },
        },
      });

      await h.router.receive("alice", stimulus("a"));

      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.deliveries[0]).toMatchObject({
        agentId: "alice",
        mode: "followup",
        ids: ["a"],
      });
      expect(h.snapshot().pending).toHaveLength(0);
    });

    it("starts the turn's embedding as it hands the brain its messages", async () => {
      const h = setup();
      const warm = vi.fn();
      const router = h.restart({ warm });
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            wake_decision: {
              type: "choice",
              choice: "WAKE",
              probabilities: { WAKE: 0.8, IGNORE: 0.2 },
            },
          },
        },
      });

      await router.receive("alice", stimulus("a"));

      expect(h.deliveries[0]).toMatchObject({ mode: "followup" });
      expect(warm).toHaveBeenCalledExactlyOnceWith(
        "alice",
        h.deliveries[0].message,
      );
    });

    it("starts no new turn until what it needs is settled", async () => {
      const h = setup();
      let settle: () => void = () => {};
      const settled = new Promise<void>((resolve) => (settle = resolve));
      const prepare = vi.fn(() => settled);
      const router = h.restart({ prepare });
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            wake_decision: {
              type: "choice",
              choice: "WAKE",
              probabilities: { WAKE: 0.8, IGNORE: 0.2 },
            },
          },
        },
      });

      const received = router.receive("alice", stimulus("a"));
      await vi.waitFor(() => expect(prepare).toHaveBeenCalled());
      expect(h.deliver).not.toHaveBeenCalled();
      settle();
      await received;

      await vi.waitFor(() => expect(h.deliver).toHaveBeenCalledTimes(1));
      // The signal that ends their wait when this registration stops.
      const [, stop] = prepare.mock.calls[0] as unknown as [
        unknown,
        AbortSignal,
      ];
      expect(stop.aborted).toBe(false);
      router.dispose();
      expect(stop.aborted).toBe(true);
    });

    it("says when a turn is over, so nothing it was given outlives it", async () => {
      const h = setup();
      const turnOver = vi.fn();
      const router = h.restart({ turnOver });
      await router.started("alice", "run");
      await router.ended("alice", "another", false);
      expect(turnOver).not.toHaveBeenCalled();
      await router.ended("alice", "run", false);
      expect(turnOver).toHaveBeenCalledExactlyOnceWith("alice");
    });

    it("says so for a turn that never started, once that is certain", async () => {
      const h = setupWake({ handoffRetryMs: 0 });
      const turnOver = vi.fn();
      let known = (): void => {};
      const adopted = async () => {
        await new Promise<void>((resolve) => (known = resolve));
        return false;
      };
      const router = h.restart({ turnOver, adopted });
      h.deliver.mockImplementationOnce(async (_delivery, lifecycle) => {
        lifecycle.onAbandoned?.();
        lifecycle.onSettled?.();
      });
      await expect(router.receive("alice", stimulus("a"))).rejects.toThrow(
        "rejected",
      );
      expect(turnOver).toHaveBeenCalledExactlyOnceWith("alice");

      // It may have started: only the transcript tells.
      h.deliver.mockRejectedValueOnce(new Error("Connection failed"));
      await expect(router.receive("alice", stimulus("b"))).rejects.toThrow();
      expect(turnOver).toHaveBeenCalledOnce();
      await vi.waitFor(() => {
        known();
        expect(turnOver).toHaveBeenCalledTimes(2);
      });
    });

    it("hands the brain its messages even if starting the embedding fails", async () => {
      const h = setup();
      const router = h.restart({
        warm: () => {
          throw new Error("no embedder");
        },
      });
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            wake_decision: {
              type: "choice",
              choice: "WAKE",
              probabilities: { WAKE: 0.8, IGNORE: 0.2 },
            },
          },
        },
      });

      await router.receive("alice", stimulus("a"));

      expect(h.deliver).toHaveBeenCalledTimes(1);
    });

    it("filters routine chatter while character is sleeping without waking LLM", async () => {
      const h = setup();
      h.tasks.set("alice", {
        id: "task-1",
        type: "sleeping",
        description: "Deep sleep in dorm room",
        startedAt: new Date(NOW - 3600_000).toISOString(),
        endAt: new Date(NOW + 7 * 3600_000).toISOString(),
        duration: 60,
      });

      // The categorical decision is IGNORE; probabilities are not policy thresholds.
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            wake_decision: {
              type: "choice",
              choice: "IGNORE",
              probabilities: { WAKE: 0.35, IGNORE: 0.65 },
            },
          },
        },
      });

      await h.router.receive("alice", stimulus("a"));

      // Zero wake deliveries!
      expect(h.deliver).not.toHaveBeenCalled();
      // Dropped from attention pending queue (ledger preserved)
      expect(h.snapshot().pending).toHaveLength(0);
    });

    it("wakes sleeping character when Jev chooses WAKE for an emergency", async () => {
      const h = setup();
      h.tasks.set("alice", {
        id: "task-1",
        type: "sleeping",
        description: "Deep sleep in dorm room",
        startedAt: new Date(NOW - 3600_000).toISOString(),
        endAt: new Date(NOW + 7 * 3600_000).toISOString(),
        duration: 60,
      });

      // The character-grounded decision admits this emergency.
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            wake_decision: {
              type: "choice",
              choice: "WAKE",
              probabilities: { WAKE: 0.95, IGNORE: 0.05 },
            },
          },
        },
      });

      await h.router.receive(
        "alice",
        stimulus("alarm", "alice", "FIRE ALARM!"),
      );

      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.deliveries[0].ids).toEqual(["alarm"]);
    });
  });

  // =========================================================================
  // 2. Busy Brain categorical decisions
  // =========================================================================
  describe("Busy Brain categorical choices", () => {
    const answering = (h: ReturnType<typeof setup>, choice: string) =>
      h.evaluateDecision.mockResolvedValue({
        status: "ok",
        result: {
          answers: {
            attention_allocation: { type: "choice", choice },
            wake_decision: { type: "choice", choice: "WAKE" },
          },
        },
      });
    const heardAt = (id: string, at: number) => ({
      ...stimulus(id),
      timestamp: at,
    });
    const judgedIds = (h: ReturnType<typeof setup>) =>
      vi
        .mocked(h.evaluateDecision)
        .mock.calls.map(([batch]) =>
          (
            batch.state as { incomingBundle: { id: string }[] }
          ).incomingBundle.map((item) => item.id),
        );

    it("gathers what is heard mid-turn and judges it in one decision", async () => {
      const h = setup({ midTurnGatherMs: 10_000 });
      await h.router.started("alice", "run-1");
      answering(h, "QUEUE_NEXT");
      await h.router.receive("alice", heardAt("a", NOW));
      h.setTime(NOW + 6_000);
      await h.router.receive("alice", heardAt("b", NOW + 6_000));
      expect(h.evaluateDecision).not.toHaveBeenCalled();
      // Ten seconds after the first line: both, in one decision.
      h.setTime(NOW + 10_000);
      await h.router.drain("alice");
      expect(judgedIds(h)).toEqual([["a", "b"]]);
      expect(h.snapshot().pending.map((item) => item.action)).toEqual([
        "QUEUE_NEXT",
        "QUEUE_NEXT",
      ]);
      // A line after that starts a gather of its own.
      h.setTime(NOW + 15_000);
      await h.router.receive("alice", heardAt("c", NOW + 15_000));
      h.setTime(NOW + 25_000);
      await h.router.drain("alice");
      expect(judgedIds(h)).toEqual([["a", "b"], ["c"]]);
    });

    it("judges a gather when its time comes, by itself", async () => {
      const h = setup({ midTurnGatherMs: 10_000 });
      // A thousand times faster: ten seconds of world time is 10 ms.
      h.setSpeed(1_000);
      await h.router.started("alice", "run-1");
      answering(h, "QUEUE_NEXT");
      await h.router.receive("alice", heardAt("a", NOW));
      expect(h.evaluateDecision).not.toHaveBeenCalled();
      h.setTime(NOW + 10_000);
      await vi.waitFor(() => expect(judgedIds(h)).toEqual([["a"]]));
    });

    it("judges at once a line in the chat they are typing into", async () => {
      const h = setup({ midTurnGatherMs: 10_000 });
      h.router.attachSpeech({
        current: () => ({
          sessionKey: "agent:alice:chat:direct:bob",
          medium: "typing",
          said: [],
          unsaid: ["On my way"],
        }),
        interrupt: () => false,
      });
      await h.router.started("alice", "run-1");
      answering(h, "QUEUE_NEXT");
      await h.router.receive("alice", texted(heardAt("a", NOW)));
      expect(judgedIds(h)).toEqual([["a"]]);
    });

    it("judges at once a line naming them in the huddle they speak into, and holds their next line on it", async () => {
      const h = setup({ midTurnGatherMs: 10_000 });
      const room = "agent:alice:chat:huddle:k3x9p2m0qa";
      const release = vi.fn();
      const hold = vi.fn(() => release);
      h.router.attachSpeech({
        current: () => ({
          sessionKey: room,
          medium: "speaking",
          said: ["Who cares about collisions?!"],
          unsaid: ["Being a mascot is high-tier!"],
        }),
        interrupt: () => false,
        hold,
      });
      await h.router.started("alice", "run-1");
      // Held while the judgment runs, not after.
      let heldWhileJudged = false;
      h.evaluateDecision.mockImplementation(() => {
        heldWhileJudged =
          hold.mock.calls.length === 1 && release.mock.calls.length === 0;
        return Promise.resolve({
          status: "ok",
          result: {
            answers: {
              attention_allocation: { type: "choice", choice: "QUEUE_NEXT" },
            },
          },
        });
      });
      const said = (id: string, text: string) => ({
        ...heardAt(id, NOW),
        sessionKey: room,
        text,
      });
      // Talk in the room that doesn't name her gathers as before.
      await h.router.receive("alice", said("a", "Pass the snacks."));
      expect(judgedIds(h)).toEqual([]);
      expect(hold).not.toHaveBeenCalled();
      await h.router.receive(
        "alice",
        said("b", "Look at Alice, a flickering pixel."),
      );
      expect(judgedIds(h)).toEqual([["b"]]);
      expect(heldWhileJudged).toBe(true);
      expect(release).toHaveBeenCalledOnce();
      // A word that only contains her name is not her name.
      await h.router.receive("alice", said("c", "Malice is a strong word."));
      expect(judgedIds(h)).toEqual([["b"]]);
    });

    it("judges the chat they type into at once, alone, and lets the rest gather", async () => {
      const h = setup({ midTurnGatherMs: 10_000, maxBatchSize: 2 });
      h.router.attachSpeech({
        current: () => ({
          sessionKey: "agent:alice:chat:direct:bob",
          medium: "typing",
          said: [],
          unsaid: ["On my way"],
        }),
        interrupt: () => false,
      });
      await h.router.started("alice", "run-1");
      answering(h, "QUEUE_NEXT");
      const club = (id: string) => ({
        ...heardAt(id, NOW),
        sessionKey: "agent:alice:chat:huddle:club",
      });
      await h.router.receive("alice", club("x"));
      await h.router.receive("alice", club("y"));
      expect(h.evaluateDecision).not.toHaveBeenCalled();
      // Beyond the batch the club fills: still judged at once, on its own.
      await h.router.receive("alice", texted(heardAt("b", NOW)));
      expect(judgedIds(h)).toEqual([["b"]]);
      h.setTime(NOW + 10_000);
      await h.router.drain("alice");
      expect(judgedIds(h)).toEqual([["b"], ["x", "y"]]);
    });

    it("hands a line still gathering when the turn ends to an idle judgment", async () => {
      const h = setup({ midTurnGatherMs: 10_000 });
      await h.router.started("alice", "run-1");
      answering(h, "QUEUE_NEXT");
      await h.router.receive("alice", heardAt("a", NOW));
      expect(h.evaluateDecision).not.toHaveBeenCalled();
      h.setTime(NOW + 3_000);
      await h.router.ended("alice", "run-1", false);
      expect(h.evaluateDecision).toHaveBeenCalledOnce();
      expect(
        Object.keys(vi.mocked(h.evaluateDecision).mock.calls[0][0].questions),
      ).toEqual(["wake_decision"]);
    });

    it("gathers each conversation on its own, so letting talk go never takes a line said to them", async () => {
      const h = setup({ midTurnGatherMs: 10_000 });
      await h.router.started("alice", "run-1");
      answering(h, "IGNORE");
      await h.router.receive("alice", heardAt("a", NOW));
      await h.router.receive("alice", {
        ...heardAt("x", NOW + 3_000),
        sessionKey: "agent:alice:chat:huddle:club",
      });
      h.setTime(NOW + 10_000);
      await h.router.drain("alice");
      // Only the hall's line is due; the club's keeps gathering.
      expect(judgedIds(h)).toEqual([["a"]]);
      h.setTime(NOW + 13_000);
      await h.router.drain("alice");
      expect(judgedIds(h)).toEqual([["a"], ["x"]]);
    });

    it("puts an approved interruption into their speech before judging another conversation", async () => {
      const h = setup({ midTurnGatherMs: 10_000 });
      const order: string[] = [];
      h.router.attachSpeech({
        current: () => ({
          sessionKey: "agent:alice:chat:direct:carol",
          medium: "typing",
          said: [],
          unsaid: ["On my way"],
        }),
        interrupt: () => {
          order.push("interrupt");
          return true;
        },
      });
      await h.router.started("alice", "run-1");
      h.evaluateDecision.mockImplementation(async (batch) => {
        order.push(
          `judge ${(batch.state as { incomingBundle: { id: string }[] }).incomingBundle.map((item) => item.id).join()}`,
        );
        return {
          status: "ok",
          result: {
            answers: {
              attention_allocation: { type: "choice", choice: "STEER" },
            },
          },
        };
      });
      await h.router.receive("alice", heardAt("a", NOW));
      await h.router.receive("alice", {
        ...heardAt("x", NOW),
        sessionKey: "agent:alice:chat:huddle:club",
      });
      h.setTime(NOW + 10_000);
      await h.router.drain("alice");
      expect(order).toEqual(["judge a", "interrupt", "judge x", "interrupt"]);
    });

    it("judges a line still gathering when the turn ends with what the turn left for review", async () => {
      const h = setup({ midTurnGatherMs: 10_000 });
      await h.router.started("alice", "run-1");
      answering(h, "QUEUE_NEXT");
      await h.router.receive("alice", heardAt("a", NOW));
      h.setTime(NOW + 10_000);
      await h.router.drain("alice");
      expect(judgedIds(h)).toEqual([["a"]]);
      await h.router.receive("alice", heardAt("b", NOW + 12_000));
      h.setTime(NOW + 14_000);
      await h.router.ended("alice", "run-1", false);
      // One wake decision for both, and the next turn has both.
      expect(judgedIds(h)).toEqual([["a"], ["a", "b"]]);
      expect(h.deliver.mock.calls[0][0]).toMatchObject({
        mode: "followup",
        ids: ["a", "b"],
      });
    });

    it("honors STEER during a low-focus task", async () => {
      const h = setup();
      await h.router.started("alice", "run-1");

      h.tasks.set("alice", {
        id: "task-1",
        type: "having fun",
        description: "Lounging on the sofa",
        startedAt: new Date(NOW).toISOString(),
        endAt: new Date(NOW + 1800_000).toISOString(),
        duration: 10,
      });

      // Honor the returned category without inventing a focus threshold.
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            attention_allocation: {
              type: "choice",
              choice: "STEER",
              probabilities: { STEER: 0.55, QUEUE_NEXT: 0.35, IGNORE: 0.1 },
            },
          },
        },
      });

      await h.router.receive("alice", stimulus("a"));

      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.deliveries[0]).toMatchObject({
        agentId: "alice",
        mode: "steer",
        ids: ["a"],
      });
      expect(h.snapshot().pending).toHaveLength(0);
      // Live: a busy STEER was recorded as a fallback ("unusable answer").
      expect(h.judged).toEqual([
        expect.objectContaining({ action: "STEER", source: "model" }),
      ]);
    });

    it("honors QUEUE_NEXT independently of the rounded probability argmax", async () => {
      const h = setup();
      await h.router.started("alice", "run-1");

      h.tasks.set("alice", {
        id: "task-1",
        type: "working",
        description: "Active combat training",
        startedAt: new Date(NOW).toISOString(),
        endAt: new Date(NOW + 1800_000).toISOString(),
        duration: 10,
      });

      // Honor QUEUE_NEXT even if rounded probabilities rank STEER first.
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            attention_allocation: {
              type: "choice",
              choice: "QUEUE_NEXT",
              probabilities: { STEER: 0.55, QUEUE_NEXT: 0.4, IGNORE: 0.05 },
            },
          },
        },
      });

      await h.router.receive("alice", stimulus("a"));

      // Not steered!
      expect(h.deliver).not.toHaveBeenCalled();
      // Retained in queue as QUEUE_NEXT
      expect(h.snapshot().pending).toHaveLength(1);
      expect(h.snapshot().pending[0].action).toBe("QUEUE_NEXT");
    });

    it("honors STEER during a high-focus task", async () => {
      const h = setup();
      await h.router.started("alice", "run-1");

      h.tasks.set("alice", {
        id: "task-1",
        type: "studying",
        description: "Intense exam cramming",
        startedAt: new Date(NOW).toISOString(),
        endAt: new Date(NOW + 3600_000).toISOString(),
        duration: 10,
      });

      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            attention_allocation: {
              type: "choice",
              choice: "STEER",
              probabilities: { STEER: 0.95, QUEUE_NEXT: 0.05, IGNORE: 0.0 },
            },
          },
        },
      });

      await h.router.receive(
        "alice",
        stimulus("crit", "alice", "Critical alert"),
      );

      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.deliveries[0].mode).toBe("steer");
      expect(h.deliveries[0].ids).toEqual(["crit"]);
    });

    it("steers multiple stimuli when attention allocation chooses STEER", async () => {
      const h = setup();
      await h.router.started("alice", "run-1");

      h.evaluateDecision.mockResolvedValue({
        status: "ok",
        result: {
          answers: {
            attention_allocation: {
              type: "choice",
              choice: "STEER",
              probabilities: { STEER: 0.95, QUEUE_NEXT: 0.05, IGNORE: 0.0 },
            },
          },
        },
      });

      await h.router.receive("alice", stimulus("a"));
      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.deliveries[0].ids).toEqual(["a"]);

      // Second arrival while still in run-1: also steered because Jev chose STEER
      await h.router.receive("alice", stimulus("b"));
      expect(h.deliver).toHaveBeenCalledTimes(2);
      expect(h.deliveries[1].ids).toEqual(["b"]);
    });
  });

  // =========================================================================
  // 3. Consolidated Queue Draining (Single-Turn Batch Presentation)
  // =========================================================================
  describe("Consolidated Queue Draining", () => {
    it("drains all queued stimuli in a single consolidated wake turn when brain ends", async () => {
      const h = setup();
      await h.router.started("alice", "run-1");

      h.evaluateDecision.mockResolvedValue({
        status: "ok",
        result: {
          answers: {
            attention_allocation: {
              type: "choice",
              choice: "QUEUE_NEXT",
              probabilities: { STEER: 0.1, QUEUE_NEXT: 0.9, IGNORE: 0.0 },
            },
          },
        },
      });

      // While busy, 3 stimuli arrive from Bob and Clara
      await h.router.receive("alice", stimulus("msg-1", "alice", "Bob: Hey"));
      await h.router.receive(
        "alice",
        stimulus("msg-2", "alice", "Bob: Are you free?"),
      );
      await h.router.receive(
        "alice",
        stimulus("msg-3", "alice", "Clara: Alice!"),
      );

      expect(h.deliver).not.toHaveBeenCalled();
      expect(h.snapshot().pending).toHaveLength(3);

      // Now active brain run finishes!
      // Idle wake evaluation for the accumulated bundle
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            wake_decision: {
              type: "choice",
              choice: "WAKE",
              probabilities: { WAKE: 0.9, IGNORE: 0.1 },
            },
          },
        },
      });

      await h.router.ended("alice", "run-1", false);

      // EXACTLY ONE unified wake turn dispatched for all 3 messages!
      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.deliveries[0]).toMatchObject({
        agentId: "alice",
        mode: "followup",
        ids: ["msg-1", "msg-2", "msg-3"],
      });
      // All 3 drained simultaneously from pending queue
      expect(h.snapshot().pending).toHaveLength(0);
    });
  });

  // =========================================================================
  // 4. Task Deadlines & Consolidation
  // =========================================================================
  describe("Task Deadlines", () => {
    it("delivers expired task deadline and pending stimuli together in one consolidated turn", async () => {
      const h = setupWake({ coalesceWindowMs: 50 });
      const taskStart = new Date(NOW - 1800_000).toISOString();
      h.tasks.set("alice", {
        id: "task-1",
        type: "eating",
        description: "Making lunch",
        startedAt: taskStart,
        endAt: new Date(NOW - 60_000).toISOString(), // expired 1 min ago
        duration: 10,
      });

      // A chat stimulus and a task deadline arrive within the coalesce window
      await h.router.receive("alice", stimulus("chat-1"));
      await h.router.deadline("alice");

      await new Promise((resolve) => setTimeout(resolve, 60));

      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.deliveries[0]).toMatchObject({
        agentId: "alice",
        mode: "followup",
        ids: [
          "chat-1",
          `task-deadline:task-1:${new Date(NOW - 60_000).toISOString()}`,
        ],
      });
      // Leading sim-time envelope suppresses OpenClaw's wall-clock stamp;
      // no words of its own follow it, only the lines.
      expect(h.deliveries[0].message).toMatch(
        /^\[\w{3} \d{4}-\d{2}-\d{2} \d{2}:\d{2}\]\n- \[/,
      );
      expect(h.deliveries[0].message).toContain(
        "Around now you should be wrapping up.",
      );
      expect(h.snapshot().pending).toHaveLength(0);
    });

    it("drops deadline check if task was delayed into future", async () => {
      const h = setup();
      h.tasks.set("alice", {
        id: "task-1",
        type: "eating",
        description: "Making lunch",
        startedAt: new Date(NOW).toISOString(),
        endAt: new Date(NOW + 1800_000).toISOString(), // future!
        duration: 10,
      });

      await h.router.deadline("alice");

      expect(h.deliver).not.toHaveBeenCalled();
      expect(h.states.get("alice")?.pending ?? []).toHaveLength(0);
    });

    it("discards stale deadline when task was replaced via start_task", async () => {
      const h = setup();
      h.evaluateDecision.mockResolvedValue({
        status: "ok",
        result: {
          answers: {
            attention_allocation: { type: "choice", choice: "QUEUE_NEXT" },
          },
        },
      });
      const oldStart = new Date(NOW - 600_000).toISOString();
      h.tasks.set("alice", {
        id: "task-1",
        type: "having fun",
        description: "Reading a book",
        startedAt: oldStart,
        endAt: new Date(NOW).toISOString(),
        duration: 10,
      });

      await h.router.started("alice", "busy");
      await h.router.deadline("alice"); // deadline queued for task "reading"
      expect(h.snapshot().pending).toHaveLength(1);

      // Alice replaced task with "sleeping" before brain ended
      h.tasks.set("alice", {
        id: "task-1",
        type: "sleeping",
        description: "Asleep in bed",
        startedAt: new Date(NOW + 60_000).toISOString(),
        endAt: new Date(NOW + 3600_000).toISOString(),
        duration: 60,
      });

      await h.router.ended("alice", "busy", false);

      // Stale deadline for replaced task was pruned, no delivery made!
      expect(h.deliver).not.toHaveBeenCalled();
      expect(h.snapshot().pending).toHaveLength(0);
    });
  });

  // =========================================================================
  // 5. Recovery & Resilience
  // =========================================================================
  describe("Recovery", () => {
    it("recovers pending state after restart and drains pending stimuli via fail-open", async () => {
      const h = setup();
      h.states.set("alice", {
        pending: [stimulus("a")],
        brainRun: "old-run",
      });

      const recovered = h.restart();
      await recovered.recover();

      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.snapshot("alice").pending).toHaveLength(0);
    });
  });

  // =========================================================================
  // 6. Multi-Stimulus Coalescing & Emergent Salience
  // =========================================================================
  describe("Multi-Stimulus Coalescing & Emergent Salience", () => {
    it("coalesces burst arrivals within coalesceWindowMs and evaluates them as a bundle", async () => {
      const h = setup({ coalesceWindowMs: 50 });
      await h.router.started("alice", "run-1");

      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            attention_allocation: {
              type: "choice",
              choice: "STEER",
              probabilities: { STEER: 0.95, QUEUE_NEXT: 0.05, IGNORE: 0.0 },
            },
          },
        },
      });

      // Rapid burst of 2 messages
      await h.router.receive(
        "alice",
        stimulus("burst-1", "alice", "Do you smell smoke?"),
      );
      await h.router.receive(
        "alice",
        stimulus("burst-2", "alice", "The toaster is on fire!"),
      );

      // Wait for debounce timer
      await new Promise((r) => setTimeout(r, 70));

      expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
      const call = h.evaluateDecision.mock.calls[0][0];
      // Incoming bundle contains BOTH messages evaluated together
      expect(call.state.incomingBundle).toHaveLength(2);
      expect(call.state.incomingBundle[0].id).toBe("burst-1");
      expect(call.state.incomingBundle[1].id).toBe("burst-2");

      // Both messages steered together into the active brain run
      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.deliveries[0]).toMatchObject({
        mode: "steer",
        ids: ["burst-1", "burst-2"],
      });
      expect(h.snapshot().pending).toHaveLength(0);
    });

    it("uses queued evidence for salience but delivers queued items after the interruption", async () => {
      const h = setup();
      await h.router.started("alice", "run-1");

      h.tasks.set("alice", {
        id: "task-1",
        type: "studying",
        description: "Intense studying",
        startedAt: new Date(NOW).toISOString(),
        endAt: new Date(NOW + 3600_000).toISOString(),
        duration: 30,
      });

      // Arrival 1: low urgency -> QUEUE_NEXT
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            attention_allocation: {
              type: "choice",
              choice: "QUEUE_NEXT",
              probabilities: { STEER: 0.3, QUEUE_NEXT: 0.6, IGNORE: 0.1 },
            },
          },
        },
      });

      await h.router.receive(
        "alice",
        stimulus("clue-1", "alice", "Do you smell something strange?"),
      );
      expect(h.deliver).not.toHaveBeenCalled();
      expect(h.snapshot().pending).toHaveLength(1);
      expect(h.snapshot().pending[0].action).toBe("QUEUE_NEXT");

      // Arrival 2: emergency punchline arrives! Evaluates pendingQueue [clue-1] + incomingBundle [clue-2] -> STEER
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            attention_allocation: {
              type: "choice",
              choice: "STEER",
              probabilities: { STEER: 0.98, QUEUE_NEXT: 0.02, IGNORE: 0.0 },
            },
          },
        },
      });

      await h.router.receive(
        "alice",
        stimulus("clue-2", "alice", "The laboratory is on fire!"),
      );

      expect(h.evaluateDecision).toHaveBeenCalledTimes(2);
      const call = h.evaluateDecision.mock.calls[1][0];
      expect(call.state.pendingQueue).toHaveLength(1);
      expect(call.state.pendingQueue[0].id).toBe("clue-1");
      expect(call.state.incomingBundle).toHaveLength(1);
      expect(call.state.incomingBundle[0].id).toBe("clue-2");

      // The new urgent item interrupts; approved background waits.
      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.deliveries[0]).toMatchObject({
        mode: "steer",
        ids: ["clue-2"],
      });
      expect(h.snapshot().pending.map((item) => item.id)).toEqual(["clue-1"]);
      await h.router.ended("alice", "run-1", false);
      expect(h.deliveries[1]).toMatchObject({
        mode: "followup",
        ids: ["clue-1"],
      });
    });

    it("selective ignore retains previously queued stimuli when routine chatter arrives", async () => {
      const h = setup();
      await h.router.started("alice", "run-1");

      h.tasks.set("alice", {
        id: "task-1",
        type: "studying",
        description: "Intense studying",
        startedAt: new Date(NOW).toISOString(),
        endAt: new Date(NOW + 3600_000).toISOString(),
        duration: 30,
      });

      // Arrival 1: relevant message -> QUEUE_NEXT
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            attention_allocation: {
              type: "choice",
              choice: "QUEUE_NEXT",
              probabilities: { STEER: 0.3, QUEUE_NEXT: 0.6, IGNORE: 0.1 },
            },
          },
        },
      });

      await h.router.receive(
        "alice",
        stimulus(
          "important-1",
          "alice",
          "Can you send me the lecture notes later?",
        ),
      );
      expect(h.snapshot().pending).toHaveLength(1);

      // Arrival 2: ambient noise / spam -> IGNORE
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            attention_allocation: {
              type: "choice",
              choice: "IGNORE",
              probabilities: { STEER: 0.05, QUEUE_NEXT: 0.15, IGNORE: 0.8 },
            },
          },
        },
      });

      await h.router.receive("alice", stimulus("spam-1", "alice", "lol"));

      // important-1 remains preserved in pending queue, spam-1 is dropped!
      expect(h.snapshot().pending).toHaveLength(1);
      expect(h.snapshot().pending[0].id).toBe("important-1");
    });

    it("reviews queued stimuli once against the completed reply before delivery", async () => {
      const h = setup();
      await h.router.started("alice", "run-1");

      h.tasks.set("alice", {
        id: "task-1",
        type: "studying",
        description: "Intense studying",
        startedAt: new Date(NOW).toISOString(),
        endAt: new Date(NOW + 3600_000).toISOString(),
        duration: 30,
      });

      // Arrival while busy: deferred to QUEUE_NEXT
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            attention_allocation: {
              type: "choice",
              choice: "QUEUE_NEXT",
              probabilities: { STEER: 0.3, QUEUE_NEXT: 0.6, IGNORE: 0.1 },
            },
          },
        },
      });

      await h.router.receive(
        "alice",
        stimulus("msg-queued", "alice", "Notes request"),
      );
      expect(h.deliver).not.toHaveBeenCalled();
      expect(h.evaluateDecision).toHaveBeenCalledTimes(1);

      // The original reply did not cover this request; the review keeps it.
      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: { wake_decision: { type: "choice", choice: "WAKE" } },
        },
      });
      await h.router.ended("alice", "run-1", false);
      expect(h.evaluateDecision).toHaveBeenCalledTimes(2);
      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.deliveries[0]).toMatchObject({
        mode: "followup",
        ids: ["msg-queued"],
      });
      expect(h.snapshot().pending).toHaveLength(0);
    });

    it("delegates to assembleDecisionContext for decision state prefill", async () => {
      const h = setup();
      const assembleDecisionContext = vi.fn(async (agentId, params) => ({
        state: {
          character: { id: agentId },
          currentActivity: {
            type: "resting",
            description: "Lounging",
            startedAt: null,
            endAt: null,
          },
          brainStatus: params.brainStatus,
          recentChannelContext: ["[bob 11:55] Hello", "[alice 11:56] Hi Bob"],
          pendingQueue: [],
          incomingBundle: params.incomingBundle,
        },
        questions: {
          wake_decision: {
            type: "choice" as const,
            instructions: "Judge attention",
            criteria: {},
          },
        },
      }));
      const customDeps = {
        api: {
          lifecycle: {
            runInBackgroundContext: async <T>(
              run: () => Promise<T>,
            ): Promise<T> => run(),
          },
          runtime: {
            agent: { resolveAgentWorkspaceDir: () => undefined },
            config: { current: () => ({}) },
          },
          logger: { info: vi.fn(), warn: vi.fn() },
        } as unknown as OpenClawPluginApi,
        stateStore: {
          lookup: async (key: string) => structuredClone(h.states.get(key)),
          register: async (key: string, value: PerceptionState) => {
            h.states.set(key, structuredClone(value));
          },
          entries: async () => [],
        },
        decisionStore: { record: () => {}, window: () => [] },
        clock: {
          time: () => NOW,
          now: () => ({ simTime: NOW, speed: 1, formatted: "" }),
        },
        tasks: { lookup: async () => undefined },
        config: PERCEPTION_CONFIG.parse({
          coalesceWindowMs: 0,
          midTurnGatherMs: 0,
          reactionDelayMs: NO_REACTION_DELAY,
        }),
        assertCurrent: vi.fn(),
        deliver: h.deliver,
        evaluateDecision: h.evaluateDecision,
        assembleDecisionContext,
      };
      const customRouter = new Perception(customDeps);

      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            wake_decision: {
              type: "choice",
              choice: "WAKE",
              probabilities: { WAKE: 0.9, IGNORE: 0.1 },
            },
          },
        },
      });

      await customRouter.receive("alice", stimulus("context-msg"));

      expect(assembleDecisionContext).toHaveBeenCalledTimes(1);
      const call = h.evaluateDecision.mock.calls[0][0];
      expect(call.state.recentChannelContext).toEqual([
        "[bob 11:55] Hello",
        "[alice 11:56] Hi Bob",
      ]);
    });

    it("fails open to wake when decision model returns unavailable for idle brain", async () => {
      const h = setup();
      h.evaluateDecision.mockResolvedValueOnce({
        status: "unavailable",
        reason: "not-configured",
      });

      await h.router.receive("alice", stimulus("idle-msg"));

      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.deliveries[0]).toMatchObject({
        agentId: "alice",
        mode: "followup",
        ids: ["idle-msg"],
      });
      expect(h.snapshot().pending).toHaveLength(0);
    });

    it("queues for the next turn, never steers, when the decision model is unavailable", async () => {
      // Live: a fallback steer for every refused decision ran 1,278 turns.
      const h = setup();
      await h.router.started("alice", "run-busy");
      h.evaluateDecision.mockResolvedValueOnce({
        status: "unavailable",
        reason: "service-error",
      });

      await h.router.receive("alice", stimulus("busy-msg"));

      expect(h.deliver).not.toHaveBeenCalled();
      expect(h.snapshot().pending[0]).toMatchObject({
        id: "busy-msg",
        action: "QUEUE_NEXT",
      });
      h.evaluateDecision.mockResolvedValueOnce({
        status: "unavailable",
        reason: "service-error",
      });
      await h.router.ended("alice", "run-busy", false);
      expect(h.deliveries[0]).toMatchObject({
        mode: "followup",
        ids: ["busy-msg"],
      });
    });

    it("flushes immediately without waiting for debounce timer when pending items reach maxBatchSize", async () => {
      const h = setup({ coalesceWindowMs: 5000, maxBatchSize: 3 });
      // Send 3 stimuli; batch size is 3
      await h.router.receive("alice", stimulus("msg-1"));
      await h.router.receive("alice", stimulus("msg-2"));
      // 3rd stimulus reaches maxBatchSize=3 -> triggers immediate drain without waiting 5s
      await h.router.receive("alice", stimulus("msg-3"));

      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.deliveries[0].ids).toEqual(["msg-1", "msg-2", "msg-3"]);
      expect(h.snapshot().pending).toHaveLength(0);
    });

    it("evaluates new items without looping when pending queue contains more items than maxBatchSize", async () => {
      const h = setup({ maxBatchSize: 2 });
      await h.router.started("alice", "run-1");

      // Seed 2 already evaluated QUEUE_NEXT items
      h.states.set("alice", {
        pending: [
          { ...stimulus("old-1"), action: "QUEUE_NEXT" },
          { ...stimulus("old-2"), action: "QUEUE_NEXT" },
        ],
        brainRun: "run-1",
      });

      h.evaluateDecision.mockResolvedValueOnce({
        status: "ok",
        result: {
          answers: {
            attention_allocation: {
              type: "choice",
              choice: "QUEUE_NEXT",
            },
          },
        },
      });

      // Send 3rd item
      await h.router.receive("alice", stimulus("new-3"));

      // Jev was asked about new-3
      expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
      const call = h.evaluateDecision.mock.calls[0][0];
      expect(call.state.incomingBundle).toHaveLength(1);
      expect(call.state.incomingBundle[0].id).toBe("new-3");

      // All 3 items are now evaluated as QUEUE_NEXT
      const state = h.snapshot("alice");
      expect(state.pending).toHaveLength(3);
      expect(state.pending.every((item) => item.action === "QUEUE_NEXT")).toBe(
        true,
      );
    });

    it("formats delivery message as human and LLM-readable markdown envelope without raw JSON", async () => {
      const h = setup();
      await h.router.receive("alice", {
        ...texted(stimulus("chat-msg", "alice", "Can you help me?")),
        sender: "bob",
      });

      expect(h.deliveries[0].message).not.toContain(
        "[kazusa:skill=task-interrupt]",
      );
      expect(h.deliveries[0].message).toContain(
        "- [`bob` Sat 2026-10-24 12:00] (chat:direct:bob): Can you help me?",
      );
      // No closing reminder: the system prompt and tools say it.
      expect(h.deliveries[0].message).not.toContain("NO_REPLY`.)");
      // No raw JSON stringification
      expect(h.deliveries[0].message).not.toContain("[kazusa\\u003a");
      expect(h.deliveries[0].message).not.toContain('{"id":');
      expect(h.deliveries[0].sessionKeys).toEqual([
        "agent:alice:chat:direct:bob",
      ]);
    });
  });
});

describe("Human reply timing and task boundaries", () => {
  const HOUR = 3_600_000;
  const study = (id = "study", endAt = NOW + HOUR): ActiveTask => ({
    id,
    type: "studying",
    description: "Revising for the exam",
    duration: 60,
    startedAt: new Date(NOW).toISOString(),
    endAt: new Date(endAt).toISOString(),
  });
  const requests: DecisionContextRequest[] = [];
  /** Mirror the real batch: idle bundles carry the latency score question. */
  const assembleDecisionContext = vi.fn(
    async (
      _agentId: string,
      request: DecisionContextRequest,
    ): Promise<DecisionBatch> => {
      requests.push(request);
      return {
        state: {},
        questions:
          request.brainStatus === "idle"
            ? {
                wake_decision: { type: "choice", criteria: {} },
                response_latency: {
                  type: "score",
                  criteria: [
                    { minutes: 0, description: "Now" },
                    { minutes: 60, description: "An hour" },
                  ],
                },
              }
            : { attention_allocation: { type: "choice", criteria: {} } },
      };
    },
  );
  const answer = (choice: string, score = 0) => ({
    status: "ok",
    result: {
      answers: {
        wake_decision: { type: "choice", choice },
        attention_allocation: { type: "choice", choice },
        response_latency: { type: "score", score, probabilities: [] },
      },
    },
  });

  beforeEach(() => {
    requests.length = 0;
    vi.spyOn(Math, "random").mockReturnValue(0.5); // No jitter.
  });
  afterEach(() => vi.restoreAllMocks());

  it("maps latency scores onto log-spaced anchors with jitter", () => {
    expect(latencyMs(0, [0, 1, 5, 20, 60], () => 0.5)).toBe(0);
    expect(latencyMs(2, [0, 1, 5, 20, 60], () => 0.5)).toBe(5 * 60_000);
    expect(latencyMs(9, [0, 60], () => 0.5)).toBe(HOUR);
    const half = latencyMs(0.5, [0, 60], () => 0.5) / 60_000;
    expect(half).toBeGreaterThan(5);
    expect(half).toBeLessThan(10);
    expect(latencyMs(1, [0, 60], () => 0)).toBe(0.8 * HOUR);
    expect(latencyMs(1, [0, 60], () => 1)).toBe(1.2 * HOUR);
    expect(latencyMs(1, [], () => 0.5)).toBe(0);
  });

  it("drops a check-in during an activity, but not a job's next run", async () => {
    const h = setup({ assembleDecisionContext });
    h.tasks.set("alice", study());
    const idle = {
      sessionKey: "agent:alice:tasks",
      sender: "kazusa:taskman",
      idle: true,
      timestamp: NOW,
    };
    await h.router.receive("alice", {
      ...idle,
      id: "check-in",
      text: "Activity check-in",
    });
    expect(h.deliver).not.toHaveBeenCalled();
    await h.router.receive("alice", {
      ...idle,
      id: "next-run",
      text: "Carry on with your work: the places",
      resume: true,
    });
    expect(h.deliveries).toHaveLength(1);
    expect(h.deliveries[0].ids).toEqual(["next-run"]);
  });

  it("says what to do about what reached them, last", async () => {
    const h = setup({ assembleDecisionContext });
    h.evaluateDecision.mockResolvedValue(answer("WAKE"));
    await h.router.receive("alice", stimulus("text", "alice", "Free later?"));
    const { message, guidance } = h.deliveries[0];
    expect(guidance).toEqual(["task-lifecycle"]);
    const lifecycle = bundledSkillText().body("task-lifecycle").trim();
    expect(message.indexOf("Free later?")).toBeLessThan(
      message.indexOf(lifecycle),
    );
    expect(
      message
        .trimEnd()
        .endsWith(bundledSkillText().body("task-lifecycle").trimEnd()),
    ).toBe(true);
    // The skill's body, never its frontmatter or a marker.
    expect(message).not.toMatch(/user-invocable|kazusa:skill/);
  });

  it("gives the brain slot back when a new turn can't be saved", async () => {
    const h = setup({ assembleDecisionContext, maxConcurrentBrains: 1 });
    const slots = new BrainSlots();
    const states = new Map<string, PerceptionState>();
    const router = h.restart({
      slots,
      stateStore: {
        lookup: async (key: string) => structuredClone(states.get(key)),
        // Only the save that reserves a turn fails.
        register: async (key: string, value: PerceptionState) => {
          if (value.deliveries?.length) throw new Error("disk full");
          states.set(key, structuredClone(value));
        },
        entries: async () => [],
      },
    });
    h.evaluateDecision.mockResolvedValue(answer("WAKE"));
    await router.receive("alice", stimulus("text")).catch(() => {});
    expect(h.deliveries).toHaveLength(0);
    // The one slot is free for someone else.
    expect(slots.acquire("bob", 1, () => {})).toBe(true);
  });

  it("gives the brain slot back when a new turn's message can't be written", async () => {
    const h = setup({ assembleDecisionContext, maxConcurrentBrains: 1 });
    const slots = new BrainSlots();
    const text = bundledSkillText();
    const router = h.restart({ slots, text });
    // Its state can't be saved: the turn never starts.
    vi.spyOn(
      router as unknown as { save: () => Promise<void> },
      "save",
    ).mockRejectedValueOnce(new Error("disk full"));
    h.evaluateDecision.mockResolvedValue(answer("WAKE"));
    await router.receive("alice", stimulus("text")).catch(() => {});
    expect(h.deliveries).toHaveLength(0);
    expect(slots.acquire("bob", 1, () => {})).toBe(true);
  });

  it("still hands over the turn when its guidance can't be read", async () => {
    const h = setup({ assembleDecisionContext });
    const text = bundledSkillText();
    const router = h.restart({
      text: Object.assign((...args: Parameters<typeof text>) => text(...args), {
        maybe: text.maybe,
        body: () => {
          throw new Error("No skill named task-lifecycle");
        },
      }),
    });
    h.evaluateDecision.mockResolvedValue(answer("WAKE"));
    await router.receive("alice", stimulus("text", "alice", "Free later?"));
    expect(h.deliveries).toHaveLength(1);
    expect(h.deliveries[0].guidance).toBeUndefined();
    expect(h.deliveries[0].message).toContain("Free later?");
  });

  it("gives a busy character no guidance", async () => {
    const h = setup({ assembleDecisionContext });
    h.tasks.set("alice", study());
    h.evaluateDecision.mockResolvedValue(answer("WAKE"));
    await h.router.receive("alice", stimulus("text"));
    const { message, guidance } = h.deliveries[0];
    // Nothing about the activity, which they keep unless they choose.
    expect(guidance).toBeUndefined();
    expect(message).not.toContain("delay_task");
  });

  it("gives a steer only the guidance its turn lacks, and says what the turn was handed", async () => {
    const h = setup({ assembleDecisionContext });
    h.evaluateDecision.mockResolvedValue(answer("WAKE"));
    await h.router.receive("alice", stimulus("first"));
    expect(h.deliveries[0].guidance).toEqual(["task-lifecycle"]);
    expect(await h.router.runInput("alice")).toEqual({
      keys: [stimulusKey(stimulus("first"))],
      sessionKeys: ["agent:alice:chat:huddle:hall"],
      nudge: false,
    });

    h.evaluateDecision.mockResolvedValue(answer("STEER"));
    await h.router.receive("alice", stimulus("second"));
    expect(h.deliveries[1].mode).toBe("steer");
    expect(h.deliveries[1].guidance).toBeUndefined();
    expect(h.deliveries[1].message).not.toContain(
      bundledSkillText().body("task-lifecycle").trim(),
    );

    await h.router.receive("alice", stimulus("third"));
    expect(h.deliveries[2].guidance).toBeUndefined();
    expect((await h.router.runInput("alice")).keys).toEqual(
      ["first", "second", "third"].map((id) => stimulusKey(stimulus(id))),
    );

    await h.router.ended("alice", "external", false);
    expect(await h.router.runInput("alice")).toEqual({
      keys: [],
      sessionKeys: [],
      nudge: false,
    });
  });

  it("defers a message until the activity ends and delivers it with the check-in", async () => {
    const h = setup({ assembleDecisionContext });
    h.tasks.set("alice", study());
    h.evaluateDecision.mockResolvedValue(answer("DEFER"));
    await h.router.receive("alice", stimulus("text"));
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.snapshot().pending[0]).toMatchObject({
      action: "QUEUE_NEXT",
      until: { taskId: "study" },
    });

    await h.router.drain("alice");
    expect(h.deliver).not.toHaveBeenCalled();

    h.setTime(NOW + HOUR);
    await h.router.deadline("alice");
    expect(h.deliveries).toHaveLength(1);
    expect(h.deliveries[0].ids).toEqual([
      `task-deadline:study:${new Date(NOW + HOUR).toISOString()}`,
      "text",
    ]);
    expect(h.deliveries[0].message).toContain("(chat:huddle:hall): ");
    expect(h.deliveries[0].message).toContain(
      "Around now you should be wrapping up.",
    );
  });

  it("keeps waiting when the activity is extended and releases on replacement", async () => {
    const h = setup({ assembleDecisionContext });
    h.tasks.set("alice", study());
    h.evaluateDecision.mockResolvedValue(answer("DEFER"));
    await h.router.receive("alice", stimulus("text"));
    h.setTime(NOW + HOUR);
    h.tasks.set("alice", study("study", NOW + 2 * HOUR)); // delay_task
    await h.router.drain("alice");
    expect(h.deliver).not.toHaveBeenCalled();
    h.tasks.set("alice", study("snack", NOW + 2 * HOUR)); // start_task
    await h.router.drain("alice");
    expect(h.deliveries[0].ids).toEqual(["text"]);
  });

  it("gives an idle wake in person a moment to react, instead of none", async () => {
    const h = setup({
      assembleDecisionContext,
      readinessPollMs: 10,
      realtime: async (_id, item) => item.sessionKey.includes(":huddle:"),
      reactionDelayMs: {
        inPerson: { minMs: 4_000, maxMs: 4_000 },
        unattended: { minMs: 0, maxMs: 0 },
        remote: { minMs: 0, maxMs: 0 },
      },
    });
    // An hour's phone-check latency does not apply in person; the reaction does.
    h.evaluateDecision.mockResolvedValue(answer("WAKE", 1));
    await h.router.receive("alice", {
      ...stimulus("hey"),
      sessionKey: "agent:alice:chat:huddle:cafe",
      sender: "natsu",
    });
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.snapshot().pending[0].until).toEqual({ notBefore: NOW + 4_000 });
    h.setTime(NOW + 4_000);
    await vi.waitFor(() => expect(h.deliveries[0]?.ids).toEqual(["hey"]));
  });

  it("takes the world's reply timing from Settings over the config's", async () => {
    let chosen = { withPlayerMinSeconds: 9, withPlayerMaxSeconds: 9 };
    const read = vi.fn(() => chosen);
    const h = setup({
      assembleDecisionContext,
      readinessPollMs: 10,
      realtime: async (_id, item) => item.sessionKey.includes(":huddle:"),
      reactionDelayMs: {
        inPerson: { minMs: 4_000, maxMs: 4_000 },
        unattended: { minMs: 0, maxMs: 0 },
        remote: { minMs: 0, maxMs: 0 },
      },
      replyTiming: read,
    });
    h.evaluateDecision.mockResolvedValue(answer("WAKE", 1));
    await h.router.receive("alice", {
      ...stimulus("hey"),
      sessionKey: "agent:alice:chat:huddle:cafe",
      sender: "natsu",
    });
    expect(h.snapshot().pending[0].until).toEqual({ notBefore: NOW + 9_000 });
    h.setTime(NOW + 9_000);
    await vi.waitFor(() => expect(h.deliveries[0]?.ids).toEqual(["hey"]));

    // Read at each reaction: a new choice needs no new Perception.
    chosen = { withPlayerMinSeconds: 2, withPlayerMaxSeconds: 2 };
    await h.router.receive("alice", {
      ...stimulus("later"),
      sessionKey: "agent:alice:chat:huddle:park",
      sender: "natsu",
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveLastReturnedWith({
      withPlayerMinSeconds: 2,
      withPlayerMaxSeconds: 2,
    });
  });

  it("hears what is said during the moment to react with that reaction, unjudged", async () => {
    const h = setup({
      assembleDecisionContext,
      readinessPollMs: 10,
      realtime: async (_id, item) => item.sessionKey.includes(":huddle:"),
      reactionDelayMs: {
        inPerson: { minMs: 4_000, maxMs: 4_000 },
        unattended: { minMs: 0, maxMs: 0 },
        remote: { minMs: 30_000, maxMs: 30_000 },
      },
    });
    // Two people, so the lines are not folded into one burst.
    const said = (id: string, sender: string) => ({
      ...stimulus(id),
      sessionKey: "agent:alice:chat:huddle:cafe",
      sender,
    });
    h.evaluateDecision.mockResolvedValue(answer("WAKE", 0));
    await h.router.receive("alice", said("hey", "natsu"));
    h.setTime(NOW + 1_000);
    await h.router.receive("alice", {
      ...said("and", "yoshimi"),
      timestamp: NOW + 1_000,
    });
    expect(h.evaluateDecision).toHaveBeenCalledOnce();
    expect(h.snapshot().pending.map(({ until }) => until)).toEqual([
      { notBefore: NOW + 4_000 },
      { notBefore: NOW + 4_000 },
    ]);
    h.setTime(NOW + 4_000);
    await vi.waitFor(() =>
      expect(h.deliveries[0]?.ids).toEqual(["hey", "and"]),
    );

    // A text is judged on its own: a reply there may be an hour off.
    await h.router.receive("alice", stimulus("text"));
    await h.router.receive("alice", stimulus("text-2"));
    expect(h.evaluateDecision).toHaveBeenCalledTimes(3);
  });

  it("doesn't keep a person waiting out the time characters take among themselves", async () => {
    let attended = false;
    const h = setup({
      assembleDecisionContext,
      readinessPollMs: 10,
      realtime: async (_id, item) => item.sessionKey.includes(":huddle:"),
      company: async () => ({ characters: 2, attended }),
      reactionDelayMs: {
        inPerson: { minMs: 4_000, maxMs: 4_000 },
        unattended: { minMs: 180_000, maxMs: 180_000 },
        remote: { minMs: 30_000, maxMs: 30_000 },
      },
      conversationFatigue: {
        windowMs: 0,
        perReply: 1,
        max: 1,
        attended: { perReply: 1, max: 1 },
      },
    });
    const said = (id: string, sender: string, at: number) => ({
      ...stimulus(id),
      sessionKey: "agent:alice:chat:huddle:cafe",
      sender,
      timestamp: NOW + at,
    });
    h.evaluateDecision.mockResolvedValue(answer("WAKE", 0));
    await h.router.receive("alice", said("hey", "natsu", 0));
    // Another character's line still waits with that reaction.
    h.setTime(NOW + 1_000);
    await h.router.receive("alice", said("and", "yoshimi", 1_000));
    expect(h.evaluateDecision).toHaveBeenCalledOnce();

    // Someone a person plays walks up: theirs is answered at their pace.
    attended = true;
    h.setTime(NOW + 2_000);
    await h.router.receive("alice", said("hello", "user:jo", 2_000));
    expect(h.evaluateDecision).toHaveBeenCalledTimes(2);
    h.setTime(NOW + 3_000);
    // What follows joins the sooner reaction, not the slow one.
    await h.router.receive("alice", said("oh", "yoshimi", 3_000));
    expect(h.evaluateDecision).toHaveBeenCalledTimes(2);
    h.setTime(NOW + 6_000);
    await vi.waitFor(() =>
      expect(h.deliveries[0]?.ids.toSorted()).toEqual([
        "and",
        "hello",
        "hey",
        "oh",
      ]),
    );
  });

  it("tells a listener how many others in the group are about to reply", async () => {
    const h = setup({
      assembleDecisionContext,
      realtime: async (_id, item) => item.sessionKey.includes(":huddle:"),
      reactionDelayMs: {
        inPerson: { minMs: 4_000, maxMs: 4_000 },
        unattended: { minMs: 0, maxMs: 0 },
        remote: { minMs: 0, maxMs: 0 },
      },
    });
    const line = (agent: string, id: string): Stimulus => ({
      ...stimulus(id, agent),
      sessionKey: `agent:${agent}:chat:huddle:office`,
      sender: "natsu",
    });
    h.evaluateDecision.mockResolvedValue(answer("WAKE", 0));
    await h.router.receive("bob", line("bob", "hey"));
    expect(requests.at(-1)?.othersReplying).toBeUndefined();
    await h.router.receive("alice", line("alice", "hey"));
    expect(requests.at(-1)?.othersReplying).toEqual({
      "agent:alice:chat:huddle:office": 1,
    });
    await h.router.receive("carol", line("carol", "hey"));
    expect(requests.at(-1)?.othersReplying).toEqual({
      "agent:carol:chat:huddle:office": 2,
    });
    // Bob's turn is over: he no longer counts.
    await h.router.started("bob", "run");
    await h.router.ended("bob", "run", false);
    await h.router.receive("dave", line("dave", "hey"));
    expect(requests.at(-1)?.othersReplying).toEqual({
      "agent:dave:chat:huddle:office": 2,
    });
  });

  it("takes longer to react among characters only than with a person there", async () => {
    const people = new Set<string>();
    const h = setup({
      assembleDecisionContext,
      realtime: async (_id, item) => item.sessionKey.includes(":huddle:"),
      company: async (_id, item) => ({
        characters: 2,
        attended: people.has(item.sessionKey),
      }),
      reactionDelayMs: {
        inPerson: { minMs: 4_000, maxMs: 4_000 },
        unattended: { minMs: 40_000, maxMs: 40_000 },
        remote: { minMs: 0, maxMs: 0 },
      },
    });
    const line = (agent: string, room: string): Stimulus => ({
      ...stimulus(`${agent}-${room}`, agent),
      sessionKey: `agent:${agent}:chat:huddle:${room}`,
      sender: "natsu",
    });
    people.add("agent:alice:chat:huddle:office");
    h.evaluateDecision.mockResolvedValue(answer("WAKE", 0));
    await h.router.receive("alice", line("alice", "office"));
    await h.router.receive("bob", line("bob", "club"));
    expect(h.judged.map(({ delayMs }) => delayMs)).toEqual([4_000, 40_000]);
  });

  it("takes longer to react the more characters are in the conversation", async () => {
    const sizes: Record<string, number> = {
      "agent:alice:chat:huddle:pair": 2,
      "agent:bob:chat:huddle:trio": 3,
      "agent:carol:chat:huddle:crowd": 5,
      "agent:dave:chat:huddle:hall": 12,
    };
    const h = setup({
      assembleDecisionContext,
      realtime: async (_id, item) => item.sessionKey.includes(":huddle:"),
      company: async (_id, item) => ({
        characters: sizes[item.sessionKey] ?? 2,
        attended: true,
      }),
      reactionDelayMs: {
        inPerson: { minMs: 4_000, maxMs: 4_000 },
        unattended: { minMs: 0, maxMs: 0 },
        remote: { minMs: 0, maxMs: 0 },
      },
    });
    const line = (agent: string, room: string): Stimulus => ({
      ...stimulus(`${agent}-${room}`, agent),
      sessionKey: `agent:${agent}:chat:huddle:${room}`,
      sender: "natsu",
    });
    h.evaluateDecision.mockResolvedValue(answer("WAKE", 0));
    await h.router.receive("alice", line("alice", "pair"));
    await h.router.receive("bob", line("bob", "trio"));
    await h.router.receive("carol", line("carol", "crowd"));
    await h.router.receive("dave", line("dave", "hall"));
    // 1x, 1.5x, 2.5x, then capped at 3x.
    expect(h.judged.map(({ delayMs }) => delayMs)).toEqual([
      4_000, 6_000, 10_000, 12_000,
    ]);
  });

  it("waits for a person who stopped answering, rather than answer another character", async () => {
    let turns = 0;
    const h = setup({
      assembleDecisionContext,
      realtime: async (_id, item) => item.sessionKey.includes(":huddle:"),
      company: async () => ({
        characters: 2,
        attended: true,
        turnsSincePerson: turns,
      }),
    });
    const line = (agent: string, sender: string, text: string): Stimulus => ({
      ...stimulus(`${agent}-line`, agent),
      sessionKey: `agent:${agent}:chat:huddle:office`,
      sender,
      text,
    });
    h.evaluateDecision.mockResolvedValue(answer("WAKE", 0));
    turns = 3;
    await h.router.receive("alice", line("alice", "natsu", "Where were you?"));
    expect(h.judged.at(-1)?.action).toBe("STEER");
    // Four turns since Sensei last spoke: they wait, even named by Natsu.
    turns = 4;
    await h.router.receive("bob", line("bob", "natsu", "Bob, say something!"));
    expect(h.judged.at(-1)).toMatchObject({
      action: "IGNORE",
      waitingForPerson: true,
    });
    // Sensei's own line is always answered.
    await h.router.receive("carol", line("carol", "user:sensei", "Sorry!"));
    expect(h.judged.at(-1)?.action).toBe("STEER");
  });

  it("tires of a conversation among characters only", async () => {
    let person = false;
    const h = setup({
      assembleDecisionContext,
      readinessPollMs: 10,
      realtime: async (_id, item) => item.sessionKey.includes(":huddle:"),
      company: async () => ({ characters: 2, attended: person }),
      reactionDelayMs: {
        inPerson: { minMs: 4_000, maxMs: 4_000 },
        unattended: { minMs: 10_000, maxMs: 10_000 },
        remote: { minMs: 0, maxMs: 0 },
      },
      conversationFatigue: {
        windowMs: 900_000,
        perReply: 2,
        max: 3,
        attended: { perReply: 1.5, max: 2 },
      },
    });
    const key = "agent:alice:chat:huddle:office";
    h.evaluateDecision.mockResolvedValue(answer("WAKE", 0));
    let at = NOW;
    const react = async (id: string) => {
      h.setTime(at);
      await h.router.receive("alice", {
        ...stimulus(id, "alice"),
        sessionKey: key,
        sender: "natsu",
        timestamp: at,
      });
      const delayMs = h.judged.at(-1)?.delayMs ?? 0;
      at += delayMs;
      h.setTime(at);
      await vi.waitFor(() => expect(h.deliveries.at(-1)?.ids).toEqual([id]));
      await h.router.started("alice", `run-${id}`);
      await h.router.ended("alice", `run-${id}`, false);
      return { delayMs, youReplied: requests.at(-1)?.ownReplies?.[key] };
    };
    expect(await react("a")).toEqual({
      delayMs: 10_000,
      youReplied: undefined,
    });
    expect(await react("b")).toEqual({ delayMs: 20_000, youReplied: 1 });
    // 2 * 2 would be 4: capped at 3.
    expect(await react("c")).toEqual({ delayMs: 30_000, youReplied: 2 });
    // With a person there, it tires only gently: 1.5^3 capped at 2.
    person = true;
    expect(await react("d")).toEqual({ delayMs: 8_000, youReplied: 3 });
    // A quarter of an hour later it is a fresh conversation again.
    person = false;
    at += 900_000;
    expect(await react("e")).toEqual({
      delayMs: 10_000,
      youReplied: undefined,
    });
  });

  it("holds a remote wake for at least the reaction delay", async () => {
    const h = setup({
      assembleDecisionContext,
      readinessPollMs: 10,
      reactionDelayMs: {
        inPerson: { minMs: 0, maxMs: 0 },
        unattended: { minMs: 0, maxMs: 0 },
        remote: { minMs: 30_000, maxMs: 30_000 },
      },
    });
    h.evaluateDecision.mockResolvedValue(answer("WAKE", 0));
    await h.router.receive("alice", stimulus("text"));
    expect(h.snapshot().pending[0].until).toEqual({ notBefore: NOW + 30_000 });
  });

  it("keeps a longer scored latency over the reaction delay", async () => {
    const h = setup({
      assembleDecisionContext,
      reactionDelayMs: {
        inPerson: { minMs: 0, maxMs: 0 },
        unattended: { minMs: 0, maxMs: 0 },
        remote: { minMs: 30_000, maxMs: 30_000 },
      },
    });
    h.evaluateDecision.mockResolvedValue(answer("WAKE", 1));
    await h.router.receive("alice", stimulus("text"));
    expect(h.snapshot().pending[0].until).toEqual({ notBefore: NOW + HOUR });
  });

  it("delays an idle wake by the scored latency, then wakes on its own", async () => {
    const h = setup({ assembleDecisionContext, readinessPollMs: 10 });
    h.evaluateDecision.mockResolvedValue(answer("WAKE", 1));
    await h.router.receive("alice", stimulus("text"));
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.snapshot().pending[0].until).toEqual({ notBefore: NOW + HOUR });
    h.setTime(NOW + HOUR);
    await vi.waitFor(() => expect(h.deliveries[0]?.ids).toEqual(["text"]));
    expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
  });

  it("keeps only the decisions worth showing, apart from the character state", async () => {
    const h = setup({ assembleDecisionContext });
    h.tasks.set("alice", study());
    // Seen, and answered within the hour: nothing to show.
    h.evaluateDecision.mockResolvedValue(answer("WAKE", 1));
    await h.router.receive("alice", texted(stimulus("text")));
    // Set aside until studying ends.
    h.evaluateDecision.mockResolvedValue(answer("DEFER"));
    await h.router.receive("alice", texted(stimulus("homework")));
    // Left unread.
    h.evaluateDecision.mockResolvedValue(answer("IGNORE"));
    await h.router.receive(
      "alice",
      texted(stimulus("spam", "alice", `  Buy\n ${"now ".repeat(40)}`)),
    );
    // Someone else's line in person, not caught: nothing to show.
    await h.router.receive("alice", {
      ...stimulus("aside"),
      sessionKey: "agent:alice:chat:huddle:cafe",
    });
    // What a person said, playing someone there, is.
    await h.router.receive("alice", {
      ...stimulus("hey"),
      sessionKey: "agent:alice:chat:huddle:cafe",
      sender: "natsu",
      byPlayer: true,
    });

    expect(h.judged.map(({ action }) => action)).toEqual([
      "STEER",
      "DEFER",
      "IGNORE",
      "IGNORE",
      "IGNORE",
    ]);
    // Newest first; oldest first here.
    const kept = (await h.router.decisions({ limit: 10 })).reverse();
    expect(kept.map(({ agentId }) => agentId)).toEqual([
      "alice",
      "alice",
      "alice",
    ]);
    const activity = {
      type: "studying",
      description: "Revising for the exam",
      endAt: NOW + HOUR,
    };
    expect(kept.map(({ record }) => record)).toEqual([
      {
        simTime: NOW,
        wallTime: expect.any(Number),
        outcome: "deferred",
        lines: [
          {
            messageId: "homework",
            chatId: expect.stringMatching(/^direct:/),
            sender: "sender-homework",
            excerpt: "Message homework",
          },
        ],
        activity,
      },
      expect.objectContaining({
        outcome: "ignored",
        lines: [
          expect.objectContaining({
            messageId: "spam",
            // Whitespace folded, cut at 100 characters.
            excerpt: `${`Buy ${"now ".repeat(40)}`.slice(0, 99).trimEnd()}…`,
          }),
        ],
        activity,
      }),
      expect.objectContaining({
        outcome: "ignored",
        lines: [
          expect.objectContaining({
            messageId: "hey",
            chatId: "huddle:cafe",
            sender: "natsu",
          }),
        ],
      }),
    ]);

    // The inbox holds character states only.
    await h.restart().recover();
    expect([...h.states.keys()]).toEqual(["alice"]);
  });

  it("keeps no record of a deferral with nothing going on", async () => {
    // Nothing to wait for: the text is taken in at the next turn.
    const h = setup({ assembleDecisionContext });
    h.evaluateDecision.mockResolvedValue(answer("DEFER"));
    await h.router.receive("alice", stimulus("text"));
    await vi.waitFor(() => expect(h.judged).toHaveLength(1));
    expect(h.judged[0]).toMatchObject({ action: "DEFER" });
    expect(h.decisions.size).toBe(0);
  });

  it("cuts an excerpt between characters, never inside an emoji", async () => {
    const h = setup({ assembleDecisionContext });
    h.evaluateDecision.mockResolvedValue(answer("IGNORE"));
    await h.router.receive(
      "alice",
      texted(stimulus("long", "alice", `${"a".repeat(98)}😀😀😀`)),
    );
    await vi.waitFor(() => expect(h.decisions.size).toBe(1));
    expect([...h.decisions.values()][0].lines[0].excerpt).toBe(
      `${"a".repeat(98)}😀…`,
    );
  });

  it("checks earlier when the activity ends before the delay", async () => {
    const h = setup({ assembleDecisionContext });
    h.tasks.set("alice", study("study", NOW + 5 * 60_000));
    h.evaluateDecision.mockResolvedValue(answer("WAKE", 1));
    await h.router.receive("alice", stimulus("text"));
    expect(h.snapshot().pending[0].until).toEqual({
      notBefore: NOW + HOUR,
      taskId: "study",
    });
    h.setTime(NOW + 5 * 60_000);
    await h.router.deadline("alice");
    expect(h.deliveries[0].ids).toContain("text");
  });

  it("shows everything waiting once something gets an immediate wake", async () => {
    const h = setup({ assembleDecisionContext });
    h.tasks.set("alice", study());
    h.evaluateDecision.mockResolvedValueOnce(answer("DEFER"));
    await h.router.receive("alice", stimulus("homework"));
    h.evaluateDecision.mockResolvedValueOnce(answer("WAKE", 0));
    await h.router.receive("alice", stimulus("emergency"));
    expect(h.deliveries).toHaveLength(1);
    expect([...h.deliveries[0].ids].sort()).toEqual(["emergency", "homework"]);
  });

  it("lets a busy brain defer to the activity boundary instead of the next thought", async () => {
    const h = setup({ assembleDecisionContext });
    h.tasks.set("alice", study());
    await h.router.started("alice", "busy");
    h.evaluateDecision.mockResolvedValue(answer("DEFER"));
    await h.router.receive("alice", stimulus("text"));
    await h.router.ended("alice", "busy", false);
    expect(h.deliver).not.toHaveBeenCalled();
    h.setTime(NOW + HOUR);
    await h.router.deadline("alice");
    expect(h.deliveries[0].ids).toContain("text");
  });

  it("discards ignored stimuli and hands over only what the brain is shown", async () => {
    const h = setup({ assembleDecisionContext });
    h.tasks.set("alice", study());
    h.evaluateDecision.mockResolvedValueOnce(answer("IGNORE"));
    await h.router.receive("alice", stimulus("chatter"));
    h.evaluateDecision.mockResolvedValueOnce(answer("DEFER"));
    await h.router.receive("alice", stimulus("later"));
    expect(h.snapshot().pending.map((item) => item.id)).toEqual(["later"]);

    h.setTime(NOW + HOUR);
    await h.router.deadline("alice");
    expect(h.deliveries[0].ids).not.toContain("chatter");
    expect(h.deliveries[0].ids).toContain("later");
  });

  it("treats a deferral with no activity as attention now", async () => {
    const h = setup({ assembleDecisionContext });
    h.evaluateDecision.mockResolvedValue(answer("DEFER"));
    await h.router.receive("alice", stimulus("text"));
    expect(h.deliveries[0].ids).toEqual(["text"]);
  });

  /** A send under way in `sessionKey`, which takes whatever stops it. */
  const speaking = (sessionKey: string) => ({
    current: vi.fn<SpeechSource["current"]>(() => ({
      sessionKey,
      said: ["Wait..."],
      unsaid: ["I told you not to go!"],
    })),
    interrupt: vi.fn(
      (_agentId: string, _handoff?: { message: string; atPause?: boolean }) =>
        true,
    ),
  });
  const huddle = (id: string): Stimulus => ({
    ...stimulus(id),
    sessionKey: "agent:alice:chat:huddle:k3x9p2m0qa",
  });

  it("shows Jev the speech in progress and hands a steer back with it", async () => {
    const h = setup({ assembleDecisionContext });
    const speech = speaking("agent:alice:chat:direct:carol");
    h.router.attachSpeech(speech);
    const read = vi.fn();
    h.router.onRead(read);
    await h.router.started("alice", "busy");
    h.evaluateDecision.mockResolvedValueOnce(answer("QUEUE_NEXT"));
    await h.router.receive("alice", stimulus("uh huh"));
    expect(speech.interrupt).not.toHaveBeenCalled();
    expect(requests.at(-1)?.currentSpeech).toEqual(speech.current("alice"));
    h.evaluateDecision.mockResolvedValueOnce(answer("STEER"));
    await h.router.receive("alice", stimulus("I didn't actually go!"));
    // Live, a steer sent to the host after the cut-off missed the next model
    // call: the brain typed on without knowing what stopped it.
    expect(speech.interrupt).toHaveBeenCalledExactlyOnceWith("alice", {
      message: expect.stringContaining("I didn't actually go!"),
      atPause: false,
    });
    expect(h.deliver).not.toHaveBeenCalled();
    // Read once a model call starts on it, taken in once one completes.
    expect(read).not.toHaveBeenCalled();
    await h.router.thinking("alice");
    expect(read).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ids: ["I didn't actually go!"] }),
    );
    expect(h.snapshot().pending.map((item) => item.id)).toContain(
      "I didn't actually go!",
    );
    await h.router.thought("alice");
    expect(h.snapshot().pending.map((item) => item.id)).not.toContain(
      "I didn't actually go!",
    );
    expect(h.snapshot().carried).toBeUndefined();
    expect(read).toHaveBeenCalledOnce();
  });

  it("puts what a run never finished reading back for its next turn", async () => {
    const h = setup({ assembleDecisionContext });
    const speech = speaking("agent:alice:chat:direct:carol");
    h.router.attachSpeech(speech);
    await h.router.started("alice", "busy");
    h.evaluateDecision.mockResolvedValueOnce(answer("STEER"));
    await h.router.receive("alice", stimulus("are you there?"));
    expect(speech.interrupt).toHaveBeenCalledOnce();
    // Live, runs hit their model-call limit with the handed-back lines unread.
    await h.router.thinking("alice");
    speech.current.mockReturnValue(undefined);
    await h.router.ended("alice", "busy", false);
    expect(h.deliveries.at(-1)).toMatchObject({
      mode: "followup",
      ids: ["are you there?"],
    });
  });

  it("judges a text in the chat being typed into with currentSpeech instead of auto-steering", async () => {
    const h = setup({ assembleDecisionContext });
    const speech = {
      ...speaking("agent:alice:chat:direct:bob"),
      current: vi.fn<SpeechSource["current"]>(() => ({
        sessionKey: "agent:alice:chat:direct:bob",
        medium: "typing",
        state: "composing",
        said: ["Wait..."],
        unsaid: ["I'll be there in ten!"],
      })),
    };
    h.router.attachSpeech(speech);
    await h.router.started("alice", "busy");

    // Empty acknowledgments or non-conflicting follow-ups let the character finish typing.
    h.evaluateDecision.mockResolvedValueOnce(answer("IGNORE"));
    await h.router.receive("alice", stimulus("lol"));
    expect(speech.interrupt).not.toHaveBeenCalled();

    h.evaluateDecision.mockResolvedValueOnce(answer("QUEUE_NEXT"));
    await h.router.receive("alice", stimulus("bring snacks?"));
    expect(speech.interrupt).not.toHaveBeenCalled();
    expect(requests.at(-1)?.currentSpeech).toEqual(speech.current("alice"));

    // Direct contradiction/urgency still steers and aborts the draft.
    h.evaluateDecision.mockResolvedValueOnce(answer("STEER"));
    await h.router.receive("alice", stimulus("never mind, meeting cancelled"));
    expect(speech.interrupt).toHaveBeenCalledExactlyOnceWith("alice", {
      message: expect.stringContaining("never mind, meeting cancelled"),
      atPause: false,
    });
  });

  it("coalesces bursts in the chat being typed into (longer while the peer is typing)", async () => {
    vi.useFakeTimers();
    try {
      const h = setup({ assembleDecisionContext, coalesceWindowMs: 10_000 });
      const peerTyping = vi.fn(() => true);
      const speech = {
        ...speaking("agent:alice:chat:direct:bob"),
        peerTyping,
      };
      h.router.attachSpeech(speech);
      await h.router.started("alice", "busy");
      h.evaluateDecision.mockResolvedValue(answer("QUEUE_NEXT"));

      await h.router.receive("alice", texted(stimulus("wait")));
      await vi.advanceTimersByTimeAsync(2_600);
      // Still waiting for the rest of the peer's burst while peerTyping is true.
      expect(h.evaluateDecision).not.toHaveBeenCalled();

      await h.router.receive("alice", texted(stimulus("actually cancel that")));
      await vi.advanceTimersByTimeAsync(2_400);
      expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
      expect(requests[0]?.incomingBundle.map((item) => item.id)).toEqual([
        "wait",
        "actually cancel that",
      ]);

      // When peer is not typing, uses the 2.5s phone reading window (not 250ms or 10s).
      peerTyping.mockReturnValue(false);
      await h.router.receive("alice", texted(stimulus("ok")));
      await vi.advanceTimersByTimeAsync(300);
      expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2_200);
      expect(h.evaluateDecision).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps huddle QUEUE_NEXT queued until the send finishes, only interrupting on STEER", async () => {
    const h = setup({ assembleDecisionContext });
    const current = vi.fn<SpeechSource["current"]>(() => ({
      sessionKey: "agent:alice:chat:huddle:k3x9p2m0qa",
      medium: "speaking",
      state: "waiting_for_floor",
      said: ["Wait..."],
      unsaid: ["I told you not to go!"],
    }));
    const speech: SpeechSource = {
      ...speaking("agent:alice:chat:huddle:k3x9p2m0qa"),
      current,
    };
    h.router.attachSpeech(speech);
    await h.router.started("alice", "busy");

    h.evaluateDecision.mockResolvedValueOnce(answer("QUEUE_NEXT"));
    await h.router.receive("alice", huddle("hang on"));
    expect(speech.interrupt).not.toHaveBeenCalled();
    expect(requests.at(-1)?.currentSpeech).toEqual(speech.current("alice"));

    // After the send & turn finish, reviewAfterRun checks it once before waking.
    current.mockReturnValue(undefined);
    h.evaluateDecision.mockResolvedValueOnce(answer("IGNORE"));
    await h.router.ended("alice", "busy", false);
    expect(h.evaluateDecision).toHaveBeenCalledTimes(2);
    expect(requests.at(-1)?.queuedReview).toBe(true);
    expect(h.deliver).not.toHaveBeenCalled();

    // A genuine STEER still stops send_message immediately.
    current.mockReturnValue({
      sessionKey: "agent:alice:chat:huddle:k3x9p2m0qa",
      medium: "speaking",
      state: "composing",
      said: ["Wait..."],
      unsaid: ["I told you not to go!"],
    });
    await h.router.started("alice", "busy-2");
    h.evaluateDecision.mockResolvedValueOnce(answer("STEER"));
    await h.router.receive("alice", huddle("STOP"));
    expect(speech.interrupt).toHaveBeenCalledExactlyOnceWith("alice", {
      message: expect.stringContaining("STOP"),
      atPause: false,
    });
  });

  describe("reconsidering before speaking", () => {
    const ROOM = "agent:alice:chat:huddle:k3x9p2m0qa";
    /** Alice composed a reply and waits for the floor, nothing said yet. */
    const waiting = () => {
      const current = vi.fn<SpeechSource["current"]>(() => ({
        sessionKey: ROOM,
        medium: "speaking",
        state: "waiting_for_floor",
        said: [],
        unsaid: ["Same here!"],
      }));
      return { ...speaking(ROOM), current };
    };

    it("drops a queued reply to take in what someone else said first", async () => {
      const h = setup({ assembleDecisionContext });
      const speech = waiting();
      h.router.attachSpeech(speech);
      await h.router.started("alice", "run");
      await h.router.receive("alice", huddle("first"));
      expect(h.evaluateDecision).not.toHaveBeenCalled();
      expect(speech.interrupt).toHaveBeenCalledExactlyOnceWith("alice", {
        message: expect.stringContaining("first"),
        atPause: false,
      });
      expect(h.judged.at(-1)).toMatchObject({
        action: "STEER",
        source: "automatic",
        note: "reconsidering before speaking",
      });
    });

    it("reconsiders twice per brain run, then lets the model judge", async () => {
      const h = setup({ assembleDecisionContext });
      const speech = waiting();
      h.router.attachSpeech(speech);
      await h.router.started("alice", "run");
      await h.router.receive("alice", huddle("one"));
      await h.router.receive("alice", huddle("two"));
      expect(speech.interrupt).toHaveBeenCalledTimes(2);
      expect(h.evaluateDecision).not.toHaveBeenCalled();
      h.evaluateDecision.mockResolvedValueOnce(answer("QUEUE_NEXT"));
      await h.router.receive("alice", huddle("three"));
      expect(h.evaluateDecision).toHaveBeenCalledOnce();
      expect(speech.interrupt).toHaveBeenCalledTimes(2);

      // A new run may reconsider again.
      await h.router.ended("alice", "run", false);
      await h.router.started("alice", "run-2");
      await h.router.receive("alice", huddle("four"));
      expect(speech.interrupt).toHaveBeenCalledTimes(3);
    });

    it("keeps to the model once part of the reply is said, or for another conversation", async () => {
      const h = setup({ assembleDecisionContext });
      const speech = waiting();
      h.router.attachSpeech(speech);
      await h.router.started("alice", "run");
      h.evaluateDecision.mockResolvedValue(answer("QUEUE_NEXT"));
      await h.router.receive("alice", {
        ...stimulus("elsewhere"),
        sessionKey: "agent:alice:chat:huddle:otherroom",
      });
      expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
      speech.current.mockReturnValue({
        sessionKey: ROOM,
        medium: "speaking",
        state: "waiting_for_floor",
        said: ["Same"],
        unsaid: ["here!"],
      });
      await h.router.receive("alice", huddle("later"));
      expect(h.evaluateDecision).toHaveBeenCalledTimes(2);
      expect(speech.interrupt).not.toHaveBeenCalled();
    });
  });

  it("hands a steer still waiting for the host to a send that begins", async () => {
    const h = setup({ assembleDecisionContext });
    // The host holds the steer until the next tool boundary.
    h.deliver.mockImplementation(async (delivery, lifecycle) => {
      h.deliveries.push(structuredClone(delivery));
      lifecycle.onDeferred?.();
    });
    await h.router.started("alice", "busy");
    h.evaluateDecision.mockResolvedValueOnce(answer("STEER"));
    await h.router.receive("alice", stimulus("wait"));
    expect(h.deliveries[0]).toMatchObject({ mode: "steer", ids: ["wait"] });

    const speech = speaking("agent:alice:chat:direct:carol");
    h.router.attachSpeech(speech);
    await h.router.speaking("alice");
    expect(speech.interrupt).toHaveBeenCalledExactlyOnceWith("alice", {
      message: expect.stringContaining("wait"),
      atPause: false,
    });
    expect(h.snapshot().deliveries ?? []).toEqual([]);
    await h.router.thought("alice");
    expect(h.snapshot().pending).toEqual([]);
  });
});

describe("Foreseen stimuli", () => {
  it("holds a stimulus until its moment, then keeps it only if confirmed", async () => {
    const confirm = vi.fn<NonNullable<PerceptionDeps["confirm"]>>(
      async (_agentId, item) =>
        item.id === "seen"
          ? { ...item, text: "Bob waves from across the courtyard." }
          : undefined,
    );
    const h = setupWake({ readinessPollMs: 10, confirm });
    const ahead = (id: string): Stimulus => ({
      id,
      sessionKey: "agent:alice:tasks",
      sender: "bob",
      text: `Bob crosses the courtyard (${id}).`,
      timestamp: NOW + 60_000,
      foreseen: true,
    });
    await h.router.receive("alice", ahead("seen"));
    await h.router.receive("alice", ahead("gone"));
    // Not happened yet: neither judged nor confirmed.
    expect(h.evaluateDecision).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();

    h.setTime(NOW + 60_000);
    await vi.waitFor(() => expect(h.deliveries[0]?.ids).toEqual(["seen"]));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(h.deliveries[0]?.message).toContain(
      "]\n- [Sat 2026-10-24 12:01] Bob waves from across the courtyard.",
    );
    expect(h.snapshot().pending).toEqual([]);
  });

  it("wakes for a sighting outside the tool call that foresaw it", async () => {
    // Live: foreseen during start_task, the timer woke inside that closed
    // call, and the decision runtime and brain handoff refused.
    const caller = new AsyncLocalStorage<string>();
    const scopes: (string | undefined)[] = [];
    const confirm = vi.fn<NonNullable<PerceptionDeps["confirm"]>>(
      async (_agentId, item) => {
        scopes.push(caller.getStore());
        return item;
      },
    );
    const h = setupWake({
      readinessPollMs: 10,
      confirm,
      backgroundWork: async (run) => caller.exit(run),
    });
    await caller.run("start_task", () =>
      h.router.receive("alice", {
        id: "seen",
        sessionKey: "agent:alice:tasks",
        sender: "bob",
        text: "Bob is here.",
        timestamp: NOW + 60_000,
        foreseen: true,
      }),
    );
    h.setTime(NOW + 60_000);
    await vi.waitFor(() => expect(h.deliveries[0]?.ids).toEqual(["seen"]));
    expect(scopes).toEqual([undefined]);
  });

  it("judges and hands over a burst outside the call that delivered it", async () => {
    // Live: stimuli from a CLI `location.place` call were judged inside its
    // scope after the client disconnected, and every decision fell back.
    const caller = new AsyncLocalStorage<string>();
    const scopes: (string | undefined)[] = [];
    const h = setupWake({
      coalesceWindowMs: 10,
      backgroundWork: async (run) => caller.exit(run),
    });
    h.evaluateDecision.mockImplementation(async () => {
      scopes.push(caller.getStore());
      return {
        status: "ok",
        result: {
          answers: { wake_decision: { type: "choice", choice: "WAKE" } },
        },
      };
    });
    await caller.run("location.place", () =>
      h.router.receive("alice", stimulus("placed")),
    );
    await vi.waitFor(() => expect(h.deliveries[0]?.ids).toEqual(["placed"]));
    expect(scopes).toEqual([undefined]);
  });

  it("hands nothing over while the clock is paused, and takes it up on resume", async () => {
    // Live: paused mid-meeting, four characters kept steering each other at
    // one sim instant.
    const h = setupWake();
    h.setSpeed(0);
    await h.router.receive("alice", stimulus("held"));
    expect(h.deliveries).toEqual([]);
    expect(h.evaluateDecision).not.toHaveBeenCalled();
    expect(h.snapshot().pending.map((item) => item.id)).toEqual(["held"]);
    h.setSpeed(1);
    await h.router.resume();
    expect(h.deliveries[0]?.ids).toEqual(["held"]);
  });

  it("calls no model until the models are ready, the console's included", async () => {
    let ready = false;
    const h = setupWake({ systemAgentId: "console" });
    const router = h.restart({ modelsReady: () => ready });
    await router.receive("alice", stimulus("early"));
    await router.receive("console", stimulus("hello", "console"));
    expect(h.deliveries).toEqual([]);
    expect(h.evaluateDecision).not.toHaveBeenCalled();
    ready = true;
    await router.resume();
    expect(h.deliveries.map((d) => d.ids).sort()).toEqual([
      ["early"],
      ["hello"],
    ]);
  });

  it("admits the system agent immediately while peers stay frozen, including busy steering", async () => {
    const h = setupWake({ systemAgentId: "alice" });
    h.setSpeed(0);
    // A long activity must not make console input wait for its sim deadline.
    h.tasks.set("alice", {
      id: "console-task",
      type: "working",
      description: "Assisting Sensei",
      duration: 60,
      startedAt: new Date(NOW).toISOString(),
      endAt: new Date(NOW + 3_600_000).toISOString(),
    });
    await h.router.receive("bob", stimulus("peer-held", "bob"));
    await h.router.receive("alice", stimulus("console"));
    expect(h.deliveries.map((d) => d.ids)).toEqual([["console"]]);
    expect(h.evaluateDecision).not.toHaveBeenCalled();
    await h.router.started("alice", "console-run");
    await h.router.receive("alice", stimulus("follow-up"));
    expect(h.deliveries[1]).toMatchObject({
      mode: "steer",
      ids: ["follow-up"],
    });
    expect(h.snapshot("bob").pending.map((item) => item.id)).toEqual([
      "peer-held",
    ]);
    expect(h.evaluateDecision).not.toHaveBeenCalled();
  });

  it("hands a played character's input to the person, never to the model", async () => {
    const h = setupWake({ played: async (id) => id === "alice" });
    h.setSpeed(0);
    const read: Partial<PerceptionDelivery>[] = [];
    h.router.onRead((delivery) => {
      read.push(delivery);
    });
    await h.router.receive("alice", stimulus("text"));
    await h.router.receive("alice", {
      ...stimulus("sighting", "alice", "Bob is here."),
      sessionKey: "agent:alice:tasks",
      timestamp: NOW + 60_000,
      foreseen: true,
    });
    await h.router.deadline("alice");
    // Paused or not, nothing is judged or handed over, and nothing waits:
    // what happened is read, the rest goes.
    expect(h.deliveries).toEqual([]);
    expect(h.evaluateDecision).not.toHaveBeenCalled();
    expect(read.flatMap(({ ids }) => ids)).toEqual(["text"]);
    expect(h.snapshot().pending).toEqual([]);
  });

  it("clears the queue on takeover, even when a stopped turn halted it", async () => {
    const h = setupWake();
    h.setSpeed(0);
    await h.router.receive("alice", stimulus("waiting"));
    h.states.set("alice", { ...h.snapshot(), stopped: true });
    const read: Partial<PerceptionDelivery>[] = [];
    h.router.onRead((delivery) => {
      read.push(delivery);
    });
    await h.router.takeOver("alice");
    expect(h.snapshot().pending).toEqual([]);
    expect(read.flatMap(({ ids }) => ids)).toEqual(["waiting"]);
  });

  it("keeps the system agent's offstage gate", async () => {
    const h = setupWake({ systemAgentId: "alice", onstage: async () => false });
    h.setSpeed(0);
    await h.router.receive("alice", stimulus("offstage"));
    expect(h.deliveries).toEqual([]);
  });

  it("forgets held sightings going offstage, and keeps the texts", async () => {
    const offstage = new Set<string>();
    const h = setupWake({ onstage: async (id) => !offstage.has(id) });
    await h.router.receive("alice", {
      ...stimulus("sighting", "alice", "Bob is here."),
      timestamp: NOW + 60_000,
      foreseen: true,
    });
    offstage.add("alice");
    await h.router.receive("alice", stimulus("text"));
    await h.router.forgetForeseen("alice");
    expect(h.snapshot().pending.map(({ id }) => id)).toEqual(["text"]);
  });

  it("lets go of lines read by opening their chat, keeping the rest", async () => {
    const h = setupWake();
    const read = stimulus("read");
    const burst = { ...stimulus("burst"), burstKeys: [stimulusKey(read)] };
    h.states.set("alice", {
      pending: [
        { ...read, action: "QUEUE_NEXT" },
        { ...stimulus("later"), action: "QUEUE_NEXT" },
        // Partly read: the unread part still comes up.
        { ...burst, action: "QUEUE_NEXT" },
      ],
    });
    await h.router.readElsewhere("alice", [stimulusKey(read)]);
    expect(h.snapshot().pending.map(({ id }) => id)).toEqual([
      "later",
      "burst",
    ]);
    expect(h.deliveries).toEqual([]);
  });

  it("never holds a sighting for someone offstage", async () => {
    const h = setupWake({ onstage: async () => false });
    await h.router.receive("alice", {
      ...stimulus("sighting", "alice", "Bob is here."),
      foreseen: true,
    });
    expect(h.states.get("alice")).toBeUndefined();
  });

  it("forgets on restart the sightings held from before going offstage", async () => {
    // Live: everyone sent offstage at once left 3,800 sightings held for good,
    // since going offstage again did nothing for those already off.
    const h = setupWake({ onstage: async () => false });
    h.states.set("alice", {
      pending: [
        { ...stimulus("sighting", "alice", "Bob is here."), foreseen: true },
        stimulus("text"),
      ],
    });
    await h.router.recover();
    expect(h.snapshot().pending.map(({ id }) => id)).toEqual(["text"]);
  });

  it("does not give the system agent a foreseen event before its sim timestamp", async () => {
    const h = setupWake({ systemAgentId: "alice" });
    h.setSpeed(0);
    await h.router.receive("alice", {
      ...stimulus("future"),
      timestamp: NOW + 60_000,
    });
    expect(h.deliveries).toEqual([]);
    expect(h.evaluateDecision).not.toHaveBeenCalled();
    h.setTime(NOW + 60_000);
    await h.router.drain("alice");
    expect(h.deliveries[0]?.ids).toEqual(["future"]);
  });

  it("keeps texts to an offstage character, unjudged, until they come back", async () => {
    const offstage = new Set(["alice"]);
    const h = setupWake({ onstage: async (id) => !offstage.has(id) });
    await h.router.receive("alice", stimulus("while-away"));
    await h.router.idleWake("alice");
    expect(h.deliveries).toEqual([]);
    expect(h.evaluateDecision).not.toHaveBeenCalled();
    expect(h.snapshot().pending).toHaveLength(2);
    offstage.delete("alice");
    await h.router.drain("alice");
    expect(h.deliveries).toHaveLength(1);
    expect(h.deliveries[0]?.ids).toContain("while-away");
  });

  it("brings a queue left by a cut-off run along with the overdue check-in", async () => {
    // Live: a run that hit its limit while a message waited stopped the
    // character, and the supervisor skipped anyone with a queue (2026-11-05).
    const h = setup();
    h.tasks.set("alice", {
      id: "lunch",
      type: "eating",
      description: "Lunch",
      duration: 30,
      startedAt: new Date(NOW - 3_600_000).toISOString(),
      endAt: new Date(NOW - 1_800_000).toISOString(),
    });
    h.states.set("alice", {
      pending: [{ ...stimulus("waiting"), action: "QUEUE_NEXT" }],
      brainRun: "cut-off",
    });
    await h.router.ended("alice", "cut-off", true);
    expect(h.deliveries).toEqual([]);
    await h.router.idleWake("alice");
    expect(h.snapshot().stopped).toBe(false);
    expect(h.deliveries).toHaveLength(1);
    expect(h.deliveries[0]?.ids).toEqual([`task-idle:alice:${NOW}`, "waiting"]);
  });

  it("puts a queue that lost its place in the slot line back in it on the next check-in", async () => {
    // Live: the slot was granted under a retired plugin runtime, whose drain
    // threw; the slot went back and the queue waited with nobody in line.
    const h = setup();
    h.tasks.set("alice", {
      id: "nap",
      type: "sleeping",
      description: "Nap",
      duration: 30,
      startedAt: new Date(NOW - 3_600_000).toISOString(),
      endAt: new Date(NOW - 1_800_000).toISOString(),
    });
    h.states.set("alice", {
      pending: [
        { ...stimulus("deadline"), action: "QUEUE_NEXT" },
        {
          ...stimulus(`task-idle:alice:${NOW - 60_000}`),
          sessionKey: "agent:alice:tasks",
          idle: true,
          action: "QUEUE_NEXT",
        },
      ],
    });
    await h.router.idleWake("alice");
    expect(h.deliveries).toHaveLength(1);
    expect(h.deliveries[0]?.ids).toEqual(
      expect.arrayContaining([`task-idle:alice:${NOW - 60_000}`]),
    );
  });

  it("keeps one check-in waiting however often the supervisor asks", async () => {
    const h = setup();
    // A handoff nobody confirmed holds the queue until a restart settles it.
    h.states.set("alice", {
      pending: [{ ...stimulus("held"), action: "QUEUE_NEXT" }],
      deliveries: [
        {
          id: "unconfirmed",
          agentId: "alice",
          mode: "followup",
          message: "held",
          ids: ["held"],
          keys: [stimulusKey(stimulus("held"))],
        },
      ],
      stopped: true,
    });
    await h.router.idleWake("alice");
    h.setTime(NOW + 60_000);
    await h.router.idleWake("alice");
    h.setTime(NOW + 120_000);
    await h.router.idleWake("alice");
    expect(h.deliveries).toEqual([]);
    expect(
      h
        .snapshot()
        .pending.filter((item) => item.idle)
        .map(({ id }) => id),
    ).toEqual([`task-idle:alice:${NOW}`]);
  });

  it("leaves a sighting that has not happened out of what was waiting", async () => {
    const confirm = vi.fn<NonNullable<PerceptionDeps["confirm"]>>(
      async (_agentId, item) => ({ ...item, text: "Bob waves." }),
    );
    const h = setup({ confirm });
    // Live: picking up the phone for a queued chat handed over a crossing
    // stamped a minute later, unconfirmed, with its placeholder text.
    h.states.set("alice", {
      pending: [
        { ...stimulus("waiting"), action: "QUEUE_NEXT" },
        {
          id: "later",
          sessionKey: "agent:alice:tasks",
          sender: "bob",
          text: "Bob is here.",
          timestamp: NOW + 60_000,
          foreseen: true,
        },
      ],
    });
    await h.router.ended("alice", "earlier", false);
    expect(h.deliveries[0]?.ids).toEqual(["waiting"]);
    expect(confirm).not.toHaveBeenCalled();
    expect(h.snapshot().pending.map((item) => item.id)).toEqual(["later"]);
  });
});

describe("Conversation coverage review", () => {
  const answer = (question: string, choice: string) => ({
    status: "ok",
    result: {
      answers: { [question]: { type: "choice", choice } },
    },
  });
  it("discards a queued greeting already covered by the completed reply", async () => {
    const requests: DecisionContextRequest[] = [];
    const assemble = vi.fn(
      async (
        _id: string,
        request: DecisionContextRequest,
      ): Promise<DecisionBatch> => {
        requests.push(request);
        return {
          state: {},
          questions: {
            [request.brainStatus === "idle"
              ? "wake_decision"
              : "attention_allocation"]: { type: "choice", criteria: {} },
          },
        };
      },
    );
    const h = setup({ assembleDecisionContext: assemble });
    await h.router.started("alice", "reply-1");
    h.evaluateDecision.mockResolvedValueOnce(
      answer("attention_allocation", "QUEUE_NEXT"),
    );
    const greeting = stimulus("hello-again", "alice", "Hello");
    await h.router.receive("alice", greeting);
    expect(h.snapshot().pending[0].reviewAfterRun).toBe(true);
    h.evaluateDecision.mockResolvedValueOnce(answer("wake_decision", "IGNORE"));
    await h.router.ended("alice", "reply-1", false);
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.snapshot().pending).toEqual([]);
    expect(requests[1]).toMatchObject({
      queuedReview: true,
      incomingBundle: [{ id: "hello-again" }],
      pendingQueue: [],
    });
    await h.router.drain("alice");
    expect(h.evaluateDecision).toHaveBeenCalledTimes(2);
  });
  it("preserves a new question and delivers it once without another latency delay", async () => {
    const h = setup();
    await h.router.started("alice", "reply-1");
    h.evaluateDecision.mockResolvedValueOnce(
      answer("attention_allocation", "QUEUE_NEXT"),
    );
    await h.router.receive(
      "alice",
      stimulus("new-question", "alice", "Hello, are you still there?"),
    );
    h.evaluateDecision.mockResolvedValueOnce(answer("wake_decision", "WAKE"));
    await h.router.ended("alice", "reply-1", false);
    expect(h.deliveries).toHaveLength(1);
    expect(h.deliveries[0].ids).toEqual(["new-question"]);
    expect(h.snapshot().pending).toEqual([]);
  });
  it("preserves queued input when the coverage judge is unavailable", async () => {
    const h = setup();
    await h.router.started("alice", "reply-1");
    h.evaluateDecision.mockResolvedValueOnce(
      answer("attention_allocation", "QUEUE_NEXT"),
    );
    await h.router.receive("alice", stimulus("uncertain"));
    h.evaluateDecision.mockResolvedValueOnce({
      status: "unavailable",
      reason: "timeout",
    });
    await h.router.ended("alice", "reply-1", false);
    expect(h.deliveries[0].ids).toEqual(["uncertain"]);
  });
  it("answers the console's operator after the short in-person window, not the world's", async () => {
    vi.useFakeTimers();
    const h = setupWake({ coalesceWindowMs: 10000, systemAgentId: "alice" });
    try {
      await h.router.receive("alice", stimulus("help"));
      await vi.advanceTimersByTimeAsync(300);
      expect(h.deliveries[0].ids).toEqual(["help"]);
    } finally {
      h.router.dispose();
      vi.useRealTimers();
    }
  });
  it("brings a remote coalescing window forward for a verified huddle and never resets it", async () => {
    vi.useFakeTimers();
    const h = setupWake({
      coalesceWindowMs: 10000,
      realtime: async (_id, item) => item.sessionKey.includes(":huddle:"),
    });
    try {
      await h.router.receive("alice", stimulus("remote"));
      await vi.advanceTimersByTimeAsync(100);
      const local = {
        ...stimulus("local"),
        sessionKey: "agent:alice:chat:huddle:present",
      };
      await h.router.receive("alice", local);
      await vi.advanceTimersByTimeAsync(100);
      await h.router.receive("alice", {
        ...local,
        id: "local-2",
        sender: "someone-else",
      });
      await vi.advanceTimersByTimeAsync(150);
      expect(h.deliveries[0].ids).toEqual(["remote", "local", "local-2"]);
    } finally {
      h.router.dispose();
      vi.useRealTimers();
    }
  });
});

describe("Brain runs that keep failing", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const failed = (
    h: ReturnType<typeof setup>,
    agentId: string,
    runId: string,
  ): Promise<void> =>
    h.router.noteRunOutcome(agentId, {
      error: "Connection error.",
      at: Date.now(),
      runId,
    });
  const checkedInOn = (h: ReturnType<typeof setup>): string[] =>
    h.deliveries.map((delivery) => delivery.agentId);

  it("stops checking in on everyone, and lets one at a time try again", async () => {
    // Live: with the network down for 3 h, two characters a minute were woken
    // into runs that could only fail, 436 of them (2026-11-12).
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = setup();
    await failed(h, "alice", "run-1");
    await failed(h, "bob", "run-2");
    await h.router.idleWake("dave");
    expect(checkedInOn(h)).toEqual(["dave"]);
    await failed(h, "carol", "run-3");
    await h.router.idleWake("erin");
    expect(checkedInOn(h)).toEqual(["dave"]);
    // A minute on, one try, by whoever is next due.
    vi.advanceTimersByTime(60_000);
    await h.router.idleWake("erin");
    await h.router.idleWake("frank");
    expect(checkedInOn(h)).toEqual(["dave", "erin"]);
    // The next try waits twice as long.
    vi.advanceTimersByTime(119_000);
    await h.router.idleWake("frank");
    expect(checkedInOn(h)).toEqual(["dave", "erin"]);
    vi.advanceTimersByTime(1_000);
    await h.router.idleWake("frank");
    expect(checkedInOn(h)).toEqual(["dave", "erin", "frank"]);
  });

  it("checks in on everyone again once a run gets through", async () => {
    const h = setup();
    await failed(h, "alice", "run-1");
    await failed(h, "bob", "run-2");
    await failed(h, "carol", "run-3");
    await h.router.idleWake("erin");
    expect(checkedInOn(h)).toEqual([]);
    await h.router.noteRunOutcome("bob");
    await h.router.idleWake("erin");
    expect(checkedInOn(h)).toEqual(["erin"]);
  });

  it("counts a failed run once, however many registrations report it", async () => {
    const h = setup();
    await failed(h, "alice", "run-1");
    await failed(h, "alice", "run-1");
    await failed(h, "alice", "run-1");
    await h.router.idleWake("erin");
    expect(checkedInOn(h)).toEqual(["erin"]);
  });

  it("keeps the count when a run was stopped on purpose", async () => {
    // A shutdown or a run limit ends a run without saying whether the provider
    // answers; read as a run that got through, it resumed every check-in.
    const h = setup();
    await failed(h, "alice", "run-1");
    await failed(h, "bob", "run-2");
    await failed(h, "carol", "run-3");
    await h.router.noteRunOutcome("bob", undefined, true);
    await h.router.idleWake("erin");
    expect(checkedInOn(h)).toEqual([]);
  });
});

// A world may be set long before 1970, where sim time is below 0.
describe.each([
  ["now", NOW],
  ["in 1200", Date.parse("1200-06-01T12:00Z")],
])("Minor characters, %s", (_era, NOW) => {
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const SETTINGS = {
    slowAfterHours: 6 as number | "never",
    slowTurnMinutes: 90,
    minActivityMinutes: 10,
  };
  const fromBob = (id: string, timestamp: number): Stimulus => ({
    ...texted(stimulus(id)),
    sender: "bob",
    timestamp,
  });

  /** Alice and Bob heard no player for a day; Alice just had a turn. */
  function slowed(settings = SETTINGS, options: SetupOptions = {}) {
    const h = setupWake({ simulation: () => settings, ...options });
    h.setTime(NOW);
    for (const id of ["alice", "bob"])
      h.states.set(id, {
        pending: [],
        playerAt: NOW - 24 * HOUR,
        turnAt: NOW,
      });
    const at = (minutes: number): number => {
      h.setTime(NOW + minutes * MINUTE);
      return NOW + minutes * MINUTE;
    };
    const drain = () => h.router.drain("alice");
    return { ...h, at, drain };
  }

  it("reads what waited in one turn, without asking Jev", async () => {
    const h = slowed(undefined, { maxBatchSize: 2 });
    for (const minutes of [5, 30, 60])
      await h.router.receive(
        "alice",
        fromBob(`text-${minutes}`, h.at(minutes)),
      );
    h.at(89);
    await h.drain();
    expect(h.deliveries).toEqual([]);

    h.at(90);
    await h.drain();
    expect(h.deliveries.map(({ ids }) => ids)).toEqual([
      ["text-5", "text-30", "text-60"],
    ]);
    expect(h.evaluateDecision).not.toHaveBeenCalled();
    // The next wait is counted from this turn.
    expect(h.snapshot().turnAt).toBe(NOW + 90 * MINUTE);
  });

  it("moves on when an activity ends, with what waited", async () => {
    const h = slowed();
    h.tasks.set("alice", {
      id: "nap",
      type: "miscellaneous",
      description: "Resting",
      startedAt: new Date(NOW).toISOString(),
      endAt: new Date(NOW + 10 * MINUTE).toISOString(),
      duration: 10,
    });
    await h.router.receive("alice", fromBob("text", h.at(5)));
    expect(h.deliveries).toEqual([]);
    h.at(10);
    await h.router.deadline("alice");
    expect(h.deliveries).toHaveLength(1);
    expect(h.deliveries[0].ids).toHaveLength(2);
    expect(h.deliveries[0].ids).toContain("text");
    expect(h.evaluateDecision).not.toHaveBeenCalled();
    // The next wait is counted from this turn.
    expect(h.snapshot().turnAt).toBe(NOW + 10 * MINUTE);
  });

  it("is checked in on without an activity", async () => {
    const h = slowed();
    h.at(5);
    await h.router.idleWake("alice");
    expect(h.deliveries).toHaveLength(1);
  });

  it("lets them sleep", async () => {
    const h = slowed();
    h.tasks.set("alice", {
      id: "night",
      type: "sleeping",
      description: "Asleep",
      startedAt: new Date(NOW).toISOString(),
      endAt: new Date(NOW + 8 * HOUR).toISOString(),
      duration: 480,
    });
    await h.router.receive("alice", fromBob("late", h.at(5)));
    h.at(200);
    await h.drain();
    expect(h.deliveries).toEqual([]);
    h.at(8 * 60);
    await h.drain();
    expect(h.deliveries).toHaveLength(1);
  });

  it.each([
    ["the operator", { sender: "user:jo" }],
    ["a guest", { sender: "guest:discord-abc" }],
    ["a character a person plays", { sender: "bob", byPlayer: true }],
  ])("is back at full pace when %s writes", async (_who, line) => {
    const h = slowed();
    await h.router.receive("alice", fromBob("waits", h.at(5)));
    expect(h.deliveries).toEqual([]);
    await h.router.receive("alice", {
      ...fromBob("player", h.at(6)),
      sessionKey: "agent:alice:chat:group:lounge",
      ...line,
    });
    await vi.waitFor(() => expect(h.deliveries).not.toEqual([]));
    expect(h.deliveries.map(({ ids }) => ids)).toEqual([["player", "waits"]]);
    expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
    expect(h.snapshot().playerAt).toBe(NOW + 6 * MINUTE);
  });

  it("answers a player in person, though what others said there waits", async () => {
    const h = slowed(undefined, {
      realtime: async (_id, item) => item.sessionKey.includes(":huddle:"),
    });
    const here = { sessionKey: "agent:alice:chat:huddle:cafe" };
    await h.router.receive("alice", {
      ...fromBob("waits", h.at(5)),
      ...here,
    });
    expect(h.deliveries).toEqual([]);
    await h.router.receive("alice", {
      ...fromBob("player", h.at(6)),
      ...here,
      sender: "user:jo",
    });
    await vi.waitFor(() => expect(h.deliveries).not.toEqual([]));
    expect(h.deliveries[0].ids).toContain("player");
    expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "a character who isn't minor",
      (h: ReturnType<typeof slowed>) => {
        h.states.set("bob", { pending: [], playerAt: NOW - HOUR });
        return fromBob("now", h.at(5));
      },
    ],
    [
      "the first lines of a conversation in person",
      (h) => ({
        ...stimulus("now"),
        sender: "bob",
        opening: true,
        timestamp: h.at(5),
      }),
    ],
  ] as [string, (h: ReturnType<typeof slowed>) => Stimulus][])(
    "hears %s at once",
    async (_who, line) => {
      const h = slowed();
      await h.router.receive("alice", line(h));
      expect(h.deliveries.map(({ ids }) => ids)).toEqual([["now"]]);
      expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
      expect(h.snapshot().playerAt).toBe(NOW - 24 * HOUR);
    },
  );

  it("never slows anyone when the world says so, or who is new", async () => {
    const never = slowed({ ...SETTINGS, slowAfterHours: "never" });
    await never.router.receive("alice", fromBob("text", never.at(5)));
    expect(never.deliveries).toHaveLength(1);

    const h = slowed();
    h.states.delete("alice");
    await h.router.receive("alice", fromBob("text", h.at(5)));
    expect(h.deliveries).toHaveLength(1);
    expect(h.snapshot().playerAt).toBe(NOW + 5 * MINUTE);
  });

  it("follows a change of the settings while they wait", async () => {
    const settings = { ...SETTINGS };
    const h = slowed(settings);
    await h.router.receive("alice", fromBob("text", h.at(5)));
    settings.slowTurnMinutes = 30;
    h.at(30);
    await h.drain();
    expect(h.deliveries).toHaveLength(1);
  });

  it("tries again at once after a turn that failed", async () => {
    const h = slowed();
    await h.router.noteRunOutcome("alice", {
      error: "no",
      at: 1,
      runId: "run",
    });
    await h.router.receive("alice", fromBob("text", h.at(5)));
    expect(h.deliveries).toHaveLength(1);
  });

  it("is picked back up after a turn that failed with something waiting", async () => {
    const h = slowed();
    await h.router.receive("alice", fromBob("first", h.at(90)));
    await h.router.started("alice", "run");
    await h.router.receive("alice", fromBob("mid-turn", h.at(91)));
    await h.router.ended("alice", "run", true);
    await h.router.noteRunOutcome("alice", {
      error: "no",
      at: 1,
      runId: "run",
    });
    h.at(92);
    await h.router.idleWake("alice");
    expect(h.deliveries).toHaveLength(2);
    expect(h.deliveries[1].ids).toContain("mid-turn");
  });

  it.each(["stopped", "left open by a restart"])(
    "doesn't count a turn that was %s",
    async (how) => {
      const h = slowed();
      await h.router.receive("alice", fromBob("first", h.at(90)));
      await h.router.started("alice", "run");
      expect(h.snapshot().turnAt).toBe(NOW + 90 * MINUTE);
      if (how === "stopped") await h.router.ended("alice", "run", true);
      const again = h.restart();
      await again.recover();
      h.at(91);
      await again.idleWake("alice");
      expect(h.deliveries).toHaveLength(2);
    },
  );

  it("doesn't count a turn that never began", async () => {
    const h = slowed();
    await h.router.receive("alice", fromBob("text", h.at(5)));
    h.deliver.mockImplementationOnce(async (_delivery, lifecycle) => {
      lifecycle.onAbandoned?.();
    });
    h.at(90);
    await expect(h.drain()).rejects.toThrow("rejected");
    h.at(91);
    await h.router.idleWake("alice");
    expect(h.deliveries.at(-1)?.ids).toContain("text");
  });

  it("lets go of what waited once nobody is slowed", async () => {
    const settings = { ...SETTINGS };
    const h = slowed(settings);
    await h.router.receive("alice", fromBob("text", h.at(5)));
    settings.slowAfterHours = "never";
    h.at(6);
    await h.drain();
    expect(h.deliveries).toHaveLength(1);
    expect(h.evaluateDecision).toHaveBeenCalledTimes(1);
  });

  it("doesn't wonder at a slowed friend's silence before their turn", async () => {
    const h = slowed(undefined, {
      confirm: async (_agentId, item) => item,
    });
    h.states.set("alice", { pending: [], playerAt: NOW });
    const since = h.at(5);
    await h.router.receive("alice", {
      ...fromBob("silence:1:0", since + 3 * MINUTE),
      text: "nothing new",
      foreseen: true,
      silence: { messageId: "1", looks: 0, since },
    });
    h.at(8);
    await h.drain();
    expect(h.deliveries).toEqual([]);
    expect(h.evaluateDecision).not.toHaveBeenCalled();
    expect(h.snapshot().pending[0].timestamp).toBe(NOW + 93 * MINUTE);
  });
});
