import type { BrainTurn } from "@kazusa/client";
import { describe, expect, it } from "vitest";
import {
  brainTurns,
  callOf,
  withClosings,
  withFailure,
  withRun,
} from "./brain-trace.ts";

const user = (entryId: string, content: unknown, timestamp = 1) => ({
  entryId,
  message: { role: "user", content, timestamp },
});
const assistant = (
  entryId: string,
  runId: string | undefined,
  content: unknown,
  extra: Record<string, unknown> = {},
) => ({
  entryId,
  message: {
    role: "assistant",
    content,
    timestamp: 2,
    __openclaw: runId ? { runId } : {},
    ...extra,
  },
});
const usage = (input: number, output: number, cost?: number) => ({
  input,
  output,
  cacheRead: 1,
  cacheWrite: 0,
  totalTokens: input + output + 1,
  ...(cost === undefined ? {} : { cost: { total: cost } }),
});

describe("brainTurns", () => {
  it("makes one turn per run and one call per assistant message", () => {
    const turns = brainTurns([
      user("u1", "wake up"),
      assistant(
        "a1",
        "run-1",
        [
          { type: "thinking", thinking: "hmm" },
          {
            type: "toolCall",
            id: "t1",
            name: "start_task",
            arguments: { a: 1 },
          },
        ],
        { provider: "zai", model: "glm", usage: usage(10, 5, 0.5) },
      ),
      {
        entryId: "r1",
        message: {
          role: "toolResult",
          toolCallId: "t1",
          content: [{ type: "text", text: "blocked" }],
          isError: true,
        },
      },
      assistant("a2", "run-1", [{ type: "text", text: "NO_REPLY" }], {
        usage: usage(20, 1, 0.25),
      }),
      user("u2", [{ type: "text", text: "again" }]),
      assistant("a3", "run-2", [{ type: "text", text: "ok" }]),
    ]);

    expect(turns.map((turn) => turn.id)).toEqual(["run-1", "run-2"]);
    expect(turns[0].prompts).toEqual(["wake up"]);
    expect(turns[0].calls).toHaveLength(2);
    expect(turns[0].calls[0].model).toBe("glm");
    expect(turns[0].calls[0].steps[1]).toMatchObject({
      type: "tool",
      name: "start_task",
      result: "blocked",
      isError: true,
    });
    expect(turns[0].usage).toMatchObject({
      input: 30,
      output: 6,
      total: 38,
      cost: 0.75,
    });
    expect(turns[1].prompts).toEqual(["again"]);
    expect(turns[1].usage).toBeUndefined();
  });

  it("keeps a tool call with no result, which may still have run", () => {
    const [turn] = brainTurns([
      assistant("a1", "run-1", [
        { type: "toolCall", id: "t1", name: "send_message", arguments: {} },
      ]),
    ]);
    const step = turn.calls[0].steps[0];
    expect(step).toMatchObject({ type: "tool", name: "send_message" });
    expect(step).not.toHaveProperty("result");
  });

  it("attaches input that arrives mid-run to that run", () => {
    const [turn, ...rest] = brainTurns([
      assistant("a1", "run-1", [{ type: "text", text: "one" }]),
      user("u1", "steer"),
      assistant("a2", "run-1", [{ type: "text", text: "two" }]),
    ]);
    expect(rest).toEqual([]);
    expect(turn.prompts).toEqual(["steer"]);
  });

  it("returns input no run has reached as a last turn with no calls", () => {
    const turns = brainTurns([
      assistant("a1", "run-1", [{ type: "text", text: "one" }]),
      user("u1", "waiting"),
    ]);
    expect(turns[1]).toMatchObject({ prompts: ["waiting"], calls: [] });
  });

  it("keeps a prompt whose run left no reply apart from the next turn", () => {
    const turns = brainTurns([
      user("u1", "first", 10),
      user("u2", "second", 20),
      assistant("a1", "run-2", [{ type: "text", text: "ok" }]),
    ]);
    expect(turns).toMatchObject([
      { id: "waiting:u1", at: 10, prompts: ["first"], calls: [] },
      { id: "run-2", at: 20, prompts: ["second"] },
    ]);
  });

  it("puts a steer with the run it joined, replied to or not", () => {
    const steer = (entryId: string, content: string, runId: string) => ({
      entryId,
      message: {
        role: "user",
        content,
        __openclaw: { steerTargetRunId: runId },
      },
    });
    const turns = brainTurns([
      user("u1", "first"),
      steer("s1", "before its first reply", "run-1"),
      assistant("a1", "run-1", [{ type: "text", text: "ok" }]),
      steer("s2", "too late", "run-1"),
      user("u2", "second"),
    ]);
    expect(turns.map(({ prompts }) => prompts)).toEqual([
      ["first", "before its first reply", "too late"],
      ["second"],
    ]);
  });

  it("clips very long text", () => {
    const [turn] = brainTurns([user("u1", "x".repeat(9000))]);
    expect(turn.prompts[0]).toContain("… (1000 more characters)");
  });

  it("has no turns for an empty transcript", () => {
    expect(brainTurns([])).toEqual([]);
  });
});

