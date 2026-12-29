"use client";

import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { useTranslations } from "use-intl";
import { cx } from "../cx";
import { Canvas } from "./canvas";
import { MapHighlight, MapRegions, MapRoads, type Highlight } from "./ground";
import type { Point } from "./layout";
import {
  AreaLabel,
  CountBubble,
  PEEK_WIDTH,
  PersonFace,
  PlaceMarker,
  PlacePeek,
  RoadTime,
  type MapDragging,
  type MapFace,
  type MapPerson,
} from "./marker";
import { areaPath, connectionsOf, type PlaceIndex } from "./places";
import { useLingering } from "./use-lingering";
import { MAX_ZOOM, MIN_ZOOM, type MapView, type View } from "./use-map-view";
import { isClosed, roadPath } from "./view";

/** Roads a peek lists, nearest first. */
const PEEK_ROADS = 3;
/** Faces a peek shows of those there. */
const PEEK_PEOPLE = 5;

/** The map while it's edited: what a drag moves, and where it would land. */
export interface MapEditing extends MapDragging {
  /** The place being dragged. */
  readonly dragging: string | null;
  /** Areas dragged along with it. */
  readonly carried: ReadonlySet<string> | undefined;
  /** What letting go would put it in. */
  readonly target: string | null;
}

/**
 * Draws a `useMapView`: areas, roads, places and faces, with a peek at the
 * place under the pointer. `ground` and `children` add to it, `overlay` floats
 * over it.
 */
