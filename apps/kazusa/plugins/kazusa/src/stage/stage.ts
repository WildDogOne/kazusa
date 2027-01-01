import type { Person } from "@kazusa/client";
import { KeyedAsyncQueue } from "openclaw/plugin-sdk/core";
import { z } from "zod";
import type { StateStore } from "../state.ts";

/** `plugins.entries.kazusa.config.stage`. */
export const STAGE_CONFIG = z.strictObject({
  /**
   * Whether a character with no record is onstage. A large cast imported for
   * players to pick from sets this to `false`.
   */
  defaultOnstage: z.boolean().default(true),
  /** Onstage from the start even when `defaultOnstage` is `false`. */
  cast: z.array(z.string().min(1)).default([]),
});

export type StageConfig = z.infer<typeof STAGE_CONFIG>;

/**
 * What the person playing someone says they are doing, for the others to see.
 * It has no end and wakes nobody: it stands until they say otherwise, go
 * somewhere else, or stop playing.
 */
export interface PlayedActivity {
  readonly id: string;
  /** Its category, like a character's own activities. */
  readonly type: string;
  /** In their own words, when they gave any. */
  readonly description?: string;
  /** Sim time (epoch ms) they said so. */
  readonly startedAt: number;
}

/**
 * Whether a character is in the world, and who plays them. Offstage, nothing
 * happens to them: no wakes, no attention, no place in the world; what reaches
 * them (texts) waits in their inbox until they come back. Onstage, their own
 * model plays them, or a person does (`playedBy`): then they are in the world
 * but think nothing of their own.
 */
export interface StageRecord {
  readonly onstage: boolean;
  /** Sim time (epoch ms) of the change. */
  readonly since: number;
  /** The person playing them (`user:<id>`), while one is. */
  readonly playedBy?: string;
  /** Their name, to tell the others who it is. */
  readonly playerName?: string;
  /** Sim time the person took them over. */
  readonly playedSince?: number;
  /** They were offstage, and came on to be played by that person. */
  readonly broughtOn?: true;
  /** What the person has them doing; gone with the play it was said in. */
  readonly activity?: PlayedActivity;
}

/** A person and the character they play. */
export interface Played {
  readonly person: Person;
  readonly character: string;
}

export type StageStore = StateStore<StageRecord>;

export interface Stage {
  /** Whether they are in the world: played by their model or by a person. */
  isOnstage(id: string): Promise<boolean>;
  /** Whether their own model plays them: onstage, and no person does. */
  isSimulated(id: string): Promise<boolean>;
  /** Whether they were in the world at sim time `at`, as far as is known. */
  presentAt(id: string, at: number): Promise<boolean>;
  /** Keeps those onstage, in order. */
  onstage(ids: readonly string[]): Promise<string[]>;
  /** Keeps those their own model plays, in order. */
  simulated(ids: readonly string[]): Promise<string[]>;
  /**
   * Records the change; returns the record it replaced, if any. Coming on to be
   * played (`person`) records both at once, so no gate ever sees them onstage
   * and unplayed in between.
   */
  set(
    id: string,
    onstage: boolean,
    at: number,
    person?: Person,
  ): Promise<StageRecord | undefined>;
  /**
   * Records who plays them: a person, or nobody (their model again). Returns
   * the record it replaced, if any. A played character is always onstage.
   */
  setPlayer(
    id: string,
    person: Person | undefined,
    at: number,
  ): Promise<StageRecord | undefined>;
  /**
   * Records what the person playing them has them doing, or nothing. Returns
   * the record before. Only someone played has one here.
   */
  setActivity(
    id: string,
    activity: PlayedActivity | undefined,
  ): Promise<StageRecord | undefined>;
  /** The character this person plays, if any. */
  playing(person: string): Promise<string | undefined>;
  /**
   * The same, read synchronously for filtering a stream's events; right once
   * anything has asked `playing` (the start-up warms it).
   */
  playingNow(person: string): string | undefined;
  /** Everyone who plays, and the character each does. */
  players(): Promise<Played[]>;
  /** Whether a person plays them now. */
  isPlayed(id: string): Promise<boolean>;
  /** Nobody has come on, gone off or been played yet: a world's first start. */
  untouched(): Promise<boolean>;
  lookup(id: string): Promise<StageRecord | undefined>;
}

/**
 * Who plays whom, one character per person. Every registration reads the same
 * records; this index only saves scanning them on every request and message
 * event. Every write of `playedBy` (`setPlayer`, and `set` bringing someone on
 * played) keeps it, so it stays true once built.
 */
export interface PlayerIndex {
  byPerson?: Map<string, string>;
  /** One write at a time: each reads the record it then replaces. */
  writes?: KeyedAsyncQueue;
}

const PLAYER_INDEX = Symbol.for("kazusa.stage.players");

export function sharedPlayerIndex(): PlayerIndex {
  const scope = globalThis as typeof globalThis & {
    [PLAYER_INDEX]?: PlayerIndex;
  };
  return (scope[PLAYER_INDEX] ??= {});
}

