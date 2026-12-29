/**
 * How long someone invited may be gone before the character they play goes back
 * to their own model: long enough for a locked phone or lunch, short enough
 * that nobody stands still in the world for days.
 */
export const AWAY_MS = 30 * 60_000;

const SHARED = Symbol.for("kazusa.stage.absence");

/** One per process: OpenClaw can load the plugin more than once. */
interface Shared {
  /** How many pages each person has open. */
  readonly open: Map<string, number>;
  readonly timers: Map<string, NodeJS.Timeout>;
  /** The copy that last served someone: an unloaded one can't act. */
  left?: (person: string) => void;
}

function shared(): Shared {
  const scope = globalThis as typeof globalThis & { [SHARED]?: Shared };
  return (scope[SHARED] ??= { open: new Map(), timers: new Map() });
}

export interface Absence {
  /** They opened a page; call what this returns once it closes. */
  here(person: string): () => void;
  /** Starts counting for someone with no page open. */
  expect(person: string): void;
  /** No page open, and not counting again since one was. */
  isGone(person: string): boolean;
}

/** Calls `left` once someone has had no page open for `AWAY_MS`. */
export function createAbsence(left: (person: string) => void): Absence {
  const { open, timers } = shared();
  const expect = (person: string): void => {
    shared().left = left;
    if (open.get(person) || timers.has(person)) return;
    const timer = setTimeout(() => {
      timers.delete(person);
      shared().left?.(person);
    }, AWAY_MS);
    timer.unref();
    timers.set(person, timer);
  };
  return {
    expect,
    isGone: (person) => !open.has(person) && !timers.has(person),
    here(person) {
      shared().left = left;
      clearTimeout(timers.get(person));
      timers.delete(person);
      open.set(person, (open.get(person) ?? 0) + 1);
      let closed = false;
      return () => {
        if (closed) return;
        closed = true;
        const pages = (open.get(person) ?? 1) - 1;
        if (pages) open.set(person, pages);
        else {
          open.delete(person);
          expect(person);
        }
      };
    },
  };
}