export function MapCanvas<P extends MapPerson>({
  map,
  world,
  you,
  talking,
  homes = false,
  Face,
  picture,
  hovered,
  onHoveredChange,
  onHoverPerson,
  selectedPlace,
  selectedPerson = null,
  roads = [],
  editing,
  peeks = true,
  onSelectPlace,
  onSelectPerson,
  onPressGround,
  onDoublePress,
  ground,
  overlay,
  children,
  className,
  ...props
}: Omit<
  ComponentProps<typeof Canvas>,
  "label" | "camera" | "onHoveredChange" | "onClick" | "onDoubleClick"
> & {
  map: MapView<P>;
  /** Every place, on every plane: a road can lead to another one. */
  world: PlaceIndex;
  /** Whoever the reader plays. */
  you?: string | undefined;
  /** Where people are talking face to face. */
  talking?: ReadonlySet<string> | undefined;
  /** People are at their homes, not wherever they happen to be. */
  homes?: boolean;
  Face: MapFace<P>;
  /** The hovered place's picture. */
  picture?: string | undefined;
  hovered: string | null;
  onHoveredChange: (id: string | null) => void;
  onHoverPerson: (id: string, on: boolean) => void;
  selectedPlace: string | null;
  selectedPerson?: string | null;
  /** Roads called out besides those of the selected place. */
  roads?: readonly Highlight[];
  editing?: MapEditing | undefined;
  /** Whether the hovered place shows its peek. */
  peeks?: boolean;
  onSelectPlace: (id: string) => void;
  onSelectPerson: (id: string) => void;
  /** A press on open ground. */
  onPressGround?: (() => void) | undefined;
  /** A double press off any marker, on an area or not; flies in without it. */
  onDoublePress?:
    ((event: React.MouseEvent, area?: string) => void) | undefined;
}) {
  const t = useTranslations("pages.map");
  const tPages = useTranslations("pages");
  const {
    camera,
    clusters,
    edges,
    flyTo,
    geometry,
    inView,
    nameOf,
    places,
    plan,
    reach,
    regions,
    reveal,
    shown,
    stacks,
    view,
    zoom,
  } = map;
  const zoomMessage = useCallback(
    (zoom: number) => t("zoomMessage", { percent: Math.round(zoom * 100) }),
    [t],
  );
  const formatWay = useCallback(
    (way: { by: string; minutes: number }) => {
      const minutes = Math.round(way.minutes);
      return way.by === "walk"
        ? tPages("onFoot", { minutes })
        : tPages("byMode", { minutes, mode: way.by });
    },
    [tPages],
  );
  const positionOf = useCallback(
    (id: string) => {
      const node = geometry.nodes.get(id);
      return node ? { x: node.x, y: node.y } : undefined;
    },
    [geometry],
  );

  // One function for the life of the map, reading the newest state, so the
  // hundreds of memoized markers don't all re-render on every zoom step.
  const latest = useRef({ onSelectPlace, onPressGround, onDoublePress, flyTo });
  useLayoutEffect(() => {
    latest.current = { onSelectPlace, onPressGround, onDoublePress, flyTo };
  });
  const onSelect = useCallback(
    (id: string) => latest.current.onSelectPlace(id),
    [],
  );
  const onOpen = useCallback((id: string) => latest.current.flyTo(id), []);

  // A press on an area's island, not a drag across it, picks the area.
  const press = useRef<{ x: number; y: number } | null>(null);
  const onPointerDownCapture = useCallback((event: React.PointerEvent) => {
    press.current = { x: event.clientX, y: event.clientY };
  }, []);
  const onClick = useCallback((event: React.MouseEvent) => {
    const down = press.current;
    const dragged =
      down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4;
    if (dragged || onControl(event)) return;
    const area = areaUnder(event);
    if (area) latest.current.onSelectPlace(area);
    else latest.current.onPressGround?.();
  }, []);
  const onDoubleClick = useCallback((event: React.MouseEvent) => {
    if (onControl(event)) return;
    const { onDoublePress, flyTo } = latest.current;
    const area = areaUnder(event);
    if (onDoublePress) onDoublePress(event, area);
    else if (area) flyTo(area);
  }, []);

  const roadsFrom = useCallback(
    (id: string | null): Highlight[] => {
      if (!id) return [];
      return edges.flatMap((edge) => {
        if (edge.from !== id && edge.to !== id) return [];
        const a = geometry.nodes.get(edge.from);
        const b = geometry.nodes.get(edge.to);
        if (!a || !b) return [];
        // Drawn outward from the place, whichever end it is.
        const [start, end] = edge.from === id ? [a, b] : [b, a];
        return [
          {
            key: `${id}:${edge.key}`,
            path: roadPath(start, end),
            ride: edge.by !== "walk",
          },
        ];
      });
    },
    [edges, geometry],
  );
  const picked = useMemo(
    () => [...roadsFrom(selectedPlace), ...roads],
    [roadsFrom, selectedPlace, roads],
  );
  const hoverRoads = useMemo(
    () => (hovered !== selectedPlace && !editing ? roadsFrom(hovered) : []),
    [hovered, selectedPlace, editing, roadsFrom],
  );

  const timeLabels = edges.flatMap((edge) => {
    const point = plan.times.get(edge.key);
    if (!point || !inView(point)) return [];
    const called = edge.from === selectedPlace || edge.to === selectedPlace;
    return [{ key: edge.key, point, called, text: formatWay(edge) }];
  });

  // What's drawn, plus what just left it, so leaving can animate.
  const regionsShown = useLingering(
    useMemo(
      () => regions.filter((region) => shown(region.id)),
      [regions, shown],
    ),
    (region) => region.id,
    350,
  );
  const markers = useLingering(
    useMemo(
      () =>
        geometry.order.filter(
          (id) => shown(id) && inView(geometry.nodes.get(id)!),
        ),
      [geometry, shown, inView],
    ),
    (id) => id,
    250,
  );
  const areaLabels = useLingering(
    regions.flatMap((region) => {
      const spot =
        plan.areaNames.get(region.id) ??
        (selectedPlace === region.id
          ? { ...region.top, dx: 0, dy: 0, lines: [nameOf(region.id)] }
          : undefined);
      return spot && inView(spot) ? [{ region, spot }] : [];
    }),
    ({ region }) => region.id,
    300,
  );

  const markerLabel = (id: string, people: readonly P[]) => {
    const name = nameOf(id);
    if (editing) return t("marker.edit", { name });
    return [
      name,
      you && people.some((person) => person.id === you)
        ? t("marker.youAreHere")
        : null,
      people.length
        ? t(homes ? "liveHere" : "marker.countHere", { count: people.length })
        : null,
      talking?.has(id) ? t("marker.peopleTalking") : null,
    ]
      .filter((part) => part !== null)
      .reduce((first, second) => t("marker.join", { first, second }));
  };

  const peek =
    hovered && peeks && !editing ? geometry.nodes.get(hovered) : undefined;
  const peekPeople = peek ? (clusters.get(peek.id) ?? []) : [];
  const peekRoads = useMemo(() => {
    if (!peek) return [];
    return connectionsOf(world, peek.id)
      .flatMap(({ to, ways }) => {
        const way = ways[0];
        return way ? [{ to, way }] : [];
      })
      .sort((a, b) => a.way.minutes - b.way.minutes)
      .map(({ to, way }) => ({
        to,
        name: nameOf(to),
        text: formatWay(way),
      }));
  }, [peek, world, nameOf, formatWay]);
  const inside = peek?.isArea ? (places.children.get(peek.id)?.length ?? 0) : 0;
  const count = peekPeople.length;
  const peekNote = [
    homes
      ? count > 0
        ? t("liveHere", { count })
        : t("placePeek.nobodyLivesHere")
      : count === 0
        ? t("placePeek.nobodyHere")
        : count === 1
          ? (peekPeople[0].shortName ?? peekPeople[0].name.split(/\s+/)[0])
          : t("marker.countHere", { count }),
    inside > 0 ? t("placePeek.placesInside", { count: inside }) : null,
  ].filter((part) => part !== null);

  return (
    <Canvas
      {...props}
      label={t("canvasLabel")}
      zoomOnScroll
      aria-roledescription={t("roleDescription")}
      camera={camera}
      maxZoom={MAX_ZOOM}
      minZoom={MIN_ZOOM}
      positionOf={positionOf}
      zoomMessage={zoomMessage}
      onViewportChange={map.onViewportChange}
      onHoveredChange={onHoveredChange}
      onHome={map.fitAll}
      onPointerDownCapture={onPointerDownCapture}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      className={cx(
        editing ? "cursor-default" : "cursor-grab active:cursor-grabbing",
        className,
      )}
      ground={
        <>
          <MapRegions
            regions={regionsShown}
            selectedId={selectedPlace}
            targetId={editing?.target}
            hoveredId={hovered}
            carried={editing?.carried}
            onDragStart={editing?.onDragStart}
          />
          <MapRoads edges={edges} geometry={geometry} />
          <MapHighlight roads={hoverRoads} tone="hover" />
          <MapHighlight roads={picked} tone="pick" />
          {ground}
        </>
      }
      overlay={overlay}
    >
      {areaLabels.map(({ item: { region, spot }, leaving }) => (
        <AreaLabel
          key={`label:${region.id}`}
          id={region.id}
          name={spot.lines.join("\n")}
          x={spot.x}
          y={spot.y}
          dx={spot.dx}
          dy={spot.dy}
          depth={region.depth}
          leaving={leaving}
          selected={selectedPlace === region.id}
          onSelect={onSelect}
        />
      ))}

      {timeLabels.map(({ key, point, called, text }) => (
        <RoadTime
          key={`time:${key}`}
          x={point.x}
          y={point.y}
          text={text}
          called={called}
        />
      ))}

      {markers.map(({ item: id, leaving }) => {
        const node = geometry.nodes.get(id);
        if (!node) return null;
        const people = clusters.get(id) ?? [];
        // An area's name is on its island, unless there was no room for it.
        const labeled =
          !leaving &&
          (plan.names.has(id) ||
            ((id === hovered || id === selectedPlace) &&
              !plan.areaNames.has(id)));
        return (
          <PlaceMarker
            key={id}
            id={id}
            name={nameOf(id)}
            label={markerLabel(id, people)}
            x={node.x}
            y={node.y}
            leaving={leaving}
            isArea={node.isArea}
            labeled={labeled}
            occupied={people.length > 0}
            playerHere={!!you && people.some((person) => person.id === you)}
            talking={talking?.has(id)}
            selected={selectedPlace === id}
            target={editing?.target === id}
            dragging={editing?.dragging === id}
            onSelect={onSelect}
            onOpen={onOpen}
            onDragStart={editing?.onDragStart}
            onNudge={editing?.onNudge}
          />
        );
      })}

      {!editing
        ? stacks.faces.map(({ person, placeId, ...seat }) => (
            <PersonFace
              key={person.id}
              person={person}
              {...seat}
              label={
                person.id === you
                  ? t("youLabel", { name: person.name })
                  : person.name
              }
              Face={Face}
              isPlayer={person.id === you}
              selected={selectedPerson === person.id}
              onSelect={onSelectPerson}
              placeId={placeId}
              onReach={reach}
              onHover={onHoverPerson}
            />
          ))
        : null}

      {!editing
        ? stacks.counts.map(({ placeId, ...count }) => (
            <CountBubble
              key={`more:${placeId}`}
              {...count}
              placeId={placeId}
              onPress={onSelect}
              onReach={reach}
            />
          ))
        : null}

      {children}

      {peek ? (
        <PlacePeek
          key={`peek:${peek.id}`}
          x={peek.x}
          y={peek.y}
          anchor={peekAnchor(peek, view)}
          name={nameOf(peek.id)}
          path={areaPath(world, peek.id)}
          summary={places.byId.get(peek.id)?.summary ?? ""}
          picture={picture}
          note={
            peekNote.length > 0
              ? peekNote.reduce((presence, inside) =>
                  t("placePeek.summaryJoin", { presence, inside }),
                )
              : undefined
          }
          faces={peekPeople.slice(0, PEEK_PEOPLE).map((person) => (
            <Face key={person.id} person={person} />
          ))}
          roads={peekRoads.slice(0, PEEK_ROADS)}
          moreRoads={Math.max(0, peekRoads.length - PEEK_ROADS)}
          hint={
            you && peekPeople.some((person) => person.id === you)
              ? t("placePeek.youAreHere")
              : peek.isArea && isClosed(reveal, peek.id, zoom)
                ? t("placePeek.clickToLookInside")
                : undefined
          }
        />
      ) : null}
    </Canvas>
  );
}

