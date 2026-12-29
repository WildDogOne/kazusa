import { create } from "zustand";
import { EMPTY_DRAFT, type MapDraft } from "../location/map-edit";
import type { Point } from "@kazusa/pages/map";

/*
 * The map editor: whether it's open, its draft with the way back and forward,
 * and what's picked in it. Kept outside the map so a look at the Wiki or the
 * chats mid-edit doesn't lose anything. Not persisted: Save writes the pages.
 */

/** What the panel puts the cursor in when this is picked. */
export type MapEditFocus = "name" | "minutes" | "road";

export type MapEditPick =
  | {
      readonly kind: "place";
      readonly id: string;
      readonly focus?: MapEditFocus;
    }
  | {
      readonly kind: "road";
      readonly a: string;
      readonly b: string;
      readonly focus?: MapEditFocus;
    };

interface Step {
  readonly draft: MapDraft;
  /** The edit that came after this draft, as Undo and Redo name it. */
  readonly label: string;
}

interface MapEditState {
  readonly editing: boolean;
  /** The draft as it stands. */
  readonly committed: MapDraft;
  readonly past: readonly Step[];
  readonly future: readonly Step[];
  readonly pick: MapEditPick | null;
  /**
   * Where places with no position of their own were first drawn, held there so
   * editing elsewhere doesn't move them. Not a step: undo never takes it away.
   */
  readonly seed: Readonly<Record<string, Point>>;
  /** A save is under way: the draft holds still until it's done. */
  readonly saving: boolean;
  /** Counts editing sessions, so a save ends only the one it began in. */
  readonly session: number;
  /** Edits run together into one step, like the arrow keys nudging a place. */
  readonly run: { readonly key: string; readonly at: number } | null;
}

const CLOSED: MapEditState = {
  editing: false,
  committed: EMPTY_DRAFT,
  past: [],
  future: [],
  pick: null,
  run: null,
  seed: {},
  saving: false,
  session: 0,
};

/** A run of the same edit within this many ms stays one step. */
const RUN_MS = 1200;

export const useMapEditStore = create<MapEditState>()(() => CLOSED);

export function startEditing(): void {
  useMapEditStore.setState((state) => ({
    ...CLOSED,
    editing: true,
    session: state.session + 1,
  }));
}

/** Holds a plane where it's drawn now; places already held stay. */
export function seedPositions(at: Readonly<Record<string, Point>>): void {
  useMapEditStore.setState((state) =>
    state.editing && Object.keys(at).some((id) => !(id in state.seed))
      ? { seed: { ...at, ...state.seed } }
      : state,
  );
}

export function stopEditing(): void {
  useMapEditStore.setState((state) => ({ ...CLOSED, session: state.session }));
}

/**
 * Makes `next` the draft, one step back from it named `label`. With `run`, an
 * edit like the last one moments ago joins its step.
 */
export function commitEdit(
  next: MapDraft,
  label: string,
  options: { run?: string; pick?: MapEditPick | null } = {},
): void {
  useMapEditStore.setState((state) => {
    if (!state.editing || state.saving) return state;
    const now = Date.now();
    const joins =
      options.run !== undefined &&
      state.run?.key === options.run &&
      now - state.run.at < RUN_MS &&
      state.past.length > 0;
    return {
      committed: next,
      past: joins
        ? state.past
        : [...state.past, { draft: state.committed, label }],
      future: [],
      run: options.run === undefined ? null : { key: options.run, at: now },
      ...(options.pick === undefined ? {} : { pick: options.pick }),
    };
  });
}

export function undoEdit(): void {
  useMapEditStore.setState((state) => {
    const step = state.past.at(-1);
    if (!step || state.saving) return state;
    return {
      committed: step.draft,
      past: state.past.slice(0, -1),
      future: [{ draft: state.committed, label: step.label }, ...state.future],
      run: null,
    };
  });
}

export function redoEdit(): void {
  useMapEditStore.setState((state) => {
    const [step, ...rest] = state.future;
    if (!step || state.saving) return state;
    return {
      committed: step.draft,
      past: [...state.past, { draft: state.committed, label: step.label }],
      future: rest,
      run: null,
    };
  });
}

export function setSaving(saving: boolean): void {
  useMapEditStore.setState({ saving });
}

export function pickInEditor(pick: MapEditPick | null): void {
  useMapEditStore.setState({ pick });
}

/** What Undo and Redo would do, for their names. */
export function useEditSteps(): { undo?: string; redo?: string } {
  const undo = useMapEditStore((state) => state.past.at(-1)?.label);
  const redo = useMapEditStore((state) => state.future[0]?.label);
  return { ...(undo ? { undo } : {}), ...(redo ? { redo } : {}) };
}
