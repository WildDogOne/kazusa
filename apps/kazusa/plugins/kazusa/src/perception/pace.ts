import type { SimulationSettings } from "@kazusa/client";
import { NEVER } from "../clock/types.ts";
import type { ActiveTask } from "../taskman/types.ts";

/** When a character last heard a player, and last had a turn, in sim time. */
export interface Pace {
  /**
   * A player last wrote something they heard. Someone new counts as just heard
   * from, so a fresh world starts at full pace.
   */
  playerAt?: number;
  /** Their last turn began, unless it failed or was cut off. */
  turnAt?: number;
}

/**
 * Minor characters, whom no player has written to in a while, are simulated
 * less: what reaches them waits, unjudged, for one turn every so often, or for
 * the end of their activity. They go on living, so their friends still hear
 * from them.
 *
 * The sim time when what waits wakes a slowed character, past when it is due,
 * or undefined at full pace. Asleep, they sleep on.
 */
export function slowedUntil(
  { playerAt, turnAt }: Pace,
  { slowAfterHours, slowTurnMinutes }: SimulationSettings,
  task: Pick<ActiveTask, "type" | "endAt"> | undefined,
  now: number,
): number | undefined {
  if (
    slowAfterHours === "never" ||
    playerAt === undefined ||
    now - playerAt < slowAfterHours * 3_600_000
  )
    return undefined;
  const next = turnAt === undefined ? NEVER : turnAt + slowTurnMinutes * 60_000;
  return task?.type === "sleeping"
    ? Math.max(next, Date.parse(task.endAt))
    : next;
}
