import {
  PLACE_RADIUS,
  type MapEdge,
  type MapGeometry,
  type MapNode,
  type Point,
} from "./layout";

/*
 * What the map shows at a zoom level, and the shapes it draws. A region's inside
 * appears once there's room on screen, like the streets of a town on a road
 * atlas; until then roads and people count toward the nearest thing still shown.
 */

/**
 * An area opens once its closest places are this far apart on screen, in
 * pixels.
 */
const OPEN_SPACING = 25;

/** Zoom from which each place's marker shows, and (`open:<id>`) each area opens. */
export type Reveal = ReadonlyMap<string, number>;

export function computeReveal(geometry: MapGeometry): Reveal {
  const inside = new Map<string, MapNode[]>();
  for (const id of geometry.order) {
    const node = geometry.nodes.get(id)!;
    if (node.parent) {
      inside.set(node.parent, [...(inside.get(node.parent) ?? []), node]);
    }
  }
  const marker = new Map<string, number>();
  for (const id of geometry.order) {
    const node = geometry.nodes.get(id)!;
    const parent = node.parent ? geometry.nodes.get(node.parent) : undefined;
    marker.set(id, parent ? (marker.get(`open:${parent.id}`) ?? 0) : 0);
    const children = inside.get(id);
    if (!children) continue;
    // Everything in an area opens together, when its tightest pair has room.
    let closest = Infinity;
    for (let i = 0; i < children.length; i += 1) {
      const a = children[i];
      closest = Math.min(closest, Math.hypot(a.x - node.x, a.y - node.y));
      for (let j = i + 1; j < children.length; j += 1) {
        const b = children[j];
        closest = Math.min(closest, Math.hypot(a.x - b.x, a.y - b.y));
      }
    }
    marker.set(
      `open:${id}`,
      Math.max(marker.get(id) ?? 0, OPEN_SPACING / Math.max(closest, 1)),
    );
  }
  return marker;
}

/** Screen pixels a marker needs to itself. */
const MARKER_ROOM = 28;
/** Clear space kept either side of a name, so names don't run together. */
const NAME_ROOM = 8;
/** An area shows places inside once it's this wide on screen. */
const AREA_ROOM = 120;

/**
 * What shows changes in whole bands of zoom, each twice the last, like a street
 * map's zoom levels: zooming in slowly, places arrive (and faces move to them)
 * together at each band rather than a few at every step.
 */
export const REVEAL_STEP = 2;

/** The band a zoom falls in: the reveal is worked out at its lower edge. */
export const revealBand = (zoom: number) =>
  REVEAL_STEP ** Math.floor(Math.log(zoom) / Math.log(REVEAL_STEP) + 1e-9);

/**
 * What shows at one zoom, decided by room on screen rather than one zoom per
 * area: inside any area wide enough, places appear one at a time, the busiest
 * and biggest first, wherever a marker and its whole name fit. A crowded
 * district shows its main places early instead of all or nothing. `pinned`
 * places show whatever the room, with the areas around them.
 *
 * Once a place shows it keeps showing as you zoom in, as on a street map: the
 * zoom bands (`REVEAL_STEP`) are settled from the widest up to this one, each
 * keeping what the one before showed before anything new claims room. Points
 * spread apart as the zoom grows while markers keep their size, so whatever fit
 * still fits. Zooming out walks the same steps back.
 *
 * The result reads like `computeReveal`'s: 0 for what shows and Infinity for
 * what doesn't, at any zoom, so `markerFor`, `edgesAt` and `planLabels` take it
 * as they are.
 */
