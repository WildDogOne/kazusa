"use client";

import type { Place } from "@kazusa/client";
import {
  FileTextIcon,
  LayoutGridIcon,
  MapPinPlusIcon,
  PencilIcon,
  PlusIcon,
  Redo2Icon,
  RouteIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslations } from "use-intl";
import type { DraftSummary, Road, Way } from "@/lib/location/map-edit";
import {
  CanvasSpot,
  type MapGeometry,
  type ShownEdge,
  roadPath,
} from "@kazusa/pages/map";
import type { MapEditFocus } from "@/lib/state/map-edit-store";
import { Button, IconButton, TextButton } from "@/ui/button";
import { AddPicker, OnePicker, type PickOption } from "@/ui/combobox";
import { cx } from "@/ui/cx";
import { InlineNumber } from "@/ui/field";
import { TextArea, TextInput } from "@/ui/input";
import { Toolbar, ToolbarIconButton, ToolbarSeparator } from "@/ui/toolbar";
import { Tooltip } from "@/ui/tooltip";

/*
 * The map editor's controls. The map draws the draft; these change it: the bar
 * across the top (undo, add, save), the card for what's picked, a handle to
 * draw a road from a place, and the roads made pressable.
 */

const HAIRLINE = "[vector-effect:non-scaling-stroke]";
const MOD =
  typeof navigator !== "undefined" &&
  /Mac|iP(hone|ad)/u.test(navigator.platform)
    ? "⌘"
    : "Ctrl+";

export function EditButton({ onClick }: { onClick: () => void }) {
  const t = useTranslations("world.map.editor");
  return (
    <Button
      icon={<PencilIcon aria-hidden />}
      onClick={onClick}
      className="ui-raised max-md:hidden"
    >
      {t("editButton")}
    </Button>
  );
}

/** The editor's bar: what's changed, undo and redo, add, and the way out. */
export function EditBar({
  summary,
  changes,
  writes,
  undo,
  redo,
  onUndo,
  onRedo,
  onAddPlace,
  onAutoArrange,
  saving,
  onClose,
  onSave,
}: {
  summary: DraftSummary;
  changes: number;
  /** Pages a save would write: Save is worth pressing when there are any. */
  writes: number;
  undo: string | undefined;
  redo: string | undefined;
  onUndo: () => void;
  onRedo: () => void;
  onAddPlace: () => void;
  onAutoArrange: () => void;
  saving: boolean;
  /** Leaves the editor, asking first when there are edits. */
  onClose: () => void;
  onSave: () => Promise<void>;
}) {
  const t = useTranslations("world.map.editor");
  const summaryText = (
    [
      ["created", summary.created],
      ["removed", summary.removed],
      ["renamed", summary.renamed],
      ["nested", summary.nested],
      ["roads", summary.roads],
      ["moved", summary.moved],
    ] as const
  )
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => t(`summary.${kind}`, { count }))
    .join(" · ");
  return (
    <div className="flex w-full flex-wrap items-center gap-2 rounded-[1.25rem] ui-raised p-1.5 ps-4 motion-safe:animate-ui-enter">
      <p className="me-auto min-w-0 flex-1 truncate text-sm font-bold text-ui-ink">
        {changes > 0 ? summaryText : t("editing")}
      </p>
      <Toolbar
        label={t("toolbarLabel")}
        className="shadow-none ring-0 [box-shadow:none]"
      >
        <ToolbarIconButton
          label={undo ? t("undoAction", { action: undo }) : t("undo")}
          shortcut={`${MOD}Z`}
          disabled={!undo || saving}
          onClick={onUndo}
        >
          <Undo2Icon aria-hidden />
        </ToolbarIconButton>
        <ToolbarIconButton
          label={redo ? t("redoAction", { action: redo }) : t("redo")}
          shortcut={`${MOD}⇧Z`}
          disabled={!redo || saving}
          onClick={onRedo}
        >
          <Redo2Icon aria-hidden />
        </ToolbarIconButton>
        <ToolbarSeparator />
        <ToolbarIconButton
          label={t("addPlace")}
          shortcut="N"
          disabled={saving}
          onClick={onAddPlace}
        >
          <MapPinPlusIcon aria-hidden />
        </ToolbarIconButton>
        <ToolbarIconButton label={t("autoArrange")} onClick={onAutoArrange}>
          <LayoutGridIcon aria-hidden />
        </ToolbarIconButton>
      </Toolbar>
      <Button disabled={saving} onClick={onClose}>
        {t("close")}
      </Button>
      <Button
        tone="primary"
        pendingAnnouncement={t("saving")}
        pending={saving}
        disabled={writes === 0}
        onClick={onSave}
      >
        {t("save")}
      </Button>
    </div>
  );
}

