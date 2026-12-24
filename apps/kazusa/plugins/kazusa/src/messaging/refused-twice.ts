/**
 * A tool call refused twice the same way ends the turn, cleanly. Gemma, told a
 * line was held back ("nothing new was said", "they aren't here"), sends the
 * same call again; on the third identical failure OpenClaw stops the turn as
 * failed (live: four turns in an hour, each counted against runs getting
 * through). The second time, the refusal is the turn's last word instead.
 */

/** How long a refusal is remembered: within one turn, not into the next. */
export const REFUSED_AGAIN_MS = 3 * 60_000;

export interface EndedTurn {
  readonly content: { type: "text"; text: string }[];
  readonly details: { readonly status: "refused"; readonly ended: true };
  readonly terminate: true;
}

export type RefusedTwice = <T>(
  agentId: string,
  tool: string,
  input: unknown,
  run: () => Promise<T>,
) => Promise<T | EndedTurn>;

export function refusedTwice(now: () => number = Date.now): RefusedTwice {
  const last = new Map<string, { key: string; at: number }>();
  return async (agentId, tool, input, run) => {
    try {
      const result = await run();
      last.delete(agentId);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const key = JSON.stringify([tool, input, message]);
      const prior = last.get(agentId);
      const at = now();
      if (prior?.key === key && at - prior.at < REFUSED_AGAIN_MS) {
        last.delete(agentId);
        return {
          content: [
            {
              type: "text",
              text: `${message}\n\nThe same call was refused just before, so this turn ends here.`,
            },
          ],
          details: { status: "refused", ended: true },
          terminate: true,
        };
      }
      last.set(agentId, { key, at });
      throw error;
    }
  };
}
