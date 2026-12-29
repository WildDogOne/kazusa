import type { LocationRecord } from "@kazusa/client";
import {
  buildPlaceIndex,
  computeMapGeometry,
  curveBetween,
  pointOnCurve,
  type MapPlace,
} from "@kazusa/pages/map";
import { describe, expect, it } from "vitest";
import {
  headingTo,
  occupancy,
  peopleWithin,
  positionAt,
  routeStops,
  travelerPoint,
} from "./positions";

const place = (
  id: string,
  parent?: string,
  connections: MapPlace["connections"] = [],
): MapPlace => ({
  id,
  name: id.toUpperCase(),
  ...(parent ? { parent } : {}),
  summary: "",
  entryMinutes: 1,
  connections,
});

const index = buildPlaceIndex([
  place("town", undefined, [
    { to: "hill", ways: [{ by: "walk", minutes: 12 }] },
  ]),
  place("square", "town"),
  place("cafe", "square"),
  place("hill"),
  place("tower", "hill"),
]);

const trip = (
  from: string,
  legs: [string, number][],
  extra: Partial<NonNullable<LocationRecord["trip"]>> = {},
): LocationRecord => ({
  placeId: from,
  since: 0,
  trip: {
    taskId: "t1",
    to: legs.at(-1)![0],
    departAt: legs[0][1],
    arriveAt: legs.at(-1)![1],
    legs: legs.map(([placeId, at]) => ({ placeId, at })),
    usualMinutes: 10,
    ...extra,
  },
});

describe("positionAt", () => {
  const record = trip("cafe", [
    ["cafe", 100],
    ["square", 200],
    ["town", 300],
    ["hill", 1000],
  ]);

  it("is at the origin before departing and at the destination after", () => {
    expect(positionAt(record, 50)).toEqual({
      kind: "at",
      placeId: "cafe",
      since: 0,
    });
    expect(positionAt(record, 1000)).toEqual({
      kind: "at",
      placeId: "hill",
      since: 1000,
    });
  });

  it("is near the closest route place in time while traveling", () => {
    const position = positionAt(record, 320);
    expect(position.kind).toBe("traveling");
    if (position.kind !== "traveling") return;
    expect(position.near).toBe("town");
    expect(position.passed).toBe("town");
    expect(position.next).toBe("hill");
    expect(position.from).toBe("cafe");
  });
});

describe("occupancy", () => {
  const records = new Map<string, LocationRecord>([
    ["ada", { placeId: "cafe", since: 0 }],
    ["bram", { placeId: "square", since: 0 }],
    [
      "cleo",
      trip("tower", [
        ["tower", 0],
        ["hill", 50],
        ["town", 500],
      ]),
    ],
  ]);
  const ids = ["ada", "bram", "cleo", "dario"];

  it("buckets people at places, on the way, and unplaced", () => {
    const now = occupancy(ids, (id) => records.get(id), 100);
    expect(now.at.get("cafe")).toEqual(["ada"]);
    expect(now.traveling).toEqual(["cleo"]);
    expect(now.unplaced).toEqual(["dario"]);
    expect(peopleWithin(index, now, "town")).toEqual(["bram", "ada"]);
  });

  it("puts finished trips at their destination", () => {
    const later = occupancy(ids, (id) => records.get(id), 600);
    expect(later.at.get("town")).toEqual(["cleo"]);
    expect(later.traveling).toEqual([]);
  });

  it("lists who is heading somewhere, soonest first", () => {
    expect(headingTo(ids, (id) => records.get(id), "town", 100)).toEqual([
      { id: "cleo", arriveAt: 500 },
    ]);
    expect(headingTo(ids, (id) => records.get(id), "town", 600)).toEqual([]);
  });
});

describe("travelers", () => {
  const geometry = computeMapGeometry(
    buildPlaceIndex([
      place("square", undefined, [
        { to: "market", ways: [{ by: "walk", minutes: 1 }] },
      ]),
      place("market", undefined, [
        { to: "dock", ways: [{ by: "walk", minutes: 20 }] },
      ]),
      place("dock"),
    ]),
    {},
  );
  const record: LocationRecord = {
    placeId: "square",
    since: 0,
    trip: {
      to: "dock",
      departAt: 100,
      arriveAt: 300,
      legs: [{ placeId: "market", at: 200 }],
    },
  } as unknown as LocationRecord;

  it("lists a trip's stops in order", () => {
    expect(routeStops(record)).toEqual(["square", "market", "dock"]);
  });

  it("puts a traveler on the road between stops", () => {
    const a = geometry.nodes.get("square")!;
    const b = geometry.nodes.get("market")!;
    const mid = travelerPoint(record, 150, geometry)!;
    const expected = pointOnCurve(curveBetween(a, b), 0.5);
    expect(mid.x).toBeCloseTo(expected.x);
    expect(mid.y).toBeCloseTo(expected.y);
    expect(travelerPoint(record, 50, geometry)).toBeUndefined();
    expect(travelerPoint(record, 400, geometry)).toBeUndefined();
  });
});
