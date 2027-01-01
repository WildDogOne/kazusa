import { castOf } from "../console.ts";
import { currentConfig } from "../current-config.ts";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { characterFile, withStart } from "../wiki-layout.ts";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { z } from "zod";
import type { Clock } from "../clock/clock.ts";
import { readCharacterFiles } from "../context-engine/decision-sources.ts";
import { readCharacterCard, worldWikiDir } from "../characters/card.ts";
import { formatSimTime } from "../context-engine/format.ts";
import { characterName } from "../identity.ts";
import { personLabel } from "../person-label.ts";
import { pluginSkillLoader } from "../context-engine/skill-loader.ts";
import { appendLedgerEntry } from "../ledger.ts";
import { cachedStore } from "../state.ts";
import { openTaskStore } from "../taskman/store.ts";
import { pluginSkillText } from "../skill-text.ts";
import {
  PlaceEditSchema,
  type PlaceEdit,
  type PlaceEditResponse,
} from "@kazusa/client";
import type { Perception } from "../perception/perception.ts";
import type { Stage } from "../stage/stage.ts";
import { withJournalSeq, type KazusaRealtimeBroadcaster } from "../realtime.ts";
import type { Stimulus } from "../stimulus.ts";
import type { TaskExtension } from "../taskman/types.ts";
import { createWakeSchedule, type WakeSchedule } from "../taskman/wakes.ts";
import type { Huddle } from "../messaging/messaging.ts";
import { crossings } from "./encounters.ts";
import { clientRecord } from "./http.ts";
import { LOCATION_CONFIG, type LocationConfig } from "./config.ts";
import { judge, type JudgeDeps } from "./judgment.ts";
import {
  placesNamedIn,
  readPlaceCards,
  writePlaceStub,
  type PlaceCard,
} from "./knowledge.ts";
import {
  arrive,
  landing,
  planTransition,
  positionAt,
  relocation,
  renderWhereabouts,
  type Companion,
  type LocationRecord,
  type PlaceKnowledge,
} from "./location.ts";
import {
  describeTravel,
  placeLabel,
  resolvePlace,
  routeBetween,
  routesFrom,
  WALK,
  type Place,
  type WorldMap,
} from "./map.ts";
import { applyPlaceEdit } from "./map-edit.ts";
import { removePlacePages, renameCards, renamePlacePages } from "./pages.ts";
import { sharedWorld, type World, type WorldChange } from "./world.ts";
import { inBackground } from "../background.ts";

/**
 * The `where` parameter: short and stable, whatever the size of the world. Its
 * wording is `kazusa-tools#start_task.where`; this is its `{data}`.
 */
function whereParameter(config: LocationConfig) {
  return {
    type: "string",
    description: config.travelCategories
      .map((type) => `\`${type}\``)
      .join(" or "),
  };
}

/** Someone put elsewhere because the map changed under them. */
export interface Relocated {
  readonly id: string;
  readonly from: string;
  readonly to: string;
}

/** Editing the map's pages so nobody and nothing is left pointing nowhere. */
export interface PlaceEdits {
  /**
   * Gives a place a new id everywhere: its page, every page and card naming it,
   * positions, trips and conversations there.
   */
  readonly rename: (
    from: string,
    to: string,
  ) => Promise<{ readonly changed: readonly string[] }>;
  /**
   * Deletes a place's page for good. What was in it moves up to its area,
   * connections to it go, and whoever was there is put in its area.
   */
  readonly remove: (
    id: string,
    /** The page, when two say the same `place_id`. */
    file?: string,
    /** The page as it stays, no longer a place; else it is deleted. */
    keepAs?: string,
  ) => Promise<{
    readonly changed: readonly string[];
    readonly relocated: readonly Relocated[];
  }>;
  /**
   * The map editor's save: new places, fields, roads, then removals, checked
   * whole before anything is written. A renamed place's cards follow it.
   */
  readonly edit: (edit: PlaceEdit) => Promise<PlaceEditResponse>;
}

/** Caps a file excerpt for decision evidence. */
const excerpt = (text: string | null, chars = 800): string | null =>
  text === null ? null : text.slice(0, chars);

export interface LocationService {
  readonly world?: World;
  /** Absent for a world without places. */
  readonly taskExtension?: TaskExtension;
  readonly pages: PlaceEdits;
  /**
   * Announces places about to be renamed by files moving (`{ old: new }`), so
   * whoever is there follows to the new id instead of being moved away as if
   * the place were gone. Returns a cancel for when the move doesn't happen.
   */
  readonly expectRenames: (
    renames: Readonly<Record<string, string>>,
  ) => () => void;
  /** The stored record, or the participant's home. */
  readonly record: (id: string) => Promise<LocationRecord | undefined>;
  /**
   * The situation message's `Where you are` lines. `evidence` is this turn's
   * input: places it names come to mind.
   */
  readonly whereabouts: (
    agentId: string,
    at: number,
    evidence: string,
    /**
     * `listLimit` from the character's context settings; `exclude`: ids On your
     * mind already shows, which Places you know leaves out.
     */
    options?: {
      readonly listLimit?: number;
      readonly exclude?: readonly string[];
    },
  ) => Promise<string | undefined>;
  /**
   * Completes a finished trip when a task deadline fires, and returns what the
   * check-in should tell the character about arriving.
   */
  readonly settle: (agentId: string) => Promise<string | undefined>;
  /** Onstage characters and the player. */
  readonly participants: () => Promise<string[]>;
  /**
   * Going offstage: they leave where they stand, seen by whoever had noticed
   * them, and their conversations there go on without them.
   */
  readonly exit: (id: string, at: number) => Promise<void>;
  /**
   * Coming back onstage: they are where they were (or on their way), seen by
   * whoever is there as if they had just come in. Those in `together` come on
   * with them: nobody walked in on anybody, so they don't sight each other.
   */
  readonly enter: (
    id: string,
    at: number,
    together?: readonly string[],
  ) => Promise<void>;
  /**
   * Puts someone at a place now, without travel. Operators place characters; a
   * character a person plays moves only this way.
   */
  readonly place: (id: string, placeId: string) => Promise<LocationRecord>;
  /**
   * Stops them where they are: on a trip, at the place they are passing. A
   * person taking a character over stops whatever they were on their way to.
   */
  readonly halt: (id: string) => Promise<void>;
  /** Their place and the people they know are here, for recognition. */
  readonly presence: (
    agentId: string,
    at: number,
  ) => Promise<readonly string[]>;
  /**
   * The people they know are here. Reads huddles without waiting behind
   * Messaging's writes, for a read a turn waits on.
   */
  readonly company: (agentId: string, at: number) => Promise<readonly string[]>;
  /**
   * Who they saw go from where they stand, a few minutes ago at most, and not
   * back: a line to one of them is too late to be heard.
   */
  readonly justLeft: (agentId: string, at: number) => Promise<Departed[]>;
  /** Where a participant stands now, or `undefined` while traveling. */
  readonly placeOf: (
    id: string,
  ) => Promise<
    { readonly placeId: string; readonly title: string } | undefined
  >;
  /**
   * The trip someone is on now, as a place nobody else stands in (`way:<task
   * id>`, "On the way to …"), or `undefined` when they aren't traveling. What
   * they say to themselves on the way is said there.
   */
  readonly wayOf: (
    id: string,
  ) => Promise<
    { readonly placeId: string; readonly title: string } | undefined
  >;
  /** Where sightings go; Perception is registered after Location. */
  readonly attachPerception: (target: Pick<Perception, "receive">) => void;
  /** Huddles, from Messaging, which is registered after Location. */
  readonly attachConversations: (target: Conversations) => void;
  /**
   * Perception's `confirm`: does a sighting still happen when its moment comes,
   * and as what? `undefined` drops it unseen.
   */
  readonly confirm: (
    agentId: string,
    item: Stimulus,
  ) => Promise<Stimulus | undefined>;
}

