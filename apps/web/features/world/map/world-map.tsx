"use client";

import type { CharacterSummary, Place } from "@kazusa/client";
import { useQueryState } from "nuqs";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslations } from "use-intl";
import { toast } from "@/ui/toast";
import { useSWRConfig } from "swr";
import { useAccess } from "@/hooks/use-access";
import { useCharacters } from "@/hooks/use-characters";
import { useBackdrop } from "@/hooks/use-scene";
import { useSimNow } from "@/hooks/use-clock";
import {
  useLocationRecord,
  useOccupancy,
  usePlayer,
} from "@/hooks/use-location";
import { useSelection } from "@/hooks/use-selection";
import { useUiStore } from "@/lib/state/ui-store";
import { useShowOnMapAsks } from "./show-on-map";
import { useLiveStore } from "@/lib/live/state";
import {
  FACE_REACH,
  LookingAt,
  MAP_SCALE,
  MapCanvas,
  MapControls,
  PlanePicker,
  buildPlaceIndex,
  computeMapGeometry,
  coordinatesOf,
  countPerPlane,
  freeSpot,
  isClosed,
  peekAnchor,
  placeName,
  placesOnPlane,
  planesBySize,
  planesOf,
  roadPath,
  shiftPlace,
  useHoveredPerson,
  useMapView,
  ancestors,
  type Highlight,
  type MapGeometry,
  type PlaceIndex,
  type Point,
} from "@kazusa/pages/map";
import {
  positionAt,
  routeStops,
  travelerPoint,
} from "@/lib/location/positions";
import {
  applyDraft,
  createPlace,
  descendants,
  draftId,
  freshName,
  moveInto,
  pairKey,
  positionsAfter,
  removePlace,
  renamePlace,
  roadsOf,
  setEntry,
  setRoad,
  toEdit,
} from "@/lib/location/map-edit";
import {
  commitEdit,
  pickInEditor,
  redoEdit,
  seedPositions,
  setSaving,
  startEditing,
  stopEditing,
  undoEdit,
  useEditSteps,
  useMapEditStore,
} from "@/lib/state/map-edit-store";
import { usePageLookup } from "@/hooks/use-wiki";
import { AlertDialog, AlertPanel } from "@/ui/dialog";
import { usePageTarget } from "../../wiki/links";
import {
  PLACES_KEY,
  isLocationsKey,
  savePlaceEdit,
} from "@/lib/source/location/http";
import { useFormatters } from "@/lib/i18n/format";
import { serializeEntityRef } from "@/lib/state/entity-ref";
import { useWatchlist } from "@/lib/state/preferences-store";
import { markQuietSelection } from "@/lib/state/ui-store";
import { worldParsers } from "../world-state";
import {
  DropHint,
  EditBar,
  EditButton,
  RoadDraft,
  RoadHandle,
  RoadHits,
  useEditLabels,
} from "./map-editor";
import { MapEditCard, type MapEditActions } from "./map-edit-card";
import { LiveFace, LivePersonPeek, Traveler } from "./live-person";
import { trackPointer } from "./track-pointer";
import { together, useTalks } from "../talks";

/** Beyond this many on the road at once, only those you'd look for are drawn. */
const MAX_TRAVELERS = 40;

/**
 * The world as a living atlas: areas as islands inside islands, roads between
 * places, and everyone where they are, moving as the clock runs. Positions on
 * it mean nothing to the simulation; they're only where things are drawn.
 */