export function revealAt(
  geometry: MapGeometry,
  {
    zoom,
    weight = () => 0,
    nameWidth,
    counted = false,
    pinned = [],
  }: {
    readonly zoom: number;
    /** How much a place matters, like how many people are in it. */
    readonly weight?: (id: string) => number;
    /** A place's name on screen, in pixels; a place shows only with room for it. */
    readonly nameWidth?: (id: string) => number;
    /** Places with people need room for their count too. */
    readonly counted?: boolean;
    readonly pinned?: readonly string[];
  },
): Reveal {
  const must = new Set<string>();
  for (const id of pinned) {
    for (
      let at: string | undefined = id;
      at;
      at = geometry.nodes.get(at)?.parent
    )
      must.add(at);
  }
  const nodes = geometry.order.map((id) => geometry.nodes.get(id)!);
  const ranked = nodes
    .filter((node) => node.parent && !must.has(node.id))
    .sort(
      (a, b) =>
        a.depth - b.depth ||
        weight(b.id) - weight(a.id) ||
        b.radius - a.radius ||
        a.id.localeCompare(b.id),
    );

  // Below this nothing opens: only the top of the map and what's pinned show.
  const widest = Math.max(0, ...nodes.map((node) => node.radius));
  const opens = widest > 0 ? AREA_ROOM / (2 * widest) : zoom;
  const steps: number[] = [];
  for (
    let k = Math.floor(Math.log(opens) / Math.log(REVEAL_STEP));
    REVEAL_STEP ** k < zoom * 0.999;
    k += 1
  )
    steps.push(REVEAL_STEP ** k);
  steps.push(zoom);

  let shown = new Set<string>();
  for (const at of steps) {
    const before = shown;
    shown = new Set<string>();
    const occupied = new Occupied();
    const markerRect = (node: MapNode) => ({
      x0: node.x * at - MARKER_ROOM / 2,
      y0: node.y * at - MARKER_ROOM / 2,
      x1: node.x * at + MARKER_ROOM / 2,
      y1: node.y * at + MARKER_ROOM / 2,
    });
    const nameRect = (node: MapNode) => {
      const width = nameWidth!(node.id) + NAME_ROOM * 2;
      return {
        x0: node.x * at - width / 2,
        y0: node.y * at + LABEL_GAP,
        x1: node.x * at + width / 2,
        y1: node.y * at + LABEL_GAP + LABEL_HEIGHT + NAME_ROOM / 2,
      };
    };
    const countRect = (node: MapNode) => {
      const top =
        node.y * at +
        LABEL_GAP +
        AVATAR_GAP +
        (node.isArea ? 0 : LABEL_HEIGHT + 2);
      return {
        x0: node.x * at - AVATAR_SIZE / 2 - NAME_ROOM / 2,
        y0: top,
        x1: node.x * at + AVATAR_SIZE / 2 + NAME_ROOM / 2,
        y1: top + AVATAR_SIZE,
      };
    };
    const rectsOf = (node: MapNode) => [
      markerRect(node),
      ...(nameWidth && !node.isArea ? [nameRect(node)] : []),
      ...(counted && weight(node.id) > 0 ? [countRect(node)] : []),
    ];
    const take = (node: MapNode) => {
      shown.add(node.id);
      for (const rect of rectsOf(node)) occupied.add(rect);
    };
    const fits = (node: MapNode) => {
      const parent = geometry.nodes.get(node.parent!);
      if (
        !parent ||
        !shown.has(parent.id) ||
        parent.radius * 2 * at < AREA_ROOM
      )
        return false;
      return rectsOf(node).every((rect) => occupied.free(rect));
    };
    // The top of the map, and whatever was asked for, always show; then what
    // showed a step out; then anything new that finds room.
    for (const node of nodes) if (!node.parent || must.has(node.id)) take(node);
    for (const node of ranked)
      if (before.has(node.id) && fits(node)) take(node);
    for (const node of ranked)
      if (!shown.has(node.id) && fits(node)) take(node);
  }

  const reveal = new Map<string, number>();
  for (const node of nodes) {
    reveal.set(node.id, shown.has(node.id) ? 0 : Infinity);
    if (node.parent && shown.has(node.id)) reveal.set(`open:${node.parent}`, 0);
  }
  for (const node of nodes) {
    if (!reveal.has(`open:${node.id}`)) reveal.set(`open:${node.id}`, Infinity);
  }
  return reveal;
}

/** Whether an area's inside isn't showing yet at this zoom. */
export const isClosed = (reveal: Reveal, id: string, zoom: number) =>
  (reveal.get(`open:${id}`) ?? 0) > zoom;

/** The nearest place at or above `id` whose marker shows at this zoom. */
export function markerFor(
  geometry: MapGeometry,
  reveal: Reveal,
  id: string,
  zoom: number,
): string {
  let at = id;
  for (;;) {
    if ((reveal.get(at) ?? 0) <= zoom) return at;
    const parent = geometry.nodes.get(at)?.parent;
    if (parent === undefined) return at;
    at = parent;
  }
}

export interface ShownEdge extends MapEdge {
  readonly key: string;
  /** The road as drawn at this zoom; its ends may stand in for hidden places. */
  readonly from: string;
  readonly to: string;
  readonly exact: boolean;
}

/** Roads at this zoom: ends move up to what's shown, and duplicates merge. */
export function edgesAt(
  geometry: MapGeometry,
  reveal: Reveal,
  zoom: number,
): ShownEdge[] {
  const shown = new Map<string, ShownEdge>();
  for (const edge of geometry.edges) {
    if (!geometry.nodes.has(edge.a) || !geometry.nodes.has(edge.b)) continue;
    const from = markerFor(geometry, reveal, edge.a, zoom);
    const to = markerFor(geometry, reveal, edge.b, zoom);
    if (from === to) continue;
    const key = from < to ? `${from}\n${to}` : `${to}\n${from}`;
    const exact = from === edge.a && to === edge.b;
    const known = shown.get(key);
    if (!known || edge.minutes < known.minutes) {
      shown.set(key, {
        ...edge,
        key,
        from,
        to,
        exact: exact && (known === undefined || known.exact),
      });
    } else if (known.exact) {
      shown.set(key, { ...known, exact: false });
    }
  }
  return [...shown.values()];
}

export interface Curve {
  readonly from: Point;
  readonly control: Point;
  readonly to: Point;
}

/**
 * A gentle bend, always the same way for a pair of places, so roads meeting at
 * one place fan apart and read as roads rather than a diagram's straight
 * lines.
 */