/** Someone seen going from where they stand (`LocationService.justLeft`). */
export interface Departed {
  readonly id: string;
  readonly at: number;
  /** The place they were heading for, by name. */
  readonly toward?: string;
}

/** How long, in sim minutes, someone seen going counts as just gone. */
const JUST_LEFT_MINUTES = 10;

interface Departure extends Departed {
  readonly placeId: string;
}

/**
 * Who each character saw go, newest last. In memory and shared by every
 * registration: it matters for minutes only, and a restart forgets it.
 */
const DEPARTURES = Symbol.for("kazusa.location.departures");
function departuresSeen(): Map<string, Departure[]> {
  const scope = globalThis as { [DEPARTURES]?: Map<string, Departure[]> };
  return (scope[DEPARTURES] ??= new Map<string, Departure[]>());
}

/** Forgets who was seen going: for tests, which reuse ids and times. */
export function forgetDepartures(): void {
  departuresSeen().clear();
}

/** The part of Messaging that Location reads and drives. */
export interface Conversations {
  huddlesAt(
    placeId: string,
    options?: { readonly asTheyStand?: boolean },
  ): Promise<readonly Huddle[]>;
  /** Huddles at `from` go on at `to`. */
  renamePlace(from: string, to: string): Promise<void>;
  leavePlace(
    who: string,
    name: string,
    placeId: string,
    options: { readonly toward?: string; readonly at: number },
  ): Promise<void>;
}

/**
 * When each walk over to do something arrives, shared by every instance of this
 * plugin in the Gateway process like Taskman's wakes: a turn may run the task
 * tools on another instance. The newest instance to register settles.
 */
interface Arrivals {
  schedule?: WakeSchedule;
  readonly handlers: ((agentId: string) => void)[];
}

const SHARED_ARRIVALS = Symbol.for("kazusa.location.arrivals");

function sharedArrivals(): Arrivals {
  const scope = globalThis as { [SHARED_ARRIVALS]?: Arrivals };
  return (scope[SHARED_ARRIVALS] ??= { handlers: [] });
}

/** Forgets every arrival and who settles them; each test starts fresh. */
export function resetArrivals(): void {
  const arrivals = sharedArrivals();
  arrivals.schedule?.close();
  arrivals.schedule = undefined;
  arrivals.handlers.length = 0;
}

/**
 * Registers the `"location"` store, the `where` task extension and the
 * `location.*` RPCs. Position changes only through task leases; nothing is
 * refused by rule, and what depends on circumstances is judged.
 */