/** The area under a press. */
function areaUnder(event: React.MouseEvent) {
  for (const el of document.elementsFromPoint(event.clientX, event.clientY)) {
    const id = el.getAttribute("data-region");
    if (id) return id;
  }
  return undefined;
}

/** Over something of the map's own: a control, a marker, a road. */
function onControl(event: React.MouseEvent) {
  const el = event.target as Element;
  return (
    !!el.closest("button, [data-canvas-overlay]") ||
    (!!el.closest("[data-canvas-hold]") && !el.hasAttribute("data-region"))
  );
}

/** The person whose face is hovered, and how to say it changed. */
export function useHoveredPerson() {
  const [hovered, setHovered] = useState<string | null>(null);
  const onHover = useCallback((id: string, on: boolean) => {
    setHovered((current) => (on ? id : current === id ? null : current));
  }, []);
  return [hovered, onHover] as const;
}

/** How far a peek sits from what it's about, and from the screen's edges. */
const PEEK_GAP = 18;
const PEEK_MARGIN = 12;
/** Half a face, plus the gap a peek keeps from it. */
export const FACE_REACH = 14 + 8;

/**
 * Where a peek sits against a point (shifted by `dx`, `dy` screen pixels, as a
 * face is from its place's dot): `gap` to the right, or to the left when that
 * would run off the screen, or over the point when neither fits; level with it,
 * slid up or down to stay on screen.
 */
