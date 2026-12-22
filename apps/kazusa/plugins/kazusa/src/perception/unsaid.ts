/**
 * A brain turn that ended on speech written out instead of said (a model slip:
 * the reply typed as text, not passed to `speak`) gets one turn more to say it.
 * Taskman sees the run's messages and notes the slip; the run's end hands it
 * back. One cell per process: hooks run on different registrations.
 */
interface Unsaid {
  /** What the run under way wrote out and never said. */
  text?: string;
  /** The last turn was already such a second chance. */
  retried: boolean;
}

const CELL = Symbol.for("kazusa.perception.unsaid");

function cell(): Map<string, Unsaid> {
  const scope = globalThis as { [CELL]?: Map<string, Unsaid> };
  return (scope[CELL] ??= new Map<string, Unsaid>());
}

/**
 * The run under way ended on `text`, never said. False when that run is the
 * second chance: then it is let go, on every attempt the host makes of it.
 */
export function noteUnsaid(agentId: string, text: string): boolean {
  const entry = cell().get(agentId) ?? { retried: false };
  cell().set(agentId, entry);
  if (entry.retried) return false;
  entry.text = text;
  return true;
}

/**
 * An attempt of the run ended on nothing unsaid (a host retry of one that
 * slipped included): nothing to hand back. Whether the run is a second chance
 * stays until the run is over (`takeUnsaid`).
 */
export function settledUnsaid(agentId: string): void {
  const entry = cell().get(agentId);
  if (entry) delete entry.text;
}

/**
 * What the run, now over, left unsaid, once; the turn it starts is the second
 * chance. A run over with nothing to hand back, the second chance included,
 * leaves the next slip its chance again.
 */
export function takeUnsaid(agentId: string): string | undefined {
  const entry = cell().get(agentId);
  if (!entry) return undefined;
  const text = entry.text;
  delete entry.text;
  entry.retried = text !== undefined;
  return text;
}

/**
 * The run is over and nothing is handed back after all (it failed, was stopped,
 * or the hand-back never arrived): the next slip gets its chance.
 */
export function forgetUnsaid(agentId: string): void {
  cell().delete(agentId);
}