export function registerLocation(
  api: OpenClawPluginApi,
  deps: {
    readonly clock: Pick<Clock, "time" | "init" | "now" | "onClockChange">;
    /** Writes a row to a character's `:tasks` ledger; defaults to the SDK's. */
    readonly appendLedger?: (entry: {
      readonly agentId: string;
      readonly text: string;
      readonly timestamp: number;
      readonly metadata: unknown;
    }) => Promise<void>;
    /** Observer SSE: `location` on every record write, `journal` on sightings. */
    readonly broadcaster?: KazusaRealtimeBroadcaster;
    /** World events here since they last saw it, in the world's words. */
    readonly placeChanges?: (
      agentId: string,
      placeId: string,
      at: number,
    ) => readonly string[];
    /** They took the place in: moved on from it, seen what there was to see. */
    readonly visited?: (agentId: string, placeId: string, at: number) => void;
    /**
     * Their own cards this text brings up, beyond the names it contains;
     * `byName` when the text names one.
     */
    readonly rememberedPlaces?: (
      agentId: string,
      text: string,
      at: number,
    ) => readonly { readonly id: string; readonly byName: boolean }[];
    /** How familiar each place is to them now, by id (memory's familiarity). */
    readonly familiarity?: (
      agentId: string,
      at: number,
    ) => Promise<ReadonlyMap<string, number>>;
    /** They did something at these places at `at`. */
    readonly use?: (
      agentId: string,
      ids: readonly string[],
      at: number,
    ) => Promise<void>;
    /** They are about to be put somewhere else: what they did here ends. */
    readonly leaving?: (id: string) => Promise<void>;
    /** Offstage characters are nowhere. Absent: everyone is onstage. */
    readonly stage?: Pick<
      Stage,
      "isOnstage" | "isSimulated" | "lookup" | "onstage" | "presentAt"
    >;
    /** The decision model; absent: OpenClaw's (`api.runtime.decisions`). */
    readonly evaluate?: JudgeDeps["evaluate"];
  },
): LocationService {
  const getConfig = () => currentConfig(api);
  const { clock, broadcaster } = deps;
  const appendLedger =
    deps.appendLedger ??
    ((entry) => appendLedgerEntry(api, { ...entry, stream: "tasks" }));
  const config = LOCATION_CONFIG.parse(api.pluginConfig?.location ?? {});
  const store = cachedStore(
    "location",
    api.runtime.state.openKeyedStore<LocationRecord>({
      namespace: "location",
      retention: "retained",
    }),
  );
  // A walk over to do something settles when it arrives, on a timer of its
  // own: the activity it is for goes on, so no check-in wakes them then.
  const arrivals = sharedArrivals();
  const arrivalSchedule = (arrivals.schedule ??= createWakeSchedule({
    clock,
    wake: (agentId) => arrivals.handlers.at(-1)?.(agentId),
  }));
  const arriving = (id: string, next: LocationRecord | undefined): void =>
    arrivalSchedule.set(
      id,
      next?.trip?.purpose ? next.trip.arriveAt : undefined,
    );
  /** Every write goes through here, so observers see each one. */
  const save = async (id: string, next: LocationRecord): Promise<void> => {
    await store.register(id, next);
    arriving(id, next);
    broadcaster?.broadcast({
      type: "location",
      characterId: id,
      record: clientRecord(next),
    });
  };
  const warn = (message: string): void => api.logger.warn(message);
  /**
   * After the map changes, whoever stood or travelled somewhere now gone. One
   * at a time: a burst of edits must not move anyone twice.
   */
  let repairing: Promise<readonly Relocated[]> = Promise.resolve([]);
  const settle = (change: WorldChange): void => {
    const run = repairing.then(() => repair(change));
    repairing = run.catch((error: unknown) => {
      warn(
        `Location: couldn't settle positions on the new map: ${String(error)}`,
      );
      return [];
    });
    inBackground(
      api,
      () => repairing,
      (error) => warn(String(error)),
    );
  };
  /** The first load, checked once the stores are open: never in `register()`. */
  let atStart: WorldChange | undefined;
  const currentWorld = sharedWorld(config.wikiDir, {
    warn,
    onChange: (change) => {
      broadcaster?.broadcast({ type: "places" });
      if (change.before === undefined) atStart = change;
      else settle(change);
    },
  });
  api.on("gateway_start", async () => {
    if (atStart) settle(atStart);
    atStart = undefined;
    await clock.init();
    for (const { key, value } of await store.entries()) arriving(key, value);
  });
  const skillLoader = pluginSkillLoader(api);
  /** Configured characters, onstage or not. */
  const everyone = (): string[] => castOf(getConfig());
  const participants = async (): Promise<string[]> =>
    deps.stage ? await deps.stage.onstage(everyone()) : everyone();
  const workspaceOf = (id: string): string | undefined =>
    api.runtime.agent.resolveAgentWorkspaceDir(getConfig(), id);
  const record = async (id: string): Promise<LocationRecord | undefined> => {
    const stored = await store.lookup(id);
    if (stored) return stored;
    const home = currentWorld()?.homes.get(id);
    return home === undefined ? undefined : { placeId: home, since: 0 };
  };
  const cardsOf = async (id: string): Promise<PlaceCard[]> => {
    const workspace = workspaceOf(id);
    return workspace ? await readPlaceCards(workspace, warn) : [];
  };
  /** First time standing somewhere starts a card in the personal wiki. */
  const remember = async (id: string, placeId: string, at: number) => {
    const workspace = workspaceOf(id);
    const place = currentWorld()?.map.places.get(placeId);
    if (!workspace || !place) return;
    try {
      await writePlaceStub(workspace, place, at);
      deps.visited?.(id, placeId, at);
    } catch (error: unknown) {
      warn(`Location: could not start a card for ${placeId}: ${String(error)}`);
    }
  };

  if (!currentWorld()) {
    warn(
      `Location: no places under ${config.wikiDir}; characters have no positions.`,
    );
  }
  const tasks = openTaskStore(api);
  /**
   * What someone is seen doing: their own activity, or what the person playing
   * them says they are doing, if anything.
   */
  const activityOf = async (id: string) =>
    !deps.stage || (await deps.stage.isSimulated(id))
      ? await tasks.lookup(id)
      : (await deps.stage.lookup(id))?.activity;
  /** The name others know them by, never their id. */
  const displayName = async (id: string): Promise<string> =>
    await characterName(api, getConfig(), id).catch(() => id);

  /** Who someone is and where they are, as evidence for a judgment. */
  const person = async (map: WorldMap, id: string, at: number) => {
    const workspace = workspaceOf(id);
    const files = workspace
      ? await readCharacterFiles(
          workspace,
          readCharacterCard(worldWikiDir(api), id)?.text,
        )
      : null;
    const position = await record(id).then((current) =>
      current ? positionAt(current, at) : undefined,
    );
    const task = await activityOf(id);
    const home = currentWorld()?.homes.get(id);
    return {
      id,
      name: await displayName(id),
      // Whose place is whose: live, Airi going into her own room was judged
      // only likely without it.
      ...(home === undefined ? {} : { home: placeLabel(map, home) }),
      // The whole page as a rule: its personality and inner voice come last.
      identity: excerpt(files?.identity ?? null, 4_000),
      soul: excerpt(files?.soul ?? null, 16_000),
      ...(task
        ? {
            activity: {
              type: task.type,
              ...(task.description ? { description: task.description } : {}),
            },
          }
        : {}),
      whereNow:
        position?.kind === "at"
          ? placeLabel(map, position.placeId)
          : position
            ? `on the way to ${placeLabel(map, position.trip.to)}`
            : "unknown",
    };
  };
  const judgeWith = (agentId: string, question: string) => ({
    evaluate:
      deps.evaluate ??
      api.runtime.decisions?.evaluate.bind(api.runtime.decisions),
    rubric: () =>
      skillLoader.loadSkillDocument("location-judgment", {
        agentId,
        workspaceDir: workspaceOf(agentId),
      }),
    probabilities: config.likelihood,
    fallback: config.fallbackLikelihood[question] ?? "even",
    timeoutMs: config.judgmentTimeoutMs,
  });
  const placeEvidence = (map: WorldMap, place: Place) => ({
    name: placeLabel(map, place.id),
    summary: place.summary,
    description: place.bodyMarkdown.slice(0, 1200),
  });

  /**
   * Does `agentId` get into a place, the way they are going about it? There is
   * no ownership rule: the place's description says whose it is and how it is
   * kept, and the evidence mirrors Perception's (who is involved, what they are
   * doing, what they are like, and who is there now).
   */
  // Registered after Location; until attached there are no sightings or huddles.
  let perception: Pick<Perception, "receive"> | undefined;
  let conversations: Conversations | undefined;
  const huddlesAt = async (
    placeId: string,
    options?: { readonly asTheyStand?: boolean },
  ): Promise<readonly Huddle[]> =>
    (await conversations?.huddlesAt(placeId, options)) ?? [];
  const label = async (id: string): Promise<string> =>
    personLabel(await displayName(id), id);
  const nameOfPlace = (id: string | undefined): string | undefined =>
    id === undefined
      ? undefined
      : (currentWorld()?.map.places.get(id)?.name ?? id);

  /** Who stands at a place at `at`, the asker included. */
  const occupants = async (placeId: string, at: number): Promise<string[]> => {
    const here = await Promise.all(
      (await participants()).map(async (id) => {
        const current = await record(id);
        const position = current && positionAt(current, at);
        return position?.kind === "at" && position.placeId === placeId
          ? id
          : undefined;
      }),
    );
    return here.filter((id): id is string => id !== undefined);
  };

  /** Where they stand, and who they know is there; nothing on a trip. */
  const knownHere = async (
    agentId: string,
    at: number,
    options?: { readonly asTheyStand?: boolean },
  ): Promise<{ placeId: string; people: string[] } | undefined> => {
    const current = await record(agentId);
    const position = current && positionAt(current, at);
    if (position?.kind !== "at") return undefined;
    const here = await occupants(position.placeId, at);
    const huddle = (await huddlesAt(position.placeId, options)).find(
      ({ members }) => members.includes(agentId),
    );
    const known = new Set([
      ...(current?.noticed ?? []),
      ...(huddle?.members ?? []),
    ]);
    return {
      placeId: position.placeId,
      people: here.filter((id) => id !== agentId && known.has(id)),
    };
  };

  /** Where someone is at `at`: their place, or the place they are passing. */
  const nearAt = async (id: string, at: number) => {
    const current = await record(id);
    const position = current && positionAt(current, at);
    if (!position) return undefined;
    return position.kind === "at"
      ? { placeId: position.placeId, passing: false as const }
      : {
          placeId: position.near,
          passing: true as const,
          from: position.trip.legs.filter((leg) => leg.at <= at).at(-1)
            ?.placeId,
          toward: position.trip.legs.find((leg) => leg.at > at)?.placeId,
        };
  };

  /**
   * A sighting is `sighting|<kind>|<subject>|<place>|<at>`: `cross` (paths
   * cross on the way), `arrive` (the observer walks in on someone), `comes`
   * (someone walks in on the observer; `comes|…|<from>` when it is known where
   * they came from), or `meet|…|<between>` (coming opposite ways between two
   * places). It is held in the observer's Perception inbox and judged when it
   * happens.
   */
  const SIGHTING = "sighting";
  const MOMENTS = ["cross", "arrive", "comes", "meet"] as const;
  const sight = async (
    observer: string,
    kind: "cross" | "arrive" | "comes" | "meet",
    subject: string,
    placeId: string,
    at: number,
    /** `meet`: the other end of the stretch; `comes`: where they came from. */
    between?: string,
  ): Promise<void> => {
    if (!perception) return;
    try {
      await perception.receive(observer, {
        id: [
          SIGHTING,
          kind,
          subject,
          placeId,
          at,
          ...(between === undefined ? [] : [between]),
        ].join("|"),
        sessionKey: `agent:${observer}:tasks`,
        sender: subject,
        // Written when it happens, from who is there then.
        text: `${await label(subject)} is here.`,
        timestamp: at,
        foreseen: true,
      });
    } catch (error: unknown) {
      warn(`Location: could not hold a sighting: ${String(error)}`);
    }
  };

  /** Rewrites one participant's noticed set, if they have a record. */
  const setNoticed = async (
    id: string,
    change: (noticed: readonly string[]) => readonly string[],
  ): Promise<void> => {
    const current = await record(id);
    if (!current) return;
    await save(id, {
      ...current,
      noticed: [...new Set(change(current.noticed ?? []))],
    });
  };

  /**
   * Someone goes from a place: out of its huddles (a line to those in them),
   * and seen going by anyone who had noticed them. Told as done, "has left": a
   * goodbye called after them comes too late to be heard.
   */
  const leave = async (
    who: string,
    placeId: string,
    at: number,
    toward?: string,
  ): Promise<void> => {
    const huddled = new Set(
      (await huddlesAt(placeId))
        .filter(({ members }) => members.includes(who))
        .flatMap(({ members }) => members),
    );
    const seen = departuresSeen();
    for (const other of await occupants(placeId, at)) {
      if (other === who) continue;
      const theirs = await record(other);
      const noticed = theirs?.noticed?.includes(who) ?? false;
      if (!noticed && !huddled.has(other)) continue;
      seen.set(other, [
        ...(seen.get(other) ?? []).filter(
          (item) =>
            item.id !== who && at - item.at <= JUST_LEFT_MINUTES * 60_000,
        ),
        { id: who, placeId, at, ...(toward ? { toward } : {}) },
      ]);
      if (!noticed) continue;
      await setNoticed(other, (ids) => ids.filter((id) => id !== who));
      // Those talking with them hear them go in the huddle itself.
      if (huddled.has(other) || !perception) continue;
      await perception.receive(other, {
        id: ["departure", who, placeId, at].join("|"),
        sessionKey: `agent:${other}:tasks`,
        sender: who,
        text: `${await label(who)} has left${toward ? `, heading toward ${toward}` : ""}.`,
        timestamp: at,
      });
    }
    await conversations
      ?.leavePlace(who, await displayName(who), placeId, {
        ...(toward ? { toward } : {}),
        at,
      })
      .catch((error: unknown) =>
        warn(`Location: leaving huddles failed: ${String(error)}`),
      );
  };

  /**
   * After a write: what changed for others. Leaving a place takes someone out
   * of its huddles (a line to those in them) and is seen by anyone who had
   * noticed them; arriving is judged both ways round, group by group; and every
   * crossing their new plan makes with others' is foreseen.
   */
  const moved = async (
    who: string,
    current: LocationRecord,
    before: string | undefined,
    at: number,
    together: readonly string[] = [],
    /** Where a finished trip started, when `before` is not known. */
    origin?: string,
  ): Promise<void> => {
    const world = currentWorld();
    if (!world) return;
    const position = positionAt(current, at);
    const after = position.kind === "at" ? position.placeId : undefined;
    const toward = nameOfPlace(
      position.kind === "traveling"
        ? position.trip.legs.find((leg) => leg.at > at)?.placeId
        : after,
    );
    if (before !== undefined && before !== after) {
      await leave(who, before, at, toward);
    }
    if (after !== undefined && after !== before) {
      const others = (await occupants(after, at)).filter(
        (id) => id !== who && !together.includes(id),
      );
      const huddles = await huddlesAt(after);
      const inHuddle = new Set(huddles.flatMap(({ members }) => members));
      // The arriver may notice each group there; one sighting per group.
      for (const { members } of huddles) {
        const present = members.filter((id) => others.includes(id)).sort();
        if (present[0]) await sight(who, "arrive", present[0], after, at);
      }
      for (const other of others) {
        if (!inHuddle.has(other)) await sight(who, "arrive", other, after, at);
        // Each of them may notice the newcomer, and where they came from:
        // without it, "is here" alone was filled in from the observer's own
        // last memory of them (live, 2026-12-23).
        const from = origin ?? before;
        await sight(
          other,
          "comes",
          who,
          after,
          at,
          from !== undefined && from !== after ? from : undefined,
        );
      }
    }
    const windowMs = config.passWindowMinutes * 60_000;
    // Crossings already behind the clock were foreseen with the plans that
    // made them; an arrival settled late must not foresee them again.
    const from = Math.max(at, clock.time());
    for (const other of await participants()) {
      if (other === who) continue;
      const theirs = await record(other);
      if (!theirs) continue;
      for (const crossing of crossings(
        { id: who, record: current },
        { id: other, record: theirs },
        from,
        windowMs,
      )) {
        await sight(
          crossing.observer,
          crossing.between === undefined ? "cross" : "meet",
          crossing.subject,
          crossing.placeId,
          crossing.at,
          crossing.between,
        );
      }
    }
  };

  /** "Airi `kurimura-airi` and Natsu `yutori-natsu`, talking". */
  const groupLabel = async (
    members: readonly string[],
    huddle?: string,
  ): Promise<string> => {
    const names = await Promise.all(members.map(label));
    const listed =
      names.length <= 1
        ? (names[0] ?? "")
        : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    return huddle ? `${listed}, talking` : listed;
  };

  /**
   * A sighting's moment has come. Are they still there? Does the observer
   * notice them? Someone talking in a huddle is seen with the whole huddle,
   * judged once as a group ("do you notice Airi and Natsu, talking?"); the
   * observer joins them with `speak`, so their address stays in the payload. A
   * sighting is written to the observer's `:tasks` ledger and returned as what
   * actually happened.
   */
  const confirm = async (
    observer: string,
    item: Stimulus,
  ): Promise<Stimulus | undefined> => {
    const world = currentWorld();
    if (!world) return undefined;
    const [prefix, rawKind, subject, placeId, , betweenId] = item.id.split("|");
    const place = placeId ? world.map.places.get(placeId) : undefined;
    const kind = MOMENTS.find((moment) => moment === rawKind);
    if (prefix !== SIGHTING || !kind || !subject || !place) return undefined;
    const between =
      kind === "meet" && betweenId
        ? world.map.places.get(betweenId)
        : undefined;
    const cameFrom =
      kind === "comes" && betweenId
        ? world.map.places.get(betweenId)
        : undefined;
    if (kind === "meet" && !between) return undefined;
    const at = item.timestamp;
    // Nobody sees an offstage character, and an offstage observer saw nothing.
    if (
      deps.stage &&
      !(
        (await deps.stage.presentAt(observer, at)) &&
        (await deps.stage.presentAt(subject, at)) &&
        (await deps.stage.isOnstage(subject))
      )
    )
      return undefined;
    const [mine, theirs] = await Promise.all([
      nearAt(observer, at),
      nearAt(subject, at),
    ]);
    if (!mine || !theirs) return undefined;
    if (between) {
      // Still walking that stretch, toward each other.
      const ends = new Set([place.id, between.id]);
      if (
        !mine.passing ||
        !theirs.passing ||
        !ends.has(mine.from ?? "") ||
        !ends.has(mine.toward ?? "") ||
        theirs.from !== mine.toward ||
        theirs.toward !== mine.from
      ) {
        return undefined;
      }
    } else if (mine.placeId !== place.id || theirs.placeId !== place.id) {
      return undefined;
    }
    const huddle =
      kind === "comes" || between
        ? undefined
        : (await huddlesAt(place.id)).find(({ members }) =>
            members.includes(subject),
          );
    if (huddle?.members.includes(observer)) return undefined;
    const present = huddle
      ? (
          await Promise.all(
            huddle.members.map(async (id) =>
              (await nearAt(id, at))?.placeId === place.id ? id : undefined,
            ),
          )
        )
          .filter((id): id is string => id !== undefined)
          .sort()
      : [subject];
    // One sighting per group: its first member stands for it.
    if (present[0] !== subject) return undefined;
    const already = (await record(observer))?.noticed ?? [];
    if (!mine.passing && present.every((id) => already.includes(id))) {
      return undefined;
    }
    const workspace = workspaceOf(observer);
    const impressionOf = (id: string): string | null => {
      if (!workspace) return null;
      const card = characterFile(path.join(workspace, "wiki"), id);
      return existsSync(card)
        ? excerpt(readFileSync(card, "utf8"), 4_000)
        : null;
    };
    const judgment = await judge(judgeWith(observer, "notice"), {
      agentId: observer,
      question: "notice",
      seed: ["notice", observer, ...present, place.id, at],
      state: {
        simulationTime: formatSimTime(at),
        place: placeEvidence(world.map, place),
        moment:
          kind === "comes"
            ? cameFrom
              ? `they just came in from ${cameFrom.name}`
              : "they just came in"
            : kind === "arrive"
              ? "the observer just came in"
              : between
                ? `they pass each other going opposite ways, on the way between ${place.name} and ${between.name}`
                : "their paths cross here",
        observer: {
          ...(await person(world.map, observer, at)),
          passingThrough: mine.passing,
        },
        others: await Promise.all(
          present.map(async (id) => ({
            ...(await person(world.map, id, at)),
            passingThrough: (await nearAt(id, at))?.passing ?? false,
            whatTheObserverKnowsOfThem: impressionOf(id),
          })),
        ),
        talkingTogether: huddle !== undefined && present.length > 1,
      },
    });
    if (!judgment.happens) return undefined;
    const who = await groupLabel(present, huddle?.address);
    const passes = present.length > 1 ? "pass" : "passes";
    const toward = nameOfPlace(theirs.passing ? theirs.toward : undefined);
    const text = between
      ? `On the way between ${place.name} and ${between.name}, you pass ${who} going the other way.`
      : kind === "comes"
        ? `${await label(subject)} comes in${cameFrom ? ` from ${cameFrom.name}` : ""}.`
        : kind === "arrive"
          ? `You see ${who} here.`
          : !mine.passing
            ? `${who} ${passes} through ${place.name}${toward ? `, heading toward ${toward}` : ""}.`
            : theirs.passing
              ? `On your way through ${place.name}, you notice ${who} passing too.`
              : `On your way through ${place.name}, you notice ${who} there.`;
    // `noticed` is who they know is here now. Someone only passing through is
    // gone a moment later: the sighting is the whole event, and if they come
    // back and stop, that arrival is noticed afresh.
    if (!mine.passing && !theirs.passing) {
      await setNoticed(observer, (noticed) => [...noticed, ...present]);
    }
    const payload = {
      subjects: present,
      placeId: place.id,
      moment: kind,
      ...(between ? { between: between.id } : {}),
      ...(huddle ? { huddle: huddle.address } : {}),
      word: judgment.word,
      probability: judgment.probability,
      roll: judgment.roll,
      source: judgment.source,
    };
    await appendLedger({
      agentId: observer,
      text,
      timestamp: at,
      metadata: { kind: "location.noticed", payload },
    });
    broadcaster?.broadcast({
      type: "journal",
      event: withJournalSeq({
        simTime: at,
        kind: "location.noticed",
        actors: [observer],
        placeId: place.id,
        payload,
      }),
    });
    return { ...item, text };
  };

  const skillText = pluginSkillText(api);
  /**
   * The place `where` means: itself when it names a place; otherwise a place
   * they know that their words bring up. Going somewhere (`moving`), a word in
   * common is enough; a spot where they are moves them only when it names a
   * place. Several matches are refused with each of them, to say which.
   */
  const placeMeant = (
    map: WorldMap,
    agentId: string,
    where: string,
    at: number,
    moving: boolean,
  ): string => {
    if (!where.trim() || resolvePlace(map, where)) return where;
    const matches = (deps.rememberedPlaces?.(agentId, where, at) ?? []).filter(
      ({ id, byName }) => (moving || byName) && map.places.has(id),
    );
    if (matches.length === 1) return matches[0].id;
    if (matches.length > 1)
      throw new Error(
        skillText(
          "kazusa-results#where-which",
          {
            where: where.trim(),
            places: matches
              .slice(0, 4)
              .map(({ id }) => placeLabel(map, id))
              .join(", "),
          },
          { agentId },
        ),
      );
    return where;
  };

  const taskExtension: TaskExtension | undefined = currentWorld() && {
    startTaskParameters: { where: whereParameter(config) },
    delayTaskParameters: {},
    required: ["where"],
    async prepare(transition) {
      const where = transition.params.where;
      if (
        transition.kind === "started" &&
        (typeof where !== "string" || where.trim() === "")
      ) {
        throw new Error("`where` names where this activity happens.");
      }
      const { agentId, at } = transition;
      const current = await record(agentId);
      // Where they have been until now; moving on means they took it in.
      const standing = current ? positionAt(current, at) : undefined;
      const map = currentWorld()?.map;
      if (!map) throw new Error("This world has no places.");
      const move = await planTransition(
        map,
        current,
        transition,
        transition.kind === "started"
          ? placeMeant(
              map,
              agentId,
              typeof where === "string" ? where : "",
              at,
              config.travelCategories.includes(transition.task.type),
            )
          : "",
        config.travelCategories,
      );
      return {
        ...(move.note === undefined ? {} : { note: move.note }),
        ...(move.payload === undefined ? {} : { payload: move.payload }),
        async commit(): Promise<void> {
          if (!move.record) return;
          const before = standing?.kind === "at" ? standing.placeId : undefined;
          const after = positionAt(move.record, at);
          // Staying put keeps what they have noticed here; moving clears it.
          const stays = after.kind === "at" && after.placeId === before;
          await save(agentId, {
            ...move.record,
            ...(stays && current?.noticed ? { noticed: current.noticed } : {}),
          });
          if (before !== undefined) await remember(agentId, before, at);
          await moved(agentId, move.record, before, at);
          // Doing something somewhere is what makes it familiar.
          const target = move.payload?.where;
          if (typeof target === "string" && move.payload?.unknown === undefined)
            await deps.use?.(agentId, [target], at)?.catch((error: unknown) => {
              warn(
                `Location: can't note ${agentId} at ${target}: ${String(error)}`,
              );
            });
        },
      };
    },
  };

  /**
   * Known places are the character's cards. Places named in this turn's input
   * or in their own `MEMORY.md` (plans, promises) come to mind first, heard of
   * or not; card aliases count as names.
   */
  const knowledge = async (
    map: WorldMap,
    agentId: string,
    evidence: string,
  ): Promise<PlaceKnowledge> => {
    const cards = (await cardsOf(agentId)).filter(({ placeId }) =>
      map.places.has(placeId),
    );
    const workspace = workspaceOf(agentId);
    const memory = workspace
      ? ((await readCharacterFiles(workspace, undefined)).memory ?? "")
      : "";
    const namedIn = (text: string): string[] => {
      const lower = text.toLowerCase();
      return [
        ...placesNamedIn(map, text),
        ...cards
          .filter(({ aliases }) =>
            aliases.some(
              (alias) =>
                alias.length >= 3 && lower.includes(alias.toLowerCase()),
            ),
          )
          .map(({ placeId }) => placeId),
      ];
    };
    return {
      known: new Set(cards.map(({ placeId }) => placeId)),
      familiarity:
        (await deps.familiarity?.(agentId, clock.time())) ?? new Map(),
      ...(currentWorld()?.homes.get(agentId) === undefined
        ? {}
        : { home: currentWorld()?.homes.get(agentId) }),
      named: [
        ...new Set([
          ...(
            deps.rememberedPlaces?.(agentId, evidence, clock.time()) ?? []
          ).map(({ id }) => id),
          ...namedIn(evidence),
          ...namedIn(memory),
        ]),
      ].filter((id) => map.places.has(id)),
    };
  };

  /**
   * Puts someone at a place now: no travel, no ledger row. Leaving and arriving
   * are seen like any move. Standing there already changes nothing.
   */
  const place = async (
    id: string,
    placeId: string,
  ): Promise<LocationRecord> => {
    if (!everyone().includes(id)) throw new Error(`No participant ${id}.`);
    if (!currentWorld()?.map.places.has(placeId))
      throw new Error(`No place called ${placeId}.`);
    await clock.init();
    const at = clock.time();
    const previous = await record(id);
    const was = previous && positionAt(previous, at);
    if (previous && was?.kind === "at" && was.placeId === placeId)
      return previous;
    await deps.leaving?.(id);
    const placed: LocationRecord = { placeId, since: at };
    await save(id, placed);
    await moved(id, placed, was?.kind === "at" ? was.placeId : undefined, at);
    return placed;
  };

  /**
   * Whoever the change left somewhere that's gone: carried along by a rename,
   * otherwise put at the nearest place still there. Huddles at a renamed place
   * go on under its new id; at a removed one they end as their people leave.
   */
  const repair = async (change: WorldChange): Promise<readonly Relocated[]> => {
    const { before, after, renames } = change;
    if (!after) return [];
    await clock.init();
    const at = clock.time();
    for (const [from, to] of renames)
      await conversations?.renamePlace(from, to).catch((error: unknown) => {
        warn(
          `Location: huddles at ${from} didn't follow it to ${to}: ${String(error)}`,
        );
      });
    const relocated: Relocated[] = [];
    const settleOne = async (id: string): Promise<void> => {
      const stored = await store.lookup(id);
      const home = after.homes.get(id);
      if (!stored) {
        // No record: they are at their home, unless it just went.
        const was = before?.homes.get(id);
        if (was === undefined || home !== undefined) return;
        const to = landing({
          id: was,
          ...(before ? { before: before.map } : {}),
          after: after.map,
          renames,
        });
        await place(id, to);
        relocated.push({ id, from: was, to });
        return;
      }
      const next = relocation({
        record: stored,
        at,
        ...(before ? { before: before.map } : {}),
        after: after.map,
        renames,
        ...(home === undefined ? {} : { home }),
      });
      if (next?.kind === "updated") await save(id, next.record);
      if (next?.kind !== "moved") return;
      const position = positionAt(stored, at);
      const from = position.kind === "at" ? position.placeId : position.near;
      await place(id, next.placeId);
      relocated.push({ id, from, to: next.placeId });
    };
    // One who can't be settled doesn't keep the rest where they were.
    for (const id of everyone())
      await settleOne(id).catch((error: unknown) => {
        warn(
          `Location: couldn't settle ${id} on the new map: ${String(error)}`,
        );
      });
    for (const { id, from, to } of relocated)
      api.logger.info(
        `Location: ${id} was at ${from}, which is no longer on the map; now at ${to}.`,
      );
    return relocated;
  };

  const workspaces = (): string[] =>
    castOf(getConfig())
      .map(workspaceOf)
      .filter((dir): dir is string => dir !== undefined)
      .flatMap(withStart);
  const pages: PlaceEdits = {
    // A page left off the map (it doesn't parse) can be renamed and removed
    // too: that is often how it gets fixed.
    rename: async (from, to) => {
      const cancel = currentWorld.expectRename(from, to);
      let changed: string[];
      try {
        changed = renamePlacePages({
          wikiDir: config.wikiDir,
          workspaces: workspaces(),
          from,
          to,
          cwd: process.cwd(),
        });
      } catch (error) {
        cancel();
        throw error;
      }
      currentWorld.reload();
      await repairing;
      return { changed };
    },
    remove: async (id, file, keepAs) => {
      const { changed } = removePlacePages({
        wikiDir: config.wikiDir,
        workspaces: workspaces(),
        id,
        ...(file === undefined ? {} : { file }),
        ...(keepAs === undefined ? {} : { keepAs }),
        cwd: process.cwd(),
      });
      currentWorld.reload();
      return { changed, relocated: await repairing };
    },
    edit: async (input) => {
      const edit = PlaceEditSchema.parse(input);
      const written = applyPlaceEdit({
        wikiDir: config.wikiDir,
        map: currentWorld()?.map,
        edit,
        cwd: process.cwd(),
      });
      const changed = [...written.changed];
      for (const { id, name } of written.renamed)
        changed.push(
          ...renameCards({
            workspaces: workspaces(),
            id,
            name,
            cwd: process.cwd(),
          }),
        );
      // A reload that finds nothing new leaves the last repair in place:
      // only one this save started is about this save.
      const earlier = repairing;
      currentWorld.reload();
      const relocated = repairing === earlier ? [] : [...(await repairing)];
      // One removal that fails (its page gone meanwhile) is reported, and the
      // rest still go.
      const skipped = [...written.skipped];
      for (const id of written.remove) {
        try {
          const removed = await pages.remove(id);
          changed.push(...removed.changed);
          relocated.push(...removed.relocated);
        } catch (error) {
          warn(
            `Location: couldn't remove ${id} in a map edit: ${String(error)}`,
          );
          skipped.push(id);
        }
      }
      return { changed: [...new Set(changed)], relocated, skipped };
    },
  };

  // Administrative: allowlisted for the system agent only.
  api.registerTool(() => ({
    name: "map_rename_place",
    label: "Rename Place",
    description:
      "Give a place a new id everywhere: its page moves to `<to>.md`, and every page, character card, position, trip and conversation naming it follows. Use this rather than editing `place_id` by hand.",
    parameters: {
      type: "object",
      properties: { from: { type: "string" }, to: { type: "string" } },
      required: ["from", "to"],
      additionalProperties: false,
    },
    async execute(_id: string, input: unknown) {
      const { from, to } = z
        .object({ from: z.string(), to: z.string() })
        .parse(input);
      const result = await pages.rename(from, to);
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 1) },
        ],
        details: result,
      };
    },
  }));
  api.registerTool(() => ({
    name: "map_remove_place",
    label: "Remove Place",
    description:
      "Remove a place from the map. Places inside it move up to its area, connections to it go, homes there become its area, and whoever is there is put in its area. Characters' own cards stay: they remember it. Deleting the page by hand leaves those for lint to report.",
    parameters: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
    async execute(_id: string, input: unknown) {
      const { id } = z.object({ id: z.string() }).parse(input);
      const result = await pages.remove(id);
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(result, null, 1) },
        ],
        details: result,
      };
    },
  }));
  api.registerTool(() => ({
    name: "map_route",
    label: "Map Route",
    description:
      "The usual route between two places, as a traveller would be told it: total time and every place passed. Use it to check a map's travel times after building it.",
    parameters: {
      type: "object",
      properties: { from: { type: "string" }, to: { type: "string" } },
      required: ["from", "to"],
      additionalProperties: false,
    },
    async execute(_id: string, input: unknown) {
      const { from, to } = z
        .object({ from: z.string(), to: z.string() })
        .parse(input);
      const map = currentWorld()?.map;
      const start = map && resolvePlace(map, from);
      const end = map && resolvePlace(map, to);
      const text = !map
        ? "No map is loaded. Run wiki_lint to see why."
        : !start || !end
          ? `"${!start ? from : to}" isn't on the map in use. If you've written that page, run wiki_lint: a page whose front matter doesn't parse is left out.`
          : !routesFrom(map, start.id).has(end.id)
            ? `There's no way from ${start.id} to ${end.id}: they're in separate parts of the map. Run wiki_lint for the parts.`
            : (() => {
                const route = routeBetween(map, start.id, end.id);
                const passed = route.legs.map(({ placeId: place, ways }) =>
                  ways[0].by === WALK ? place : `${place} (${ways[0].by})`,
                );
                return `${describeTravel(route)}: ${[start.id, ...passed].join(" > ")}`;
              })();
      return { content: [{ type: "text" as const, text }], details: text };
    },
  }));

  // Operator placement. Characters otherwise move only through their own
  // tasks; the player, who has none, moves through `POST /kazusa/move`.
  api.registerGatewayMethod("location.place", async ({ params, respond }) => {
    const parsed = z
      .object({ id: z.string(), placeId: z.string() })
      .safeParse(params);
    if (!parsed.success) {
      respond(false, undefined, {
        code: "INVALID_ARGUMENT",
        message: "id must name a participant and placeId a place",
      });
      return;
    }
    const { id } = parsed.data;
    let placed: LocationRecord;
    try {
      placed = await place(id, parsed.data.placeId);
    } catch (error: unknown) {
      respond(false, undefined, {
        code: "INVALID_ARGUMENT",
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const at = clock.time();
    respond(
      true,
      { id, at, record: placed, position: positionAt(placed, at) },
      undefined,
    );
  });

  /**
   * Settles a finished trip: where they are now, seen by whoever is there.
   * Returns the line for the check-in at a trip's end; a walk over settles on
   * its own timer, when nobody is woken (its activity goes on).
   */
  const arriveNow = async (agentId: string): Promise<string | undefined> => {
    const stored = await store.lookup(agentId);
    const world = currentWorld();
    const arrival = stored && world && arrive(world.map, stored, clock.time());
    if (!arrival) return undefined;
    await save(agentId, arrival.record);
    await moved(
      agentId,
      arrival.record,
      undefined,
      arrival.record.since,
      [],
      stored.placeId,
    );
    return arrival.note;
  };
  const onArrival = (agentId: string): void =>
    inBackground(
      api,
      async () => {
        await arriveNow(agentId);
      },
      (error) => warn(`Location: ${agentId} didn't arrive: ${String(error)}`),
    );
  arrivals.handlers.push(onArrival);
  const unsubscribeArrivals = clock.onClockChange(() =>
    arrivalSchedule.rearm(),
  );
  api.lifecycle.onDispose?.(() => {
    unsubscribeArrivals();
    const at = arrivals.handlers.lastIndexOf(onArrival);
    if (at >= 0) arrivals.handlers.splice(at, 1);
  });

  return {
    get world() {
      return currentWorld();
    },
    ...(taskExtension ? { taskExtension } : {}),
    pages,
    expectRenames: (renames) => {
      const cancels = Object.entries(renames).map(([from, to]) =>
        currentWorld.expectRename(from, to),
      );
      return () => cancels.forEach((cancel) => cancel());
    },
    record,
    participants,
    place,
    halt: async (id) => {
      const current = await record(id);
      if (!current) return;
      await clock.init();
      const position = positionAt(current, clock.time());
      if (position.kind === "traveling") await place(id, position.near);
    },
    exit: async (id, at) => {
      const world = currentWorld();
      if (!world) return;
      const current = await record(id);
      if (!current) return;
      const position = positionAt(current, at);
      if (position.kind === "at") await leave(id, position.placeId, at);
      if (current.noticed?.length) await save(id, { ...current, noticed: [] });
    },
    enter: async (id, at, together) => {
      const world = currentWorld();
      if (!world) return;
      const current = await record(id);
      if (!current) return;
      // Observers dropped them while they were away; this brings them back.
      await save(id, current);
      await moved(id, current, undefined, at, together);
    },
    whereabouts: async (agentId, at, evidence, options) => {
      const world = currentWorld();
      if (!world) return undefined;
      const current = await record(agentId);
      const position = current && positionAt(current, at);
      // With you: who they have noticed here, and anyone talking with them.
      let company: Companion[] = [];
      let ownHuddle: string | undefined;
      if (position?.kind === "at") {
        const here = await occupants(position.placeId, at);
        const huddles = await huddlesAt(position.placeId);
        ownHuddle = huddles.find(({ members }) =>
          members.includes(agentId),
        )?.address;
        const huddleOf = (id: string) =>
          huddles.find(({ members }) => members.includes(id))?.address;
        const known = new Set([
          ...(current?.noticed ?? []),
          ...(huddles.find(({ address }) => address === ownHuddle)?.members ??
            []),
        ]);
        company = await Promise.all(
          here
            .filter((id) => id !== agentId && known.has(id))
            .map(async (id) => {
              const task = await activityOf(id);
              const huddle = huddleOf(id);
              return {
                id,
                name: await displayName(id),
                ...(task ? { activity: task.type } : {}),
                // Up close, what exactly; across the room, only the kind.
                ...(task?.description && huddle && huddle === ownHuddle
                  ? { doing: task.description }
                  : {}),
                ...(huddle ? { huddle } : {}),
              };
            }),
        );
      }
      const rendered = renderWhereabouts(
        world.map,
        current,
        at,
        await knowledge(world.map, agentId, evidence),
        options?.listLimit ?? config.listLimit,
        company,
        ownHuddle,
        new Set(options?.exclude ?? []),
      );
      const changes =
        position?.kind === "at"
          ? (deps.placeChanges?.(agentId, position.placeId, at) ?? [])
          : [];
      return changes.length
        ? `${rendered}\nSince you were last here: ${changes.join(" ")}`
        : rendered;
    },
    settle: arriveNow,
    presence: async (agentId, at) => {
      const here = await knownHere(agentId, at);
      return here ? [...here.people, here.placeId] : [];
    },
    company: async (agentId, at) =>
      (await knownHere(agentId, at, { asTheyStand: true }))?.people ?? [],
    justLeft: async (agentId, at) => {
      const current = await record(agentId);
      const position = current && positionAt(current, at);
      if (position?.kind !== "at") return [];
      const here = new Set(await occupants(position.placeId, at));
      return (departuresSeen().get(agentId) ?? [])
        .filter(
          (item) =>
            item.placeId === position.placeId &&
            item.at <= at &&
            at - item.at <= JUST_LEFT_MINUTES * 60_000 &&
            !here.has(item.id),
        )
        .map(({ id, at: when, toward }) => ({
          id,
          at: when,
          ...(toward ? { toward } : {}),
        }));
    },
    placeOf: async (id) => {
      const world = currentWorld();
      if (!world) return undefined;
      // Nobody can speak to someone offstage, nor they to anyone.
      if (deps.stage && !(await deps.stage.isOnstage(id))) return undefined;
      await clock.init();
      const current = await record(id);
      const position = current && positionAt(current, clock.time());
      return position?.kind === "at"
        ? {
            placeId: position.placeId,
            title:
              world.map.places.get(position.placeId)?.name ?? position.placeId,
          }
        : undefined;
    },
    wayOf: async (id) => {
      const world = currentWorld();
      if (!world) return undefined;
      if (deps.stage && !(await deps.stage.isOnstage(id))) return undefined;
      await clock.init();
      const current = await record(id);
      const position = current && positionAt(current, clock.time());
      if (position?.kind !== "traveling") return undefined;
      const to = position.trip.to;
      return {
        placeId: `way:${position.trip.taskId}`,
        title: `On the way to ${world.map.places.get(to)?.name ?? to}`,
      };
    },
    attachConversations: (target) => {
      conversations = target;
    },
    attachPerception: (target) => {
      perception = target;
    },
    confirm,
  };
}