export function peekAnchor(
  at: Point,
  view: View | null,
  { dx = 0, dy = 0, gap = PEEK_GAP } = {},
): string {
  if (!view) return `${dx + gap}px, calc(${dy}px - 50%)`;
  // The view runs half a screen past each edge.
  const width = ((view.maxX - view.minX) / 2) * view.zoom;
  const height = ((view.maxY - view.minY) / 2) * view.zoom;
  const left = (at.x - view.cx) * view.zoom + width / 2 + dx;
  const top = (at.y - view.cy) * view.zoom + height / 2;
  // Right if it fits, else left; on a map too narrow for either, as far over
  // as it fits.
  const x =
    left + gap + PEEK_WIDTH + PEEK_MARGIN <= width
      ? `${dx + gap}px`
      : left - gap - PEEK_WIDTH - PEEK_MARGIN >= 0
        ? `calc(${dx - gap}px - 100%)`
        : `${Math.max(PEEK_MARGIN, Math.min(left - PEEK_WIDTH / 2, width - PEEK_MARGIN - PEEK_WIDTH)) - (left - dx)}px`;
  const y = `clamp(${PEEK_MARGIN - top}px, calc(${dy}px - 50%), calc(${height - PEEK_MARGIN - top}px - 100%))`;
  return `${x}, ${y}`;
}
