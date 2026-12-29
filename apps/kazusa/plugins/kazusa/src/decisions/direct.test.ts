import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DecisionBatch,
  ProviderDecisionOutcome,
} from "openclaw/plugin-sdk/decisions";
import { directDecisions, resetDecisionHealth } from "./direct.ts";
import { decisionFailures } from "./failures.ts";
import type { JevProvider } from "./jev.ts";

const batch: DecisionBatch = {
  state: "Airi sent a message.",
  questions: {
    wake: { type: "choice", criteria: { WAKE: "Look", IGNORE: "Don't" } },
    latency: { type: "score", criteria: ["Now", "Later"] },
  },
};

const answered: ProviderDecisionOutcome = {
  status: "ok",
  result: {
    model: "jev-1.14",
    answers: {
      wake: {
        type: "choice",
        choice: "WAKE",
        probabilities: { WAKE: 0.9, IGNORE: 0.1 },
      },
      latency: { type: "score", score: 0.5, probabilities: [0.5, 0.5] },
    },
  },
};

const options = () => ({
  agentId: "airi",
  purpose: "perception.wake_decision",
  rubricVersion: "7",
  timeoutMs: 1_000,
  signal: new AbortController().signal,
});

function provider(
  evaluate: JevProvider["evaluate"],
  ready = true,
): JevProvider & { evaluate: ReturnType<typeof vi.fn> } {
  return {
    id: "kazusa",
    contractVersion: 1,
    isReady: () => ready,
    evaluate: vi.fn(evaluate),
  };
}

beforeEach(() => {
  resetDecisionHealth();
  decisionFailures().clear();
});
afterEach(() => vi.useRealTimers());