/** Where a drop would put what's dragged, beside the pointer. */
export function DropHint({
  hint,
}: {
  hint: { left: number; top: number; text: string } | null;
}) {
  if (!hint) return null;
  return (
    <div
      role="status"
      className="pointer-events-none absolute z-30 rounded-full bg-ui-ink px-2.5 py-1 text-xs font-bold whitespace-nowrap text-ui-ground shadow-ui"
      style={{ left: hint.left + 16, top: hint.top + 16 }}
    >
      {hint.text}
    </div>
  );
}

/**
 * A knob beside the picked place: drag it to another place for a road there, or
 * press it to pick one from a list.
 */
export function RoadHandle({
  x,
  y,
  name,
  onPointerDown,
  onPress,
}: {
  x: number;
  y: number;
  name: string;
  onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onPress: () => void;
}) {
  const t = useTranslations("world.map.editor");
  return (
    <CanvasSpot
      x={x}
      y={y}
      anchor="14px, -50%"
      layer={30}
      className="pointer-events-auto"
    >
      <Tooltip label={t("roadHandleTooltip")} side="right">
        <button
          type="button"
          data-canvas-hold=""
          aria-label={t("addRoadFrom", { name })}
          onPointerDown={onPointerDown}
          onClick={(event) => {
            // A pointer's press is the drag's to answer; this is the keyboard's.
            if (event.detail === 0) onPress();
          }}
          className="grid size-6 touch-none place-items-center rounded-full bg-ui-primary text-ui-on-primary shadow-ui transition-[scale] duration-150 outline-none hover:scale-115 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary active:scale-95 motion-safe:animate-ui-pop [&_svg]:size-3.5"
        >
          <RouteIcon aria-hidden />
        </button>
      </Tooltip>
    </CanvasSpot>
  );
}

/** Roads as wide, invisible strokes, so a click on one picks it. */
export const RoadHits = memo(function RoadHits({
  edges,
  geometry,
  onPick,
}: {
  edges: readonly ShownEdge[];
  geometry: MapGeometry;
  onPick: (a: string, b: string) => void;
}) {
  return (
    <g fill="none">
      {edges.map((edge) => {
        if (!edge.exact) return null;
        const a = geometry.nodes.get(edge.a);
        const b = geometry.nodes.get(edge.b);
        if (!a || !b) return null;
        return (
          <path
            key={edge.key}
            d={roadPath(a, b)}
            data-canvas-hold=""
            onClick={() => onPick(edge.a, edge.b)}
            className={cx(
              "cursor-pointer stroke-transparent [pointer-events:stroke] hover:stroke-[color-mix(in_oklch,var(--ui-primary)_25%,transparent)]",
              HAIRLINE,
            )}
            strokeWidth={14}
            strokeLinecap="round"
          />
        );
      })}
    </g>
  );
});

/** The road being drawn, from its place to the pointer. */
export function RoadDraft({
  from,
  to,
}: {
  from: { x: number; y: number };
  to: { x: number; y: number };
}) {
  return (
    <path
      d={`M${from.x} ${from.y}L${to.x} ${to.y}`}
      fill="none"
      strokeDasharray="6 5"
      strokeLinecap="round"
      strokeWidth={2.5}
      className={cx("pointer-events-none stroke-ui-primary", HAIRLINE)}
    />
  );
}

/** Puts the cursor in the first field inside, when the pick asks for it. */
function useFocusOn(
  focus: MapEditFocus | undefined,
  want: MapEditFocus,
  key: string,
) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (focus !== want) return;
    const input = ref.current?.querySelector("input");
    input?.focus();
    input?.select();
  }, [focus, want, key]);
  return ref;
}

