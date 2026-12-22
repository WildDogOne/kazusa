import { describe, expect, it, vi } from "vitest";
import type {
  DecisionBatch,
  DecisionProviderV1,
} from "openclaw/plugin-sdk/decisions";
import { setCallSink, type OwnCall } from "../recorder/calls.ts";
import {
  buildPrompt,
  createSwitchingDecisionProvider,
  describeAnswers,
  distribution,
  evaluateWithLlm,
  failureReason,
  firstJsonObject,
  isLlmDecision,
  llmDecisionModel,
  llmDecisionRef,
  type LlmComplete,
  responseFormat,
  toAnswers,
} from "./llm.ts";

const batch: DecisionBatch = {
  state: "Airi sent a message.",
  questions: {
    wake: {
      type: "choice",
      instructions: "Does she look up?",
      criteria: { WAKE: "Look", IGNORE: "Don't" },
    },
    latency: { type: "score", criteria: ["Now", "Soon", "Later"] },
    urgent: { type: "boolean", instructions: "Is this urgent?" },
  },
};

const reply = {
  wake: { WAKE: 0.8, IGNORE: 0.2 },
  latency: { "0": 0.5, "1": 0.5, "2": 0 },
  urgent: { true: 0.25, false: 0.75 },
};

function context(overrides = {}) {
  return {
    model: "jev",
    agentId: "airi",
    signal: new AbortController().signal,
    deadlineMonotonicMs: performance.now() + 10_000,
    ...overrides,
  };
}

describe("llm decision refs", () => {
  it("round-trips a chat model ref", () => {
    const ref = llmDecisionRef("openrouter/local-pool");
    expect(ref).toBe("llm:openrouter/local-pool");
    expect(isLlmDecision(ref)).toBe(true);
    expect(llmDecisionModel(ref)).toBe("openrouter/local-pool");
  });

  it("is not a Jev route, off, or a bare prefix", () => {
    expect(isLlmDecision("openrouter/jev-latest")).toBe(false);
    expect(isLlmDecision("off")).toBe(false);
    expect(isLlmDecision("llm:")).toBe(false);
    expect(isLlmDecision(undefined)).toBe(false);
  });
});

describe("buildPrompt", () => {
  it("shows the state, every question's instructions and options, and the shape", () => {
    const prompt = buildPrompt(batch);
    expect(prompt).toContain("Airi sent a message.");
    expect(prompt).toContain("## wake");
    expect(prompt).toContain("Does she look up?");
    expect(prompt).toContain("- WAKE: Look");
    expect(prompt).toContain("- 2: Later");
    expect(prompt).toContain("- true");
    expect(prompt).toContain(
      JSON.stringify({
        wake: { WAKE: "<probability>", IGNORE: "<probability>" },
        latency: {
          "0": "<probability>",
          "1": "<probability>",
          "2": "<probability>",
        },
        urgent: { true: "<probability>", false: "<probability>" },
      }),
    );
  });

  it("asks for every option of every question in the schema", () => {
    const format = responseFormat(batch) as {
      json_schema: {
        schema: {
          required: string[];
          properties: Record<string, { required: string[] }>;
        };
      };
    };
    expect(format.json_schema.schema.required).toEqual([
      "wake",
      "latency",
      "urgent",
    ]);
    expect(format.json_schema.schema.properties.latency.required).toEqual([
      "0",
      "1",
      "2",
    ]);
  });
});

describe("firstJsonObject", () => {
  it("finds the object inside a fence and prose", () => {
    expect(
      firstJsonObject('Sure:\n```json\n{"a": {"b": "}"}}\n```\nDone.'),
    ).toEqual({ a: { b: "}" } });
  });

  it("is undefined without a whole object", () => {
    expect(firstJsonObject("no json")).toBeUndefined();
    expect(firstJsonObject('{"a": 1')).toBeUndefined();
  });
});

