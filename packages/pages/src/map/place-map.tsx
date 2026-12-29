"use client";

import { ChevronRightIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { LookingAt, MapControls, PlanePicker } from "./hud";
import { computeMapGeometry, coordinatesOf } from "./layout";
import {
  FACE_REACH,
  MapCanvas,
  peekAnchor,
  useHoveredPerson,
} from "./map-canvas";
import { PersonPeek, PlainFace, type MapPerson } from "./marker";
import {
  buildPlaceIndex,
  countPerPlane,
  placeName,
  placesOnPlane,
  planesBySize,
  planesOf,
  type MapPlace,
} from "./places";
import { useMapView } from "./use-map-view";
import { isClosed } from "./view";

/** Someone who lives in the world, for a map with nobody walking on it. */
export interface MapResident extends MapPerson {
  readonly homeId: string;
  readonly summary: string;
  readonly group?: string | undefined;
}

/**
 * A world's map to look around: its places and roads, with everyone at home.
 * Pressing a closed area flies into it; a place or a face opens its page.
 */
export function PlaceMap({
  places: list,
  residents,
  pictureOf,
  startAt,
  onOpenPlace,
  onOpenPerson,
  className,
}: {
  places: readonly MapPlace[];
  /** Who a stack of faces shows first comes first. */
  residents: readonly MapResident[];
  pictureOf: (id: string) => string | undefined;
  /** The place to fly to once it's drawn. */
  startAt?: string | undefined;
  onOpenPlace: (id: string) => void;
  onOpenPerson: (id: string) => void;
  className?: string;
}) {
  const t = useTranslations("pages.map");
  const world = useMemo(() => buildPlaceIndex(list), [list]);
  const planes = useMemo(() => planesOf(world), [world]);
  const planeList = useMemo(() => planesBySize(planes), [planes]);
  const [plane, setPlane] = useState(
    () => (startAt ? planes.get(startAt) : undefined) ?? planeList[0] ?? "",
  );
  const places = useMemo(
    () => placesOnPlane(world, planes, plane),
    [world, planes, plane],
  );
  const geometry = useMemo(
    () => computeMapGeometry(places, coordinatesOf(places)),
    [places],
  );
  const nameOf = useCallback((id: string) => placeName(world, id), [world]);

  const people = useMemo(
    () =>
      new Map(residents.map((person, rank) => [person.id, { person, rank }])),
    [residents],
  );
  const personOf = useCallback(
    (id: string) => people.get(id)?.person,
    [people],
  );
  const compare = useCallback(
    (a: MapResident, b: MapResident) =>
      people.get(a.id)!.rank - people.get(b.id)!.rank,
    [people],
  );
  const peopleAt = useMemo(() => {
    const at = new Map<string, string[]>();
    for (const { id, homeId } of residents) {
      const here = at.get(homeId);
      if (here) here.push(id);
      else at.set(homeId, [id]);
    }
    return at;
  }, [residents]);
  const perPlane = useMemo(
    () => countPerPlane(peopleAt, planes),
    [peopleAt, planes],
  );

  const [hovered, setHovered] = useState<string | null>(null);
  const [hoveredPerson, onHoverPerson] = useHoveredPerson();
  const [selected, setSelected] = useState(
    startAt && world.byId.has(startAt) ? startAt : null,
  );
  const map = useMapView({
    places,
    plane,
    geometry,
    nameOf,
    peopleAt,
    personOf,
    compare,
    pinned: [selected],
    selected,
    pickedPerson: null,
    namesFirst: true,
  });

  const { camera, fitAll, flyTo, ready, reveal, stacks, trail, view, zoom } =
    map;
  const started = useRef(false);
  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    if (selected) flyTo(selected);
  }, [ready, selected, flyTo]);

  const onSelectPlace = (id: string) => {
    // An area pressed again is opened, whether or not its inside found room.
    if (
      geometry.nodes.get(id)?.isArea &&
      id !== selected &&
      isClosed(reveal, id, zoom)
    ) {
      setSelected(id);
      flyTo(id);
    } else {
      onOpenPlace(id);
    }
  };
  // The selected place stays where it is on screen, not the screen's middle.
  const zoomBy = (factor: number) => {
    const node = selected ? geometry.nodes.get(selected) : undefined;
    const seen = camera.current?.viewport.visible();
    const isSeen =
      node &&
      seen &&
      node.x > seen.left &&
      node.x < seen.right &&
      node.y > seen.top &&
      node.y < seen.bottom;
    camera.current?.zoomBy(factor, isSeen ? node : undefined);
  };
  const face = stacks.faces.find(({ person }) => person.id === hoveredPerson);
  return (
    <MapCanvas
      map={map}
      world={world}
      homes
      Face={PlainFace}
      picture={hovered ? pictureOf(hovered) : undefined}
      hovered={hovered}
      onHoveredChange={setHovered}
      onHoverPerson={onHoverPerson}
      selectedPlace={selected}
      peeks={!face}
      onSelectPlace={onSelectPlace}
      onSelectPerson={onOpenPerson}
      onPressGround={() => setSelected(null)}
      className={className}
      overlay={
        <>
          <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-col items-start gap-2 *:pointer-events-auto">
            {planeList.length > 1 ? (
              <PlanePicker
                planes={planeList}
                plane={plane}
                people={perPlane}
                onPlaneChange={(next) => {
                  setSelected(null);
                  setPlane(next);
                }}
              />
            ) : null}
            <LookingAt trail={trail} />
            {selected ? (
              <button
                type="button"
                onClick={() => onOpenPlace(selected)}
                className="flex max-w-full min-w-0 items-center gap-1 rounded-full ui-raised py-1.5 ps-3.5 pe-2.5 text-xs font-bold text-ui-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary pointer-coarse:py-3"
              >
                <span className="truncate">
                  {t("openPlace", { place: nameOf(selected) })}
                </span>
                <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
              </button>
            ) : null}
          </div>
          <MapControls
            onZoomIn={() => zoomBy(1.5)}
            onZoomOut={() => zoomBy(1 / 1.5)}
            onFit={() => fitAll()}
          />
        </>
      }
    >
      {face ? (
        <PersonPeek
          x={face.x}
          y={face.y}
          anchor={peekAnchor(face, view, {
            dx: face.dx,
            dy: face.dy + 14,
            gap: FACE_REACH,
          })}
          face={<PlainFace person={face.person} size="md" />}
          name={face.person.name}
          group={face.person.group}
          summary={face.person.summary}
          where={t("livesAt", { place: nameOf(face.person.homeId) })}
        />
      ) : null}
    </MapCanvas>
  );
}