/** One card on the map's right edge, for what's picked. */
function Card({
  label,
  heading,
  onClose,
  footer,
  children,
}: {
  label: string;
  heading: ReactNode;
  onClose: () => void;
  footer: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations("world.map.editor");
  return (
    <section
      aria-label={label}
      className="pointer-events-auto flex max-h-full w-80 max-w-full flex-col overflow-hidden rounded-[1.25rem] ui-raised motion-safe:animate-ui-enter"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <header className="sticky top-0 z-10 flex items-center gap-1 bg-ui-surface px-4 pt-3 pb-2">
          <div className="min-w-0 flex-1">{heading}</div>
          <IconButton
            label={t("closeCard", { label })}
            size="sm"
            onClick={onClose}
            className="-me-1.5"
          >
            <XIcon aria-hidden />
          </IconButton>
        </header>
        <div className="flex flex-col gap-4 px-4 pb-4">{children}</div>
      </div>
      <div className="flex shrink-0 flex-col items-stretch gap-0.5 border-t border-ui-line p-2 *:justify-start">
        {footer}
      </div>
    </section>
  );
}

const LABEL = "text-sm font-bold";

/** The name, written as the card's heading and edited where it stands. */
function NameHeading({
  name,
  focus,
  id,
  onRename,
}: {
  name: string;
  focus: MapEditFocus | undefined;
  id: string;
  onRename: (name: string) => void;
}) {
  const t = useTranslations("world.map.editor.place");
  const [text, setText] = useState(name);
  const [typing, setTyping] = useState(false);
  if (!typing && text !== name) setText(name);
  const ref = useFocusOn(focus, "name", id);
  return (
    <div ref={ref}>
      <TextInput
        aria-label={t("nameLabel")}
        value={text}
        aria-invalid={text.trim() === "" || undefined}
        className="-mx-2 h-9 w-[calc(100%+1rem)] bg-transparent px-2 text-lg font-extrabold inset-ring-transparent hover:inset-ring-ui-line aria-invalid:inset-ring-ui-danger"
        onFocus={() => setTyping(true)}
        onBlur={() => {
          setTyping(false);
          setText(name);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === "Escape") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        onValueChange={(next: string) => {
          setText(next);
          if (next.trim()) onRename(next.trim());
        }}
      />
    </div>
  );
}

export interface PlaceRoad {
  readonly to: string;
  readonly name: string;
  readonly road: Road;
}

/** A picked place: its name, where it is, its roads. */
export function PlacePanel({
  place,
  isNew,
  isArea,
  areas,
  roads,
  roadTargets,
  focus,
  onRename,
  onMoveInto,
  onEntry,
  onPickRoad,
  onAddRoad,
  onRemoveRoad,
  onArrangeInside,
  onOpenPage,
  onDelete,
  onClose,
}: {
  place: Place;
  isNew: boolean;
  isArea: boolean;
  areas: readonly PickOption[];
  roads: readonly PlaceRoad[];
  roadTargets: readonly PickOption[];
  focus: MapEditFocus | undefined;
  onRename: (name: string) => void;
  onMoveInto: (parent: string | null) => void;
  onEntry: (minutes: number) => void;
  onPickRoad: (to: string) => void;
  onAddRoad: (to: string) => void;
  onRemoveRoad: (to: string) => void;
  onArrangeInside: () => void;
  onOpenPage: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("world.map.editor");
  const roadRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (focus === "road") roadRef.current?.querySelector("input")?.focus();
  }, [focus, place.id]);
  return (
    <Card
      label={t("place.cardLabel", { name: place.name })}
      heading={
        <NameHeading
          name={place.name}
          id={place.id}
          focus={focus}
          onRename={onRename}
        />
      }
      onClose={onClose}
      footer={
        <>
          {!isNew ? (
            <Button
              tone="ghost"
              size="sm"
              icon={<FileTextIcon aria-hidden />}
              onClick={onOpenPage}
            >
              {t("place.openWiki")}
            </Button>
          ) : null}
          {isArea ? (
            <Button
              tone="ghost"
              size="sm"
              icon={<LayoutGridIcon aria-hidden />}
              onClick={onArrangeInside}
            >
              {t("place.rearrange")}
            </Button>
          ) : null}
          <Button
            tone="danger"
            size="sm"
            icon={<Trash2Icon aria-hidden />}
            onClick={onDelete}
          >
            {t("place.delete")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-1.5">
        <span className={LABEL}>{t("place.inside")}</span>
        <OnePicker
          label={t("place.inside")}
          placeholder={t("place.insidePlaceholder")}
          options={areas}
          value={place.parent}
          onChange={(next) => onMoveInto(next ?? null)}
          className="max-w-none"
        />
      </div>
      {place.parent ? (
        <div className="flex items-center justify-between gap-3">
          <span className={LABEL}>{t("place.walkIn")}</span>
          <InlineNumber
            label={t("place.walkIn")}
            unit={t("minutesUnit")}
            min={0}
            value={place.entryMinutes}
            onValueChange={(value) => {
              if (value !== null && value >= 0) onEntry(value);
            }}
          />
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <span className={LABEL}>{t("place.roads")}</span>
        {roads.length > 0 ? (
          <ul className="-mx-1 flex flex-col">
            {roads.map((road) => (
              <li key={road.to} className="group flex items-center gap-1">
                <TextButton
                  aria-label={t("place.editRoadTo", { name: road.name })}
                  onClick={() => onPickRoad(road.to)}
                  className="flex min-w-0 flex-1 items-baseline justify-between gap-2 rounded-xl px-2 py-1.5 text-start outline-none hover:bg-ui-tint focus-visible:outline-2 focus-visible:outline-ui-primary"
                >
                  <span className="truncate text-sm font-semibold">
                    {road.name}
                  </span>
                  <span className="shrink-0 text-xs text-ui-soft tabular-nums">
                    {t("minutes", {
                      minutes: Math.round(road.road.ways[0]?.minutes ?? 0),
                    })}
                  </span>
                </TextButton>
                <IconButton
                  label={t("place.removeRoadTo", { name: road.name })}
                  size="sm"
                  onClick={() => onRemoveRoad(road.to)}
                  className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <XIcon aria-hidden />
                </IconButton>
              </li>
            ))}
          </ul>
        ) : null}
        <div ref={roadRef}>
          <AddPicker
            label={t("place.addRoadLabel")}
            placeholder={t("place.addRoadPlaceholder")}
            options={roadTargets}
            onAdd={onAddRoad}
            className="max-w-none"
          />
        </div>
      </div>
    </Card>
  );
}

const SUGGESTED_WAYS = ["walk", "bike", "bus", "train", "car", "boat"];

/** A picked road: each way along it, the usual one first, and a note. */
export function RoadPanel({
  names,
  road,
  focus,
  onChange,
  onPickEnd,
  onDelete,
  onClose,
}: {
  names: readonly [string, string];
  road: Road;
  focus: MapEditFocus | undefined;
  /** `run` joins quick edits of one field into one step. */
  onChange: (road: Road, label: string, run?: string) => void;
  onPickEnd: (end: 0 | 1) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("world.map.editor");
  const minutesRef = useFocusOn(focus, "minutes", names.join("\n"));
  const setWay = (at: number, way: Way, field: string) =>
    onChange(
      { ...road, ways: road.ways.map((old, i) => (i === at ? way : old)) },
      t("history.changeRoad"),
      `way:${at}:${field}`,
    );
  const end = (which: 0 | 1) => (
    <TextButton
      aria-label={t("place.cardLabel", { name: names[which] })}
      onClick={() => onPickEnd(which)}
      className="rounded-md text-start outline-none hover:text-ui-primary focus-visible:outline-2 focus-visible:outline-ui-primary"
    >
      {names[which]}
    </TextButton>
  );
  return (
    <Card
      label={t("road.cardLabel", { from: names[0], to: names[1] })}
      heading={
        <p className="text-lg leading-snug font-extrabold">
          {end(0)}
          <span aria-hidden className="px-1.5 text-ui-soft">
            ↔
          </span>
          {end(1)}
        </p>
      }
      onClose={onClose}
      footer={
        <Button
          tone="danger"
          size="sm"
          icon={<Trash2Icon aria-hidden />}
          onClick={onDelete}
        >
          {t("road.delete")}
        </Button>
      }
    >
      <datalist id="map-edit-ways">
        {SUGGESTED_WAYS.map((way) => (
          <option key={way} value={way} />
        ))}
      </datalist>
      <div className="flex flex-col gap-2">
        <ul className="flex flex-col gap-2">
          {road.ways.map((way, at) => (
            // Ways have no ids; each row's field shows its way's value again
            // whenever it isn't being typed in, so a shifted row stays right.
            <li key={at} className="flex items-center gap-1.5">
              <WayBy
                value={way.by}
                label={
                  at === 0
                    ? t("road.usualWayBy")
                    : t("road.wayBy", { index: at + 1 })
                }
                onCommit={(by) => setWay(at, { ...way, by }, "by")}
              />
              <div ref={at === 0 ? minutesRef : undefined}>
                <InlineNumber
                  label={
                    at === 0
                      ? t("road.usualWayMinutes")
                      : t("road.wayMinutes", { index: at + 1 })
                  }
                  unit={t("minutesUnit")}
                  min={0}
                  value={way.minutes}
                  onValueChange={(minutes) => {
                    if (minutes !== null && minutes >= 0)
                      setWay(at, { ...way, minutes }, "minutes");
                  }}
                />
              </div>
              {road.ways.length > 1 ? (
                <IconButton
                  label={t("road.removeWay", { index: at + 1 })}
                  size="sm"
                  onClick={() =>
                    onChange(
                      { ...road, ways: road.ways.filter((_, i) => i !== at) },
                      t("history.removeWay"),
                    )
                  }
                >
                  <XIcon aria-hidden />
                </IconButton>
              ) : null}
            </li>
          ))}
        </ul>
        <Button
          tone="ghost"
          size="sm"
          icon={<PlusIcon aria-hidden />}
          className="self-start"
          onClick={() =>
            onChange(
              {
                ...road,
                ways: [
                  ...road.ways,
                  {
                    by: road.ways.some(({ by }) => by === "walk")
                      ? "bus"
                      : "walk",
                    minutes: road.ways[0]?.minutes ?? 10,
                  },
                ],
              },
              t("history.addWay"),
            )
          }
        >
          {t("road.anotherWay")}
        </Button>
      </div>
      <NoteField
        value={road.note ?? ""}
        onCommit={(note) => {
          const { note: _old, ...rest } = road;
          onChange(
            note ? { ...rest, note } : rest,
            t("history.changeRoadNote"),
            "note",
          );
        }}
      />
    </Card>
  );
}

/** How a way is travelled; free words, with the usual ones offered. */
function WayBy({
  value,
  label,
  onCommit,
}: {
  value: string;
  label: string;
  onCommit: (by: string) => void;
}) {
  const [text, setText] = useState(value);
  const [typing, setTyping] = useState(false);
  if (!typing && text !== value) setText(value);
  return (
    <TextInput
      aria-label={label}
      value={text}
      list="map-edit-ways"
      className="h-10 w-0 flex-1"
      onFocus={() => setTyping(true)}
      onBlur={() => {
        setTyping(false);
        setText(value);
      }}
      onValueChange={(next: string) => {
        setText(next);
        if (next.trim()) onCommit(next.trim());
      }}
    />
  );
}

function NoteField({
  value,
  onCommit,
}: {
  value: string;
  onCommit: (note: string) => void;
}) {
  const t = useTranslations("world.map.editor.road");
  const [text, setText] = useState(value);
  const [typing, setTyping] = useState(false);
  if (!typing && text !== value) setText(value);
  return (
    <TextArea
      aria-label={t("noteLabel")}
      rows={2}
      placeholder={t("notePlaceholder")}
      value={text}
      onFocus={() => setTyping(true)}
      onBlur={() => setTyping(false)}
      onValueChange={(next: string) => {
        setText(next);
        onCommit(next.trim());
      }}
      className="text-sm"
    />
  );
}

/** Undo's and Redo's names for an edit, from what it did. */
export function useEditLabels() {
  const t = useTranslations("world.map.editor.history");
  return useMemo(
    () => ({
      move: (name: string) => t("move", { name }),
      into: (name: string, area: string | undefined) =>
        area ? t("putIn", { name, area }) : t("moveToTop", { name }),
      rename: (name: string) => t("rename", { name }),
      add: (name: string) => t("add", { name }),
      remove: (name: string) => t("remove", { name }),
      road: (a: string, b: string) => t("addRoad", { from: a, to: b }),
      noRoad: (a: string, b: string) => t("removeRoad", { from: a, to: b }),
      walk: (name: string) => t("changeWalk", { name }),
      arrangeInside: (name: string) => t("arrangeInside", { name }),
      arrangeMap: t("arrangeMap"),
    }),
    [t],
  );
}
