import type { Place, PlaceEdit } from "@kazusa/client";
import {
  type MapGeometry,
  type PlaceIndex,
  type Point,
  buildPlaceIndex,
  computeMapGeometry,
  coordinatesOf,
  own,
  placesOnPlane,
  planesOf,
  positionsToSave,
  roundToMap,
} from "@kazusa/pages/map";

/*
 * The map editor's draft: what the creator changed, kept apart from the map as
 * served, so a change made elsewhere meanwhile still shows under it, and so
 * nothing is written until Save. Every edit makes a new draft; undo is going
 * back to an older one.
 */

export interface Way {
  readonly by: string;
  readonly minutes: number;
}

/** A road as the editor holds it: every way, the usual one first. */
export interface Road {
  readonly ways: readonly Way[];
  readonly note?: string;
}

interface NewPlace {
  readonly id: string;
  readonly name: string;
  readonly parent?: string;
}

export interface MapDraft {
  /** Where places were moved to, in map units: only those moved. */
  readonly positions: Readonly<Record<string, Point>>;
  readonly names: Readonly<Record<string, string>>;
  /** `null`: the top of the map. */
  readonly parents: Readonly<Record<string, string | null>>;
  readonly entry: Readonly<Record<string, number>>;
  /** By `pairKey`; `null` is a road taken away. */
  readonly roads: Readonly<Record<string, Road | null>>;
  /** A plane written on a page so it stays on its map; `null` takes it off. */
  readonly planes: Readonly<Record<string, string | null>>;
  readonly created: Readonly<Record<string, NewPlace>>;
  readonly removed: readonly string[];
}

export const EMPTY_DRAFT: MapDraft = {
  positions: {},
  names: {},
  parents: {},
  entry: {},
  roads: {},
  planes: {},
  created: {},
  removed: [],
};

/** A road's key, whichever end it's named from. */
export const pairKey = (a: string, b: string) =>
  a < b ? `${a}\n${b}` : `${b}\n${a}`;
export const pairOf = (key: string) => key.split("\n") as [string, string];

const without = <T>(record: Readonly<Record<string, T>>, id: string) => {
  if (!Object.hasOwn(record, id)) return record;
  const { [id]: _gone, ...rest } = record;
  return rest;
};

/** Each road between places in `places`, as first declared. */
export function roadsOf(
  places: readonly Place[],
): Map<string, Road & { readonly on: string }> {
  const roads = new Map<string, Road & { readonly on: string }>();
  for (const place of places) {
    for (const { to, ways, note } of place.connections) {
      const key = pairKey(place.id, to);
      if (to === place.id || roads.has(key) || ways.length === 0) continue;
      roads.set(key, { ways, ...(note ? { note } : {}), on: place.id });
    }
  }
  return roads;
}

/** The map as the draft would leave it. */
export function applyDraft(base: readonly Place[], draft: MapDraft): Place[] {
  const removed = new Set(draft.removed);
  const byId = new Map(base.map((place) => [place.id, place]));
  const parentOf = (id: string): string | undefined => {
    const set = own(draft.parents, id);
    if (set !== undefined) return set ?? undefined;
    return own(draft.created, id)?.parent ?? byId.get(id)?.parent;
  };
  // A place inside one that's gone is in that one's area instead.
  const liveParent = (id: string): string | undefined => {
    const seen = new Set([id]);
    let up = parentOf(id);
    while (up !== undefined && removed.has(up) && !seen.has(up)) {
      seen.add(up);
      up = parentOf(up);
    }
    return up;
  };
  const edited = new Set(Object.keys(draft.roads));
  const places: Place[] = [
    ...base.filter((place) => !removed.has(place.id)),
    ...Object.values(draft.created).map((place): Place => ({
      id: place.id,
      name: place.name,
      aliases: [],
      summary: "",
      entryMinutes: 1,
      connections: [],
      bodyMarkdown: "",
    })),
  ];
  const added = new Map<string, Place["connections"][number][]>();
  for (const [key, road] of Object.entries(draft.roads)) {
    if (!road) continue;
    const [a, b] = pairOf(key);
    if (removed.has(a) || removed.has(b)) continue;
    added.set(a, [
      ...(added.get(a) ?? []),
      {
        to: b,
        ways: [...road.ways],
        ...(road.note ? { note: road.note } : {}),
      },
    ]);
  }
  return places.map((place) => {
    const parent = liveParent(place.id);
    const plane = Object.hasOwn(draft.planes, place.id)
      ? own(draft.planes, place.id)
      : place.map?.plane;
    const at = own(draft.positions, place.id) ?? place.map;
    const { parent: _parent, map: _map, ...rest } = place;
    return {
      ...rest,
      name: own(draft.names, place.id) ?? place.name,
      ...(parent === undefined ? {} : { parent }),
      entryMinutes: own(draft.entry, place.id) ?? place.entryMinutes,
      connections: [
        ...place.connections.filter(
          ({ to }) => !removed.has(to) && !edited.has(pairKey(place.id, to)),
        ),
        ...(added.get(place.id) ?? []),
      ],
      ...(at ? { map: { ...(plane ? { plane } : {}), x: at.x, y: at.y } } : {}),
    };
  });
}