describe("direct decisions", () => {
  it("runs any number of calls at once, where OpenClaw refused a fifth", async () => {
    const release = Promise.withResolvers<void>();
    const jev = provider(async () => {
      await release.promise;
      return answered;
    });
    const evaluate = directDecisions(jev);
    const calls = Array.from({ length: 12 }, () => evaluate(batch, options()));
    release.resolve();
    const outcomes = await Promise.all(calls);
    expect(outcomes.every(({ status }) => status === "ok")).toBe(true);
    expect(jev.evaluate).toHaveBeenCalledTimes(12);
    expect(jev.evaluate.mock.calls[0]?.[1]).toMatchObject({ agentId: "airi" });
  });

  it("refuses answers that don't fit the questions", async () => {
    const evaluate = directDecisions(
      provider(async () => ({
        status: "ok",
        result: {
          model: "jev",
          answers: {
            wake: { type: "choice", choice: "PANIC", probabilities: {} },
            latency: { type: "score", score: 0, probabilities: [1, 0] },
          },
        },
      })),
    );
    expect(await evaluate(batch, options())).toEqual({
      status: "unavailable",
      reason: "invalid-response",
    });
  });

  it("stops calling a failing provider for a while after three failures", async () => {
    const jev = provider(async () => ({
      status: "unavailable",
      reason: "transport",
    }));
    const evaluate = directDecisions(jev);
    for (let i = 0; i < 3; i++) await evaluate(batch, options());
    expect(await evaluate(batch, options())).toEqual({
      status: "unavailable",
      reason: "circuit-open",
    });
    expect(jev.evaluate).toHaveBeenCalledTimes(3);
  });

  it("waits out a rate limit before calling again", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const jev = provider(async () => ({
      status: "unavailable",
      reason: "rate-limited",
      retryAfterMs: 20_000,
    }));
    const evaluate = directDecisions(jev);
    await evaluate(batch, options());
    vi.advanceTimersByTime(19_000);
    expect((await evaluate(batch, options())).status).toBe("unavailable");
    expect(jev.evaluate).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_001);
    jev.evaluate.mockResolvedValueOnce(answered);
    expect((await evaluate(batch, options())).status).toBe("ok");
  });

  it("calls a slow answer a missed deadline, not a sick provider", async () => {
    const jev = provider(
      (_batch, context) =>
        new Promise((_resolve, reject) => {
          context.signal.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        }),
    );
    const evaluate = directDecisions(jev);
    for (let i = 0; i < 4; i++)
      expect(await evaluate(batch, { ...options(), timeoutMs: 1 })).toEqual({
        status: "unavailable",
        reason: "deadline",
      });
    expect(jev.evaluate).toHaveBeenCalledTimes(4);
  });

  it("sends nothing without a key", async () => {
    const jev = provider(async () => answered, false);
    expect(await directDecisions(jev)(batch, options())).toEqual({
      status: "unavailable",
      reason: "credentials-unavailable",
    });
    expect(jev.evaluate).not.toHaveBeenCalled();
  });

  it("lets an optional caller's failures stop nobody, and heeds the breaker itself", async () => {
    const sick = provider(async () => ({
      status: "unavailable",
      reason: "rate-limited",
      retryAfterMs: 20_000,
    }));
    const extra = directDecisions(sick, undefined, { optional: true });
    for (let i = 0; i < 4; i += 1) await extra(batch, options());
    expect(sick.evaluate).toHaveBeenCalledTimes(4);
    expect(decisionFailures().of("airi")).toBeUndefined();
    expect(
      (await directDecisions(provider(async () => answered))(batch, options()))
        .status,
    ).toBe("ok");
    await directDecisions(sick)(batch, options());
    expect(await extra(batch, options())).toEqual({
      status: "unavailable",
      reason: "circuit-open",
    });
    expect(decisionFailures().of("airi")).toBeDefined();
  });

  it("rejects when the caller cancels", async () => {
    const controller = new AbortController();
    const jev = provider(async () => {
      controller.abort(new Error("Cancelled"));
      throw new Error("aborted");
    });
    await expect(
      directDecisions(jev)(batch, { ...options(), signal: controller.signal }),
    ).rejects.toThrow("Cancelled");
  });

  describe("tells whose decision failed, until one gets through", () => {
    const of = () => decisionFailures().of("airi");

    it("with why and whose model it was", async () => {
      const jev = provider(async () => answered);
      const evaluate = directDecisions(jev, async () => "ollama");
      const changed = vi.fn();
      const stop = decisionFailures().onChange(changed);
      jev.evaluate.mockResolvedValueOnce({
        status: "unavailable",
        reason: "unsupported-input",
        why: "context_overflow",
      });
      await evaluate(batch, options());
      expect(of()).toMatchObject({
        reason: "context_overflow",
        provider: "ollama",
      });
      await evaluate(batch, options());
      expect(of()).toBeUndefined();
      // Nothing to say while they keep getting through.
      await evaluate(batch, options());
      expect(changed.mock.calls).toEqual([["airi"], ["airi"]]);
      stop();
    });

    it("when it takes too long, by the caller's clock too", async () => {
      const slow = provider(
        (_batch, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () =>
              reject(signal.reason as Error),
            );
          }),
      );
      await directDecisions(slow)(batch, { ...options(), timeoutMs: 1 });
      expect(of()?.reason).toBe("timeout");
      decisionFailures().clear();
      await expect(
        directDecisions(slow)(batch, {
          ...options(),
          signal: AbortSignal.timeout(1),
        }),
      ).rejects.toThrow();
      expect(of()?.reason).toBe("timeout");
    });

    it("but not once another model is picked, whose breaker it leaves alone", async () => {
      const release = Promise.withResolvers<void>();
      const old = provider(async () => {
        await release.promise;
        return {
          status: "unavailable",
          reason: "rate-limited",
          retryAfterMs: 20_000,
        };
      });
      const late = directDecisions(old)(batch, options());
      resetDecisionHealth();
      decisionFailures().clear();
      release.resolve();
      await late;
      expect(of()).toBeUndefined();
      const picked = directDecisions(provider(async () => answered));
      expect((await picked(batch, options())).status).toBe("ok");
    });

    it("but not when it's cancelled, or there's no model to ask", async () => {
      const controller = new AbortController();
      const jev = provider(async () => {
        controller.abort(new Error("Cancelled"));
        throw new Error("aborted");
      });
      await directDecisions(jev)(batch, {
        ...options(),
        signal: controller.signal,
      }).catch(() => undefined);
      await directDecisions(provider(async () => answered, false))(
        batch,
        options(),
      );
      expect(of()).toBeUndefined();
    });
  });
});