export function curveBetween(
  a: Point & { readonly id: string },
  b: Point & { readonly id: string },
): Curve {
  const [start, end] = a.id < b.id ? [a, b] : [b, a];
  let seed = 0;
  for (const char of `${start.id}${end.id}`)
    seed = (seed * 31 + char.charCodeAt(0)) | 0;
  const bend = (seed & 1 ? 1 : -1) * (0.06 + ((seed >>> 1) % 7) * 0.012);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  return {
    from: start,
    to: end,
    control: {
      x: (start.x + end.x) / 2 - dy * bend,
      y: (start.y + end.y) / 2 + dx * bend,
    },
  };
}

export const curvePath = ({ from, control, to }: Curve) =>
  `M${from.x.toFixed(1)} ${from.y.toFixed(1)}Q${control.x.toFixed(1)} ${control.y.toFixed(1)} ${to.x.toFixed(1)} ${to.y.toFixed(1)}`;

/** A road's curve drawn from `from` to `to`, so it can draw itself outward. */
export function roadPath(
  from: Point & { readonly id: string },
  to: Point & { readonly id: string },
): string {
  const curve = curveBetween(from, to);
  return curve.from === from
    ? curvePath(curve)
    : curvePath({ from: curve.to, control: curve.control, to: curve.from });
}

export function pointOnCurve({ from, control, to }: Curve, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * from.x + 2 * u * t * control.x + t * t * to.x,
    y: u * u * from.y + 2 * u * t * control.y + t * t * to.y,
  };
}