/** The places inside `id`, all the way down. */
export function descendants(index: PlaceIndex, id: string): Set<string> {
  const found = new Set<string>();
  const visit = (at: string) => {
    for (const child of index.children.get(at) ?? []) {
      if (found.has(child)) continue;
      found.add(child);
      visit(child);
    }
  };
  visit(id);
  return found;
}

/** An id for a new place from its name, not yet taken by any page or place. */
export function newPlaceId(name: string, taken: (id: string) => boolean) {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/gu, "")
    .toLowerCase()
    .replace(/['’]/gu, "")
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, 48)
    .replace(/_+$/u, "");
  const stem = /^[a-z0-9]/u.test(slug) ? slug : "place";
  if (!taken(stem)) return stem;
  for (let n = 2; ; n += 1) if (!taken(`${stem}_${n}`)) return `${stem}_${n}`;
}

/** A name for a new place that no place on the map has yet. */
export function freshName(index: PlaceIndex, base: string): string {
  const names = new Set(index.places.map((place) => place.name));
  if (!names.has(base)) return base;
  for (let n = 2; ; n += 1)
    if (!names.has(`${base} ${n}`)) return `${base} ${n}`;
}

/*
 * Edits. Each takes the draft and the map as the draft leaves it (`working`),
 * and returns the next draft.
 */

export function createPlace(
  draft: MapDraft,
  place: {
    id: string;
    name: string;
    parent?: string | undefined;
    at: Point;
    /** The map it's on; inside an area it comes from the area. */
    plane: string;
  },
): MapDraft {
  const { id, name, parent, at, plane } = place;
  return {
    ...draft,
    created: {
      ...draft.created,
      [id]: { id, name, ...(parent ? { parent } : {}) },
    },
    positions: { ...draft.positions, [id]: at },
    planes: !parent && plane ? { ...draft.planes, [id]: plane } : draft.planes,
  };
}

export function renamePlace(
  draft: MapDraft,
  base: ReadonlyMap<string, Place>,
  id: string,
  name: string,
): MapDraft {
  const created = own(draft.created, id);
  if (created)
    return {
      ...draft,
      created: { ...draft.created, [id]: { ...created, name } },
    };
  return {
    ...draft,
    names:
      base.get(id)?.name === name
        ? without(draft.names, id)
        : { ...draft.names, [id]: name },
  };
}

/**
 * Puts a place inside another, or at the top (`null`). At the top of a map
 * other than the main one, the plane it had from its area goes on its page.
 */
export function moveInto(
  draft: MapDraft,
  working: PlaceIndex,
  id: string,
  parent: string | null,
  /** Where it's drawn now, kept with a plane written on its page. */
  at: Point | undefined,
): MapDraft {
  const plane = planesOf(working).get(id) ?? "";
  const ownPlane = working.byId.get(id)?.map?.plane;
  const created = own(draft.created, id);
  const next: MapDraft = created
    ? {
        ...draft,
        created: {
          ...draft.created,
          [id]: parent
            ? { ...created, parent }
            : { id: created.id, name: created.name },
        },
        // Inside an area, a new place's plane is its area's.
        planes: parent ? without(draft.planes, id) : draft.planes,
      }
    : { ...draft, parents: { ...draft.parents, [id]: parent } };
  if (parent !== null || !plane || ownPlane) return next;
  return {
    ...next,
    planes: { ...next.planes, [id]: plane },
    positions:
      at && !own(next.positions, id)
        ? { ...next.positions, [id]: at }
        : next.positions,
  };
}

export function setEntry(draft: MapDraft, id: string, minutes: number) {
  return { ...draft, entry: { ...draft.entry, [id]: minutes } };
}

export function setRoad(
  draft: MapDraft,
  a: string,
  b: string,
  road: Road | null,
): MapDraft {
  return { ...draft, roads: { ...draft.roads, [pairKey(a, b)]: road } };
}

/**
 * Takes a place off the map: what was in it moves up to its area, as the save
 * will do. A place made in this draft is simply forgotten.
 */