describe("distribution", () => {
  it("normalizes, and reads percentages as such", () => {
    expect(distribution({ A: 0.6, B: 0.6 }, ["A", "B"])).toEqual([0.5, 0.5]);
    expect(distribution({ A: 80, B: 20 }, ["A", "B"])).toEqual([0.8, 0.2]);
  });

  it("counts missing, negative and non-numbers as 0, but not all of them", () => {
    expect(distribution({ A: "1", B: -3, C: "x" }, ["A", "B", "C"])).toEqual([
      1, 0, 0,
    ]);
    expect(distribution({ A: 0 }, ["A", "B"])).toBeUndefined();
    expect(distribution([1, 2], ["0", "1"])).toBeUndefined();
  });
});

describe("toAnswers", () => {
  it("answers each question in its own type, as Jev would", () => {
    expect(toAnswers(batch, reply)).toEqual({
      wake: {
        type: "choice",
        choice: "WAKE",
        probabilities: { WAKE: 0.8, IGNORE: 0.2 },
        confidence: 0.8,
      },
      latency: {
        type: "score",
        score: 0.5,
        probabilities: [0.5, 0.5, 0],
        confidence: 0.5,
      },
      urgent: { type: "boolean", probabilityTrue: 0.25 },
    });
  });

  it("is undefined when a question goes unanswered", () => {
    expect(toAnswers(batch, { wake: reply.wake })).toBeUndefined();
  });
});

describe("describeAnswers", () => {
  it("lists each question's spread, leaving out options at 0", () => {
    expect(describeAnswers(batch, toAnswers(batch, reply)!)).toBe(
      "wake WAKE=.80 IGNORE=.20; latency 0=.50 1=.50 -> 0.50; urgent true=.25",
    );
  });

  it("counts a certainty as 1", () => {
    expect(
      describeAnswers(
        batch,
        toAnswers(batch, {
          ...reply,
          wake: { WAKE: 1, IGNORE: 0 },
        })!,
      ),
    ).toMatch(/^wake WAKE=1.00;/);
  });
});

describe("failureReason", () => {
  it("names authentication, rate limits and the rest", () => {
    expect(failureReason(new Error("401 Unauthorized"))).toBe("authentication");
    expect(failureReason(new Error("HTTP 429 Too Many Requests"))).toBe(
      "rate-limited",
    );
    expect(failureReason(new Error("socket hang up"))).toBe("transport");
  });
});

describe("evaluateWithLlm", () => {
  it("asks the model and answers in the contract's shape, noting the call", async () => {
    const calls: OwnCall[] = [];
    setCallSink((call) => calls.push(call));
    const complete = vi.fn<LlmComplete>(async () => ({
      text: JSON.stringify(reply),
      model: "local-pool",
      usage: { inputTokens: 100, outputTokens: 20 },
    }));
    const info = vi.fn();
    const outcome = await evaluateWithLlm(
      { complete, info },
      "openrouter/local-pool",
      batch,
      context(),
    );
    setCallSink(undefined);
    expect(info).toHaveBeenCalledWith(
      "LLM decision airi via openrouter/local-pool: wake WAKE=.80 IGNORE=.20; latency 0=.50 1=.50 -> 0.50; urgent true=.25",
    );
    expect(outcome.status).toBe("ok");
    if (outcome.status !== "ok") return;
    expect(outcome.result.answers.wake).toMatchObject({ choice: "WAKE" });
    expect(outcome.result.usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
    });
    expect(complete.mock.calls[0][0]).toMatchObject({
      model: "openrouter/local-pool",
      temperature: 0,
      reasoning: "off",
    });
    expect(complete.mock.calls[0][0]).not.toHaveProperty("agentId");
    expect(calls).toEqual([
      expect.objectContaining({
        kind: "decision",
        provider: "openrouter",
        model: "openrouter/local-pool",
        outcome: "ok",
        input: 100,
        output: 20,
      }),
    ]);
  });

  it("is an invalid response when the reply misses a question", async () => {
    const outcome = await evaluateWithLlm(
      {
        complete: async () => ({
          text: JSON.stringify({ wake: reply.wake }),
          model: "m",
        }),
      },
      "p/m",
      batch,
      context(),
    );
    expect(outcome).toEqual({
      status: "unavailable",
      reason: "invalid-response",
    });
  });

  it("maps a failed call to a reason, and says why", async () => {
    const warn = vi.fn();
    const outcome = await evaluateWithLlm(
      {
        complete: async () => {
          throw new Error("429 rate limit");
        },
        warn,
      },
      "p/m",
      batch,
      context(),
    );
    expect(outcome).toEqual({ status: "unavailable", reason: "rate-limited" });
    expect(warn).toHaveBeenCalledWith(
      "LLM decision via p/m failed (rate-limited): 429 rate limit",
    );
  });

  it("does not call past the deadline", async () => {
    const complete = vi.fn<LlmComplete>();
    const outcome = await evaluateWithLlm(
      { complete },
      "p/m",
      batch,
      context({ deadlineMonotonicMs: performance.now() - 1 }),
    );
    expect(outcome).toEqual({ status: "unavailable", reason: "transport" });
    expect(complete).not.toHaveBeenCalled();
  });

  it("rethrows when cancelled", async () => {
    const controller = new AbortController();
    const outcome = evaluateWithLlm(
      {
        complete: async () => {
          controller.abort();
          throw new Error("aborted");
        },
      },
      "p/m",
      batch,
      context({ signal: controller.signal }),
    );
    await expect(outcome).rejects.toThrow();
  });
});

