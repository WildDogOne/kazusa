"use client";

import {
  ImageCropper,
  ImageCropperImage,
  ImageCropperSelection,
  ImageCropperViewport,
  ImageCropperZoom,
} from "@ui-sdk/react/image-cropper";
import { MoveIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react";
import { useState } from "react";
import { CHECKER, cx } from "@kazusa/pages";

export { cropImage } from "@ui-sdk/react/image";

/** `[left, top, side]`, in the picture's own pixels. */
export type Square = readonly [number, number, number];

const THUMB =
  "[&::-webkit-slider-thumb]:size-5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-ui-primary [&::-moz-range-thumb]:size-5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-ui-primary";

/**
 * Chooses the square of a picture to keep: the frame stays still and shows what
 * is kept, and the picture is dragged and zoomed under it. Until a square is
 * chosen, it's the widest one at the picture's top, where a figure's face is. A
 * sign in the corner says it moves, until it has been.
 */
export function SquareCropper({
  src,
  label,
  zoomLabel,
  square,
  onSquareChange,
  className,
}: {
  src: string;
  /** What it crops, as a screen reader hears it. */
  label: string;
  zoomLabel: string;
  square: Square | undefined;
  onSquareChange: (square: Square) => void;
  className?: string;
}) {
  const [moved, setMoved] = useState(false);
  return (
    <ImageCropper
      key={src}
      src={src}
      aria-label={label}
      mode="frame"
      aspectRatio={1}
      maxZoom={10}
      crop={
        square && {
          x: square[0],
          y: square[1],
          width: square[2],
          height: square[2],
        }
      }
      onCropChange={({ x, y, width }, { reason, cancel }) => {
        // R turns it, which a square of the picture can't say.
        if (reason === "rotate-key") return cancel();
        if (reason !== "image-load") setMoved(true);
        const top = reason === "image-load" && !square ? 0 : y;
        onSquareChange([Math.round(x), Math.round(top), Math.round(width)]);
      }}
      className={cx("flex flex-col gap-3", className)}
    >
      <ImageCropperViewport
        className={cx(
          "aspect-square w-full cursor-grab touch-none rounded-[1rem] inset-ring inset-ring-ui-line data-dragging:cursor-grabbing",
          CHECKER,
        )}
      >
        <ImageCropperImage alt="" />
        <ImageCropperSelection
          aria-label={label}
          className="rounded-2xl outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ui-primary"
        />
        <span
          aria-hidden
          className={cx(
            "pointer-events-none absolute inset-e-2 bottom-2 grid size-7.5 place-items-center rounded-full bg-ui-surface text-ui-soft shadow-ui transition-opacity duration-300 [&_svg]:size-4",
            moved && "opacity-0",
          )}
        >
          <MoveIcon />
        </span>
      </ImageCropperViewport>
      <div className="flex items-center gap-2.5 text-ui-soft [&_svg]:size-4 [&_svg]:shrink-0">
        <ZoomOutIcon aria-hidden />
        <ImageCropperZoom
          aria-label={zoomLabel}
          className={cx(
            "h-1.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-ui-line outline-none focus-visible:outline-2 focus-visible:outline-offset-8 focus-visible:outline-ui-primary",
            THUMB,
          )}
        />
        <ZoomInIcon aria-hidden />
      </div>
    </ImageCropper>
  );
}
