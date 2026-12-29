import { describe, expect, it } from "vitest";
import {
  ancestors,
  buildPlaceIndex,
  connectionsOf,
  placesOnPlane,
  planesBySize,
  planesOf,
  type MapPlace,
} from "./places";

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

describe("place tree", () => {
  it("indexes depth, children and ancestors", () => {
    expect(index.depth.get("town")).toBe(0);
    expect(index.depth.get("cafe")).toBe(2);
    expect(index.children.get("town")).toEqual(["square"]);
    expect(ancestors(index, "cafe")).toEqual(["square", "town"]);
  });

  it("survives a parent cycle without looping", () => {
    const looped = buildPlaceIndex([place("a", "b"), place("b", "a")]);
    expect(ancestors(looped, "a")).toEqual(["b"]);
  });

  it("lists connections declared from either end", () => {
    expect(connectionsOf(index, "hill").map(({ to }) => to)).toEqual(["town"]);
    expect(connectionsOf(index, "town").map(({ to }) => to)).toEqual(["hill"]);
  });
});

describe("planes", () => {
  const onMap = (id: string, plane?: string, parent?: string): MapPlace => ({
    id,
    name: id,
    ...(parent ? { parent } : {}),
    summary: "",
    entryMinutes: 1,
    connections: [],
    ...(plane ? { map: { plane, x: 0, y: 0 } } : {}),
  });
  const index = buildPlaceIndex([
    onMap("land", "over"),
    onMap("cave", undefined, "land"),
    onMap("deep", "under", "land"),
    onMap("loose"),
  ]);

  it("inherits an area's plane and falls back to a shared default", () => {
    const planes = planesOf(index);
    expect(planes.get("cave")).toBe("over");
    expect(planes.get("deep")).toBe("under");
    expect(planes.get("loose")).toBe("");
  });

  it("lists the planes with the most places first", () => {
    expect(planesBySize(planesOf(index))).toEqual(["over", "under", ""]);
  });

  it("treats a place whose area is on another plane as top level", () => {
    const under = placesOnPlane(index, planesOf(index), "under");
    expect(under.order).toEqual(["deep"]);
    expect(under.depth.get("deep")).toBe(0);
  });
});