function convexHull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: Point[]) => {
    const chain: Point[] = [];
    for (const point of list) {
      while (
        chain.length >= 2 &&
        cross(chain[chain.length - 2], chain[chain.length - 1], point) <= 0
      ) {
        chain.pop();
      }
      chain.push(point);
    }
    chain.pop();
    return chain;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

/** A closed smooth outline around circles. */
function outline(
  circles: readonly (Point & { readonly r: number })[],
  padding: number,
): Outline {
  const samples: Point[] = [];
  for (const { x, y, r } of circles) {
    for (let i = 0; i < 16; i += 1) {
      const angle = (i / 16) * Math.PI * 2;
      samples.push({
        x: x + Math.cos(angle) * (r + padding),
        y: y + Math.sin(angle) * (r + padding),
      });
    }
  }
  const hull = convexHull(samples);
  // Corners closer than this along the hull add nothing but weight; never so
  // far apart that the smoothed curve cuts inside a place's own circle.
  const span = Math.max(
    ...hull.map((point) =>
      Math.hypot(point.x - hull[0].x, point.y - hull[0].y),
    ),
  );
  const smallest = Math.min(...circles.map(({ r }) => r)) + padding;
  return smoothLoop(thin(hull, Math.min(span / 48, smallest / 2)));
}

/** Every point, less those within `gap` of the last one kept. */
function thin(points: readonly Point[], gap: number): Point[] {
  const kept: Point[] = [];
  for (const point of points) {
    const last = kept[kept.length - 1];
    if (!last || Math.hypot(point.x - last.x, point.y - last.y) >= gap)
      kept.push(point);
  }
  return kept.length >= 3 ? kept : [...points];
}

interface Outline {
  readonly path: string;
  readonly top: Point;
  readonly bottom: Point;
  /** The outline's corners, for an area around it to take in. */
  readonly points: readonly Point[];
}

/** A closed loop of points as a smooth path, through the middle of each side. */
function smoothLoop(hull: readonly Point[]): Outline {
  const mid = (a: Point, b: Point) => ({
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
  });
  const fmt = ({ x, y }: Point) => `${x.toFixed(1)} ${y.toFixed(1)}`;
  const start = mid(hull[hull.length - 1], hull[0]);
  let path = `M${fmt(start)}`;
  hull.forEach((point, i) => {
    path += `Q${fmt(point)} ${fmt(mid(point, hull[(i + 1) % hull.length]))}`;
  });
  const top = hull.reduce((best, point) => (point.y < best.y ? point : best));
  const bottom = hull.reduce((best, point) =>
    point.y > best.y ? point : best,
  );
  return { path: `${path}Z`, top, bottom, points: hull };
}

export interface Region {
  readonly id: string;
  readonly depth: number;
  readonly path: string;
  /** A second, wider line around it: one more contour on the way up. */
  readonly contour: string;
  /** Where the area's name can sit: its upper edge, or else its lower. */
  readonly top: Point;
  readonly bottom: Point;
  /** Its island's corners, before they're rounded. */
  readonly points: readonly Point[];
}

/** An area's own open space, the same size however far its places spread. */
const CORE = PLACE_RADIUS * 1.5;
/** A sub-area's island sits this far inside its area's. */
const NEST_GAP = 12;
/** Outlines kept for reuse before the cache starts over: a few maps' worth. */
const OUTLINES_KEPT = 4000;

/**
 * How far apart an area's things usually are: the middle of each one's distance
 * to its nearest neighbour. Islands are rounded at this scale, so a district
 * isn't a polygon at any zoom, and one place dragged far barely changes it.
 */
function spacingOf(points: readonly Point[]): number {
  // Too few to tell a usual gap from one place dragged far.
  if (points.length < 3) return PLACE_RADIUS * 2;
  // A sweep across x: each point only looks as far as its nearest so far.
  const byX = [...points].sort((a, b) => a.x - b.x);
  const nearest = byX.map((point, at) => {
    let best = Infinity;
    for (let i = at + 1; i < byX.length && byX[i].x - point.x < best; i += 1)
      best = Math.min(best, Math.hypot(byX[i].x - point.x, byX[i].y - point.y));
    for (let i = at - 1; i >= 0 && point.x - byX[i].x < best; i -= 1)
      best = Math.min(best, Math.hypot(byX[i].x - point.x, byX[i].y - point.y));
    return best;
  });
  nearest.sort((a, b) => a - b);
  return Math.max(PLACE_RADIUS * 2, nearest[Math.floor(nearest.length / 2)]);
}

/*
 * Outlines by what made them, since a map redrawn mid-drag changes only the
 * areas around what's dragged.
 */
const outlines = new Map<string, [Outline, Outline]>();

function cachedOutline(
  circles: readonly (Point & { r: number })[],
  round: number,
): [Outline, Outline] {
  const key = `${Math.round(round)}|${circles
    .map((c) => `${Math.round(c.x)},${Math.round(c.y)},${Math.round(c.r)}`)
    .join(";")}`;
  const known = outlines.get(key);
  if (known) return known;
  if (outlines.size > OUTLINES_KEPT) outlines.clear();
  const made: [Outline, Outline] = [
    outline(circles, 8 + round),
    outline(circles, 15 + round),
  ];
  outlines.set(key, made);
  return made;
}

/**
 * One island for each area, parents first so children stack on top: the rounded
 * hull around what's in it (its open space, its places and its sub-areas' own
 * islands), so moving one place changes the island only on that side.
 */
export function computeRegions(geometry: MapGeometry): Region[] {
  const built = new Map<string, { region: Region; points: readonly Point[] }>();
  const inside = new Map<string, MapNode[]>();
  for (const id of geometry.order) {
    const node = geometry.nodes.get(id)!;
    if (node.parent === undefined) continue;
    const list = inside.get(node.parent);
    if (list) list.push(node);
    else inside.set(node.parent, [node]);
  }
  // Innermost first, so an area takes in its sub-areas' islands as drawn.
  for (const id of [...geometry.order].reverse()) {
    const node = geometry.nodes.get(id)!;
    if (!node.isArea) continue;
    const circles: (Point & { r: number })[] = [
      { x: node.x, y: node.y, r: CORE },
    ];
    const members = inside.get(id) ?? [];
    // Rounded at the area's own scale, so a big one isn't a polygon: about
    // what its places would span spread evenly, which one dragged far away
    // hardly changes.
    const round =
      0.2 *
      spacingOf([node, ...members].map(({ x, y }) => ({ x, y }))) *
      Math.sqrt(members.length + 1);
    for (const inner of members) {
      const island = built.get(inner.id);
      if (island)
        for (const point of island.points)
          circles.push({ ...point, r: NEST_GAP });
      else circles.push({ x: inner.x, y: inner.y, r: PLACE_RADIUS * 0.8 });
    }
    const [shape, outer] = cachedOutline(circles, round);
    built.set(id, {
      points: shape.points,
      region: {
        id,
        depth: node.depth,
        path: shape.path,
        contour: outer.path,
        top: shape.top,
        bottom: shape.bottom,
        points: shape.points,
      },
    });
  }
  return geometry.order.flatMap((id) => {
    const island = built.get(id);
    return island ? [island.region] : [];
  });
}

/* Screen-space label placement ------------------------------------------- */

const CHAR_WIDTH = 6.1;
const LABEL_HEIGHT = 15;
const MARKER_SIZE = 12;
const LABEL_GAP = 9;
const AVATAR_STEP = 16;
const AVATAR_SIZE = 30;
/** Faces start this far under the dot, or under the place's name. */
const AVATAR_GAP = 2;
/** An area's name may always reach this far past the outermost places. */
const AREA_NAME_OUT = 24;
/** Kept free between an area's name and other places, along the line. */
const NAME_CLEAR = 6;
/**
 * How much nearer a name is to its own place than to one right over or under
 * it.
 */
const NAME_NEARER = 7;
/** A marker this close over or under a name takes it for its own. */
const NAME_OVER = 28;
/** One this close beside a name does too, so the name moves over if it can. */
const NAME_BESIDE = 26;
/** Where on a road its time may go, the first with room. */
const TIME_SPOTS = [0.5, 0.6, 0.4, 0.7, 0.3, 0.8, 0.2];
/** Kept between a road's time and places it doesn't lead to. */
const TIME_CLEAR = 16;
const LABEL_MAX_WIDTH = 144;
const AREA_LABEL_MAX_WIDTH = 208;
const CELL = 96;

interface Rect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  /** The place it belongs to, where its own things may share the room. */
  readonly owner?: string;
}