/**
 * Whether a person plays them now, read synchronously from the shared index,
 * for checks that can't wait on the store (a brain run as it starts). Right
 * once anything has asked who plays whom; the Gateway's start does.
 */
export function playedNow(id: string): boolean {
  const byPerson = sharedPlayerIndex().byPerson;
  return byPerson !== undefined && [...byPerson.values()].includes(id);
}

export function createStage(
  store: StageStore,
  config: StageConfig,
  index: PlayerIndex = {},
): Stage {
  const startsOnstage = (id: string): boolean =>
    config.defaultOnstage || config.cast.includes(id);
  const isOnstage = async (id: string): Promise<boolean> =>
    (await store.lookup(id))?.onstage ?? startsOnstage(id);
  const isSimulated = async (id: string): Promise<boolean> => {
    const record = await store.lookup(id);
    return record ? record.onstage && !record.playedBy : startsOnstage(id);
  };
  const players = async (): Promise<Map<string, string>> => {
    if (index.byPerson) return index.byPerson;
    const byPerson = new Map<string, string>();
    for (const { key, value } of await store.entries())
      if (value.playedBy) byPerson.set(value.playedBy, key);
    return (index.byPerson ??= byPerson);
  };
  const write = <T>(run: () => Promise<T>): Promise<T> =>
    (index.writes ??= new KeyedAsyncQueue()).enqueue("stage", run);
  const keep = async (
    ids: readonly string[],
    test: (id: string) => Promise<boolean>,
  ): Promise<string[]> => {
    const flags = await Promise.all(ids.map(test));
    return ids.filter((_, at) => flags[at]);
  };
  /** One character per person, one person per character. */
  const claim = async (
    id: string,
    person: Person,
    previous: StageRecord | undefined,
  ): Promise<void> => {
    if (previous?.playedBy && previous.playedBy !== person.id)
      throw new Error(`${id} is already being played.`);
    const playing = (await players()).get(person.id);
    if (playing !== undefined && playing !== id)
      throw new Error(`${person.name} is playing someone else.`);
  };
  return {
    isOnstage,
    isSimulated,
    playingNow: (person) => index.byPerson?.get(person),
    players: async () =>
      (await store.entries()).flatMap(({ key, value }) =>
        value.playedBy
          ? {
              person: {
                id: value.playedBy,
                name: value.playerName ?? value.playedBy,
              },
              character: key,
            }
          : [],
      ),
    isPlayed: async (id) => Boolean((await store.lookup(id))?.playedBy),
    untouched: async () => (await store.entries()).length === 0,
    async presentAt(id, at) {
      const record = await store.lookup(id);
      if (!record) return startsOnstage(id);
      // Before coming on, they were off; before going off, it is unknown here
      // and anything still waiting from then is let through.
      return record.onstage ? at >= record.since : at < record.since;
    },
    onstage: (ids) => keep(ids, isOnstage),
    simulated: (ids) => keep(ids, isSimulated),
    set: (id, onstage, at, person) =>
      write(async () => {
        const previous = await store.lookup(id);
        if (!onstage && previous?.playedBy)
          throw new Error(`${id} is being played; stop playing them first.`);
        if (person) {
          if (!onstage) throw new Error("Only someone onstage can be played.");
          await claim(id, person, previous);
        }
        const playedBy = person?.id ?? previous?.playedBy;
        const playerName = person?.name ?? previous?.playerName;
        await store.register(id, {
          onstage,
          since: at,
          ...(playedBy
            ? {
                playedBy,
                ...(playerName ? { playerName } : {}),
                playedSince: person ? at : (previous?.playedSince ?? at),
                ...(person ? { broughtOn: true as const } : {}),
              }
            : {}),
        });
        if (person) (await players()).set(person.id, id);
        return previous;
      }),
    setPlayer: (id, person, at) =>
      write(async () => {
        const byPerson = await players();
        const previous = await store.lookup(id);
        if (person) await claim(id, person, previous);
        const onstage = previous?.onstage ?? startsOnstage(id);
        if (person && !onstage) throw new Error(`${id} is offstage.`);
        await store.register(id, {
          onstage,
          since: previous?.since ?? at,
          ...(person
            ? { playedBy: person.id, playerName: person.name, playedSince: at }
            : {}),
        });
        if (previous?.playedBy) byPerson.delete(previous.playedBy);
        if (person) byPerson.set(person.id, id);
        return previous;
      }),
    setActivity: (id, activity) =>
      write(async () => {
        const previous = await store.lookup(id);
        if (!activity && !previous?.activity) return previous;
        if (!previous?.playedBy) throw new Error(`${id} isn't being played.`);
        const { activity: _before, ...record } = previous;
        await store.register(id, {
          ...record,
          ...(activity ? { activity } : {}),
        });
        return previous;
      }),
    playing: async (person) => (await players()).get(person),
    lookup: (id) => store.lookup(id),
  };
}
