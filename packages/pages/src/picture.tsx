"use client";

import type { ReactNode } from "react";
import { cx } from "./cx";

/** A quiet checkerboard, so a cut-out figure reads as one whole. */
export const CHECKER =
  "bg-ui-ground bg-[conic-gradient(var(--ui-tint)_25%,transparent_0_50%,var(--ui-tint)_0_75%,transparent_0)] bg-[length:16px_16px]";

/** One picture in a gallery, whole on a quiet checkerboard. */
export function PictureFrame({
  src,
  alt,
  aspect = "aspect-square",
  fit = "whole",
  className,
  children,
}: {
  src: string;
  alt: string;
  aspect?: string;
  /** `face`: the top of a tall figure, where the mood shows. */
  fit?: "whole" | "face";
  className?: string | undefined;
  /** Drawn over it. */
  children?: ReactNode;
}) {
  return (
    <div
      className={cx(
        "group/tile relative overflow-hidden rounded-[1rem] inset-ring inset-ring-ui-line transition-[box-shadow,scale] duration-200",
        CHECKER,
        aspect,
        className,
      )}
    >
      <img
        src={src}
        alt={alt}
        loading="lazy"
        draggable={false}
        className={cx(
          "size-full",
          fit === "face" ? "object-cover object-top" : "object-contain",
        )}
      />
      {children}
    </div>
  );
}

/** For a list of `Backdrop`s: a place at each time of day. */
export const BACKDROPS =
  "grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-3";

/** A place's picture and when it is. */
export function Backdrop({ src, time }: { src: string; time: string }) {
  return (
    <figure className="flex min-w-0 flex-col gap-1.5">
      <PictureFrame src={src} alt="" aspect="aspect-video" fit="face" />
      <figcaption className="truncate text-[0.8125rem] font-bold capitalize">
        {time}
      </figcaption>
    </figure>
  );
}

/**
 * A decorative picture filling its box, cropped to cover it. It fades in once
 * it has arrived, over whatever the box shows meanwhile (a tint holds its
 * place).
 */
export function Picture({
  src,
  position,
  className,
}: {
  src: string;
  /** What to keep in view when it's cropped, as `object-position`. */
  position?: string;
  className?: string;
}) {
  return (
    <div className={cx("overflow-hidden bg-ui-tint", className)}>
      <img
        key={src}
        src={src}
        alt=""
        draggable={false}
        onLoad={(event) => {
          event.currentTarget.dataset.loaded = "";
        }}
        style={{ objectPosition: position }}
        className="size-full object-cover opacity-0 transition-opacity duration-300 select-none data-loaded:opacity-100 motion-reduce:transition-none"
      />
    </div>
  );
}
