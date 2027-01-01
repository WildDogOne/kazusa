"use client";

import {
  Slider,
  SliderControl,
  SliderThumb,
  SliderTrack,
} from "@ui-sdk/react/slider";
import { MoonIcon, SunIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { cx } from "./cx";
import { GlyphField } from "./glyph-field";

const DAY = 24 * 60;
const STEP = 15;
/** How far the sun rises over the horizon, and sinks under it, in percent. */
const HEIGHT = 30;

/** Where the sun is at a minute of the day, in percent from the sky's top. */
const sunY = (minutes: number) =>
  50 + HEIGHT * Math.cos((minutes / DAY) * 2 * Math.PI);

const PATH = Array.from({ length: 49 }, (_, half) => {
  const minutes = half * 30;
  return `${half ? "L" : "M"}${((minutes / DAY) * 100).toFixed(2)} ${sunY(minutes).toFixed(2)}`;
}).join("");

const pad = (value: number) => String(value).padStart(2, "0");
const clock = (minutes: number) =>
  `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/**
 * A time of day (`HH:mm`), picked by moving the sun along its path: over the
 * horizon from 06:00 to 18:00, and the moon under it for the rest. It moves a
 * quarter of an hour at a time; any other minute is for a `TimeField` beside
 * it. `children` sit in the sky's corner, like the name of that part of the
 * day.
 */
export function DaySlider({
  label,
  value,
  onValueChange,
  children,
  className,
}: {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  children?: ReactNode;
  className?: string;
}) {
  const [hours, mins] = value.split(":").map(Number);
  const minutes = hours * 60 + mins;
  const day = minutes >= 6 * 60 && minutes < 18 * 60;
  return (
    <Slider
      value={minutes}
      max={DAY}
      step={STEP}
      largeStep={60}
      format={() => value}
      // Midnight at the far end is the next day's.
      onValueChange={(next) => onValueChange(clock(Math.min(next, DAY - 1)))}
      className={cx("relative isolate overflow-hidden", className)}
      style={{ "--sun-y": `${sunY(minutes)}%` } as CSSProperties}
      data-day={day || undefined}
    >
      <GlyphField className="absolute inset-0 -z-1 text-ui-soft opacity-50 transition-opacity duration-500 in-data-day:opacity-30" />
      <div className="absolute inset-x-0 top-1/2 bottom-0 -z-1 border-t border-ui-line bg-ui-tint/70" />
      <div className="pointer-events-none absolute inset-s-4 top-3.5">
        {children}
      </div>
      <SliderControl className="absolute inset-0 cursor-pointer touch-pan-y!">
        <SliderTrack className="mx-7 h-full">
          <svg
            aria-hidden
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 size-full overflow-visible rtl:-scale-x-100"
          >
            <path
              d={PATH}
              fill="none"
              vectorEffect="non-scaling-stroke"
              strokeDasharray="1 7"
              strokeLinecap="round"
              className="stroke-ui-soft stroke-2"
            />
          </svg>
          <SliderThumb
            aria-label={label}
            className="top-(--sun-y)! grid size-11 cursor-grab place-items-center rounded-full bg-ui-primary text-ui-on-primary shadow-ui outline-offset-3 outline-ui-primary transition-colors in-data-day:bg-ui-accent in-data-day:text-ui-on-accent has-focus-visible:outline-2 data-dragging:cursor-grabbing [&_svg]:size-5"
          >
            {day ? <SunIcon aria-hidden /> : <MoonIcon aria-hidden />}
          </SliderThumb>
        </SliderTrack>
      </SliderControl>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-7 bottom-3 font-mono text-xs text-ui-soft"
      >
        {["06:00", "12:00", "18:00"].map((hour, index) => (
          <span
            key={hour}
            className="absolute bottom-0 -translate-x-1/2 rtl:translate-x-1/2"
            style={{ insetInlineStart: `${(index + 1) * 25}%` }}
          >
            {hour}
          </span>
        ))}
      </div>
    </Slider>
  );
}
