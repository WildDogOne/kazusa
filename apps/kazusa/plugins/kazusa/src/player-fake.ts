import type { Person } from "@kazusa/client";
import type { Operator } from "./identity.ts";
import type { Actor, Player, Players } from "./player.ts";

/**
 * For tests: who each person plays, by their id (each character named by its
 * id, capitalized). Whoever isn't in it watches.
 */
export function fakePlayers(
  playing: Readonly<Record<string, string>> = {},
  operator: Operator = { id: "user:sensei", name: "Sensei" },
): Players {
  const actorOf = (person: string): Actor | undefined => {
    const id = playing[person];
    return id ? { id, name: id[0].toUpperCase() + id.slice(1) } : undefined;
  };
  const playerOf = (person: Person): Player => {
    const actor = actorOf(person.id);
    return {
      person,
      playing: async () => actor,
      actorIn: async (members) =>
        members.includes(person.id) ? person : actor,
      owns: (audience) =>
        audience.includes(person.id) ||
        (actor !== undefined && audience.includes(actor.id)),
    };
  };
  const owner = playerOf(operator);
  return {
    operator,
    owner,
    playing: async (person) => actorOf(person),
    playingNow: (person) => playing[person],
    of: (viewer) => {
      if (viewer.role === "visitor") throw new Error("A visitor is nobody.");
      return viewer.role === "owner" ? owner : playerOf(viewer.person);
    },
    all: async () =>
      Object.entries(playing).map(([id, character]) => ({
        person: id === operator.id ? owner.person : { id, name: id },
        character,
      })),
  };
}

/** For tests: the operator playing `playing`, or watching. */
export function fakePlayer(playing?: string, operator?: Operator): Players {
  const id = operator?.id ?? "user:sensei";
  return fakePlayers(playing ? { [id]: playing } : {}, operator);
}
