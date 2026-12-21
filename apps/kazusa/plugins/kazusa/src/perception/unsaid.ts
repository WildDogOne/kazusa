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
 * The run under way ended on `text`, never said. False when that run was
 * already the second chance: then it is let go.
 */
export function noteUnsaid(agentId: string, text: string): boolean {
  const entry = cell().get(agentId) ?? { retried: false };
  cell().set(agentId, entry);
  if (entry.retried && entry.text === undefined) {
    entry.retried = false;
    return false;
  }
  entry.text = text;
  return true;
}

/**
 * A run ended on nothing unsaid (a host retry of one that slipped included):
 * nothing to hand back, and the next slip gets its chance again.
 */
export function settledUnsaid(agentId: string): void {
  const entry = cell().get(agentId);
  if (!entry) return;
  delete entry.text;
  entry.retried = false;
}

/** What this run left unsaid, once; the turn it starts is the second chance. */
export function takeUnsaid(agentId: string): string | undefined {
  const entry = cell().get(agentId);
  const text = entry?.text;
  if (entry && text !== undefined) {
    delete entry.text;
    entry.retried = true;
  }
  return text;
}