export function removePlace(
  draft: MapDraft,
  working: PlaceIndex,
  id: string,
  /** Where places are drawn now, kept with a plane written on their page. */
  where: (id: string) => Point | undefined,
): MapDraft {
  const place = working.byId.get(id);
  if (!place) return draft;
  const planes = planesOf(working);
  const plane = planes.get(id) ?? "";
  const children = working.children.get(id) ?? [];
  let next: MapDraft = draft;
  // An area's places keep its plane when the area at the top of a map goes,
  // whether it has no area of its own or one drawn on another plane.
  const atTop = !place.parent || (planes.get(place.parent) ?? "") !== plane;
  if (atTop && plane)
    for (const child of children) {
      if (working.byId.get(child)?.map?.plane) continue;
      const at = own(next.positions, child) ?? where(child);
      next = {
        ...next,
        planes: { ...next.planes, [child]: plane },
        positions: at ? { ...next.positions, [child]: at } : next.positions,
      };
    }
  const roads = Object.fromEntries(
    Object.entries(next.roads).filter(([key]) => !pairOf(key).includes(id)),
  );
  if (own(draft.created, id)) {
    const parents = { ...next.parents };
    const created = { ...without(next.created, id) };
    for (const child of children) {
      const made = own(created, child);
      if (made)
        created[child] = place.parent
          ? { ...made, parent: place.parent }
          : { id: made.id, name: made.name };
      else parents[child] = place.parent ?? null;
    }
    return {
      ...next,
      created,
      parents,
      roads,
      positions: without(next.positions, id),
      planes: without(next.planes, id),
    };
  }
  return {
    ...next,
    roads,
    names: without(next.names, id),
    entry: without(next.entry, id),
    removed: [...next.removed, id],
  };
}

/** What a save would do, in words a creator counts in. */
export interface DraftSummary {
  readonly created: number;
  readonly removed: number;
  readonly renamed: number;
  readonly nested: number;
  readonly roads: number;
  readonly moved: number;
}

/**
 * The save, and how many things it changes. `positions` are the places to draw
 * anew, from `positionsToSave` per plane.
 */
export function toEdit(
  base: readonly Place[],
  draft: MapDraft,
  positions: Readonly<Record<string, Point>>,
  /** Ids no new place may have: every page's, places included. */
  taken: (id: string) => boolean = () => false,
  /** How many places look moved, from `positionsAfter`; else those written. */
  looksMoved?: number,
): {
  edit: Required<PlaceEdit>;
  summary: DraftSummary;
  /** What the bar counts: edits a creator would see. */
  changes: number;
  /** Pages a save would write; a save is worth making when there are any. */
  writes: number;
  /** Each new place's id as it will be saved. */
  ids: ReadonlyMap<string, string>;
} {
  const byId = new Map(base.map((place) => [place.id, place]));
  const removed = new Set(draft.removed);
  const working = new Map(
    applyDraft(base, draft).map((place) => [place.id, place]),
  );
  const exists = (id: string) => working.has(id);
  const edit: Required<PlaceEdit> = {
    create: [],
    update: {},
    roads: [],
    remove: [...draft.removed],
  };
  let renamed = 0;
  let nested = 0;
  let moved = 0;
  let other = 0;
  const ids = savedIds(base, draft, taken);
  const real = (id: string) => ids.get(id) ?? id;

  for (const created of Object.values(draft.created)) {
    const place = working.get(created.id);
    const at = own(draft.positions, created.id);
    if (!place || !at) continue;
    const plane = own(draft.planes, created.id);
    const entry = own(draft.entry, created.id);
    edit.create.push({
      id: real(created.id),
      name: place.name,
      ...(place.parent ? { parent: real(place.parent) } : {}),
      ...(plane ? { plane } : {}),
      ...(entry === undefined ? {} : { entryMinutes: entry }),
      x: roundToMap(at.x),
      y: roundToMap(at.y),
    });
  }

  const edited = new Set([
    ...Object.keys(draft.names),
    ...Object.keys(draft.parents),
    ...Object.keys(draft.entry),
    ...Object.keys(draft.planes),
    ...Object.keys(positions),
  ]);
  for (const id of edited) {
    const was = byId.get(id);
    if (!was || removed.has(id)) continue;
    const update: Required<PlaceEdit>["update"][string] = {};
    const name = own(draft.names, id);
    if (name !== undefined && name !== was.name) {
      update.name = name;
      renamed += 1;
    }
    if (Object.hasOwn(draft.parents, id)) {
      const parent = own(draft.parents, id) ?? null;
      // Into an area this save deletes: written anyway, and the removal,
      // which runs after, moves it up from there.
      if ((parent ?? undefined) !== was.parent) {
        update.parent = parent === null ? null : real(parent);
        nested += 1;
      }
    }
    const entry = own(draft.entry, id);
    if (entry !== undefined && entry !== was.entryMinutes) {
      update.entryMinutes = entry;
      other += 1;
    }
    const at = own(positions, id);
    const plane = Object.hasOwn(draft.planes, id)
      ? own(draft.planes, id)
      : undefined;
    const planeChanged =
      plane !== undefined && (plane ?? undefined) !== was.map?.plane;
    if (at || planeChanged) {
      const point = at ?? own(draft.positions, id) ?? was.map ?? { x: 0, y: 0 };
      update.map = {
        x: roundToMap(point.x),
        y: roundToMap(point.y),
        ...(planeChanged ? { plane } : {}),
      };
      if (at) moved += 1;
      else other += 1;
    }
    if (Object.keys(update).length > 0) edit.update[id] = update;
  }

  const declared = roadsOf(base);
  for (const [key, road] of Object.entries(draft.roads)) {
    const [a, b] = pairOf(key);
    if (removed.has(a) || removed.has(b) || !exists(a) || !exists(b)) continue;
    const before = declared.get(key);
    if (!road && !before) continue;
    if (road && before && sameRoad(road, before)) continue;
    edit.roads.push({
      a: real(a),
      b: real(b),
      // A new road goes on a new place's page, leaving the old page alone.
      on: real(before?.on ?? (isDraftId(b) ? b : a)),
      ways: road ? road.ways.map(({ by, minutes }) => ({ by, minutes })) : [],
      ...(road?.note ? { note: road.note } : {}),
    });
  }

  const summary: DraftSummary = {
    created: edit.create.length,
    removed: edit.remove.length,
    renamed,
    nested,
    roads: edit.roads.length,
    moved: looksMoved ?? moved,
  };
  const changes =
    summary.created +
    summary.removed +
    renamed +
    nested +
    summary.roads +
    summary.moved +
    other;
  const writes =
    edit.create.length +
    Object.keys(edit.update).length +
    edit.roads.length +
    edit.remove.length;
  return { edit, summary, changes, writes, ids };
}

