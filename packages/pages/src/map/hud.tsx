"use client";

import {
  LocateFixedIcon,
  MinusIcon,
  NavigationIcon,
  PlusIcon,
} from "lucide-react";
import { memo } from "react";
import { useTranslations } from "use-intl";
import { cx } from "../cx";
import { Segmented, SegmentedItem } from "../segmented";
import { Toolbar, ToolbarIconButton, ToolbarSeparator } from "../toolbar";
import { useLingering } from "./use-lingering";

/**
 * Zoom, show everything, and find yourself: the map's own controls, bottom
 * right.
 */
export const MapControls = memo(function MapControls({
  onZoomIn,
  onZoomOut,
  onFit,
  onFindMe,
}: {
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
  onFindMe?: () => void;
}) {
  const t = useTranslations("pages.map.controls");
  return (
    <Toolbar
      label={t("toolbarLabel")}
      orientation="vertical"
      className="absolute right-3 bottom-3 z-20"
    >
      <ToolbarIconButton
        label={t("zoomIn")}
        shortcut="+"
        tooltipSide="left"
        onClick={onZoomIn}
      >
        <PlusIcon aria-hidden />
      </ToolbarIconButton>
      <ToolbarIconButton
        label={t("zoomOut")}
        shortcut="-"
        tooltipSide="left"
        onClick={onZoomOut}
      >
        <MinusIcon aria-hidden />
      </ToolbarIconButton>
      <ToolbarSeparator />
      <ToolbarIconButton
        label={t("fitAll")}
        shortcut="0"
        tooltipSide="left"
        onClick={onFit}
      >
        <LocateFixedIcon aria-hidden />
      </ToolbarIconButton>
      {onFindMe ? (
        <ToolbarIconButton
          label={t("findMe")}
          tooltipSide="left"
          onClick={onFindMe}
        >
          <NavigationIcon aria-hidden />
        </ToolbarIconButton>
      ) : null}
    </Toolbar>
  );
});

/** Which map: each plane (a city, the sky, a dream) is drawn on its own. */
export function PlanePicker({
  planes,
  plane,
  people,
  onPlaneChange,
}: {
  planes: readonly string[];
  plane: string;
  people: ReadonlyMap<string, number>;
  onPlaneChange: (plane: string) => void;
}) {
  const t = useTranslations("pages.map.planes");
  return (
    <Segmented
      aria-label={t("label")}
      value={plane}
      onValueChange={(value) => value !== null && onPlaneChange(value)}
      className="max-w-full shrink overflow-x-auto ui-raised"
    >
      {planes.map((option) => (
        <SegmentedItem
          key={option}
          value={option}
          className="flex shrink-0 items-center gap-1.5 capitalize"
        >
          {option || t("elsewhere")}
          {people.get(option) ? (
            <span className="text-[11px] tabular-nums opacity-70">
              {people.get(option)}
            </span>
          ) : null}
        </SegmentedItem>
      ))}
    </Segmented>
  );
}

/**
 * Names the area the camera is inside, like a road atlas's running head, so
 * deep in a zoom you still know where you are. Each new name rises in.
 */
export function LookingAt({ trail }: { trail: readonly string[] }) {
  // The chip fades out with the last place it named, rather than vanishing.
  const [chip] = useLingering(trail.length ? [trail] : [], () => "chip", 300);
  if (!chip) return null;
  const names = chip.item;
  const here = names[names.length - 1];
  const above = names.slice(0, -1);
  return (
    <div
      role="status"
      aria-hidden={chip.leaving || undefined}
      className={cx(
        "flex max-w-full min-w-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition-[opacity,translate] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] starting:-translate-y-2 starting:opacity-0 motion-reduce:transition-none",
        chip.leaving && "-translate-y-2 opacity-0",
        "ui-raised",
      )}
    >
      {above.length > 0 ? (
        <>
          <span className="min-w-0 truncate text-ui-soft">
            {above.join(" › ")}
          </span>
          <span aria-hidden className="shrink-0 text-ui-soft">
            ›
          </span>
        </>
      ) : null}
      <span className="shrink-0 text-ui-ink">{here}</span>
    </div>
  );
}