const overlap = (a: Rect, b: Rect) =>
  a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/** Whether an outline reaches into a box already overlapping its bounds. */
function touches({ x0, y0, x1, y1 }: Rect, outline: readonly Point[]): boolean {
  const corners = [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
  const sides = outline.map((point, at) => {
    const next = outline[(at + 1) % outline.length];
    return { x: next.y - point.y, y: point.x - next.x };
  });
  return sides.every((axis) => {
    const along = ({ x, y }: Point) => x * axis.x + y * axis.y;
    const box = corners.map(along);
    const area = outline.map(along);
    return (
      Math.min(...box) < Math.max(...area) &&
      Math.min(...area) < Math.max(...box)
    );
  });
}

/** A bucket grid of what's been placed, so each test only looks nearby. */
class Occupied {
  private readonly cells = new Map<string, Rect[]>();

  private *keys({ x0, y0, x1, y1 }: Rect) {
    for (let x = Math.floor(x0 / CELL); x <= Math.floor(x1 / CELL); x += 1) {
      for (let y = Math.floor(y0 / CELL); y <= Math.floor(y1 / CELL); y += 1) {
        yield `${x}:${y}`;
      }
    }
  }

  /** Whether nothing is there, but for what `owner` took itself. */
  free(rect: Rect, owner?: string): boolean {
    for (const key of this.keys(rect)) {
      for (const other of this.cells.get(key) ?? []) {
        if (
          (owner === undefined || other.owner !== owner) &&
          overlap(rect, other)
        ) {
          return false;
        }
      }
    }
    return true;
  }

  add(rect: Rect): void {
    for (const key of this.keys(rect)) {
      const cell = this.cells.get(key);
      if (cell) cell.push(rect);
      else this.cells.set(key, [rect]);
    }
  }
}

/** How far a point is from a box; 0 inside it. */
const distance = ({ x, y }: Point, { x0, y0, x1, y1 }: Rect) =>
  Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1));

const textWidth = (text: string, max: number) =>
  Math.min(text.length * CHAR_WIDTH + 4, max);

/** Where a name's middle goes: a point on the map, then pixels from it. */
export interface NameSpot extends Point {
  readonly dx: number;
  readonly dy: number;
  /** Two when it only finds room broken in half. */
  readonly lines: readonly string[];
}

/** A name in two lines, as even as its words allow. */
function inHalf(name: string): readonly string[] {
  const words = name.split(" ");
  const longer = (at: number) =>
    Math.max(
      words.slice(0, at).join(" ").length,
      words.slice(at).join(" ").length,
    );
  let best = 1;
  for (let at = 2; at < words.length; at += 1)
    if (longer(at) < longer(best)) best = at;
  return [words.slice(0, best).join(" "), words.slice(best).join(" ")];
}

export interface Bounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface LabelPlan {
  /** Places whose names show. */
  readonly names: ReadonlySet<string>;
  /** Areas whose names show, and on which edge of the region. */
  readonly areaNames: ReadonlyMap<string, NameSpot>;
  /**
   * Avatars to draw per place; the rest of its people become a count. A place
   * left out has no room for either.
   */
  readonly avatars: ReadonlyMap<string, number>;
  /** Roads with room for their travel time, and where on them it goes. */
  readonly times: ReadonlyMap<string, Point>;
}

/**
 * Decides what's written on the map at one zoom, in order of importance, on
 * screen pixels: as much as fits without anything landing on anything else. A
 * fixed reveal threshold would leave a sparse overview empty and a dense one
 * unreadable. Everywhere a person is matters most, then big areas, then the
 * rest; with `namesFirst`, areas are named before anyone's face takes the
 * room.
 */
