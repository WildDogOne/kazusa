"use client";

import type { CanvasRect } from "@ui-sdk/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useCanvasCamera,
  type CanvasMoveReason,
  type CanvasViewport as Viewport,
} from "./canvas";
import { boundsOf, type MapGeometry, type Point } from "./layout";
import type { MapPerson } from "./marker";
import { useNameWidth } from "./measure";
import { ancestors, type PlaceIndex } from "./places";
import {
  computeRegions,
  computeReveal,
  edgesAt,
  isClosed,
  markerFor,
  planLabels,
  revealAt,
  revealBand,
  type Bounds,
} from "./view";

/** Faces drawn at a place before the rest become "+N". */
const SHOWN_PEOPLE = 4;
/** Pixels kept around a place flown to, for the faces and names on its edge. */
const FLIGHT_ROOM = 80;
const FLIGHT_ZOOM = 1.6;
/**
 * The camera reports zoom in steps: everything that depends on it changes only
 * then.
 */
const ZOOM_STEP = 1.25;
/** At most this often, in ms, does a moving camera re-plan the map. */
const PLAN_EVERY = 100;
export const MAX_ZOOM = 2.6;
/** Map units are large: a phone needs to stand far back to see a whole plane. */
export const MIN_ZOOM = 0.002;

/**
 * What's drawn: the zoom step, and the canvas box (a screen past each edge)
 * worth rendering.
 */
export interface View {
  readonly zoom: number;
  /** The screen's, in pixels. */
  readonly width: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly cx: number;
  readonly cy: number;
}

const stepOf = (zoom: number) =>
  ZOOM_STEP ** Math.round(Math.log(zoom) / Math.log(ZOOM_STEP));

/** A face in the stack of the place it counts toward. */
export interface SeatedFace<P extends MapPerson> {
  readonly person: P;
  readonly placeId: string;
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  readonly layer: number;
}

/** How many more are at a place than its stack has room for. */
export interface SeatedCount {
  readonly placeId: string;
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  readonly layer: number;
  readonly count: number;
  readonly plus: boolean;
}

export type MapView<P extends MapPerson = MapPerson> = ReturnType<
  typeof useMapView<P>
>;

/**
 * One plane of a world's map as the camera sees it: which places show at this
 * zoom, what's named, who sits where, and the flights around it. `MapCanvas`
 * draws it.
 */
