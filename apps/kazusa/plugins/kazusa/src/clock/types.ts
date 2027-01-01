import type { ClockHold } from "@kazusa/client";

/**
 * Before any sim time there can be, for what hasn't happened yet. Not 0: a
 * world may start long before 1970, below it.
 */
export const NEVER = -8_640_000_000_000_000;

/** Snapshot of the simulation clock at a specific moment. */
export interface ClockSnapshot {
  /** Epoch timestamp in milliseconds. */
  readonly simTime: number;
  /** Simulation speed multiplier (0 indicates stopped/paused). */
  readonly speed: number;
  /** Human-readable UTC timestamp. */
  readonly formatted: string;
  /** Why the world paused itself, while it stays paused for that. */
  readonly hold?: ClockHold;
}

/** Persisted clock record stored in OpenClaw's keyed plugin state. */
export interface ClockPersistedRecord {
  /** Epoch timestamp in milliseconds. */
  readonly simTime: number;
  /** Simulation speed multiplier. */
  readonly speed: number;
  readonly hold?: ClockHold;
  /** Time has run, or been skipped forward, in this world at least once. */
  readonly ran?: boolean;
}

/** Minimal persistence boundary used by the clock and its tests. */
export interface ClockStore {
  lookup(key: string): Promise<ClockPersistedRecord | undefined>;
  register(key: string, value: ClockPersistedRecord): Promise<void>;
}

/** Callback invoked when the simulation clock changes. */
export type ClockChangeListener = (
  snapshot: ClockSnapshot,
  previousSnapshot: ClockSnapshot,
) => void | Promise<void>;
