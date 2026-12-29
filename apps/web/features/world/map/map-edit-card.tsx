"use client";

import type { Place } from "@kazusa/client";
import { useMemo } from "react";
import {
  descendants,
  isDraftId,
  pairKey,
  pairOf,
  type Road,
} from "@/lib/location/map-edit";
import { type PlaceIndex, areaPath, placeName } from "@kazusa/pages/map";
import type { MapEditPick } from "@/lib/state/map-edit-store";
import type { PickOption } from "@/ui/combobox";
import {
  PlacePanel,
  RoadPanel,
  useEditLabels,
  type PlaceRoad,
} from "./map-editor";

/** What the editor's card can do to the draft. */
export interface MapEditActions {
  readonly rename: (id: string, name: string) => void;
  readonly moveInto: (id: string, parent: string | null) => void;
  readonly setEntry: (id: string, minutes: number) => void;
  readonly addRoad: (from: string, to: string) => void;
  readonly changeRoad: (
    a: string,
    b: string,
    road: Road | null,
    label: string,
    run?: string,
  ) => void;
  readonly arrangeInside: (id: string) => void;
  readonly openPage: (id: string) => void;
  readonly remove: () => void;
  readonly pick: (pick: MapEditPick | null) => void;
}

/**
 * The card for what's picked in the editor: a place or a road. Its lists of
 * places (hundreds) are worked out once per draft, not on every frame of a
 * drag.
 */
export function MapEditCard({
  pick,
  world,
  plane,
  roads,
  actions,
}: {
  pick: MapEditPick;
  /** Every place, as the draft leaves them. */
  world: PlaceIndex<Place>;
  /** The places on the map shown: what a place can be put inside. */
  plane: PlaceIndex;
  roads: ReadonlyMap<string, Road>;
  actions: MapEditActions;
}) {
  const editLabel = useEditLabels();
  const nameOf = (id: string) => placeName(world, id);
  const everywhere = useMemo(() => optionsOf(world, world), [world]);
  const onPlane = useMemo(() => optionsOf(plane, world), [plane, world]);
  const id = pick.kind === "place" ? pick.id : undefined;
  const linked = useMemo(() => {
    const list: PlaceRoad[] = [];
    if (!id) return list;
    for (const [key, road] of roads) {
      const [a, b] = pairOf(key);
      if (a !== id && b !== id) continue;
      const to = a === id ? b : a;
      list.push({ to, name: placeName(world, to), road });
    }
    return list.sort((x, y) => x.name.localeCompare(y.name));
  }, [roads, id, world]);
  const areas = useMemo(() => {
    if (!id) return [];
    const inside = descendants(plane, id);
    return onPlane.filter(({ value }) => value !== id && !inside.has(value));
  }, [onPlane, plane, id]);
  const targets = useMemo(() => {
    if (!id) return [];
    const linkedTo = new Set(linked.map(({ to }) => to));
    return everywhere.filter(
      ({ value }) => value !== id && !linkedTo.has(value),
    );
  }, [everywhere, linked, id]);

  if (pick.kind === "road") {
    const { a, b } = pick;
    const road = roads.get(pairKey(a, b));
    if (!road) return null;
    return (
      <RoadPanel
        key={pairKey(a, b)}
        names={[nameOf(a), nameOf(b)]}
        road={road}
        focus={pick.focus}
        onChange={(next, label, run) =>
          actions.changeRoad(a, b, next, label, run)
        }
        onPickEnd={(end) =>
          actions.pick({ kind: "place", id: end === 0 ? a : b })
        }
        onDelete={actions.remove}
        onClose={() => actions.pick(null)}
      />
    );
  }
  const place = world.byId.get(pick.id);
  if (!place) return null;
  return (
    <PlacePanel
      key={place.id}
      place={place}
      isNew={isDraftId(place.id)}
      isArea={(world.children.get(place.id)?.length ?? 0) > 0}
      areas={areas}
      roads={linked}
      roadTargets={targets}
      focus={pick.focus}
      onRename={(name) => actions.rename(place.id, name)}
      onMoveInto={(parent) => actions.moveInto(place.id, parent)}
      onEntry={(minutes) => actions.setEntry(place.id, minutes)}
      onPickRoad={(to) => actions.pick({ kind: "road", a: place.id, b: to })}
      onAddRoad={(to) => actions.addRoad(place.id, to)}
      onRemoveRoad={(to) =>
        actions.changeRoad(
          place.id,
          to,
          null,
          editLabel.noRoad(place.name, nameOf(to)),
        )
      }
      onArrangeInside={() => actions.arrangeInside(place.id)}
      onOpenPage={() => actions.openPage(place.id)}
      onDelete={actions.remove}
      onClose={() => actions.pick(null)}
    />
  );
}

const optionsOf = (index: PlaceIndex, world: PlaceIndex): PickOption[] =>
  index.places.map((place) => ({
    value: place.id,
    label: place.name,
    hint: areaPath(world, place.id) || undefined,
  }));
