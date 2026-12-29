import type {
  DecisionBatch,
  DecisionBatchResult,
  DecisionRuntimeV1,
  ProviderFailureReason,
} from "openclaw/plugin-sdk/decisions";
import { deadlineSignal } from "../deadline.ts";
import { decisionFailures } from "./failures.ts";
import type { JevProvider } from "./jev.ts";

/**
 * Jev, called directly rather than through `api.runtime.decisions`. OpenClaw's
 * decision host admits four calls per provider at once and refuses the rest,
 * which live sent 38% of attention to the fallback in bursts. Kazusa's callers
 * hold one call per character at a time (Perception's lock, under which
 * Location's `notice` also judges), so the onstage cast bounds concurrency.
 *
 * What this keeps from the host: a deadline, answers checked against the
 * questions, and a breaker that stops calling a failing provider for a while.
 * What it gives up: OpenClaw's decision counters (`inspect`) and reload
 * retirement, which each caller's own lifetime signal covers.
 */

/**
 * The breaker's limits are OpenClaw's, so it behaves as the host's does. The
 * budget is Kazusa's own: a call may take up to a minute where the host allows
 * 30s, so a slower fallback model (a local model's outage handed to a busier
 * one) still answers, late; 30s sent a third of decisions to the fallback.
 */
const MAX_BUDGET_MS = 60_000;
const FAILURES_TO_OPEN = 3;
const COOLDOWN_MS = 10_000;
const MAX_COOLDOWN_MS = 60_000;

/** Failures that say nothing about the provider's health. */
const NOT_THE_PROVIDER: readonly ProviderFailureReason[] = [
  "credentials-unavailable",
  "unsupported-input",
];

interface Health {
  failures: number;
  openUntil: number;
}

// Every registration in the process calls the same provider.
const HEALTH = Symbol.for("kazusa.decisions.health");
function sharedHealth(): Health {
  const scope = globalThis as { [HEALTH]?: Health };
  return (scope[HEALTH] ??= { failures: 0, openUntil: 0 });
}

/** Starts afresh: a decision still under way counts against the old one. */
export function resetDecisionHealth(): void {
  (globalThis as { [HEALTH]?: Health })[HEALTH] = {
    failures: 0,
    openUntil: 0,
  };
}

function trip(health: Health, retryAfterMs?: number): void {
  health.failures += 1;
  if (health.failures < FAILURES_TO_OPEN && retryAfterMs === undefined) return;
  health.failures = 0;
  health.openUntil =
    performance.now() +
    Math.min(Math.max(COOLDOWN_MS, retryAfterMs ?? 0), MAX_COOLDOWN_MS);
}

const timedOut = (signal: AbortSignal): boolean =>
  signal.reason instanceof Error && signal.reason.name === "TimeoutError";

/** Every question answered, in its own type and terms. */
function answersAll(
  batch: DecisionBatch,
  result: DecisionBatchResult,
): boolean {
  return Object.entries(batch.questions).every(([id, question]) => {
    const answer = result.answers[id];
    if (answer?.type !== question.type) return false;
    if (answer.type === "choice" && question.type === "choice")
      return Object.hasOwn(question.criteria, answer.choice);
    if (answer.type === "score" && question.type === "score")
      return (
        Number.isFinite(answer.score) &&
        answer.score >= 0 &&
        answer.score <= question.criteria.length - 1
      );
    return true;
  });
}

export function directDecisions(
  provider: JevProvider,
  /** Whose model decides now, to name in a failure. */
  decider: () => Promise<string | undefined> = async () => undefined,
  /**
   * `optional`: nothing waits on these answers, so how they fare neither stops
   * the calls that matter nor shows as the character's. An open breaker stops
   * them too.
   */
  { optional = false }: { readonly optional?: boolean } = {},
): DecisionRuntimeV1["evaluate"] {
  return async (batch, options) => {
    const health = sharedHealth();
    /** Another model was picked since: this one's result is past. */
    const past = (): boolean => sharedHealth() !== health;
    const failed = async (reason: string): Promise<void> => {
      if (optional || !options.agentId) return;
      const by = await decider().catch(() => undefined);
      if (past()) return;
      decisionFailures().note(options.agentId, {
        error: `Decision failed: ${reason}`,
        at: Date.now(),
        reason,
        ...(by ? { provider: by } : {}),
      });
    };
    /** A decision got through, or there's no model to ask. */
    const settled = (): void => {
      if (!optional && options.agentId && !past())
        decisionFailures().note(options.agentId, undefined);
    };
    options.signal.throwIfAborted();
    if (health.openUntil > performance.now())
      return { status: "unavailable", reason: "circuit-open" };
    if (provider.isReady && !provider.isReady()) {
      settled();
      return { status: "unavailable", reason: "credentials-unavailable" };
    }
    const budget = Math.min(options.timeoutMs, MAX_BUDGET_MS);
    const deadlineAt = performance.now() + budget;
    const deadline = deadlineSignal(budget, [options.signal]);
    const late = () => deadline.timedOut() || performance.now() >= deadlineAt;
    let outcome: Awaited<ReturnType<JevProvider["evaluate"]>>;
    try {
      outcome = await provider.evaluate(batch, {
        // Jev reads its route per call; the host's model ref is not used.
        model: "jev",
        ...(options.agentId ? { agentId: options.agentId } : {}),
        signal: deadline.signal,
        deadlineMonotonicMs: deadlineAt,
      });
    } catch (error) {
      // A caller's own deadline is as long, and began a little earlier.
      if (late() || timedOut(options.signal)) await failed("timeout");
      options.signal.throwIfAborted();
      if (late()) return { status: "unavailable", reason: "deadline" };
      throw error;
    } finally {
      deadline.dispose();
    }
    // A slow answer is not a sick provider: the host does not count it either.
    if (outcome.status === "unavailable" && late()) {
      await failed("timeout");
      return { status: "unavailable", reason: "deadline" };
    }
    if (outcome.status === "unavailable") {
      if (outcome.reason === "credentials-unavailable") settled();
      else
        await failed(
          outcome.why ??
            (outcome.reason === "transport" ? "unreachable" : "bad_answer"),
        );
      if (!optional && !NOT_THE_PROVIDER.includes(outcome.reason))
        trip(health, outcome.retryAfterMs);
      return { status: "unavailable", reason: outcome.reason };
    }
    if (!answersAll(batch, outcome.result)) {
      if (!optional) trip(health);
      await failed("bad_answer");
      return { status: "unavailable", reason: "invalid-response" };
    }
    if (!optional) health.failures = 0;
    settled();
    return {
      status: "ok",
      result: outcome.result,
      provenance: {
        providerId: provider.id,
        rubricVersion: options.rubricVersion,
        runtimeGeneration: "direct",
      },
    };
  };
}
