import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import {
  MovePayloadSchema,
  PlaceEditSchema,
  type LocationRecord as ClientLocationRecord,
  type LocationsResponse,
  type MoveResponse,
  type PlacesResponse,
  type TimeOfDay,
} from "@kazusa/client";
import {
  createRouteRegistrar,
  readJsonBody,
  sendJson,
} from "../http/helpers.ts";
import { backdropsOnWire } from "../scene/backdrops.ts";
import { WatchingError, type Players } from "../player.ts";
import type { LocationRecord } from "./location.ts";
import { backdropOf } from "./map.ts";
import { PlaceEditError } from "./map-edit.ts";
import type { LocationService } from "./register.ts";

/** A stored record on the wire: the same closed form, with plain arrays. */
export function clientRecord(record: LocationRecord): ClientLocationRecord {
  const { trip, noticed, ...rest } = record;
  return {
    ...rest,
    ...(trip ? { trip: { ...trip, legs: [...trip.legs] } } : {}),
    ...(noticed ? { noticed: [...noticed] } : {}),
  };
}

/**
 * Serves the map and every participant's closed-form position record, so
 * observers compute positions at any sim time themselves. Changes are pushed as
 * SSE `location` events by the service itself. The map carries the backdrop
 * library and the world's times of day, for the client to pick pictures from.
 */
export function registerLocationHttp(
  api: OpenClawPluginApi,
  deps: {
    readonly location: LocationService;
    /** The world's times of day (`scene.times`), sorted. */
    readonly times: readonly TimeOfDay[];
    /** Who each person plays: the one who moves. */
    readonly players: Players;
  },
): void {
  const route = createRouteRegistrar(api);
  const { location } = deps;

  route("places", "GET", async (_req, res) => {
    const world = location.world;
    const map = world?.map;
    sendJson(res, 200, {
      places: (map?.order ?? []).map((id) => {
        const {
          connections,
          aliases,
          backdrop: _own,
          ...place
        } = map!.places.get(id)!;
        const backdrop = backdropOf(map!, id);
        return {
          ...place,
          aliases: [...aliases],
          connections: connections.map(({ ways, ...connection }) => ({
            ...connection,
            ways: [...ways],
          })),
          ...(backdrop === undefined ? {} : { backdrop }),
        };
      }),
      backdrops: backdropsOnWire(world?.backdrops),
      times: deps.times.map((time) => ({ ...time })),
    } satisfies PlacesResponse);
  });

  route("places/edit", "POST", async (req, res) => {
    // A whole plane re-arranged is a position for every place on it.
    const edit = PlaceEditSchema.parse(await readJsonBody(req, 2_000_000));
    try {
      sendJson(res, 200, await location.pages.edit(edit));
    } catch (error) {
      if (!(error instanceof PlaceEditError)) throw error;
      sendJson(res, error.status, { error: error.message });
    }
  });

  route("locations", "GET", async (_req, res) => {
    const records: Record<string, ClientLocationRecord> = {};
    await Promise.all(
      (await location.participants()).map(async (id) => {
        const record = await location.record(id);
        if (record) records[id] = clientRecord(record);
      }),
    );
    sendJson(res, 200, { records } satisfies LocationsResponse);
  });

  // A played character has no activity, so they go straight there. Who moves
  // is whoever the person plays, never the request.
  route("move", "POST", async (req, res, viewer) => {
    const { placeId } = MovePayloadSchema.parse(await readJsonBody(req));
    const actor = await deps.players.of(viewer).playing();
    if (!actor) throw new WatchingError();
    const record = await location.place(actor.id, placeId);
    sendJson(res, 200, {
      record: clientRecord(record),
    } satisfies MoveResponse);
  });
}