export function WorldMap({
  places: served,
  members,
  focusPlaceId,
}: {
  places: PlaceIndex<Place>;
  /** Whose faces show. The player always does. */
  members: readonly CharacterSummary[];
  /** Fly here when it changes, and start here. */
  focusPlaceId: string | undefined;
}) {
  const t = useTranslations("world.map");
  const fmt = useFormatters();
  const editLabel = useEditLabels();
  const { byId } = useCharacters();
  const { mutate } = useSWRConfig();
  const talks = useTalks();
  // Keyed by the places alone: a typing event changes the talks, not where.
  // Only talks between people: the map stays about who is together.
  const talkingKey = [...talks]
    .filter(([, list]) => list.some(together))
    .map(([placeId]) => placeId)
    .sort()
    .join("\n");
  const talking = useMemo(
    () => new Set(talkingKey ? talkingKey.split("\n") : []),
    [talkingKey],
  );
  const [planeParam, setPlane] = useQueryState(
    "world.plane",
    worldParsers["world.plane"],
  );
  const player = usePlayer();
  const { canManage } = useAccess();
  const [selection, select] = useSelection();
  const watchlist = useWatchlist();
  const locations = useLiveStore((state) => state.locations);
  const now = useSimNow();

  const [hovered, setHovered] = useState<string | null>(null);
  const [hoveredPerson, hoverPerson] = useHoveredPerson();
  const [dragging, setDragging] = useState<string | null>(null);
  // Editing, the map drawn is the draft over the map as served.
  const editing = useMapEditStore((state) => state.editing) && canManage;
  const committed = useMapEditStore((state) => state.committed);
  const editPick = useMapEditStore((state) => state.pick);
  const seed = useMapEditStore((state) => state.seed);
  const saving = useMapEditStore((state) => state.saving);
  const world = useMemo(
    () =>
      editing
        ? buildPlaceIndex(
            applyDraft(served.places, {
              ...committed,
              positions: { ...seed, ...committed.positions },
            }),
          )
        : served,
    [editing, served, committed, seed],
  );
  const roadIndex = useMemo(() => roadsOf(world.places), [world]);

  // Each plane is its own map; a place being looked at picks the plane.
  const planes = useMemo(() => planesOf(world), [world]);
  const planeList = useMemo(() => planesBySize(planes), [planes]);
  const focusPlane = focusPlaceId ? planes.get(focusPlaceId) : undefined;
  const playerPlane = player.placeId ? planes.get(player.placeId) : undefined;
  const plane =
    planeParam !== null && planeList.includes(planeParam)
      ? planeParam
      : (focusPlane ?? playerPlane ?? planeList[0] ?? "");
  const places = useMemo(
    () => placesOnPlane(world, planes, plane),
    [world, planes, plane],
  );

  const stored = useMemo(() => coordinatesOf(places), [places]);
  // Mid-drag, the map as letting go now would leave it: what's dragged where
  // the pointer is, in the area it would go into, that area grown to hold it.
  const [lift, setLift] = useState<{
    readonly id: string;
    readonly inside: ReadonlySet<string>;
    readonly start: MapGeometry;
    readonly dx: number;
    readonly dy: number;
    readonly into: string | null;
  } | null>(null);
  const settled = useMemo(
    () => computeMapGeometry(places, stored),
    [places, stored],
  );
  const geometry = useMemo(() => {
    if (!lift) return settled;
    const { id, into, start, dx, dy } = lift;
    return computeMapGeometry(
      buildPlaceIndex(
        places.places.map((place) => {
          if (place.id !== id) return place;
          const { parent: _parent, ...rest } = place;
          return into ? { ...rest, parent: into } : rest;
        }),
      ),
      {
        ...start.coordinates,
        ...shiftPlace(
          start,
          start.coordinates,
          id,
          dx / MAP_SCALE,
          dy / MAP_SCALE,
        ),
      },
    );
  }, [lift, settled, places]);

  // Editing, what's picked in the editor is the place called out.
  const selectedPlace = editing
    ? editPick?.kind === "place"
      ? editPick.id
      : null
    : selection?.kind === "place"
      ? selection.id
      : null;
  const selectedCharacter =
    selection?.kind === "character" ? selection.id : null;
  // Whoever and wherever the details panel holds stay pinned while its tabs
  // switch between them, so faces don't regroup and the camera stays put.
  const openTabs = useUiStore((state) => state.inspectorTabs);
  const onYou = useUiStore((state) => state.inspectorTab === "you");
  const pickedCharacter =
    (onYou ? openTabs.character : undefined) ??
    selectedCharacter ??
    openTabs.character ??
    null;
  const pinnedPlace = selectedPlace ?? openTabs.place ?? null;

  // Everyone drawn: the folder, plus the player wherever they are.
  const shownIds = useMemo(() => {
    const ids = new Set(members.map((member) => member.id));
    if (player.id) ids.add(player.id);
    return [...ids];
  }, [members, player.id]);
  const occupied = useOccupancy(shownIds);
  const perPlane = useMemo(
    () => countPerPlane(occupied.at, planes),
    [occupied, planes],
  );

  // From the whole world: a road can lead to a place on another plane.
  const nameOf = useCallback((id: string) => placeName(world, id), [world]);
  // Whoever is picked stands at their own place, whatever the room.
  const pickedRecord = useLocationRecord(pickedCharacter ?? undefined);
  const pickedPlace =
    pickedRecord && positionAt(pickedRecord, now).kind === "at"
      ? (positionAt(pickedRecord, now) as { placeId: string }).placeId
      : undefined;

  // What the editor has picked always shows, however far out.
  // So do places made in this edit: hidden by the zoom, they'd seem lost.
  const editPinned = !editing
    ? []
    : [
        ...Object.keys(committed.created),
        // What's dragged stays drawn, whatever a zoom mid-drag would hide.
        ...(lift ? [lift.id] : []),
        ...(editPick?.kind === "place"
          ? [editPick.id]
          : editPick?.kind === "road"
            ? [editPick.a, editPick.b]
            : []),
      ];

  const watched = useMemo(() => new Set(watchlist), [watchlist]);
  const personOf = useCallback((id: string) => byId.get(id), [byId]);
  // A stack's order doesn't follow the selection, so picking a face never shuffles it.
  const rank = useCallback(
    (person: CharacterSummary) =>
      person.id === player.id ? 0 : watched.has(person.id) ? 1 : 2,
    [player.id, watched],
  );
  const compare = useCallback(
    (a: CharacterSummary, b: CharacterSummary) =>
      rank(a) - rank(b) || a.name.localeCompare(b.name),
    [rank],
  );

  const map = useMapView({
    places,
    plane,
    geometry,
    // Mid-drag, what shows stays what showed when it was picked up: the dragged
    // place would otherwise claim the room of whatever it passes over.
    held: lift?.start,
    nameOf,
    peopleAt: occupied.at,
    personOf,
    compare,
    pinned: [pinnedPlace, pickedPlace, ...editPinned],
    selected: selectedPlace,
    pickedPerson: pickedCharacter,
  });
  const {
    camera,
    edges,
    fitAll,
    flyTo,
    leaveWhole,
    ready,
    reveal,
    shown,
    stacks,
    thresholds,
    trail,
    view,
    zoom,
  } = map;

  // Auto-arrange moves everything: frame it once it's drawn.
  const refit = useRef(false);
  useEffect(() => {
    if (!refit.current) return;
    refit.current = false;
    fitAll();
  }, [geometry, fitAll]);

  // Each place asked for gets one flight, once its plane is showing and it's
  // on the map, and another each time "On the map" is pressed for it; asking
  // for none shows the whole plane.
  const asks = useShowOnMapAsks();
  const handled = useRef<string | undefined>(undefined);
  useEffect(() => {
    const ask = focusPlaceId ? `${focusPlaceId}#${asks}` : undefined;
    if (!ready || handled.current === ask) return;
    if (!focusPlaceId) {
      handled.current = undefined;
      fitAll();
      return;
    }
    const on = planes.get(focusPlaceId);
    if (on === undefined) return;
    if (on !== plane) {
      void setPlane(on, { history: "replace" });
      return;
    }
    if (!geometry.nodes.has(focusPlaceId)) return;
    handled.current = ask;
    flyTo(focusPlaceId);
  }, [
    ready,
    focusPlaceId,
    asks,
    planes,
    plane,
    geometry,
    flyTo,
    fitAll,
    setPlane,
  ]);

  /*
   * Picking someone, on the map or in the list beside it, shows where they are:
   * a glide when they're already on screen, a flight when they aren't, close
   * enough that their own place shows, onto their plane if it's another.
   */
  const shownPerson = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || pickedCharacter === shownPerson.current) return;
    if (!pickedCharacter) {
      shownPerson.current = null;
      return;
    }
    const record = locations.get(pickedCharacter);
    const api = camera.current;
    if (!record || !api) return;
    const position = positionAt(record, now);
    const placeId = position.kind === "at" ? position.placeId : position.next;
    const on = planes.get(placeId);
    if (on === undefined) {
      shownPerson.current = pickedCharacter;
      return;
    }
    if (on !== plane) {
      void setPlane(on, { history: "replace" });
      return;
    }
    const point =
      position.kind === "at"
        ? geometry.nodes.get(placeId)
        : travelerPoint(record, now, geometry);
    if (!point) return;
    shownPerson.current = pickedCharacter;
    const current = api.viewport.get().zoom;
    // Past where their place appears, so its name and faces have room.
    const needed =
      position.kind === "at"
        ? Math.min((thresholds.get(placeId) ?? 0) * 1.8, 1.6)
        : 0;
    const spot = {
      left: point.x,
      top: point.y,
      right: point.x,
      bottom: point.y,
    };
    const seen = api.viewport.visible();
    const onScreen =
      point.x > seen.left &&
      point.x < seen.right &&
      point.y > seen.top &&
      point.y < seen.bottom;
    leaveWhole();
    if (onScreen && current >= needed) {
      api.reveal(spot, 96);
    } else {
      const zoom = Math.max(current, needed);
      api.flyTo(spot, { minZoom: zoom, maxZoom: zoom });
    }
  }, [
    ready,
    pickedCharacter,
    locations,
    now,
    planes,
    plane,
    setPlane,
    camera,
    geometry,
    leaveWhole,
    thresholds,
  ]);

  // A closed area opens first, quietly; its details come with the click after.
  const onSelect = (id: string) => {
    if (editing) {
      pickInEditor({ kind: "place", id });
      return;
    }
    const ref = { kind: "place", id } as const;
    if (isClosed(reveal, id, zoom)) {
      markQuietSelection(serializeEntityRef(ref));
      flyTo(id);
    }
    void select(ref);
  };
  const onSelectCharacter = useCallback(
    (id: string) => void select({ kind: "character", id }),
    [select],
  );

  /*
   * Editing. Dragging carries a place and everything inside it, and the map
   * shows what letting go would do; let go on another area (or right on a
   * place) and it goes inside that one. The handle beside a picked place draws
   * a road to wherever it's let go.
   */
  const latest = useRef({
    geometry,
    committed,
    world,
    places,
    served,
    roadIndex,
    editLabel,
    t,
  });
  // After commit, so a gesture starts from the markers on screen.
  useLayoutEffect(() => {
    latest.current = {
      geometry,
      committed,
      world,
      places,
      served,
      roadIndex,
      editLabel,
      t,
    };
  });
  // The gesture under way, so a second finger can't start another and Escape
  // or Cancel can end it.
  const gesture = useRef<{ readonly stop: (keep: boolean) => void } | null>(
    null,
  );
  const [dropHint, setDropHint] = useState<{
    left: number;
    top: number;
    text: string;
  } | null>(null);
  // What a drop would go into, or a drawn road would reach.
  const [target, setTarget] = useState<string | null>(null);
  const [roadEnd, setRoadEnd] = useState<Point | null>(null);

  const surfaceAt = useCallback(
    (clientX: number, clientY: number) => {
      const api = camera.current;
      const rect = api?.surface()?.getBoundingClientRect();
      if (!api || !rect) return undefined;
      const { x, y, zoom } = api.viewport.get();
      const left = clientX - rect.left;
      const top = clientY - rect.top;
      return { left, top, x: (left - x) / zoom, y: (top - y) / zoom };
    },
    [camera],
  );

  const onDragStart = useCallback(
    (id: string, event: React.PointerEvent<Element>) => {
      if (event.button !== 0 || gesture.current) return;
      event.stopPropagation();
      if (useMapEditStore.getState().saving) return;
      const { geometry: start, places: index } = latest.current;
      const pointer = { x: event.clientX, y: event.clientY };
      // Measured on the map, so a zoom or pan mid-drag keeps it under the pointer.
      const grabbed = surfaceAt(event.clientX, event.clientY);
      const inside = new Set([id, ...descendants(index, id)]);
      const parentNow = start.nodes.get(id)?.parent ?? null;
      // Its own area and those around it: dropping on them is moving within.
      const above = new Set<string>();
      for (
        let at: string | undefined = parentNow ?? undefined;
        at !== undefined;
        at = start.nodes.get(at)?.parent
      )
        above.add(at);
      let into = parentNow;
      let moved = false;
      let shift = { x: 0, y: 0 };
      gesture.current = {
        stop: trackPointer(event, {
          move: (event) => {
            const at = surfaceAt(event.clientX, event.clientY);
            if (!at || !grabbed) return;
            if (
              !moved &&
              Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) <
                3
            )
              return;
            if (!moved) setDragging(id);
            moved = true;
            shift = { x: at.x - grabbed.x, y: at.y - grabbed.y };
            into = dropInto(
              event.clientX,
              event.clientY,
              inside,
              above,
              parentNow,
            );
            setLift({ id, inside, start, dx: shift.x, dy: shift.y, into });
            const changes = into !== parentNow;
            setTarget(changes ? into : null);
            setDropHint(
              changes && into
                ? {
                    left: at.left,
                    top: at.top,
                    text: latest.current.t("editor.dropInto", {
                      area: placeName(latest.current.world, into),
                    }),
                  }
                : null,
            );
          },
          stop: (keep) => {
            gesture.current = null;
            setDragging(null);
            setLift(null);
            setTarget(null);
            setDropHint(null);
            if (!keep || !moved) return;
            const {
              served: base,
              world: now,
              editLabel: labels,
            } = latest.current;
            const name = placeName(now, id);
            // Onto the draft as it is now, an undo made mid-drag included.
            const draft = useMapEditStore.getState().committed;
            // Where it was let go, as the preview showed.
            const positions = {
              ...draft.positions,
              ...shiftPlace(
                start,
                start.coordinates,
                id,
                shift.x / MAP_SCALE,
                shift.y / MAP_SCALE,
              ),
            };
            if (into === parentNow) {
              // Within its area, which grows to hold it; nothing else moves.
              commitEdit({ ...draft, positions }, labels.move(name), {
                pick: { kind: "place", id },
              });
              return;
            }
            commitEdit(
              moveInto(
                { ...draft, positions },
                buildPlaceIndex(
                  applyDraft(base.places, { ...draft, positions }),
                ),
                id,
                into,
                positions[id],
              ),
              labels.into(name, into ? placeName(now, into) : undefined),
              { pick: { kind: "place", id } },
            );
          },
        }),
      };
    },
    [surfaceAt],
  );
  const onNudge = useCallback((id: string, dx: number, dy: number) => {
    const {
      geometry: start,
      committed: from,
      world: now,
      editLabel: labels,
    } = latest.current;
    const shifted = shiftPlace(
      start,
      start.coordinates,
      id,
      dx / MAP_SCALE,
      dy / MAP_SCALE,
    );
    commitEdit(
      {
        ...from,
        positions: {
          ...from.positions,
          ...shifted,
        },
      },
      labels.move(placeName(now, id)),
      { run: `nudge:${id}` },
    );
  }, []);

  const onRoadHandleDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || gesture.current || saving) return;
    if (editPick?.kind !== "place") return;
    event.stopPropagation();
    const from = editPick.id;
    const pointer = { x: event.clientX, y: event.clientY };
    let moved = false;
    let over: string | undefined;
    gesture.current = {
      stop: trackPointer(event, {
        move: (event) => {
          if (
            !moved &&
            Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 4
          )
            return;
          moved = true;
          const at = surfaceAt(event.clientX, event.clientY);
          over = placeUnder(event.clientX, event.clientY, from);
          const node = over
            ? latest.current.geometry.nodes.get(over)
            : undefined;
          setTarget(over ?? null);
          setRoadEnd(
            node ? { x: node.x, y: node.y } : at ? { x: at.x, y: at.y } : null,
          );
          setDropHint(
            over && at
              ? {
                  left: at.left,
                  top: at.top,
                  text: latest.current.t("editor.roadTo", {
                    place: placeName(latest.current.world, over),
                  }),
                }
              : null,
          );
        },
        stop: (keep) => {
          gesture.current = null;
          setTarget(null);
          setRoadEnd(null);
          setDropHint(null);
          if (!keep) return;
          // A press, not a drag: pick the far end from a list instead.
          if (!moved) pickInEditor({ kind: "place", id: from, focus: "road" });
          else if (over) addRoad(from, over);
        },
      }),
    };
  };

  const pageLookup = usePageLookup();
  const taken = useCallback(
    (id: string) => pageLookup(id)?.id === id,
    [pageLookup],
  );
  // What Save would write, worked out once per edit rather than per frame.
  const pending = useMemo(() => {
    if (!editing) return undefined;
    const after = positionsAfter(served.places, committed, seed);
    return toEdit(
      served.places,
      committed,
      after.positions,
      taken,
      after.moved,
    );
  }, [editing, served, committed, seed, taken]);
  // Places with no position of their own are laid out around the rest, and
  // would shift as the map changes: each is held where it was first drawn.
  useEffect(() => {
    if (!editing) return;
    const onPlane = placesOnPlane(served, planesOf(served), plane);
    const unplaced = onPlane.places.filter(
      (place) => !place.map && !(place.id in seed),
    );
    if (unplaced.length === 0) return;
    const drawn = computeMapGeometry(
      onPlane,
      coordinatesOf(onPlane),
    ).coordinates;
    seedPositions(
      Object.fromEntries(unplaced.map(({ id }) => [id, drawn[id]])),
    );
  }, [editing, served, plane, seed]);
  const changes = pending?.changes ?? 0;
  const steps = useEditSteps();
  const pageTarget = usePageTarget();
  const [asking, setAsking] = useState<"save" | "discard" | null>(null);

  const nameIn = (id: string) => placeName(world, id);
  const servedById = served.byId;
  const pickPlace = (id: string, focus?: "name" | "road") =>
    pickInEditor({ kind: "place", id, ...(focus ? { focus } : {}) });
  // Reads the newest draft: a road drawn by dragging lands after any undo
  // made while drawing it.
  const addRoad = (from: string, to: string) => {
    const { roadIndex: roads, world: now } = latest.current;
    if (roads.has(pairKey(from, to))) {
      pickInEditor({ kind: "road", a: from, b: to });
      return;
    }
    commitEdit(
      setRoad(useMapEditStore.getState().committed, from, to, {
        ways: [{ by: "walk", minutes: 10 }],
      }),
      editLabel.road(placeName(now, from), placeName(now, to)),
      { pick: { kind: "road", a: from, b: to, focus: "minutes" } },
    );
  };
  const addPlaceAt = (near: Point, parent: string | undefined) => {
    const id = draftId((nextDraftPlace += 1));
    const name = freshName(world, t("editor.newPlaceName"));
    const at = freeSpot(geometry, parent, near);
    commitEdit(
      createPlace(committed, {
        id,
        name,
        parent,
        at: { x: at.x / MAP_SCALE, y: at.y / MAP_SCALE },
        plane,
      }),
      editLabel.add(name),
      { pick: { kind: "place", id, focus: "name" } },
    );
  };
  // In the middle of the screen, inside the deepest area open there.
  const addPlaceInView = () => {
    const seen = camera.current?.viewport.visible();
    if (!seen) return;
    const middle = {
      x: (seen.left + seen.right) / 2,
      y: (seen.top + seen.bottom) / 2,
    };
    let parent: string | undefined;
    let depth = -1;
    for (const node of geometry.nodes.values()) {
      if (
        !node.isArea ||
        node.depth <= depth ||
        isClosed(reveal, node.id, zoom)
      )
        continue;
      if (Math.hypot(node.x - middle.x, node.y - middle.y) > node.radius)
        continue;
      parent = node.id;
      depth = node.depth;
    }
    addPlaceAt(middle, parent);
  };
  const removePicked = () => {
    if (editPick?.kind === "place" && world.byId.has(editPick.id)) {
      commitEdit(
        removePlace(
          committed,
          world,
          editPick.id,
          (id) => geometry.coordinates[id],
        ),
        editLabel.remove(nameIn(editPick.id)),
        { pick: null },
      );
    } else if (
      editPick?.kind === "road" &&
      roadIndex.has(pairKey(editPick.a, editPick.b))
    ) {
      commitEdit(
        setRoad(committed, editPick.a, editPick.b, null),
        editLabel.noRoad(nameIn(editPick.a), nameIn(editPick.b)),
        { pick: null },
      );
    }
  };
  // Inside another area, next to its open space, everything in it along.
  const putInto = (id: string, parent: string | null) => {
    let next = committed;
    const node = parent ? geometry.nodes.get(parent) : undefined;
    const at = geometry.coordinates[id];
    const self = geometry.nodes.get(id);
    // A place on its own fits a free spot; an area, with all inside it, lands
    // on the new one's open space and pushes its way out.
    const spot =
      node && self && !self.isArea ? freeSpot(geometry, parent!, node) : node;
    if (spot && at) {
      const dx = spot.x / MAP_SCALE - at.x;
      const dy = spot.y / MAP_SCALE - at.y;
      next = {
        ...next,
        positions: {
          ...next.positions,
          ...shiftPlace(geometry, geometry.coordinates, id, dx, dy),
        },
      };
    }
    commitEdit(
      moveInto(next, world, id, parent, at),
      editLabel.into(nameIn(id), parent ? nameIn(parent) : undefined),
    );
  };
  const arrangeInside = (id: string) => {
    const inside = descendants(places, id);
    const kept = Object.fromEntries(
      Object.entries(geometry.coordinates).filter(([key]) => !inside.has(key)),
    );
    const solved = computeMapGeometry(places, kept).coordinates;
    commitEdit(
      {
        ...committed,
        positions: {
          ...committed.positions,
          ...Object.fromEntries([...inside].map((key) => [key, solved[key]])),
        },
      },
      editLabel.arrangeInside(nameIn(id)),
    );
  };
  const autoArrange = () => {
    // Solved as if no page had a position, then held as the draft until saved.
    commitEdit(
      {
        ...committed,
        positions: {
          ...committed.positions,
          ...computeMapGeometry(places, {}).coordinates,
        },
      },
      editLabel.arrangeMap,
    );
    refit.current = true;
  };
  const send = async () => {
    if (!pending || useMapEditStore.getState().saving) return;
    setAsking(null);
    setSaving(true);
    // Only this session's editor is this save's to close or unlock.
    const session = useMapEditStore.getState().session;
    const mine = () => useMapEditStore.getState().session === session;
    try {
      const result = await savePlaceEdit(pending.edit);
      await mutate([PLACES_KEY]);
      void mutate(isLocationsKey);
      if (mine()) stopEditing();
      const moved = result.relocated.length;
      const relocatedText = moved
        ? t("editor.saveRelocated", { count: moved })
        : "";
      const skippedText = result.skipped.length
        ? t("editor.saveSkipped", { places: fmt.list(result.skipped) })
        : "";
      toast.success(t("editor.saveSuccess"), {
        description:
          relocatedText && skippedText
            ? t("editor.saveDescriptionBoth", {
                relocated: relocatedText,
                skipped: skippedText,
              })
            : relocatedText || skippedText || undefined,
      });
    } catch (error) {
      if (mine()) setSaving(false);
      toast.error(t("editor.saveError"), {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };
  const save = async () => {
    if (!pending || pending.writes === 0 || saving || gesture.current) return;
    if (pending.edit.remove.length > 0) {
      setAsking("save");
      return;
    }
    await send();
  };
  const cancel = () => {
    if (saving) return;
    gesture.current?.stop(false);
    if (pending?.writes) setAsking("discard");
    else stopEditing();
  };

  const keys = useRef({
    save,
    removePicked,
    addPlaceInView,
    pick: editPick,
    asking,
  });
  useLayoutEffect(() => {
    keys.current = {
      save,
      removePicked,
      addPlaceInView,
      pick: editPick,
      asking,
    };
  });
  useEffect(() => {
    if (!editing) return;
    const onKey = (event: KeyboardEvent) => {
      const { save, removePicked, addPlaceInView, pick, asking } = keys.current;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      // A save under way holds the draft still: nothing here would land.
      if (useMapEditStore.getState().saving) return;
      if (mod && key === "s") {
        event.preventDefault();
        if (!asking) void save();
        return;
      }
      if (event.key === "Escape" && gesture.current) {
        event.preventDefault();
        gesture.current.stop(false);
        return;
      }
      const at = event.target as Element | null;
      if (
        at?.closest?.(
          "input, textarea, select, [contenteditable], [role=dialog], [role=alertdialog]",
        )
      )
        return;
      // Mid-drag, the drag's own Escape is the way back.
      if (gesture.current) return;
      if (mod && key === "z") {
        event.preventDefault();
        if (event.shiftKey) redoEdit();
        else undoEdit();
        return;
      }
      if (mod && key === "y") {
        event.preventDefault();
        redoEdit();
        return;
      }
      if (mod || event.altKey) return;
      if ((event.key === "Delete" || event.key === "Backspace") && pick) {
        event.preventDefault();
        removePicked();
      } else if (key === "n") {
        event.preventDefault();
        addPlaceInView();
      } else if (event.key === "Escape" && pick) {
        pickInEditor(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing]);
  // A place picked elsewhere while editing (search, the list beside the map)
  // is the one to edit: shown, and open in the editor's card rather than the
  // details panel, which would leave the map no room.
  const pickedOutside = selection?.kind === "place" ? selection.id : null;
  const outside = useRef({ flyTo, select });
  useLayoutEffect(() => {
    outside.current = { flyTo, select };
  });
  // Picked from afar, it's flown to once the card is up, not glided to.
  const flyNext = useRef<string | null>(null);
  useEffect(() => {
    if (!editing || !pickedOutside) return;
    flyNext.current = pickedOutside;
    pickInEditor({ kind: "place", id: pickedOutside });
    void outside.current.select(null);
  }, [editing, pickedOutside]);

  // The editor's card covers the map's right side: flights to a place and
  // picks keep it out from under the card.
  const cardRef = useRef<HTMLDivElement | null>(null);
  // A pick whose place or road an undo took away is dropped, card and all.
  const pickAlive =
    editPick?.kind === "place"
      ? world.byId.has(editPick.id)
      : editPick?.kind === "road"
        ? roadIndex.has(pairKey(editPick.a, editPick.b))
        : false;
  useEffect(() => {
    if (editing && editPick && !pickAlive) pickInEditor(null);
  }, [editing, editPick, pickAlive]);
  const hasCard = editing && pickAlive;
  useEffect(() => {
    const api = camera.current;
    const card = cardRef.current;
    const surface = api?.surface();
    if (!api || !hasCard || !card || !surface) {
      api?.cover(0);
      return;
    }
    const measure = () =>
      api.cover(
        surface.getBoundingClientRect().right -
          card.getBoundingClientRect().left +
          8,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    observer.observe(surface);
    return () => {
      observer.disconnect();
      api.cover(0);
    };
  }, [camera, hasCard]);
  // A pick the card would hide moves into view beside it.
  const pickedId = editing && editPick?.kind === "place" ? editPick.id : null;
  // Where it is, so a drop or a new area that moves it brings it back in view.
  const pickedNode = pickedId ? geometry.nodes.get(pickedId) : undefined;
  const pickedAt =
    pickedNode && !dragging
      ? `${Math.round(pickedNode.x)},${Math.round(pickedNode.y)}`
      : "";
  useEffect(() => {
    if (!pickedId || !pickedAt) return;
    const frame = requestAnimationFrame(() => {
      if (flyNext.current === pickedId) {
        // To it, standing back far enough that what's around it shows.
        flyNext.current = null;
        const node = latest.current.geometry.nodes.get(pickedId);
        const room = Math.max((node?.radius ?? 0) * 2, 600);
        if (node)
          camera.current?.flyTo(
            {
              left: node.x - room,
              top: node.y - room,
              right: node.x + room,
              bottom: node.y + room,
            },
            { maxZoom: 1.6 },
          );
        return;
      }
      const node = latest.current.geometry.nodes.get(pickedId);
      if (node)
        camera.current?.reveal({
          left: node.x,
          top: node.y,
          right: node.x,
          bottom: node.y,
        });
    });
    return () => cancelAnimationFrame(frame);
  }, [camera, pickedId, pickedAt]);

  // Closing the tab or reloading with edits unsaved asks first.
  useEffect(() => {
    if (changes === 0) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changes]);

  // Roads called out besides the picked place's: one being edited, and the
  // way of whoever is picked.
  const calledOut = useMemo(() => {
    const roads: Highlight[] = [];
    if (editPick?.kind === "road") {
      const a = geometry.nodes.get(editPick.a);
      const b = geometry.nodes.get(editPick.b);
      if (a && b)
        roads.push({
          key: `edit:${editPick.a}:${editPick.b}`,
          path: roadPath(a, b),
          ride: false,
        });
    }
    if (pickedRecord?.trip && now < pickedRecord.trip.arriveAt) {
      const stops = routeStops(pickedRecord);
      for (let i = 1; i < stops.length; i += 1) {
        const a = geometry.nodes.get(stops[i - 1]);
        const b = geometry.nodes.get(stops[i]);
        if (!a || !b) continue;
        const road = edges.find(
          (edge) =>
            (edge.from === a.id && edge.to === b.id) ||
            (edge.from === b.id && edge.to === a.id),
        );
        roads.push({
          key: `route:${a.id}:${b.id}`,
          path: roadPath(a, b),
          ride: road ? road.by !== "walk" : true,
        });
      }
    }
    return roads;
  }, [pickedRecord, now, geometry, edges, editPick]);
  const travelers = occupied.traveling
    .flatMap((id) => {
      const person = byId.get(id);
      const record = locations.get(id);
      if (!person || !record) return [];
      const point = travelerPoint(record, now, geometry);
      return point ? [{ person, point }] : [];
    })
    .sort(
      (a, b) =>
        Number(b.person.id === pickedCharacter) -
          Number(a.person.id === pickedCharacter) ||
        rank(a.person) - rank(b.person),
    )
    .slice(0, MAX_TRAVELERS);

  const picture = useBackdrop(hovered ?? undefined)?.url;

  // Steady callbacks, so the controls don't re-render on every zoom step.
  const zoomIn = useCallback(() => camera.current?.zoomBy(1.5), [camera]);
  const zoomOut = useCallback(() => camera.current?.zoomBy(1 / 1.5), [camera]);
  const fitAllAnimated = useCallback(() => fitAll(), [fitAll]);
  const playerSpot =
    player.placeId && geometry.nodes.has(player.placeId)
      ? player.placeId
      : undefined;
  const findMe = useMemo(
    () => (playerSpot ? () => flyTo(playerSpot) : undefined),
    [playerSpot, flyTo],
  );

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape" && selection && !editing) {
      event.preventDefault();
      void select(null);
    }
  };

  // Whoever's face is under the pointer, wherever it's drawn.
  const personPeek = (() => {
    if (!hoveredPerson || editing || dragging) return undefined;
    const record = locations.get(hoveredPerson);
    const position = record ? positionAt(record, now) : undefined;
    const where =
      position?.kind === "traveling"
        ? t("personPeek.onTheWayTo", {
            place: nameOf(position.trip.to),
            duration: fmt.duration(position.trip.arriveAt - now),
          })
        : position
          ? t("personPeek.atPlace", { place: nameOf(position.placeId) })
          : "";
    const face = stacks.faces.find(({ person }) => person.id === hoveredPerson);
    if (face) {
      return {
        person: face.person,
        x: face.x,
        y: face.y,
        offset: { dx: face.dx, dy: face.dy + 14, gap: FACE_REACH },
        where:
          where || t("personPeek.atPlace", { place: nameOf(face.placeId) }),
      };
    }
    const traveler = travelers.find(
      ({ person }) => person.id === hoveredPerson,
    );
    if (!traveler) return undefined;
    return {
      person: traveler.person,
      x: traveler.point.x,
      y: traveler.point.y,
      offset: { gap: FACE_REACH },
      where,
    };
  })();

  const nameOfServed = (id: string) => placeName(served, id);
  // The map with every draft edit but the deletions: where each deleted
  // place's people go once the save has moved things.
  const kept = useMemo(
    () =>
      editing && committed.removed.length
        ? buildPlaceIndex(
            applyDraft(served.places, { ...committed, removed: [] }),
          )
        : undefined,
    [editing, served, committed],
  );
  // Who is in each place a save would delete, and where they'd go.
  const leaving = (pending?.edit.remove ?? []).flatMap((id) => {
    const people = occupied.at.get(id)?.length ?? 0;
    if (!people) return [];
    const up = ancestors(kept ?? served, id).find(
      (area) => !pending!.edit.remove.includes(area),
    );
    return [{ id, people, to: up ? nameOfServed(up) : null }];
  });
  const pickRoad = useCallback(
    (a: string, b: string) => pickInEditor({ kind: "road", a, b }),
    [],
  );
  const editActions: MapEditActions = {
    rename: (id, name) =>
      commitEdit(
        renamePlace(committed, servedById, id, name),
        editLabel.rename(servedById.get(id)?.name ?? name),
        { run: `name:${id}` },
      ),
    moveInto: putInto,
    setEntry: (id, minutes) =>
      commitEdit(setEntry(committed, id, minutes), editLabel.walk(nameIn(id)), {
        run: `entry:${id}`,
      }),
    addRoad,
    changeRoad: (a, b, road, label, run) =>
      commitEdit(setRoad(committed, a, b, road), label, {
        ...(run ? { run: `road:${pairKey(a, b)}:${run}` } : {}),
      }),
    arrangeInside,
    openPage: (id) => pageTarget({ id, kind: "concept" }).open(),
    remove: removePicked,
    pick: pickInEditor,
  };

  // Which map, and where on it the camera is: the same in both modes.
  const whereabouts = (
    <>
      {planeList.length > 1 ? (
        <PlanePicker
          planes={planeList}
          plane={plane}
          people={perPlane}
          onPlaneChange={(next) => void setPlane(next, { history: "replace" })}
        />
      ) : null}
      <LookingAt trail={trail} />
    </>
  );

  return (
    <MapCanvas
      map={map}
      world={world}
      you={player.id}
      talking={talking}
      Face={LiveFace}
      picture={picture}
      hovered={hovered}
      onHoveredChange={setHovered}
      onHoverPerson={hoverPerson}
      selectedPlace={selectedPlace}
      selectedPerson={selectedCharacter}
      roads={calledOut}
      editing={
        editing
          ? { dragging, target, carried: lift?.inside, onDragStart, onNudge }
          : undefined
      }
      peeks={!personPeek}
      onSelectPlace={onSelect}
      onSelectPerson={onSelectCharacter}
      onPressGround={editing ? () => pickInEditor(null) : undefined}
      onDoublePress={
        editing
          ? (event, area) => {
              const at = surfaceAt(event.clientX, event.clientY);
              if (at) addPlaceAt(at, area);
            }
          : undefined
      }
      onKeyDown={onKeyDown}
      ground={
        <>
          {editing ? (
            <RoadHits edges={edges} geometry={geometry} onPick={pickRoad} />
          ) : null}
          {roadEnd &&
          editPick?.kind === "place" &&
          geometry.nodes.has(editPick.id) ? (
            <RoadDraft from={geometry.nodes.get(editPick.id)!} to={roadEnd} />
          ) : null}
        </>
      }
      overlay={
        <>
          {editing ? (
            <div className="pointer-events-none absolute inset-x-3 top-3 bottom-44 z-20 flex flex-col gap-2">
              <div data-canvas-overlay="" className="pointer-events-auto">
                <EditBar
                  summary={pending!.summary}
                  changes={changes}
                  writes={pending?.writes ?? 0}
                  undo={steps.undo}
                  redo={steps.redo}
                  onUndo={() => {
                    gesture.current?.stop(false);
                    undoEdit();
                  }}
                  onRedo={() => {
                    gesture.current?.stop(false);
                    redoEdit();
                  }}
                  onAddPlace={addPlaceInView}
                  onAutoArrange={autoArrange}
                  saving={saving}
                  onClose={cancel}
                  onSave={save}
                />
              </div>
              <div className="flex min-h-0 flex-1 items-start justify-between gap-2">
                <div
                  data-canvas-overlay=""
                  className="pointer-events-auto flex min-w-0 flex-col items-start gap-2"
                >
                  {whereabouts}
                </div>
                {hasCard && editPick ? (
                  <div
                    ref={cardRef}
                    inert={saving}
                    data-canvas-overlay=""
                    className="pointer-events-auto flex max-h-full min-h-0 min-w-0"
                  >
                    <MapEditCard
                      pick={editPick}
                      world={world}
                      plane={places}
                      roads={roadIndex}
                      actions={editActions}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex items-start justify-between gap-2 *:pointer-events-auto">
              <div className="flex min-w-0 flex-col items-start gap-2">
                {whereabouts}
              </div>
              {canManage ? <EditButton onClick={startEditing} /> : null}
            </div>
          )}

          <DropHint hint={dropHint} />

          <MapControls
            onZoomIn={zoomIn}
            onZoomOut={zoomOut}
            onFit={fitAllAnimated}
            onFindMe={findMe}
          />

          <AlertDialog
            open={asking !== null}
            onOpenChange={(open) => {
              if (!open) setAsking(null);
            }}
          >
            {asking === "discard" ? (
              <AlertPanel
                danger
                title={t("editor.discardDialog.title")}
                description={null}
                onConfirm={() => {
                  setAsking(null);
                  stopEditing();
                }}
              />
            ) : asking === "save" && pending ? (
              <AlertPanel
                danger
                title={
                  pending.edit.remove.length === 1
                    ? t("editor.deleteDialog.titleOne", {
                        place: nameOfServed(pending.edit.remove[0]),
                      })
                    : t("editor.deleteDialog.titleMany", {
                        count: pending.edit.remove.length,
                      })
                }
                description={
                  leaving.length
                    ? leaving
                        .map(({ id, people, to }) =>
                          to
                            ? t("editor.deleteDialog.movingToPlace", {
                                count: people,
                                place: nameOfServed(id),
                                destination: to,
                              })
                            : t("editor.deleteDialog.movingToNearest", {
                                count: people,
                                place: nameOfServed(id),
                              }),
                        )
                        .join(" ")
                    : null
                }
                agentConfirm="Deletes place pages for good."
                onConfirm={() => {
                  setAsking(null);
                  void send();
                }}
              />
            ) : null}
          </AlertDialog>
        </>
      }
    >
      {editing &&
      !dragging &&
      editPick?.kind === "place" &&
      geometry.nodes.has(editPick.id) &&
      shown(editPick.id) ? (
        <RoadHandle
          key={`road-from:${editPick.id}`}
          x={geometry.nodes.get(editPick.id)!.x}
          y={geometry.nodes.get(editPick.id)!.y}
          name={nameOf(editPick.id)}
          onPointerDown={onRoadHandleDown}
          onPress={() => pickPlace(editPick.id, "road")}
        />
      ) : null}

      {!editing
        ? travelers.map(({ person, point }) => (
            <Traveler
              key={person.id}
              person={person}
              x={point.x}
              y={point.y}
              selected={selectedCharacter === person.id}
              onSelect={onSelectCharacter}
              onHover={hoverPerson}
            />
          ))
        : null}
      {personPeek ? (
        <LivePersonPeek
          key={`peek:${personPeek.person.id}`}
          x={personPeek.x}
          y={personPeek.y}
          anchor={peekAnchor(personPeek, view, personPeek.offset)}
          person={personPeek.person}
          where={personPeek.where}
          isPlayer={personPeek.person.id === player.id}
          now={now}
        />
      ) : null}
    </MapCanvas>
  );
}

/** New places' draft ids, never reused while the page is open. */
let nextDraftPlace = 0;

/** The place or area under the pointer, other than `skip`. */
function placeUnder(
  clientX: number,
  clientY: number,
  skip: string,
): string | undefined {
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    if (el.closest("[data-canvas-overlay]")) continue;
    const id =
      el.closest("[data-place]")?.getAttribute("data-place") ??
      el.getAttribute("data-region");
    if (id && id !== skip) return id;
  }
  return undefined;
}

/**
 * Where a dragged place would go. Let go on a place, into that place; on
 * another area's island, into that area. Anywhere else, its own area or the
 * open ground past its edge, it stays in its area, which grows to hold it.
 * What's dragged never counts.
 */
function dropInto(
  clientX: number,
  clientY: number,
  inside: ReadonlySet<string>,
  above: ReadonlySet<string>,
  parent: string | null,
): string | null {
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    if (el.closest("[data-canvas-overlay]")) continue;
    const place = el.closest("[data-place]")?.getAttribute("data-place");
    if (place && !inside.has(place)) return place;
    const island = el.getAttribute("data-region");
    if (island && !inside.has(island))
      return above.has(island) ? parent : island;
  }
  return parent;
}
