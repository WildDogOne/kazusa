import type { Stimulus } from "../stimulus.ts";

/**
 * How far ahead in line answering a player puts a character, in real ms: they
 * stand where someone who asked that much earlier would. Finite, so nobody is
 * passed by anyone who asked longer than this after them, however many are
 * playing. A group's is shorter because it can move many characters at once,
 * and what they gain the rest of the cast waits.
 */
const HEAD_START_MS = { oneToOne: 600_000, group: 120_000 } as const;

export function headStartMs(items: readonly Stimulus[]): number {
  return Math.max(
    0,
    ...items.map((item) =>
      item.byPlayer ? HEAD_START_MS[item.oneToOne ? "oneToOne" : "group"] : 0,
    ),
  );
}

interface Waiter {
  /** When they asked, less their head start: the lowest goes next. */
  readonly rank: number;
  readonly onGrant: () => void;
}

/**
 * How many brains may start thinking at once, across the cast, and who goes
 * next when all are taken. A character holds no reservation while waiting here,
 * so everything that arrives in the meantime joins the one turn built when
 * their slot opens.
 */
export class BrainSlots {
  /** The world's choices in Settings; absent, the plugin config's. */
  private chosen: number | undefined;
  private chosenPlayersFirst: boolean | undefined;
  private readonly held = new Set<string>();
  private readonly dispatching = new Set<string>();
  private readonly waiting = new Map<string, Waiter>();

  constructor(private readonly now = (): number => performance.now()) {}

  /** True if they hold a slot now. Otherwise `onGrant` runs when one opens. */
  acquire(
    agentId: string,
    limit: number,
    onGrant: () => void,
    headStart = 0,
  ): boolean {
    if (this.held.has(agentId)) return true;
    if (this.held.size < limit && !this.waiting.size) {
      this.held.add(agentId);
      return true;
    }
    // A re-request keeps their place in line, or moves them up.
    const rank = Math.min(
      this.waiting.get(agentId)?.rank ?? Infinity,
      this.now() - headStart,
    );
    this.waiting.set(agentId, { rank, onGrant });
    return false;
  }

  /** Their slot now belongs to a dispatch, which gives it back when done. */
  dispatch(agentId: string): void {
    if (this.held.has(agentId)) this.dispatching.add(agentId);
  }

  isDispatching(agentId: string): boolean {
    return this.dispatching.has(agentId);
  }

  limit(configured: number): number {
    return this.chosen ?? configured;
  }

  playersFirst(configured: boolean): boolean {
    return this.chosenPlayersFirst ?? configured;
  }

  /** For whoever asks from now on; those in line keep their place. */
  choosePlayersFirst(on: boolean | undefined): void {
    this.chosenPlayersFirst = on;
  }

  /**
   * Takes effect at once: a higher limit lets those waiting start now; a lower
   * one lets turns already thinking finish and grants nothing until it is met.
   */
  choose(limit: number | undefined, configured: number): void {
    this.chosen = limit;
    this.grant(this.limit(configured));
  }

  release(agentId: string, limit: number): void {
    this.held.delete(agentId);
    this.dispatching.delete(agentId);
    this.grant(limit);
  }

  private grant(limit: number): void {
    while (this.held.size < limit) {
      const next = this.first();
      if (!next) return;
      const [agentId, { onGrant }] = next;
      this.waiting.delete(agentId);
      this.held.add(agentId);
      onGrant();
    }
  }

  /** At most the cast long, so a scan does; a tie goes to who asked first. */
  private first(): [string, Waiter] | undefined {
    let first: [string, Waiter] | undefined;
    for (const entry of this.waiting)
      if (!first || entry[1].rank < first[1].rank) first = entry;
    return first;
  }
}

// Every plugin registration in the process shares one limit.
const SLOTS = Symbol.for("kazusa.brain.slots.v3");
export function sharedBrainSlots(): BrainSlots {
  const scope = globalThis as { [SLOTS]?: BrainSlots };
  return (scope[SLOTS] ??= new BrainSlots());
}
