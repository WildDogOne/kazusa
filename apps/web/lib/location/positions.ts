import type { LocationRecord } from "@kazusa/client";
import {
  curveBetween,
  pointOnCurve,
  type MapGeometry,
  type PlaceIndex,
  type Point,
} from "@kazusa/pages/map";

/*
 * Client mirror of the plugin's closed-form position (`location/location.ts`):
 * a record says where someone is at any sim time, so nothing polls.
 */

export type Trip = NonNullable<LocationRecord["trip"]>;

export type Position =
  | { readonly kind: "at"; readonly placeId: string; readonly since: number }
  | {
      readonly kind: "traveling";
      readonly from: string;
      readonly trip: Trip;
      /** The route place nearest in time: passing, about to reach, or just left. */
      readonly near: string;
      /** The last route place reached, and the next one ahead. */
      readonly passed: string;
      readonly next: string;
    };

/** Position as a pure function of sim time; mirrors the plugin's `positionAt`. */
export function positionAt(record: LocationRecord, at: number): Position {
  const { trip } = record;
  if (!trip || at < trip.departAt) {
    return { kind: "at", placeId: record.placeId, since: record.since };
  }
  if (at >= trip.arriveAt) {
    return { kind: "at", placeId: trip.to, since: trip.arriveAt };
  }
  let near = trip.legs[0] ?? { placeId: record.placeId, at: trip.departAt };
  for (const leg of trip.legs) {
    if (Math.abs(leg.at - at) < Math.abs(near.at - at)) near = leg;
  }
  const passed =
    trip.legs.filter((leg) => leg.at <= at).at(-1)?.placeId ?? record.placeId;
  const next = trip.legs.find((leg) => leg.at > at)?.placeId ?? trip.to;
  return {
    kind: "traveling",
    from: record.placeId,
    trip,
    near: near.placeId,
    passed,
    next,
  };
}

/** Who is where at one moment. Ids without a record are unplaced. */
export interface Occupancy {
  /** Standing directly at each place (not inside its sub-places). */
  readonly at: ReadonlyMap<string, readonly string[]>;
  readonly traveling: readonly string[];
  readonly unplaced: readonly string[];
}

export function occupancy(
  ids: readonly string[],
  recordOf: (id: string) => LocationRecord | undefined,
  at: number,
): Occupancy {
  const here = new Map<string, string[]>();
  const traveling: string[] = [];
  const unplaced: string[] = [];
  for (const id of ids) {
    const record = recordOf(id);
    if (!record) {
      unplaced.push(id);
      continue;
    }
    const position = positionAt(record, at);
    if (position.kind === "traveling") traveling.push(id);
    else
      here.set(position.placeId, [...(here.get(position.placeId) ?? []), id]);
  }
  return { at: here, traveling, unplaced };
}

/** Everyone standing at `placeId` or anywhere inside it. */
export function peopleWithin(
  index: PlaceIndex,
  occupied: Occupancy,
  placeId: string,
): string[] {
  const people: string[] = [];
  const visit = (id: string) => {
    people.push(...(occupied.at.get(id) ?? []));
    for (const child of index.children.get(id) ?? []) visit(child);
  };
  visit(placeId);
  return people;
}

/** Everyone whose current trip ends at `placeId`, soonest first. */
export function headingTo(
  ids: readonly string[],
  recordOf: (id: string) => LocationRecord | undefined,
  placeId: string,
  at: number,
): { readonly id: string; readonly arriveAt: number }[] {
  const arrivals: { id: string; arriveAt: number }[] = [];
  for (const id of ids) {
    const trip = recordOf(id)?.trip;
    if (trip && trip.to === placeId && at < trip.arriveAt) {
      arrivals.push({ id, arriveAt: trip.arriveAt });
    }
  }
  return arrivals.sort((a, b) => a.arriveAt - b.arriveAt);
}

/** Where someone on a trip is drawn, between the last place passed and the next. */
export function travelerPoint(
  record: LocationRecord,
  at: number,
  geometry: MapGeometry,
): Point | undefined {
  const position = positionAt(record, at);
  if (position.kind !== "traveling") return undefined;
  const a = geometry.nodes.get(position.passed);
  const b = geometry.nodes.get(position.next);
  if (!a || !b) return undefined;
  const { trip } = position;
  const startAt =
    trip.legs.filter((leg) => leg.at <= at).at(-1)?.at ?? trip.departAt;
  const endAt = trip.legs.find((leg) => leg.at > at)?.at ?? trip.arriveAt;
  const t = endAt > startAt ? (at - startAt) / (endAt - startAt) : 0;
  const curve = curveBetween(a, b);
  return pointOnCurve(curve, a.id < b.id ? t : 1 - t);
}

/** Every stop of a trip in order, for drawing its route. */
export function routeStops(record: LocationRecord): string[] {
  const { trip } = record;
  if (!trip) return [];
  const stops = [record.placeId];
  for (const id of [...trip.legs.map((leg) => leg.placeId), trip.to]) {
    if (stops[stops.length - 1] !== id) stops.push(id);
  }
  return stops;
}
