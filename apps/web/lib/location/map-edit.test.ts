import type { Place } from "@kazusa/client";
import { describe, expect, it } from "vitest";
import {
  applyDraft,
  createPlace,
  EMPTY_DRAFT,
  freshName,
  moveInto,
  newPlaceId,
  pairKey,
  positionsAfter,
  removePlace,
  renamePlace,
  setEntry,
  setRoad,
  toEdit,
} from "./map-edit";
import { buildPlaceIndex } from "@kazusa/pages/map";

const place = (id: string, extra: Partial<Place> = {}): Place => ({
  id,
  name: id[0].toUpperCase() + id.slice(1),
  aliases: [],
  summary: "",
  entryMinutes: 1,
  connections: [],
  bodyMarkdown: "",
  ...extra,
});

const base: Place[] = [
  place("town", { map: { plane: "city", x: 0, y: 0 } }),
  place("square", { parent: "town", map: { x: 0.01, y: 0 } }),
  place("dock", {
    parent: "town",
    map: { x: -0.01, y: 0 },
    connections: [{ to: "square", ways: [{ by: "walk", minutes: 8 }] }],
  }),
  place("field", { map: { x: 1, y: 1 } }),
];
const byId = new Map(base.map((p) => [p.id, p]));
const index = (draft = EMPTY_DRAFT) => buildPlaceIndex(applyDraft(base, draft));
const where = (id: string) => {
  const at = byId.get(id)?.map;
  return at && { x: at.x, y: at.y };
};

describe("newPlaceId", () => {
  it("slugs the name and steps past ids already taken", () => {
    const taken = new Set(["cafe_rose", "place"]);
    expect(newPlaceId("Café Rose", (id) => taken.has(id))).toBe("cafe_rose_2");
    expect(newPlaceId("Saint's Gate", () => false)).toBe("saints_gate");
    expect(newPlaceId("百鬼夜行", (id) => taken.has(id))).toBe("place_2");
  });

  it("names a new place apart from the others", () => {
    const named = buildPlaceIndex([...base, place("a", { name: "New place" })]);
    expect(freshName(named, "New place")).toBe("New place 2");
  });
});

