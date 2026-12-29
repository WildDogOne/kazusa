"use client";

import type { ReactNode } from "react";
import { cx } from "./cx";
import { VisuallyHidden } from "./visually-hidden";

export type Presence =
  "idle" | "thinking" | "composing" | "offstage" | "unknown";

const SIZE = {
  xs: "size-5 [--size:1.25rem]",
  sm: "size-7 [--size:1.75rem]",
  md: "size-10 [--size:2.5rem]",
  lg: "size-17 [--size:4.25rem]",
} as const;

const FACE = "[grid-area:1/1] size-full rounded-full bg-ui-tint object-cover";

/** Up to two initials for a fallback portrait or avatar; "?" when blank. */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return parts
    .map((part) => [...part][0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

/** Presence that draws a ring; the others need no element for it. */
const RINGED = new Set<Presence>(["thinking", "composing"]);

/**
 * A face with its presence ring: the picture over the initials, which show
 * while it loads and stay if it fails. `label` is what a screen reader hears,
 * the name by default; `decorative` says nothing, for a face inside a control
 * that already names the person. Plain elements rather than ui-sdk's Avatar: a
 * map draws a hundred faces and re-renders many of them as you zoom, and this
 * needs no state of its own.
 */
export function Avatar({
  name,
  src,
  presence = "unknown",
  size = "md",
  label,
  decorative = false,
}: {
  name: string;
  src?: string;
  presence?: Presence;
  size?: keyof typeof SIZE;
  label?: string;
  decorative?: boolean;
}) {
  return (
    <span
      className={cx(
        "group/avatar relative inline-grid shrink-0 rounded-full bg-ui-surface shadow-[0_0_0_2px_var(--ui-surface)]",
        SIZE[size],
      )}
      data-presence={presence}
    >
      {RINGED.has(presence) ? (
        <span
          aria-hidden="true"
          className={cx(
            "pointer-events-none absolute -inset-[3px] rounded-full border-2 border-transparent",
            "group-data-[presence=thinking]/avatar:border-ui-primary group-data-[presence=thinking]/avatar:motion-safe:animate-ui-pulse",
            "group-data-[presence=composing]/avatar:border-dashed group-data-[presence=composing]/avatar:border-ui-accent group-data-[presence=composing]/avatar:motion-safe:animate-ui-turn",
          )}
        />
      ) : null}
      {/* Fade the photo and initials together over a solid surface in a stack. */}
      <span
        aria-hidden="true"
        className="grid size-full group-data-[presence=offstage]/avatar:opacity-60 group-data-[presence=offstage]/avatar:grayscale"
      >
        <span
          className={cx(
            FACE,
            "grid place-items-center text-[calc(var(--size)*0.36)] font-extrabold text-ui-primary",
          )}
        >
          {initialsOf(name)}
        </span>
        {src ? (
          <img
            // A new picture gets a new element: one that failed stays hidden.
            key={src}
            src={src}
            alt=""
            decoding="async"
            // Lists draw hundreds (the timeline 338, 19 on screen): fetch what
            // is seen.
            loading="lazy"
            onError={(event) => {
              event.currentTarget.hidden = true;
            }}
            className={FACE}
          />
        ) : null}
      </span>
      {decorative ? null : <VisuallyHidden>{label ?? name}</VisuallyHidden>}
    </span>
  );
}

const COUNT_SIZE = {
  xs: "h-5 min-w-5 px-1 text-[0.6875rem]",
  sm: "h-7 min-w-7 px-1.5 text-[11px]",
} as const;

/** Shared style for "+N" overflow badges beside an avatar or on the map. */
export function avatarCountClass(size: keyof typeof COUNT_SIZE = "sm") {
  return cx(
    "inline-grid shrink-0 place-items-center rounded-full bg-ui-surface font-extrabold text-ui-ink tabular-nums shadow-[0_0_0_2px_var(--ui-surface)] inset-ring inset-ring-ui-line",
    COUNT_SIZE[size],
  );
}

/**
 * Overflow count ("+2") sized cleanly as a circle for short counts and a pill
 * for long ones.
 */
export function AvatarCount({
  count,
  plus = false,
  size = "sm",
  className,
}: {
  count: number;
  plus?: boolean;
  size?: keyof typeof COUNT_SIZE;
  className?: string;
}) {
  return (
    <span aria-hidden="true" className={cx(avatarCountClass(size), className)}>
      {plus ? "+" : ""}
      {count}
    </span>
  );
}

/** Faces overlapping, for a conversation or group with more than one person. */
export function AvatarStack({
  size = "md",
  children,
}: {
  size?: "xs" | "sm" | "md";
  children: ReactNode;
}) {
  return (
    <span
      className={cx(
        "flex shrink-0",
        size === "xs"
          ? "*:not-first:-ms-1.5"
          : size === "sm"
            ? "*:not-first:-ms-2.5"
            : "*:not-first:-ms-3.5",
      )}
    >
      {children}
    </span>
  );
}