export function useMapView<P extends MapPerson>({
  places,
  plane,
  geometry,
  held,
  nameOf,
  peopleAt,
  personOf,
  compare,
  pinned,
  selected,
  pickedPerson,
  namesFirst = false,
}: {
  places: PlaceIndex;
  /** Which map this is: another one is looked at from its whole. */
  plane: string;
  geometry: MapGeometry;
  /** While something is dragged, the map as it was: what shows stays put. */
  held?: MapGeometry | undefined;
  nameOf: (id: string) => string;
  /** Who is right at each place, by id. */
  peopleAt: ReadonlyMap<string, readonly string[]>;
  personOf: (id: string) => P | undefined;
  /** Who a stack shows first. */
  compare: (a: P, b: P) => number;
  /** Places that show however far out. */
  pinned: readonly (string | null | undefined)[];
  /** The place whose roads are called out. */
  selected: string | null;
  /** Has a face wherever they are, room or not. */
  pickedPerson: string | null;
  /** Areas are named before faces take the room: a map to read, not to watch. */
  namesFirst?: boolean;
}) {
  const camera = useCanvasCamera();
  const [view, setView] = useState<View | null>(null);
  // Where a flight lands, until the viewer moves on from there.
  const [landing, setLanding] = useState<(Bounds & { zoom: number }) | null>(
    null,
  );
  const zoom = view?.zoom ?? 0;
  const regions = useMemo(() => computeRegions(geometry), [geometry]);
  // Where each area would open with nothing competing: how far a flight zooms.
  const thresholds = useMemo(() => computeReveal(geometry), [geometry]);

  const measure = useNameWidth();
  const nameWidth = useCallback(
    (id: string) => measure(nameOf(id), "place"),
    [measure, nameOf],
  );
  const areaNameWidth = useCallback(
    (id: string) =>
      measure(
        nameOf(id),
        geometry.nodes.get(id)?.depth === 0 ? "region" : "area",
      ),
    [measure, nameOf, geometry],
  );

  // Everyone inside each place, its inside included: busy places show first.
  const peopleWithin = useMemo(() => {
    const counts = new Map<string, number>();
    for (const [placeId, ids] of peopleAt) {
      for (
        let at: string | undefined = placeId;
        at;
        at = geometry.nodes.get(at)?.parent
      ) {
        counts.set(at, (counts.get(at) ?? 0) + ids.length);
      }
    }
    return counts;
  }, [peopleAt, geometry]);

  // What shows at this zoom, by room on screen, settled a whole band at once.
  const band = revealBand(zoom);
  const pinnedKey = pinned.filter(Boolean).join("\n");
  const revealFrom = held ?? geometry;
  const reveal = useMemo(
    () =>
      revealAt(revealFrom, {
        zoom: band,
        weight: (id) => peopleWithin.get(id) ?? 0,
        nameWidth,
        counted: namesFirst,
        pinned: pinnedKey.split("\n").filter((id) => revealFrom.nodes.has(id)),
      }),
    [revealFrom, band, peopleWithin, nameWidth, namesFirst, pinnedKey],
  );
  const edges = useMemo(
    () => edgesAt(geometry, reveal, zoom),
    [geometry, reveal, zoom],
  );
  const shown = useCallback((id: string) => reveal.get(id) === 0, [reveal]);

  // People count toward the nearest place still shown.
  const clusters = useMemo(() => {
    const here = new Map<string, P[]>();
    for (const [placeId, ids] of peopleAt) {
      if (!geometry.nodes.has(placeId)) continue;
      const shownAt = markerFor(geometry, reveal, placeId, zoom);
      for (const id of ids) {
        const person = personOf(id);
        if (person) here.set(shownAt, [...(here.get(shownAt) ?? []), person]);
      }
    }
    for (const people of here.values()) people.sort(compare);
    return here;
  }, [peopleAt, geometry, reveal, zoom, personOf, compare]);

  const plan = useMemo(
    () =>
      planLabels({
        geometry,
        regions,
        reveal,
        edges,
        zoom,
        nameOf,
        peopleAt: (id) => clusters.get(id)?.length ?? 0,
        maxAvatars: SHOWN_PEOPLE,
        namesFirst,
        selected,
        canvasWidth: view?.width,
        frame: landing && stepOf(landing.zoom) === zoom ? landing : undefined,
        nameWidth,
        areaNameWidth,
      }),
    [
      geometry,
      regions,
      reveal,
      edges,
      zoom,
      nameOf,
      clusters,
      nameWidth,
      areaNameWidth,
      namesFirst,
      selected,
      view?.width,
      landing,
    ],
  );

  const inView = useCallback(
    ({ x, y }: Point) =>
      !view ||
      (x >= view.minX && x <= view.maxX && y >= view.minY && y <= view.maxY),
    [view],
  );

  /*
   * The camera moves every frame without React; React hears about it when the
   * zoom crosses a step or the view drifts a third of a screen from what was
   * rendered, at most every PLAN_EVERY ms while it keeps moving (and once more
   * when it stops), and then renders half a screen past every edge.
   */
  const lastView = useRef<View | null>(null);
  const planned = useRef(0);
  const trailing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // While the whole plane is what's shown, a resize frames it again.
  const showingAll = useRef(false);
  const replan = useCallback(() => {
    const api = camera.current;
    if (!api) return;
    const viewport = api.viewport.get();
    const seen = api.viewport.visible();
    const width = seen.right - seen.left;
    const height = seen.bottom - seen.top;
    const screen = api.surface()?.clientWidth ?? 0;
    const step = stepOf(viewport.zoom);
    const cx = (seen.left + seen.right) / 2;
    const cy = (seen.top + seen.bottom) / 2;
    const last = lastView.current;
    if (
      last &&
      last.zoom === step &&
      last.width === screen &&
      Math.abs(last.cx - cx) < width / 3 &&
      Math.abs(last.cy - cy) < height / 3 &&
      seen.left >= last.minX &&
      seen.right <= last.maxX &&
      seen.top >= last.minY &&
      seen.bottom <= last.maxY
    ) {
      return;
    }
    // Half a screen past each edge: the plan is redone well before a pan
    // reaches what wasn't drawn, and fewer markers restyle every frame.
    const next = {
      zoom: step,
      width: screen,
      minX: seen.left - width / 2,
      minY: seen.top - height / 2,
      maxX: seen.right + width / 2,
      maxY: seen.bottom + height / 2,
      cx,
      cy,
    };
    lastView.current = next;
    planned.current = performance.now();
    setView(next);
  }, [camera]);
  const onViewportChange = useCallback(
    (_viewport: Viewport, reason: CanvasMoveReason) => {
      if (reason !== "imperative") {
        showingAll.current = false;
        setLanding(null);
      }
      const wait = planned.current + PLAN_EVERY - performance.now();
      if (wait <= 0) {
        clearTimeout(trailing.current);
        trailing.current = undefined;
        replan();
      } else {
        trailing.current ??= setTimeout(() => {
          trailing.current = undefined;
          replan();
        }, wait);
      }
    },
    [replan],
  );
  useEffect(() => () => clearTimeout(trailing.current), []);

  const flyTo = useCallback(
    (id: string) => {
      const node = geometry.nodes.get(id);
      const surface = camera.current?.surface();
      if (!node || !surface) return;
      showingAll.current = false;
      const region = regions.find((region) => region.id === id);
      const around = (points: readonly Point[]) => ({
        left: Math.min(...points.map(({ x }) => x)),
        top: Math.min(...points.map(({ y }) => y)),
        right: Math.max(...points.map(({ x }) => x)),
        bottom: Math.max(...points.map(({ y }) => y)),
      });
      const zoomFor = (box: CanvasRect) =>
        Math.min(
          FLIGHT_ZOOM,
          (surface.clientWidth - FLIGHT_ROOM * 2) / (box.right - box.left),
          (surface.clientHeight - FLIGHT_ROOM * 2) / (box.bottom - box.top),
        );
      const own = region?.points ?? [
        { x: node.x - node.radius, y: node.y - node.radius },
        { x: node.x + node.radius, y: node.y + node.radius },
      ];
      // Where its roads lead in the same area too, nearest first, while it
      // still shows large.
      const ends = geometry.edges
        .flatMap(({ a, b }) => (a === id ? [b] : b === id ? [a] : []))
        .flatMap((end) => geometry.nodes.get(end) ?? [])
        .filter(({ parent }) => parent && parent === node.parent)
        .sort(
          (a, b) =>
            Math.hypot(a.x - node.x, a.y - node.y) -
            Math.hypot(b.x - node.x, b.y - node.y),
        );
      let framed: readonly Point[] = own;
      for (const end of ends) {
        const more = [...framed, end];
        if (zoomFor(around(more)) < zoomFor(around(own)) / 2) break;
        framed = more;
      }
      setLanding(
        camera.current?.flyTo(around(framed), {
          maxZoom: FLIGHT_ZOOM,
          padding: FLIGHT_ROOM,
        }) ?? null,
      );
    },
    [camera, geometry, regions],
  );

  const wholeMap = useCallback(() => {
    const top = [...geometry.nodes.values()].filter((n) => n.depth === 0);
    if (top.length === 0) return undefined;
    const box = boundsOf(top);
    return { left: box.minX, top: box.minY, right: box.maxX, bottom: box.maxY };
  }, [geometry]);
  const fitAll = useCallback(
    (animate = true) => {
      const rect = wholeMap();
      if (!rect) return;
      showingAll.current = true;
      setLanding(null);
      // Room past the islands for the names set on their edges; less of it on a
      // phone, where it would take half the screen.
      const width = camera.current?.surface()?.clientWidth ?? Infinity;
      const options = { maxZoom: MAX_ZOOM, padding: Math.min(88, width / 8) };
      if (animate) camera.current?.flyTo(rect, options);
      else camera.current?.jumpTo(rect, options);
    },
    [camera, wholeMap],
  );

  // First view: the whole plane, once the canvas is attached, has a size and
  // the map has places. One loop, so renders while loading can't restart it.
  const [ready, setReady] = useState(false);
  const startup = useRef({ fitAll, empty: geometry.order.length === 0 });
  startup.current = { fitAll, empty: geometry.order.length === 0 };
  useEffect(() => {
    if (ready) return;
    let id = 0;
    const attempt = () => {
      const seen = camera.current?.viewport.visible();
      if (!seen || seen.right - seen.left <= 0 || startup.current.empty) {
        id = requestAnimationFrame(attempt);
        return;
      }
      startup.current.fitAll(false);
      setReady(true);
    };
    id = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(id);
  }, [ready, camera]);

  // A pane switch, a turned phone or a drawer changes the canvas's size.
  useEffect(() => {
    const el = camera.current?.surface();
    if (!el) return;
    let width = el.clientWidth;
    let height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width && el.clientHeight === height) return;
      width = el.clientWidth;
      height = el.clientHeight;
      if (showingAll.current) fitAll(false);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [camera, fitAll]);

  // A different plane is a different map: look at all of it.
  const lastPlane = useRef(plane);
  useEffect(() => {
    if (lastPlane.current === plane) return;
    lastPlane.current = plane;
    fitAll(false);
  }, [plane, fitAll]);

  // The area the camera's centre is inside, deepest open one first.
  const trail = useMemo(() => {
    if (!view) return [];
    let best: string | undefined;
    let depth = -1;
    for (const node of geometry.nodes.values()) {
      if (
        !node.isArea ||
        isClosed(reveal, node.id, view.zoom) ||
        node.depth <= depth
      )
        continue;
      if (Math.hypot(node.x - view.cx, node.y - view.cy) > node.radius)
        continue;
      best = node.id;
      depth = node.depth;
    }
    return best ? [...ancestors(places, best).reverse(), best].map(nameOf) : [];
  }, [view, geometry, reveal, places, nameOf]);

  // Each seated person drawn on their own in the stack of the place they count
  // toward; the rest of a crowd is only its count.
  const [reaching, setReaching] = useState<string | null>(null);
  const reachTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const reach = useCallback((placeId: string, on: boolean) => {
    clearTimeout(reachTimer.current);
    if (on) setReaching(placeId);
    // A moment's grace, so moving from one face to the next doesn't fold the stack.
    else reachTimer.current = setTimeout(() => setReaching(null), 140);
  }, []);
  const stacks = useMemo(() => {
    const faces: SeatedFace<P>[] = [];
    const counts: SeatedCount[] = [];
    for (const [placeId, people] of clusters) {
      const node = geometry.nodes.get(placeId);
      if (!node || !shown(placeId) || !inView(node)) continue;
      // Someone picked always has a face here, room or not.
      const picked = people.some((person) => person.id === pickedPerson);
      if (!picked && !plan.avatars.has(placeId)) continue;
      const fits = Math.max(plan.avatars.get(placeId) ?? 0, picked ? 1 : 0);
      // A count of one ("1", "+1") says less than the face it hides.
      const room = people.length === fits + 1 ? fits + 1 : fits;
      const seated = facesShown(people, room, pickedPerson);
      const extra = people.length - seated.length;
      const slots = seated.length + (extra > 0 ? 1 : 0);
      const step = reaching === placeId ? 31 : 15;
      const seat = (i: number) => (i - (slots - 1) / 2) * step;
      const dy = plan.names.has(placeId) ? 27 : 11;
      seated.forEach((person, i) =>
        faces.push({
          person,
          placeId,
          x: node.x,
          y: node.y,
          dx: seat(i),
          dy,
          layer: i + 2,
        }),
      );
      if (extra > 0) {
        counts.push({
          placeId,
          x: node.x,
          y: node.y,
          dx: seat(slots - 1),
          dy,
          layer: slots + 2,
          count: extra,
          plus: seated.length > 0,
        });
      }
    }
    return { faces, counts };
  }, [clusters, geometry, shown, inView, plan, pickedPerson, reaching]);

  /** Leaves the whole-map view, so a resize no longer frames it all again. */
  const leaveWhole = useCallback(() => {
    showingAll.current = false;
  }, []);

  return {
    places,
    geometry,
    camera,
    /** The map has places and the camera has framed them. */
    ready,
    view,
    zoom,
    regions,
    thresholds,
    reveal,
    edges,
    plan,
    clusters,
    stacks,
    trail,
    shown,
    inView,
    nameOf,
    reach,
    flyTo,
    fitAll,
    leaveWhole,
    onViewportChange,
  };
}

/**
 * The faces a stack has room for, in its usual order; someone picked but past
 * the room takes the last seat, so they're always on the map.
 */
function facesShown<P extends MapPerson>(
  people: readonly P[],
  room: number,
  picked: string | null,
): P[] {
  const shown = people.slice(0, room);
  const person = picked ? people.find((p) => p.id === picked) : undefined;
  if (room > 0 && person && !shown.includes(person)) shown[room - 1] = person;
  return shown;
}
