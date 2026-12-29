/**
 * What one character has done in the brain run under way. A run is one moment:
 * a few lookups at most, and one choice of what to do. One brain per character,
 * so the character's id is the key.
 */
export interface Turn {
  /** Lookups so far, by tool: `recall`, `list_chats`. */
  lookups: Record<string, number>;
  /** The call that chose this run's activity, once one has. */
  activity?: string;
  /** Groups they were asked about leaving, and are still in. */
  leaving?: Set<string>;
}

const CELL = Symbol.for("kazusa.turn");
const FRESH = (): Turn => ({ lookups: {} });

function turns(): Map<string, Turn> {
  const holder = globalThis as unknown as Record<
    symbol,
    Map<string, Turn> | undefined
  >;
  const map = holder[CELL] ?? new Map<string, Turn>();
  holder[CELL] = map;
  return map;
}

export function beginTurn(agentId: string): void {
  turns().set(agentId, FRESH());
}

export function turnOf(agentId: string): Turn {
  const map = turns();
  const turn = map.get(agentId) ?? FRESH();
  map.set(agentId, turn);
  return turn;
}

/**
 * Each lookup's own: trying harder doesn't bring it back, and each try is a
 * whole model call. Shared, `list_chats` used up `recall` (95% of v6's
 * refusals).
 */
export const MAX_LOOKUPS = 2;
export const LOOKUP_NAMES: ReadonlySet<string> = new Set([
  "recall",
  "list_chats",
]);

/**
 * Records the run's choice of activity: the first `start_task` or `delay_task`
 * of a run is what they do now, and the run ends there. A second choice in the
 * same run was the model reading "until about 05:09" as "it is now 05:09" and
 * playing the hours out (v6 run: of runs that chose, 30% chose again, and those
 * held 54% of all activities). The same call may reach this hook through
 * several registrations.
 */
export function chooseActivity(
  agentId: string,
  callId: string | undefined,
): boolean {
  const turn = turnOf(agentId);
  if (turn.activity !== undefined) return !!callId && turn.activity === callId;
  turn.activity = callId ?? "";
  return true;
}

/** A rejected choice changed nothing; let this exact call be corrected. */
export function rejectActivityChoice(
  agentId: string,
  callId: string | undefined,
): void {
  const turn = turnOf(agentId);
  if (callId && turn.activity === callId) delete turn.activity;
}

/**
 * Someone reached them while the run went on (a steer): what they now know can
 * change their plans, so they may choose once more.
 */
export function reopenActivityChoice(agentId: string): void {
  delete turnOf(agentId).activity;
}

/**
 * Whether leaving this group is meant: the second call in a run is, the first
 * is only asked about. Characters who were done sometimes called `leave`
 * instead of ending the run, and nobody gets back into a private group alone
 * (seven left their friends that way in a week). Replayed, 96 of 98 such slips
 * stayed, and everyone who meant it called again.
 */
export function meansToLeave(agentId: string, chatId: string): boolean {
  const turn = turnOf(agentId);
  turn.leaving ??= new Set();
  if (turn.leaving.delete(chatId)) return true;
  turn.leaving.add(chatId);
  return false;
}
