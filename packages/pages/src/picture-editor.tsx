"use client";

import {
  FileInput,
  FileInputDropzone,
  FileInputTrigger,
} from "@ui-sdk/react/file-input";
import {
  ImagePlusIcon,
  ImageUpIcon,
  LoaderCircleIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { cx } from "./cx";
import { PictureFrame } from "./picture";

export { FileInputTrigger as PictureDropTrigger };

/** What a picture may be and weigh. */
export interface PictureLimits {
  readonly types: readonly string[];
  readonly maxBytes: number;
}

const TYPE_NAMES: Readonly<Record<string, string>> = {
  "image/webp": "WebP",
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "image/gif": "GIF",
  "image/avif": "AVIF",
};

/** What everything that takes a picture needs from the app around it. */
export interface PictureTaking {
  limits: PictureLimits;
  /** The last one is still being saved: no other can be given meanwhile. */
  busy?: boolean;
  onFile: (file: File) => void;
  /** Tells whoever gave a picture that can't be used, and what can. */
  onReject: (title: string, description: string) => void;
}

/**
 * Takes one picture, dropped anywhere on its children or chosen from a
 * `PictureDropTrigger` among them, and hands it on, holding nothing itself.
 */
export function PictureDrop({
  limits: { types, maxBytes },
  busy = false,
  onFile,
  onReject,
  children,
}: PictureTaking & {
  children: (state: { dragging: boolean }) => ReactNode;
}) {
  const t = useTranslations("pages.pictures");
  const locale = useLocale();
  return (
    <FileInput
      className="contents"
      accept={types}
      maxSize={maxBytes}
      disabled={busy}
      value={[]}
      onValueChange={([file]) => {
        if (file) onFile(file);
      }}
      onReject={() => {
        const formats = new Intl.ListFormat(locale, {
          style: "long",
          type: "disjunction",
        }).format(types.map((type) => TYPE_NAMES[type] ?? type));
        onReject(
          t("rejectTitle"),
          t("rejectDescription", {
            formats,
            maxMb: Math.round(maxBytes / 1024 / 1024),
          }),
        );
      }}
    >
      <FileInputDropzone className="contents">
        {(state: { dragging: boolean }) =>
          children({ dragging: state.dragging })
        }
      </FileInputDropzone>
    </FileInput>
  );
}

const OVER =
  "inline-flex h-7.5 shrink-0 items-center justify-center gap-1.5 rounded-full bg-ui-surface text-[0.8125rem] font-bold whitespace-nowrap text-ui-ink shadow-ui transition-[transform,background-color,color] duration-150 hover:bg-[color-mix(in_oklch,var(--ui-tint),var(--ui-ink)_8%)] active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[disabled]:active:scale-100 [&_svg]:size-4 [&_svg]:shrink-0";

// A finger gets more room than the button shows, without the two overlapping.
const ICON =
  "relative w-7.5 before:absolute before:-inset-x-1 before:-inset-y-1.75";

const SLOT =
  "flex flex-col items-center justify-center gap-1.5 rounded-[1rem] border-2 border-dashed border-ui-line text-[0.8125rem] font-bold text-ui-soft hover:border-ui-primary hover:text-ui-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary";

function Spinner({ className }: { className?: string }) {
  return (
    <LoaderCircleIcon
      aria-hidden
      className={cx("motion-safe:animate-ui-spin", className)}
    />
  );
}

/** Replace and Remove over a picture, and how replacing it is going. */
function PictureControls({
  what,
  busy,
  dragging,
  pinned = false,
  onChange,
  onRemove,
}: {
  what: string;
  busy: boolean;
  dragging: boolean;
  pinned?: boolean;
  /** Opens the app's own editor, instead of choosing a file. */
  onChange?: (() => void) | undefined;
  onRemove: () => void;
}) {
  const t = useTranslations("pages.pictures");
  return (
    <>
      {busy || dragging ? (
        <div className="absolute inset-0 grid place-items-center bg-[color-mix(in_oklch,var(--ui-surface)_70%,transparent)] text-sm font-bold motion-safe:animate-ui-fade-in">
          {busy ? <Spinner className="size-5" /> : t("dropToReplace")}
        </div>
      ) : null}
      <div
        className={cx(
          "absolute inset-e-1.5 top-1.5 flex gap-2",
          !pinned &&
            "opacity-0 transition-opacity duration-150 group-focus-within/tile:opacity-100 group-hover/tile:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100",
        )}
      >
        {onChange ? (
          <button
            type="button"
            aria-label={t("change", { what })}
            onClick={onChange}
            className={cx(OVER, ICON)}
          >
            <PencilIcon aria-hidden />
          </button>
        ) : (
          <FileInputTrigger
            aria-label={t("replace", { what })}
            className={cx(OVER, ICON)}
          >
            <ImageUpIcon aria-hidden />
          </FileInputTrigger>
        )}
        <button
          type="button"
          disabled={busy}
          data-disabled={busy ? "" : undefined}
          aria-label={t("remove", { what })}
          onClick={onRemove}
          className={cx(OVER, ICON, "text-ui-danger")}
        >
          <Trash2Icon aria-hidden />
        </button>
      </div>
    </>
  );
}

/**
 * Lies over a picture drawn elsewhere, like the one in `Infobox`, to replace it
 * (a picture dropped on it does too) or remove it, or to add the one that is
 * missing. Asking before one is removed is up to the app.
 */
export function PictureOverlay({
  what,
  missing,
  pinned = false,
  busy = false,
  onRemove,
  ...taking
}: PictureTaking & {
  /** How its buttons name it: "Hina's profile picture". */
  what: string;
  missing: boolean;
  /** Keeps its buttons in sight, as among a form's fields. */
  pinned?: boolean;
  onRemove: () => void;
}) {
  const t = useTranslations("pages.pictures");
  return (
    <PictureDrop {...taking} busy={busy}>
      {({ dragging }) => (
        <div
          className={cx(
            "absolute inset-0 rounded-[0.875rem] text-ui-ink",
            dragging && "inset-ring-2 inset-ring-ui-primary",
          )}
        >
          {missing ? (
            <FileInputTrigger
              className={cx(
                OVER,
                "absolute inset-x-0 bottom-3 mx-auto w-fit px-3",
              )}
            >
              {busy ? <Spinner /> : <ImagePlusIcon aria-hidden />}
              {dragging ? t("dropHere") : t("add")}
            </FileInputTrigger>
          ) : (
            <PictureControls
              what={what}
              busy={busy}
              dragging={dragging}
              pinned={pinned}
              onRemove={onRemove}
            />
          )}
        </div>
      )}
    </PictureDrop>
  );
}

/**
 * One picture in a gallery, whole on a checkerboard. With `editing`, Replace
 * (or Change, given `onChange`) and Remove sit on it, and it takes a picture
 * dropped on it.
 */
export function PictureTile({
  url,
  name,
  what,
  aspect = "aspect-square",
  fit = "whole",
  editing,
  children,
}: {
  url: string;
  /** What it's called, under it. */
  name: string;
  /** What it shows: "Hina's happy look". */
  what: string;
  aspect?: string;
  /** `face`: the top of a tall figure, where the mood shows. */
  fit?: "whole" | "face";
  editing?:
    | (PictureTaking & { onChange?: () => void; onRemove: () => void })
    | undefined;
  children?: ReactNode;
}) {
  const picture = (dragging: boolean) => (
    <PictureFrame
      src={url}
      alt={what}
      aspect={aspect}
      fit={fit}
      className={
        dragging ? "scale-[1.02] inset-ring-2 inset-ring-ui-primary" : undefined
      }
    >
      {editing ? (
        <PictureControls
          what={what}
          busy={editing.busy ?? false}
          dragging={dragging}
          onChange={editing.onChange}
          onRemove={editing.onRemove}
        />
      ) : null}
    </PictureFrame>
  );
  return (
    <figure className="flex min-w-0 flex-col gap-1.5">
      {editing ? (
        <PictureDrop {...editing}>
          {({ dragging }) => picture(dragging)}
        </PictureDrop>
      ) : (
        picture(false)
      )}
      <figcaption className="truncate text-[0.8125rem] font-bold capitalize">
        {name}
      </figcaption>
      {children}
    </figure>
  );
}

/** An empty slot that takes a picture under a name it already has. */
export function DropTile({
  label,
  aspect = "aspect-square",
  busy = false,
  ...taking
}: PictureTaking & { label: string; aspect?: string }) {
  const t = useTranslations("pages.pictures");
  return (
    <PictureDrop {...taking} busy={busy}>
      {({ dragging }) => (
        <div className="flex flex-col gap-1.5">
          <FileInputTrigger
            className={cx(
              SLOT,
              "transition-[border-color,color,background-color,scale] duration-200",
              aspect,
              dragging &&
                "scale-[1.02] border-ui-primary bg-ui-tint text-ui-primary",
            )}
          >
            {busy ? (
              <Spinner className="size-5" />
            ) : (
              <ImagePlusIcon aria-hidden className="size-5" />
            )}
            {dragging ? t("dropHere") : label}
          </FileInputTrigger>
          <span
            aria-hidden
            className="text-[0.8125rem] font-bold text-transparent"
          >
            .
          </span>
        </div>
      )}
    </PictureDrop>
  );
}

/** The tile at a gallery's end that adds one more, after asking its name. */
export function AddTile({
  label,
  aspect = "aspect-square",
  onClick,
}: {
  label: string;
  aspect?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        SLOT,
        "w-full px-2 transition-[border-color,color] duration-200",
        aspect,
      )}
    >
      <ImagePlusIcon aria-hidden className="size-5" />
      {label}
    </button>
  );
}