export function planLabels({
  geometry,
  regions,
  reveal,
  edges,
  zoom,
  nameOf,
  peopleAt,
  maxAvatars,
  namesFirst = false,
  selected = null,
  canvasWidth = 0,
  frame,
  nameWidth = (id) => textWidth(nameOf(id), LABEL_MAX_WIDTH),
  areaNameWidth = (id) => textWidth(nameOf(id), AREA_LABEL_MAX_WIDTH) * 1.15,
}: {
  readonly geometry: MapGeometry;
  readonly regions: readonly Region[];
  readonly reveal: Reveal;
  readonly edges: readonly ShownEdge[];
  readonly zoom: number;
  readonly nameOf: (id: string) => string;
  /** How many people are drawn at each place. */
  readonly peopleAt: (id: string) => number;
  readonly maxAvatars: number;
  readonly namesFirst?: boolean;
  /** A place whose own roads are timed, and where they lead named first. */
  readonly selected?: string | null;
  /** Names may use the empty ground beside a map narrower than this, in pixels. */
  readonly canvasWidth?: number;
  /** What the screen shows, in map units: no name crosses its edge. */
  readonly frame?: Bounds;
  /** A place's name on screen, in pixels, when the page can measure it. */
  readonly nameWidth?: (id: string) => number;
  /** An area's name on screen, in pixels, when the page can measure it. */
  readonly areaNameWidth?: (id: string) => number;
}): LabelPlan {
  const occupied = new Occupied();
  const shown = geometry.order
    .map((id) => geometry.nodes.get(id)!)
    .filter((node) => (reveal.get(node.id) ?? 0) <= zoom);

  // Every marker is taken before any words are placed.
  for (const node of shown) {
    occupied.add({
      x0: node.x * zoom - MARKER_SIZE / 2,
      y0: node.y * zoom - MARKER_SIZE / 2,
      x1: node.x * zoom + MARKER_SIZE / 2,
      y1: node.y * zoom + MARKER_SIZE / 2,
      owner: node.id,
    });
  }

  const roads = edges.filter(({ from, to }) =>
    [from, to].some((id) => id === selected),
  );
  const isRoadEnd = new Set(roads.flatMap(({ from, to }) => [from, to]));
  const roadEndsFirst = (a: string, b: string) =>
    Number(isRoadEnd.has(b)) - Number(isRoadEnd.has(a));

  const isCut = ({ x0, y0, x1, y1 }: Rect) =>
    frame !== undefined &&
    [
      { x0: frame.left, x1: frame.left, y0: frame.top, y1: frame.bottom },
      { x0: frame.right, x1: frame.right, y0: frame.top, y1: frame.bottom },
      { x0: frame.left, x1: frame.right, y0: frame.top, y1: frame.top },
      { x0: frame.left, x1: frame.right, y0: frame.bottom, y1: frame.bottom },
    ].some(
      (edge) =>
        x0 < edge.x1 * zoom &&
        x1 > edge.x0 * zoom &&
        y0 < edge.y1 * zoom &&
        y1 > edge.y0 * zoom,
    );

  const names = new Set<string>();
  const areaNames = new Map<string, NameSpot>();
  const avatars = new Map<string, number>();

  const below = (
    node: MapNode,
    width: number,
    top: number,
    height: number,
  ) => ({
    x0: node.x * zoom - width / 2,
    y0: node.y * zoom + top,
    x1: node.x * zoom + width / 2,
    y1: node.y * zoom + top + height,
  });
  const tallyOf = (node: MapNode) => ({
    ...below(node, AVATAR_SIZE, LABEL_GAP + AVATAR_GAP, AVATAR_SIZE + 2),
    owner: node.id,
  });
  const clusterWidth = (count: number) => {
    const faces = Math.min(count, maxAvatars);
    return (
      AVATAR_SIZE +
      Math.max(0, faces - 1) * AVATAR_STEP +
      (count > faces ? AVATAR_SIZE : 0)
    );
  };

  const busy = shown
    .filter((node) => peopleAt(node.id) > 0)
    .sort((a, b) => peopleAt(b.id) - peopleAt(a.id));

  const countAlone = (node: MapNode) => {
    const tally = tallyOf(node);
    if (!occupied.free(tally, node.id)) return;
    occupied.add(tally);
    avatars.set(node.id, 0);
  };

  // Places with people: name and faces, else just faces, else a count.
  const seatPeople = () => {
    for (const node of busy) {
      if (namesFirst && node.isArea && !areaNames.has(node.id)) continue;
      const count = peopleAt(node.id);
      const faces = Math.min(count, maxAvatars);
      const tries = [
        { named: true, faces, width: clusterWidth(count) },
        namesFirst
          ? { named: true, faces: 0, width: AVATAR_SIZE }
          : { named: false, faces, width: clusterWidth(count) },
      ];
      const seated = tries.some(({ named, faces, width }) => {
        const nameRect =
          named && !node.isArea
            ? below(node, nameWidth(node.id), LABEL_GAP, LABEL_HEIGHT)
            : undefined;
        const under = nameRect ? LABEL_GAP + LABEL_HEIGHT + 2 : LABEL_GAP;
        const people = below(node, width, under + AVATAR_GAP, AVATAR_SIZE);
        if (
          (nameRect && !occupied.free(nameRect, node.id)) ||
          !occupied.free(people, node.id)
        )
          return false;
        if (nameRect) {
          occupied.add(nameRect);
          names.add(node.id);
        }
        occupied.add({ ...people, owner: node.id });
        avatars.set(node.id, faces);
        return true;
      });
      if (seated) continue;
      if (namesFirst) {
        countAlone(node);
        continue;
      }
      occupied.add(tallyOf(node));
      avatars.set(node.id, 0);
    }
  };

  // Area names, outermost and largest first.
  const xs = [...geometry.nodes.values()].map(({ x }) => x);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const out = Math.max(
    AREA_NAME_OUT,
    (canvasWidth - (right - left) * zoom) / 2 - NAME_ROOM,
  );
  const islands = regions
    .filter(({ id }) => (reveal.get(id) ?? 0) <= zoom)
    .map(({ id, points }) => {
      const onScreen = points.map(({ x, y }) => ({ x: x * zoom, y: y * zoom }));
      const across = onScreen.map(({ x }) => x);
      const down = onScreen.map(({ y }) => y);
      return {
        id,
        points: onScreen,
        x0: Math.min(...across),
        y0: Math.min(...down),
        x1: Math.max(...across),
        y1: Math.max(...down),
      };
    });
  const isWithin = (id: string | undefined, area: string): boolean =>
    id !== undefined &&
    (id === area || isWithin(geometry.nodes.get(id)?.parent, area));
  const named = new Occupied();
  const roomFor = (
    region: Region,
    lines: readonly string[],
    whole: number,
    centred: boolean,
    counted = true,
  ): (NameSpot & { rect: Rect }) | undefined => {
    const letters = Math.max(...lines.map((line) => line.length));
    const half = (whole * letters) / lines.join(" ").length / 2;
    const tall = (LABEL_HEIGHT * lines.length) / 2 + 1;
    const node = geometry.nodes.get(region.id)!;
    const { x, y } = node;
    const beside = half + AVATAR_SIZE / 2 + 2;
    const hasTally = counted && peopleAt(node.id) > 0;
    // Toward the selected place, which the camera is on.
    const inward = x > (geometry.nodes.get(selected ?? "")?.x ?? x) ? -1 : 1;
    const over = -(MARKER_SIZE / 2 + NAME_ROOM / 2 + tall);
    const under =
      LABEL_GAP + tall - 1 + (hasTally ? AVATAR_GAP + AVATAR_SIZE + 8 : 0);
    const edges = [
      { ...region.top, dx: 0, dy: 0 },
      { ...region.bottom, dx: 0, dy: 0 },
    ];
    const apartEdges = edges.flatMap((spot) =>
      [0, -NAME_BESIDE, NAME_BESIDE].map((dx) => ({ ...spot, dx })),
    );
    const around = centred
      ? [
          { x, y, dx: 0, dy: over },
          { x, y, dx: 0, dy: under },
        ]
      : [
          { x, y, dx: inward * beside, dy: 0 },
          { x, y, dx: -inward * beside, dy: 0 },
          { x, y, dx: half, dy: over },
          { x, y, dx: -half, dy: over },
          { ...region.top, dx: half, dy: 0 },
          { ...region.top, dx: -half, dy: 0 },
        ];
    // Off its area's edge only where the first view still shows all of it.
    const nearby = around.filter(
      (spot) =>
        spot.x * zoom + spot.dx - half >= left * zoom - out &&
        spot.x * zoom + spot.dx + half <= right * zoom + out,
    );
    const isNearest = (rect: Rect, onEdge: boolean, beside: number) => {
      const people = tallyOf(node);
      const own = Math.min(
        distance({ x: x * zoom, y: y * zoom }, rect),
        hasTally && occupied.free(people, node.id)
          ? distance({ x: x * zoom, y: people.y1 }, rect)
          : Infinity,
      );
      return shown.every((other) => {
        if (isWithin(other.id, region.id)) return true;
        const at = { x: other.x * zoom, y: other.y * zoom };
        const inLine = at.x > rect.x0 && at.x < rect.x1;
        const away = distance(at, rect);
        // On its area's edge the outline says whose it is, but for a marker
        // right over or under it, or the selected one beside it.
        if (onEdge)
          return (
            away > NAME_OVER ||
            (at.y < rect.y0 && own < NAME_OVER) ||
            (!inLine && away > beside && (other.id !== selected || away > own))
          );
        const isLevel = at.y > rect.y0 && at.y < rect.y1;
        return (
          away > own + (inLine ? NAME_NEARER : 0) &&
          !(isLevel && away < NAME_BESIDE)
        );
      });
    };
    for (const spot of centred
      ? [...apartEdges, ...edges, ...nearby]
      : nearby) {
      const middle = { x: spot.x * zoom + spot.dx, y: spot.y * zoom + spot.dy };
      const rect = {
        x0: middle.x - half,
        y0: middle.y - tall,
        x1: middle.x + half,
        y1: middle.y + tall,
      };
      // Clear of other places and off other areas, or it reads as theirs.
      // Farther out needs more: zoom is planned in steps, and between two of
      // them places draw nearer but the name stays its size.
      const isApart = apartEdges.includes(spot);
      const above = spot.dx !== 0 ? 6 : 3;
      const apart = {
        x0: rect.x0 - Math.abs(spot.dx - half) / 10,
        y0: rect.y0 - above,
        x1: rect.x1 + Math.abs(spot.dx + half) / 10,
        y1: rect.y1 + above,
      };
      const margin = {
        ...apart,
        x0: apart.x0 - NAME_CLEAR,
        x1: apart.x1 + NAME_CLEAR,
      };
      if (
        !isCut(rect) &&
        occupied.free(rect) &&
        named.free(apart) &&
        !(hasTally && overlap(rect, tallyOf(node))) &&
        occupied.free(margin, region.id) &&
        isNearest(rect, !nearby.includes(spot), isApart ? NAME_BESIDE : 0) &&
        !(
          isApart &&
          busy.some(
            (other) => other !== node && overlap(margin, tallyOf(other)),
          )
        ) &&
        !islands.some(
          (other) =>
            !(lines.length > 1 && isRoadEnd.has(region.id)) &&
            overlap(rect, other) &&
            !isWithin(region.id, other.id) &&
            touches(rect, other.points),
        )
      )
        return { ...spot, lines, rect };
    }
    return undefined;
  };
  const nameAreas = () => {
    const byImportance = [...regions].sort(
      (a, b) =>
        roadEndsFirst(a.id, b.id) ||
        a.depth - b.depth ||
        (namesFirst ? peopleAt(b.id) - peopleAt(a.id) : 0) ||
        geometry.nodes.get(b.id)!.radius - geometry.nodes.get(a.id)!.radius,
    );
    for (const region of byImportance) {
      if ((reveal.get(region.id) ?? 0) > zoom) continue;
      const node = geometry.nodes.get(region.id)!;
      const name = nameOf(region.id);
      const whole = areaNameWidth(region.id);
      const halves = name.includes(" ") ? inHalf(name) : undefined;
      const one = [name];
      // The first view shows all of an outermost name. An inner one can start
      // past the screen's edge, so beside its place it's broken in half first.
      const tries: readonly (readonly [readonly string[], boolean])[] = !halves
        ? [
            [one, true],
            [one, false],
          ]
        : region.depth === 0
          ? [
              [one, true],
              [one, false],
              [halves, true],
              [halves, false],
            ]
          : [
              [one, true],
              [halves, true],
              [halves, false],
              [one, false],
            ];
      let found: ReturnType<typeof roomFor>;
      for (const [lines, centred] of tries) {
        found = roomFor(region, lines, whole, centred);
        if (found) break;
      }
      // With room for only one of them, its name says more than its count.
      if (namesFirst)
        for (const lines of halves ? [one, halves] : [one])
          found ??= roomFor(region, lines, whole, true, false);
      if (!found) {
        // Inside another area, a bare count reads as that area's.
        if (namesFirst && region.depth === 0 && peopleAt(node.id) > 0)
          countAlone(node);
        continue;
      }
      const { rect, ...spot } = found;
      occupied.add({ ...rect, y0: rect.y0 - 2, y1: rect.y1 + 2 });
      // Farther from the next name than its own two lines are from each other.
      named.add({
        x0: rect.x0 - NAME_ROOM,
        y0: rect.y0 - NAME_ROOM,
        x1: rect.x1 + NAME_ROOM,
        y1: rect.y1 + NAME_ROOM,
      });
      const tally = tallyOf(node);
      if (peopleAt(node.id) > 0 && occupied.free(tally, node.id))
        occupied.add(tally);
      areaNames.set(region.id, spot);
    }
  };

  if (namesFirst) {
    nameAreas();
    seatPeople();
  } else {
    seatPeople();
    nameAreas();
  }

  // Remaining places, shallowest first.
  const quiet = shown
    .filter(
      (node) => !node.isArea && !names.has(node.id) && !avatars.has(node.id),
    )
    .sort((a, b) => roadEndsFirst(a.id, b.id) || a.depth - b.depth);
  for (const node of quiet) {
    const rect = below(node, nameWidth(node.id), LABEL_GAP, LABEL_HEIGHT);
    if (isCut(rect) || !occupied.free(rect)) continue;
    occupied.add(rect);
    names.add(node.id);
  }

  // Travel times take whatever room is left along their roads; with a place
  // selected only its own have one, where no other of them runs through it.
  const times = new Map<string, Point>();
  const curveOf = (edge: ShownEdge) =>
    curveBetween(geometry.nodes.get(edge.from)!, geometry.nodes.get(edge.to)!);
  const drawn = roads.map((edge) => ({
    key: edge.key,
    points: Array.from({ length: 49 }, (_, i) => {
      const { x, y } = pointOnCurve(curveOf(edge), i / 48);
      return { x: x * zoom, y: y * zoom };
    }),
  }));
  for (const edge of selected === null ? edges : roads) {
    if (!edge.exact) continue;
    const curve = curveOf(edge);
    for (const along of selected === null ? [0.5] : TIME_SPOTS) {
      const point = pointOnCurve(curve, along);
      const rect = {
        x0: point.x * zoom - 34,
        y0: point.y * zoom - 7,
        x1: point.x * zoom + 34,
        y1: point.y * zoom + 7,
      };
      const isCrossed = drawn.some(
        ({ key, points }) =>
          key !== edge.key && points.some((at) => distance(at, rect) === 0),
      );
      const isBesideOther = shown.some(
        ({ id, x, y }) =>
          id !== edge.from &&
          id !== edge.to &&
          distance({ x: x * zoom, y: y * zoom }, rect) < TIME_CLEAR,
      );
      if (isCrossed || isBesideOther || !occupied.free(rect)) continue;
      occupied.add(rect);
      times.set(edge.key, point);
      break;
    }
  }
  return { names, areaNames, avatars, times };
}