describe("withClosings", () => {
  const text = (value: string, extra = {}) =>
    callOf("closing", {
      role: "assistant",
      content: [{ type: "text", text: value }],
      timestamp: 15,
      ...extra,
    });
  const unanswered: BrainTurn = {
    id: "waiting:u1",
    at: 10,
    prompts: ["hi"],
    calls: [],
  };
  const acted: BrainTurn = {
    id: "run-1",
    at: 10,
    prompts: ["hi"],
    calls: [
      { id: "c", steps: [{ type: "tool", id: "t", name: "speak", input: "" }] },
    ],
  };

  it("puts a lost reply in the prompt it answered", () => {
    const next: BrainTurn = { ...unanswered, id: "waiting:u2", at: 20 };
    const call = text("`speak` [face=happy] Hello!", { usage: usage(3, 4) });
    const [first, second] = withClosings(
      [unanswered, next],
      [{ runId: "run-1", call }],
    );
    expect(first).toMatchObject({
      id: "run-1",
      prompts: ["hi"],
      calls: [{ closing: "typed" }],
      usage: { total: 8 },
    });
    expect(second).toBe(next);
  });
  it("adds a note after what the run did", () => {
    const [turn] = withClosings(
      [acted],
      [{ runId: "run-1", call: text("Finally got some peace.\nNO_REPLY") }],
    );
    expect(turn.calls.map(({ closing }) => closing)).toEqual([
      undefined,
      "note",
    ]);
  });
  it("leaves out silence after acting", () => {
    const closings = [{ runId: "run-1", call: text("NO_REPLY") }];
    expect(withClosings([acted], closings)).toEqual([acted]);
    expect(withClosings([unanswered], closings)[0].calls[0].closing).toBe(
      "silent",
    );
  });
  it("adds nothing twice, or to another run's turn", () => {
    const call = text("Done.");
    const saved = { ...acted, calls: [...acted.calls, call] };
    expect(withClosings([saved], [{ runId: "run-1", call }])).toEqual([saved]);
    expect(withClosings([acted], [{ runId: "run-9", call }])).toEqual([acted]);
  });
});

describe("withRun", () => {
  const thinking = { phase: "thinking" } as const;
  const waiting: BrainTurn = { id: "waiting:u1", prompts: ["hi"], calls: [] };
  const replied: BrainTurn = {
    id: "run-1",
    prompts: [],
    calls: [{ id: "c", steps: [] }],
  };

  it("marks only the latest turn", () => {
    expect(withRun([replied, waiting], thinking).map(({ run }) => run)).toEqual(
      [undefined, thinking],
    );
  });
  it("leaves every turn over with no run", () => {
    expect(withRun([waiting], undefined)).toEqual([waiting]);
  });
  it("leaves an old prompt alone while the next turn is prepared", () => {
    expect(withRun([waiting], { phase: "waiting" })).toEqual([waiting]);
    const run = { phase: "waiting", since: 5 } as const;
    expect(withRun([waiting], run)[0].run).toBe(run);
  });
  it("doesn't call a turn with replies waiting", () => {
    expect(withRun([replied], { phase: "waiting", since: 5 })).toEqual([
      replied,
    ]);
    expect(withRun([replied], thinking, "run-1")[0].run).toBe(thinking);
  });
  it("leaves the turn before alone until the new one's prompt is written", () => {
    expect(withRun([replied], thinking, "run-2")).toEqual([replied]);
  });
});

describe("withFailure", () => {
  const turn = (id: string, error?: string): BrainTurn => ({
    id,
    prompts: [],
    calls: error ? [{ id: "c", error, steps: [] }] : [],
  });
  const failure = { error: "No API key", at: 9, runId: "run-2" };

  it("adds nothing without a failure", () => {
    expect(withFailure([turn("run-1")], undefined)).toEqual([turn("run-1")]);
  });
  it("marks the run it belongs to", () => {
    expect(withFailure([turn("run-2")], failure)[0].error).toBe("No API key");
  });
  it("marks prompts that never reached a model call", () => {
    const [waiting] = withFailure([turn("waiting:e1")], failure);
    expect(waiting.error).toBe("No API key");
  });
  it("leaves the failure out of the turn that came after it", () => {
    const now: BrainTurn = {
      ...turn("waiting:e2"),
      run: { phase: "waiting" },
    };
    const [failed, next] = withFailure([turn("waiting:e1"), now], failure);
    expect(failed.error).toBe("No API key");
    expect(next).toEqual(now);
    expect(
      withFailure([turn("run-1"), now], failure).map(({ id }) => id),
    ).toEqual(["run-1", "run-2", "waiting:e2"]);
  });
  it("adds a turn when the transcript holds nothing for it", () => {
    const turns = withFailure([turn("run-1")], failure);
    expect(turns.map(({ id }) => id)).toEqual(["run-1", "run-2"]);
    expect(turns[1].error).toBe("No API key");
  });
  it("doesn't repeat an error the host recorded", () => {
    const turns = withFailure([turn("run-2", "401")], failure);
    expect(turns[0].error).toBeUndefined();
  });
  it("says why on the failed turn, recorded on a call or not", () => {
    const why = { ...failure, reason: "billing", provider: "openrp" };
    const told = {
      error: "No API key",
      at: 9,
      reason: "billing",
      provider: "openrp",
    };
    expect(withFailure([turn("run-2", "402")], why)[0].failure).toEqual(told);
    expect(withFailure([turn("run-1")], why)[1].failure).toEqual(told);
    expect(withFailure([turn("run-1")], why)[0].failure).toBeUndefined();
  });
});
