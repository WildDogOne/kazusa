"use client";

import { useEffect, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import type { Presence } from "./avatar";
import { cx } from "./cx";
import { PackedGrid } from "./packed-grid";
import { Portrait } from "./portrait";

/** A tile's least width, in px. */
const TILE = 124;

/** Everyone in a world, face first, like a yearbook. Holds `PackedGroup`s. */
export function Yearbook({
  byName = false,
  children,
}: {
  /** Arranged by letter, so the letters stay in order. */
  byName?: boolean;
  children: ReactNode;
}) {
  return (
    <PackedGrid min={TILE} inOrder={byName}>
      {children}
    </PackedGrid>
  );
}

/**
 * Columns a group's name needs to read in two lines at most: a lone member of
 * the "Freight Logistics Department" shouldn't hold its name up in four.
 */
export function headingSpan(label: string): number {
  return Math.max(1, Math.ceil(label.length / 28));
}

/**
 * A group's name over its tiles, with a line of its summary when it has two or
 * more; a letter alone when arranged by name.
 */
export function GroupHead({
  label,
  letter = false,
  summary,
  count,
  children,
}: {
  label: ReactNode;
  letter?: boolean;
  summary?: string | undefined;
  count: number;
  /** Over the heading's far end, shown with `group-hover/head`. */
  children?: ReactNode;
}) {
  const title = "text-[0.9375rem] leading-snug font-extrabold";
  if (letter)
    return (
      <h2 className={cx(title, "border-b border-ui-line pb-2")}>{label}</h2>
    );
  return (
    <div className="group/head relative border-b border-ui-line pb-2">
      {/* Two lines in all: the summary is clipped away when the name needs both. */}
      <div className="max-h-10 overflow-hidden">
        <h2 className={cx(title, "line-clamp-2 leading-5 text-balance")}>
          {label}
        </h2>
        {summary && count >= 2 ? (
          <p className="line-clamp-1 text-[0.8125rem] leading-5 text-ui-soft">
            {summary}
          </p>
        ) : null}
      </div>
      {children}
    </div>
  );
}

/** For the control or link around `CastTile`. */
export const CAST_TILE =
  "group/card flex w-full flex-col gap-2 rounded-2xl text-start outline-none";

/**
 * Someone's face, name and one line, in a control or link with the `CAST_TILE`
 * look. Nothing else, and nothing on hover: it does one thing, open them.
 */
export function CastTile({
  name,
  face,
  presence,
  note,
  lively = false,
  children,
}: {
  name: string;
  face?: string | undefined;
  presence?: Presence;
  note?: string | undefined;
  /** The note is what they are doing now. */
  lively?: boolean;
  /** Drawn over the face, like a badge in a corner. */
  children?: ReactNode;
}) {
  return (
    <>
      <Portrait
        name={name}
        face={face}
        presence={presence}
        className="aspect-square w-full rounded-2xl transition-[translate,box-shadow] duration-200 ease-[cubic-bezier(0.3,1.3,0.5,1)] group-hover/card:-translate-y-0.5 group-hover/card:shadow-ui group-focus-visible/card:outline-2 group-focus-visible/card:outline-offset-2 group-focus-visible/card:outline-ui-primary motion-reduce:transition-none"
      >
        {children}
      </Portrait>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="line-clamp-2 text-[0.875rem] leading-tight font-bold">
          {name}
        </span>
        {note ? (
          <span
            className={
              lively
                ? "truncate text-xs font-bold text-ui-accent-ink group-data-[presence=offstage]/card:text-ui-soft"
                : "truncate text-xs text-ui-soft"
            }
          >
            {note}
          </span>
        ) : null}
      </span>
    </>
  );
}

/**
 * The previous and next in `order`, wrapping round, like turning a page of a
 * yearbook. Undefined when `id` isn't in it.
 */
export function placeInCast(
  order: readonly string[],
  id: string,
):
  | {
      readonly index: number;
      readonly total: number;
      readonly prev: string | undefined;
      readonly next: string | undefined;
    }
  | undefined {
  const index = order.indexOf(id);
  if (index < 0) return undefined;
  const total = order.length;
  if (total < 2) return { index, total, prev: undefined, next: undefined };
  return {
    index,
    total,
    prev: order[(index - 1 + total) % total],
    next: order[(index + 1) % total],
  };
}

/**
 * Back to the cast, and the previous and next person in it. ← and → turn the
 * page too, unless a control that uses them has focus.
 */
export function CastNav({
  back,
  previous,
  next,
  index,
  total,
  onTurn,
}: {
  back: ReactNode;
  previous: ReactNode;
  next: ReactNode;
  index: number;
  total: number;
  onTurn: (to: "previous" | "next") => void;
}) {
  const t = useTranslations("pages");
  useEffect(() => {
    if (total < 2) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          "input, textarea, select, audio, [contenteditable], [role=tablist], [role=radiogroup], [role=slider], [role=menu], [role=dialog], [role=listbox]",
        )
      )
        return;
      event.preventDefault();
      onTurn(event.key === "ArrowLeft" ? "previous" : "next");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [total, onTurn]);
  return (
    <nav aria-label={t("cast.label")} className="flex items-center gap-1">
      {back}
      {total > 1 ? (
        <>
          <span className="ms-auto text-xs font-bold text-ui-soft tabular-nums">
            {t("cast.position", { index: index + 1, total })}
          </span>
          {previous}
          {next}
        </>
      ) : null}
    </nav>
  );
}
