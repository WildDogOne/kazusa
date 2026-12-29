import type { RunFailure } from "@kazusa/client";

/**
 * Whose latest decision failed and why, until one of theirs gets through: they
 * carry on without it, so nothing else would show that the decision model isn't
 * working. In memory: the next decision after a restart says it again.
 */
export interface DecisionFailures {
  readonly of: (agentId: string) => RunFailure | undefined;
  /** `undefined` once a decision got through, or none is asked for. */
  readonly note: (agentId: string, failure: RunFailure | undefined) => void;
  /** Another model decides from now on: what the last one did is past. */
  readonly clear: () => void;
  readonly onChange: (listener: (agentId: string) => void) => () => void;
}

function createDecisionFailures(): DecisionFailures {
  const failed = new Map<string, RunFailure>();
  const listeners = new Set<(agentId: string) => void>();
  const changed = (agentId: string): void => {
    for (const listener of listeners) listener(agentId);
  };
  return {
    of: (agentId) => failed.get(agentId),
    note: (agentId, failure) => {
      if (failure) failed.set(agentId, failure);
      else if (!failed.delete(agentId)) return;
      changed(agentId);
    },
    clear: () => {
      const ids = [...failed.keys()];
      failed.clear();
      ids.forEach(changed);
    },
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// Every registration in the process shares one, like the breaker.
const FAILURES = Symbol.for("kazusa.decisions.failures");
export function decisionFailures(): DecisionFailures {
  const scope = globalThis as { [FAILURES]?: DecisionFailures };
  return (scope[FAILURES] ??= createDecisionFailures());
}