describe("applyDraft and toEdit", () => {
  it("leaves the map alone and saves nothing for an empty draft", () => {
    expect(applyDraft(base, EMPTY_DRAFT)).toEqual(base);
    expect(toEdit(base, EMPTY_DRAFT, {}).changes).toBe(0);
  });

  it("makes a new place inside its area and saves it with its spot", () => {
    const draft = createPlace(EMPTY_DRAFT, {
      id: "cafe",
      name: "Cafe",
      parent: "town",
      at: { x: 0, y: 0.02 },
      plane: "city",
    });
    expect(index(draft).byId.get("cafe")).toMatchObject({ parent: "town" });
    const { edit, summary } = toEdit(base, draft, {});
    expect(edit.create).toEqual([
      { id: "cafe", name: "Cafe", parent: "town", x: 0, y: 0.02 },
    ]);
    expect(summary.created).toBe(1);
  });

  it("writes the plane of a new place at the top of another map", () => {
    const draft = createPlace(EMPTY_DRAFT, {
      id: "tower",
      name: "Tower",
      at: { x: 2, y: 2 },
      plane: "city",
    });
    expect(toEdit(base, draft, {}).edit.create[0]).toMatchObject({
      plane: "city",
    });
  });

  it("renames, and undoes a rename back to the old name", () => {
    const renamed = renamePlace(EMPTY_DRAFT, byId, "square", "Plaza");
    expect(toEdit(base, renamed, {}).edit.update).toEqual({
      square: { name: "Plaza" },
    });
    expect(renamePlace(renamed, byId, "square", "Square").names).toEqual({});
  });

  it("keeps a place on its map when it moves out of its area", () => {
    const draft = moveInto(
      EMPTY_DRAFT,
      index(),
      "square",
      null,
      where("square"),
    );
    expect(index(draft).byId.get("square")?.map).toEqual({
      plane: "city",
      x: 0.01,
      y: 0,
    });
    expect(toEdit(base, draft, {}).edit.update.square).toEqual({
      parent: null,
      map: { x: 0.01, y: 0, plane: "city" },
    });
  });

  it("nests a place on the main map without writing a plane", () => {
    const draft = moveInto(EMPTY_DRAFT, index(), "field", "square", undefined);
    expect(draft.planes).toEqual({});
    expect(toEdit(base, draft, {}).edit.update.field).toEqual({
      parent: "square",
    });
  });

  it("adds, edits and takes away roads, writing each where it was", () => {
    const changed = setRoad(EMPTY_DRAFT, "square", "dock", {
      ways: [
        { by: "tram", minutes: 2 },
        { by: "walk", minutes: 8 },
      ],
    });
    const working = index(changed);
    expect(working.byId.get("square")?.connections).toEqual([]);
    expect(working.byId.get("dock")?.connections).toEqual([
      {
        to: "square",
        ways: [
          { by: "tram", minutes: 2 },
          { by: "walk", minutes: 8 },
        ],
      },
    ]);
    expect(toEdit(base, changed, {}).edit.roads).toEqual([
      {
        a: "dock",
        b: "square",
        on: "dock",
        ways: [
          { by: "tram", minutes: 2 },
          { by: "walk", minutes: 8 },
        ],
      },
    ]);
    const gone = setRoad(EMPTY_DRAFT, "dock", "square", null);
    expect(index(gone).byId.get("dock")?.connections).toEqual([]);
    expect(toEdit(base, gone, {}).edit.roads[0].ways).toEqual([]);
    const same = setRoad(EMPTY_DRAFT, "dock", "square", {
      ways: [{ by: "walk", minutes: 8 }],
    });
    expect(toEdit(base, same, {}).changes).toBe(0);
  });

  it("removes a place: its places move up, its roads go", () => {
    const draft = removePlace(EMPTY_DRAFT, index(), "dock", where);
    expect(index(draft).byId.has("dock")).toBe(false);
    expect(index(draft).byId.get("square")?.connections).toEqual([]);
    expect(toEdit(base, draft, {}).edit.remove).toEqual(["dock"]);

    const area = removePlace(EMPTY_DRAFT, index(), "town", where);
    const after = index(area);
    expect(after.byId.get("square")?.parent).toBeUndefined();
    // Still on the city's map, where they were.
    expect(after.byId.get("square")?.map).toEqual({
      plane: "city",
      x: 0.01,
      y: 0,
    });
    expect(toEdit(base, area, {}).edit.update.square).toEqual({
      map: { x: 0.01, y: 0, plane: "city" },
    });
  });

  it("gives new places ids from their names when saving", () => {
    let draft = createPlace(EMPTY_DRAFT, {
      id: "new:1",
      name: "Cafe",
      parent: "town",
      at: { x: 0, y: 0 },
      plane: "city",
    });
    draft = createPlace(draft, {
      id: "new:2",
      name: "Booth",
      parent: "new:1",
      at: { x: 0, y: 0 },
      plane: "city",
    });
    draft = renamePlace(draft, byId, "new:2", "Square");
    draft = setRoad(draft, "new:2", "dock", {
      ways: [{ by: "walk", minutes: 1 }],
    });
    const { edit } = toEdit(base, draft, {}, (id) => id === "cafe");
    expect(edit.create.map(({ id, parent }) => [id, parent])).toEqual([
      ["cafe_2", "town"],
      ["square_2", "cafe_2"],
    ]);
    expect(edit.roads[0]).toMatchObject({
      a: "dock",
      b: "square_2",
      on: "square_2",
    });
  });

  it("forgets a place made in the draft, and what pointed at it", () => {
    let draft = createPlace(EMPTY_DRAFT, {
      id: "cafe",
      name: "Cafe",
      parent: "town",
      at: { x: 0, y: 0 },
      plane: "city",
    });
    draft = createPlace(draft, {
      id: "booth",
      name: "Booth",
      parent: "cafe",
      at: { x: 0, y: 0 },
      plane: "city",
    });
    draft = setRoad(draft, "cafe", "square", {
      ways: [{ by: "walk", minutes: 1 }],
    });
    draft = removePlace(draft, index(draft), "cafe", where);
    expect(draft.created.cafe).toBeUndefined();
    expect(draft.created.booth).toEqual({
      id: "booth",
      name: "Booth",
      parent: "town",
    });
    expect(draft.roads[pairKey("cafe", "square")]).toBeUndefined();
    expect(draft.removed).toEqual([]);
  });

  it("saves a move into an area the same save deletes", () => {
    let draft = moveInto(EMPTY_DRAFT, index(), "field", "dock", undefined);
    draft = removePlace(draft, index(draft), "dock", where);
    expect(index(draft).byId.get("field")?.parent).toBe("town");
    // The save sets field inside dock, then removing dock moves it up.
    const { edit } = toEdit(base, draft, {});
    expect(edit.update.field).toEqual({ parent: "dock" });
    expect(edit.remove).toEqual(["dock"]);
  });

  it("keeps the plane of places in an area drawn atop its own plane", () => {
    const own: Place[] = [
      ...base,
      place("hall", { parent: "field", map: { plane: "inside", x: 0, y: 0 } }),
      place("room", { parent: "hall", map: { x: 0.1, y: 0 } }),
    ];
    const ownIndex = (draft = EMPTY_DRAFT) =>
      buildPlaceIndex(applyDraft(own, draft));
    const draft = removePlace(EMPTY_DRAFT, ownIndex(), "hall", () => ({
      x: 0.1,
      y: 0,
    }));
    expect(ownIndex(draft).byId.get("room")?.map?.plane).toBe("inside");
  });

  it("lets a new place nested in an area take the area's plane", () => {
    let draft = createPlace(EMPTY_DRAFT, {
      id: "new:1",
      name: "Hut",
      at: { x: 0, y: 0 },
      plane: "city",
    });
    draft = moveInto(draft, index(draft), "new:1", "town", undefined);
    expect(draft.planes).toEqual({});
  });

  it("counts walk-in times", () => {
    const draft = setEntry(EMPTY_DRAFT, "square", 5);
    expect(toEdit(base, draft, {})).toMatchObject({
      changes: 1,
      edit: { update: { square: { entryMinutes: 5 } } },
    });
  });
});