describe("createSwitchingDecisionProvider", () => {
  const jevOutcome = {
    status: "ok" as const,
    result: { model: "jev", answers: {} },
  };
  const jev = (ready = true): DecisionProviderV1 => ({
    id: "kazusa",
    contractVersion: 1,
    isReady: () => ready,
    evaluate: vi.fn(async () => jevOutcome),
  });

  it("asks the chat model for an llm: pick", async () => {
    const complete = vi.fn<LlmComplete>(async () => ({
      text: JSON.stringify(reply),
      model: "m",
    }));
    const inner = jev();
    const provider = createSwitchingDecisionProvider({
      jev: inner,
      llm: { complete },
      decision: async () => "llm:openrouter/local-pool",
    });
    const outcome = await provider.evaluate(batch, context());
    expect(outcome.status).toBe("ok");
    expect(complete).toHaveBeenCalledOnce();
    expect(inner.evaluate).not.toHaveBeenCalled();
  });

  it("leaves anything else to Jev", async () => {
    const inner = jev();
    const provider = createSwitchingDecisionProvider({
      jev: inner,
      llm: { complete: vi.fn<LlmComplete>() },
      decision: async () => "openrouter/jev-latest",
    });
    expect(await provider.evaluate(batch, context())).toBe(jevOutcome);
  });

  it("tells of a new pick, not of the first or the same", async () => {
    let pick = "openrouter/jev-latest";
    const onSwitch = vi.fn();
    const provider = createSwitchingDecisionProvider({
      jev: jev(),
      llm: {
        complete: vi.fn<LlmComplete>(async () => ({
          text: JSON.stringify(reply),
          model: "m",
        })),
      },
      decision: async () => pick,
      onSwitch,
    });
    await provider.evaluate(batch, context());
    await provider.evaluate(batch, context());
    expect(onSwitch).not.toHaveBeenCalled();
    pick = "llm:openrouter/local-pool";
    await provider.evaluate(batch, context());
    await provider.evaluate(batch, context());
    expect(onSwitch).toHaveBeenCalledOnce();
  });

  it("says Jev has no key rather than asking it", async () => {
    const inner = jev(false);
    const provider = createSwitchingDecisionProvider({
      jev: inner,
      llm: { complete: vi.fn<LlmComplete>() },
      decision: async () => undefined,
    });
    expect(await provider.evaluate(batch, context())).toEqual({
      status: "unavailable",
      reason: "credentials-unavailable",
    });
    expect(inner.evaluate).not.toHaveBeenCalled();
  });
});
