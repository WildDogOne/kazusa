/** What the map draws of a place. Places form a tree through `parent`. */
export interface MapPlace {
  readonly id: string;
  readonly name: string;
  readonly parent?: string | undefined;
  readonly summary: string;
  /** Walking minutes to the parent's open space. */
  readonly entryMinutes: number;
  /** Two-way; declared once. The first way is the usual one. */
  readonly connections: readonly {
    readonly to: string;
    readonly ways: readonly {
      /** Free-form (`walk`, `bike`); `walk` reads as on foot. */
      readonly by: string;
      readonly minutes: number;
    }[];
    readonly note?: string | undefined;
  }[];
  /** Where it's drawn, as a fraction of its plane; automatic without one. */
  readonly map?:
    | {
        readonly plane?: string | undefined;
        readonly x: number;
        readonly y: number;
      }
    | undefined;
}

export interface PlaceIndex<P extends MapPlace = MapPlace> {
  readonly places: readonly P[];
  readonly byId: ReadonlyMap<string, P>;
  /** Tree order as served: each area, then its places by name. */
  readonly order: readonly string[];
  readonly children: ReadonlyMap<string, readonly string[]>;
  /** 0 for top-level places. */
  readonly depth: ReadonlyMap<string, number>;
}

export function buildPlaceIndex<P extends MapPlace>(
  places: readonly P[],
): PlaceIndex<P> {
  const byId = new Map(places.map((place) => [place.id, place]));
  const children = new Map<string, string[]>();
  for (const place of places) {
    if (place.parent === undefined || !byId.has(place.parent)) continue;
    children.set(place.parent, [
      ...(children.get(place.parent) ?? []),
      place.id,
    ]);
  }
  const depth = new Map<string, number>();
  for (const place of places) {
    let levels = 0;
    const seen = new Set([place.id]);
    for (
      let up = place.parent;
      up !== undefined && byId.has(up) && !seen.has(up);
      up = byId.get(up)?.parent
    ) {
      seen.add(up);
      levels += 1;
    }
    depth.set(place.id, levels);
  }
  return {
    places,
    byId,
    order: places.map((place) => place.id),
    children,
    depth,
  };
}

/** Pages with no plane of their own take their area's, or else this one. */
const DEFAULT_PLANE = "";

/** Which plane each place is drawn on. Each plane is its own map. */
export function planesOf(index: PlaceIndex): ReadonlyMap<string, string> {
  const planes = new Map<string, string>();
  const resolve = (id: string, seen: Set<string>): string => {
    const known = planes.get(id);
    if (known !== undefined) return known;
    const place = index.byId.get(id);
    const own = place?.map?.plane;
    const parent = place?.parent;
    const plane =
      own ??
      (parent !== undefined && index.byId.has(parent) && !seen.has(parent)
        ? resolve(parent, seen.add(parent))
        : DEFAULT_PLANE);
    planes.set(id, plane);
    return plane;
  };
  for (const place of index.places) resolve(place.id, new Set([place.id]));
  return planes;
}

/** Every plane, the one with the most places first. */
export function planesBySize(planes: ReadonlyMap<string, string>): string[] {
  const counts = new Map<string, number>();
  for (const plane of planes.values())
    counts.set(plane, (counts.get(plane) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([plane]) => plane);
}

/** How many people are on each plane, from who is at each place. */
export function countPerPlane(
  peopleAt: ReadonlyMap<string, readonly string[]>,
  planes: ReadonlyMap<string, string>,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const [placeId, ids] of peopleAt) {
    const on = planes.get(placeId);
    if (on !== undefined) counts.set(on, (counts.get(on) ?? 0) + ids.length);
  }
  return counts;
}

/** The places on one plane; a place whose area is elsewhere is top level here. */
export function placesOnPlane<P extends MapPlace>(
  index: PlaceIndex<P>,
  planes: ReadonlyMap<string, string>,
  plane: string,
): PlaceIndex<P> {
  return buildPlaceIndex(
    index.places.filter((place) => planes.get(place.id) === plane),
  );
}

/** The areas containing a place, innermost first. */
export function ancestors(index: PlaceIndex, id: string): string[] {
  const chain: string[] = [];
  const seen = new Set([id]);
  for (
    let up = index.byId.get(id)?.parent;
    up !== undefined && index.byId.has(up) && !seen.has(up);
    up = index.byId.get(up)?.parent
  ) {
    seen.add(up);
    chain.push(up);
  }
  return chain;
}

export function placeName(index: PlaceIndex | null, id: string): string {
  return index?.byId.get(id)?.name ?? id;
}

/** "Old Town › Market Square": the areas around a place, outermost first. */
export function areaPath(index: PlaceIndex, id: string): string {
  return ancestors(index, id)
    .reverse()
    .map((up) => placeName(index, up))
    .join(" › ");
}

/** Two-way connections touching a place: its own and those declared toward it. */
export function connectionsOf(index: PlaceIndex, id: string) {
  const own = index.byId.get(id)?.connections ?? [];
  const incoming = index.places.flatMap((place) =>
    place.connections
      .filter((connection) => connection.to === id)
      .map((connection) => ({ ...connection, to: place.id })),
  );
  return [...own, ...incoming];
}