describe("positionsAfter", () => {
  it("writes what moved and its neighbours, never a new place", () => {
    const moved = {
      ...EMPTY_DRAFT,
      positions: { field: { x: 3, y: 3 } },
    };
    expect(positionsAfter(base, moved)).toEqual({
      positions: { field: { x: 3, y: 3 } },
      moved: 1,
    });
    const made = createPlace(EMPTY_DRAFT, {
      id: "hut",
      name: "Hut",
      at: { x: 5, y: 5 },
      plane: "",
    });
    expect(positionsAfter(base, made).positions.hut).toBeUndefined();
  });

  it("leaves alone a place moved elsewhere while editing", () => {
    const draft = { ...EMPTY_DRAFT, positions: { field: { x: 3, y: 3 } } };
    // The dock moved on its page meanwhile; the editor never touched it.
    const now = base.map((p) =>
      p.id === "dock" ? { ...p, map: { x: 0.05, y: 0.05 } } : p,
    );
    const after = positionsAfter(now, draft);
    expect(after.positions.dock).toBeUndefined();
    expect(
      toEdit(now, draft, after.positions).edit.update.dock,
    ).toBeUndefined();
  });

  it("saves the walk-in minutes set on a new place", () => {
    let draft = createPlace(EMPTY_DRAFT, {
      id: "new:1",
      name: "Kiosk",
      parent: "town",
      at: { x: 0, y: 0 },
      plane: "city",
    });
    draft = setEntry(draft, "new:1", 6);
    expect(index(draft).byId.get("new:1")?.entryMinutes).toBe(6);
    expect(toEdit(base, draft, {}).edit.create[0]).toMatchObject({
      entryMinutes: 6,
    });
  });

  it("counts a write too small to see as worth saving", () => {
    const { changes, writes } = toEdit(
      base,
      EMPTY_DRAFT,
      {
        field: { x: 1.0001, y: 1 },
      },
      () => false,
      0,
    );
    expect(changes).toBe(0);
    expect(writes).toBe(1);
  });

  it("reads only a draft's own entries, whatever a place is called", () => {
    const named = [...base, place("constructor", { map: { x: 2, y: 2 } })];
    const placed = buildPlaceIndex(applyDraft(named, EMPTY_DRAFT)).byId.get(
      "constructor",
    );
    expect(placed).toMatchObject({ name: "Constructor", map: { x: 2, y: 2 } });
    expect(placed?.parent).toBeUndefined();
  });
});
