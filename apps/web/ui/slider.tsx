"use client";

import { Field, FieldLabel } from "@ui-sdk/react/field";
import {
  Slider,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
  SliderValue,
} from "@ui-sdk/react/slider";
import type { ReactNode } from "react";
import { cx } from "./cx";
import { FieldFooter } from "./field";

type Value = number | [number, number];

/**
 * A labelled slider: one thumb for a number, two for a range (each thumb named
 * by `thumbLabels`). The value shows beside the label as `shown` writes it.
 */
export function SliderField<V extends Value>({
  label,
  thumbLabels,
  value,
  onValueChange,
  shown,
  min,
  max,
  step = 1,
  description,
  error,
  action,
  muted = false,
  className,
}: {
  label: string;
  /** A range's two thumbs, like "Shortest" and "Longest". */
  thumbLabels?: readonly [string, string];
  value: V;
  onValueChange: (value: V) => void;
  shown: (value: V) => string;
  min: number;
  max: number;
  step?: number;
  description?: ReactNode;
  error?: string | undefined;
  action?: ReactNode;
  /** Quieter text, for an inherited setting. */
  muted?: boolean;
  className?: string;
}) {
  const thumbs = Array.isArray(value) ? [0, 1] : [0];
  return (
    <Field
      invalid={error ? true : undefined}
      className={cx("flex flex-col gap-1.5", className)}
    >
      <Slider
        value={value}
        onValueChange={(next) => onValueChange(next)}
        min={min}
        max={max}
        step={step}
        className="flex flex-col gap-1.5"
      >
        <div className="flex items-baseline justify-between gap-3">
          <FieldLabel className="text-sm font-bold">{label}</FieldLabel>
          <SliderValue
            className={cx(
              "font-[ui-monospace,monospace] text-[0.8125rem] tabular-nums",
              muted ? "text-ui-soft" : "text-ui-ink",
            )}
          >
            {shown(value)}
          </SliderValue>
        </div>
        <SliderControl className="flex h-7 touch-none items-center select-none">
          <SliderTrack className="relative h-1.5 w-full rounded-full bg-[color-mix(in_oklch,var(--ui-soft)_30%,transparent)]">
            <SliderIndicator
              className={cx(
                "h-full rounded-full",
                muted
                  ? "bg-[color-mix(in_oklch,var(--ui-primary)_45%,transparent)]"
                  : "bg-ui-primary",
              )}
            />
            {thumbs.map((index) => (
              <SliderThumb
                key={index}
                index={index}
                {...(thumbLabels
                  ? { "aria-label": `${label}: ${thumbLabels[index]}` }
                  : {})}
                className="size-4.5 rounded-full bg-ui-ground shadow-sm inset-ring-2 inset-ring-ui-primary has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ui-primary"
              />
            ))}
          </SliderTrack>
        </SliderControl>
      </Slider>
      <FieldFooter description={description} error={error} />
      {action}
    </Field>
  );
}