/**
 * The ids new places are saved with, from their names, so a place renamed
 * before saving gets the id its name suggests.
 */
function savedIds(
  base: readonly Place[],
  draft: MapDraft,
  taken: (id: string) => boolean,
): Map<string, string> {
  const used = new Set(base.map((place) => place.id));
  const ids = new Map<string, string>();
  for (const created of Object.values(draft.created)) {
    const id = newPlaceId(created.name, (id) => used.has(id) || taken(id));
    used.add(id);
    ids.set(created.id, id);
  }
  return ids;
}

/** A new place's id in the draft, until a save gives it a real one. */
export const draftId = (n: number) => `new:${n}`;
export const isDraftId = (id: string) => id.startsWith("new:");

const sameRoad = (a: Road, b: Road) =>
  (a.note ?? "") === (b.note ?? "") &&
  a.ways.length === b.ways.length &&
  a.ways.every(
    (way, at) => way.by === b.ways[at].by && way.minutes === b.ways[at].minutes,
  );

/**
 * What to draw anew on each plane, as `positionsToSave` decides for arranging,
 * against how the map was drawn before any of this; and how many places look
 * moved, which is fewer: a place laid out by itself gets its spot written too.
 */
export function positionsAfter(
  base: readonly Place[],
  draft: MapDraft,
  /** Where places with no position of their own were drawn: held there. */
  held: Readonly<Record<string, Point>> = {},
): { positions: Record<string, Point>; moved: number } {
  const baseIndex = buildPlaceIndex(base);
  const working = buildPlaceIndex(applyDraft(base, draft));
  const basePlanes = planesOf(baseIndex);
  const planes = planesOf(working);
  const touched = new Set<string>();
  for (const id of Object.keys(draft.positions)) {
    const plane = planes.get(id);
    if (plane !== undefined) touched.add(plane);
  }
  // What the pages say: the working map already holds the draft's spots.
  const stored = coordinatesOf(baseIndex);
  const positions: Record<string, Point> = {};
  let moved = 0;
  for (const plane of touched) {
    const before = drawn(
      placesOnPlane(baseIndex, basePlanes, plane),
    ).coordinates;
    const geometry = computeMapGeometry(placesOnPlane(working, planes, plane), {
      ...held,
      ...stored,
      ...draft.positions,
    });
    Object.assign(positions, positionsToSave({ geometry, before, stored }));
    for (const [id, at] of Object.entries(geometry.coordinates)) {
      const was = before[id];
      if (
        was &&
        Math.hypot(at.x - was.x, at.y - was.y) > SAME_SPOT &&
        !own(draft.created, id)
      )
        moved += 1;
    }
  }
  for (const id of Object.keys(draft.created)) delete positions[id];
  return { positions, moved };
}

/** Nearer than this, in map units, it doesn't look moved: ten drawing units. */
const SAME_SPOT = 0.001;

const drawn = (index: PlaceIndex): MapGeometry =>
  computeMapGeometry(index, coordinatesOf(index));
