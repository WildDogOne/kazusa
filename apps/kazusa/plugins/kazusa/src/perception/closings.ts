import type { BrainCall } from "@kazusa/client";
import { parseAgentSessionKey } from "openclaw/plugin-sdk/routing";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { cachedStore, type StateStore } from "../state.ts";
import { callOf, type TranscriptRow } from "./brain-trace.ts";

/**
 * The model call a run ended on when it called no tool. The host mostly leaves
 * it out of the transcript, so a turn whose only reply was text looked as if
 * nothing had run.
 */
export interface Closing {
  readonly runId: string;
  readonly call: BrainCall;
}

/** About one turn in twenty ends on one worth keeping; the view shows 100. */
const KEPT = 40;
const MAX_CHARS = 2000;

/** The call a run's messages end on, unless it adds nothing to the turn. */
export function closingCall(
  runId: string,
  messages: readonly unknown[],
): BrainCall | undefined {
  const run = (messages as readonly TranscriptRow["message"][]).slice(
    messages.findLastIndex(
      (message) => (message as { role?: unknown } | null)?.role === "user",
    ) + 1,
  );
  const last = run.findLast((message) => message.role === "assistant");
  if (!last) return undefined;
  const call = callOf(`closing:${runId}`, last);
  if (call.error || call.steps.some((step) => step.type === "tool"))
    return undefined;
  // Most turns act and then have nothing to add.
  const acted = run.some((message) => message.role === "toolResult");
  if (acted && call.closing !== "note" && call.closing !== "typed")
    return undefined;
  return {
    ...call,
    steps: call.steps.map((step) =>
      step.type !== "tool" && step.text.length > MAX_CHARS
        ? { ...step, text: `${step.text.slice(0, MAX_CHARS)}…` }
        : step,
    ),
  };
}

/** Keeps each character's latest closing calls, for the brain view. */
export function registerClosings(
  api: OpenClawPluginApi,
): Pick<StateStore<readonly Closing[]>, "lookup"> {
  const store = cachedStore(
    "brain-closings",
    api.runtime.state.openKeyedStore<readonly Closing[]>({
      namespace: "brain-closings",
      retention: "retained",
    }),
  );
  api.on("agent_end", async (event, ctx): Promise<void> => {
    const owner = parseAgentSessionKey(ctx.sessionKey ?? "");
    const runId = event.runId ?? ctx.runId;
    if (owner?.rest !== "brain" || !runId) return;
    try {
      const kept = (await store.lookup(owner.agentId)) ?? [];
      const others = kept.filter((closing) => closing.runId !== runId);
      const call = event.success
        ? closingCall(runId, event.messages)
        : undefined;
      // A retry replaces what the run first ended on.
      if (!call && others.length === kept.length) return;
      await store.register(
        owner.agentId,
        // The store takes no field that is there but undefined.
        JSON.parse(
          JSON.stringify(
            [...others, ...(call ? [{ runId, call }] : [])].slice(-KEPT),
          ),
        ) as readonly Closing[],
      );
    } catch (error: unknown) {
      api.logger.warn(
        `Perception: ${owner.agentId}'s closing call not kept: ${String(error)}`,
      );
    }
  });
  return store;
}
