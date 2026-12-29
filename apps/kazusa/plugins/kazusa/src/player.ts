import type { Person } from "@kazusa/client";
import type {
  OpenClawConfig,
  OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import { currentConfig } from "./current-config.ts";
import type { Viewer } from "./http/helpers.ts";
import { characterName, operatorOf, type Operator } from "./identity.ts";
import type { Played, Stage } from "./stage/stage.ts";

/** Someone acting: the character played, by id and the name others know. */
export interface Actor {
  readonly id: string;
  readonly name: string;
}

/** One person at a keyboard, and who they play. */
export interface Player {
  readonly person: Person;
  /** The character they play now, or `undefined` while watching. */
  playing(): Promise<Actor | undefined>;
  /** Who acts in this chat: the person in theirs, else whoever they play. */
  actorIn(members: readonly string[]): Promise<Actor | undefined>;
  /**
   * Whether what reached `audience` is the person's: theirs, or the played's.
   * Synchronous, for filtering a stream's events; right once anything has asked
   * `playing` (the start-up warms it).
   */
  owns(audience: readonly string[]): boolean;
}

/** Everyone who can play: the operator, and whoever they invited. */
export interface Players {
  /** The owner, whose console it is. */
  readonly operator: Operator;
  /** The operator as a player. */
  readonly owner: Player;
  /** Whoever a request is from. A visitor is nobody, so asking is an error. */
  of(viewer: Viewer): Player;
  /** The character someone plays now, by their `user:` id. */
  playing(person: string): Promise<Actor | undefined>;
  /** Their character's id, from memory, for a check that can't wait. */
  playingNow(person: string): string | undefined;
  /** Everyone playing now. */
  all(): Promise<Played[]>;
}

/** Thrown where acting needs a character and the person plays none. */
export class WatchingError extends Error {
  constructor() {
    super("You're watching. Play as someone to do that.");
    this.name = "WatchingError";
  }
}

export function createPlayers(
  api: OpenClawPluginApi,
  stage: Pick<Stage, "playing" | "playingNow" | "players">,
  config: () => OpenClawConfig = () => currentConfig(api),
): Players {
  const operator = operatorOf(api);
  const playing = async (person: string): Promise<Actor | undefined> => {
    const id = await stage.playing(person);
    if (id === undefined) return undefined;
    return {
      id,
      name: await characterName(api, config(), id).catch(() => id),
    };
  };
  const playerOf = (person: Person): Player => ({
    person,
    playing: () => playing(person.id),
    async actorIn(members) {
      if (members.includes(person.id)) return person;
      return await playing(person.id);
    },
    owns(audience) {
      const played = stage.playingNow(person.id);
      return (
        audience.includes(person.id) ||
        (played !== undefined && audience.includes(played))
      );
    },
  });
  const owner = playerOf({ id: operator.id, name: operator.name });
  return {
    operator,
    owner,
    playing,
    playingNow: stage.playingNow,
    of(viewer) {
      if (viewer.role === "owner") return owner;
      // The operator's id opens the console, whoever claims it.
      if (viewer.role === "visitor" || viewer.person.id === operator.id)
        throw new Error("Nobody plays here as that.");
      return playerOf(viewer.person);
    },
    all: async () =>
      (await stage.players()).map((played) =>
        played.person.id === operator.id
          ? { ...played, person: owner.person }
          : played,
      ),
  };
}
