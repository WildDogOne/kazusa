"use client";

import {
  splitPictureName,
  WIKI_MAX_PICTURE_BYTES,
  WIKI_PICTURE_TYPES,
} from "@kazusa/client";
import {
  CHECKER,
  DropTile as Slot,
  PictureDrop,
  PictureDropTrigger,
  type PictureLimits,
  PictureOverlay as Overlay,
  PictureTile as Tile,
} from "@kazusa/pages";
import { ImagePlusIcon } from "lucide-react";
import { useEffect, useMemo, useState, type ComponentProps } from "react";
import { useTranslations } from "use-intl";
import { toast } from "@/ui/toast";
import { toPictureName } from "@/lib/wiki/text";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";
import {
  AlertDialog,
  AlertPanel,
  Dialog,
  DialogClose,
  DialogFoot,
  DialogPanel,
} from "@/ui/dialog";
import { TextField } from "@/ui/field";
import { failureText } from "./failure";

export const WIKI: PictureLimits = {
  types: WIKI_PICTURE_TYPES,
  maxBytes: WIKI_MAX_PICTURE_BYTES,
};

export const onReject = (title: string, description: string) =>
  void toast.error(title, { description });

/** Runs an upload, with the picture busy meanwhile and a failure said aloud. */
function useBusy() {
  const [busy, setBusy] = useState(false);
  const run = (work: () => Promise<void>) => {
    setBusy(true);
    void work()
      .catch((failure: unknown) => toast.error(failureText(failure)))
      .finally(() => setBusy(false));
  };
  return [busy, run] as const;
}

function AskToRemove({
  what,
  open,
  onOpenChange,
  onConfirm,
}: {
  what: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const t = useTranslations("wiki");
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertPanel
        danger
        title={t("pictures.removeTitle", { what })}
        description={t("pictures.removeDescription")}
        onConfirm={onConfirm}
      />
    </AlertDialog>
  );
}

/** The shared `PictureOverlay`, asking first and saying what went wrong. */
export function PictureOverlay({
  what,
  onReplace,
  onRemove,
  ...props
}: Pick<ComponentProps<typeof Overlay>, "what" | "missing"> & {
  onReplace: (file: File) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const [busy, run] = useBusy();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Overlay
        {...props}
        what={what}
        limits={WIKI}
        busy={busy}
        onFile={(file) => run(() => onReplace(file))}
        onReject={onReject}
        onRemove={() => setAsking(true)}
      />
      <AskToRemove
        what={what}
        open={asking}
        onOpenChange={setAsking}
        onConfirm={() => run(onRemove)}
      />
    </>
  );
}

/**
 * The shared `PictureTile`, for whoever runs the world to change, asking first
 * and saying what went wrong.
 */
export function PictureTile({
  what,
  editable,
  confirmRemove = true,
  limits = WIKI,
  onChange,
  onReplace,
  onRemove,
  ...props
}: Omit<ComponentProps<typeof Tile>, "editing"> & {
  editable: boolean;
  /** Opens an editor of its own, where Replace would choose a file. */
  onChange?: () => void;
  /** Ask before removing; off where Cancel takes it back. */
  confirmRemove?: boolean;
  /** When not what the Wiki takes. */
  limits?: PictureLimits;
  onReplace: (file: File) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const [busy, run] = useBusy();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Tile
        {...props}
        what={what}
        editing={
          editable
            ? {
                limits,
                busy,
                onFile: (file) => run(() => onReplace(file)),
                onReject,
                ...(onChange ? { onChange } : {}),
                onRemove: () =>
                  confirmRemove ? setAsking(true) : run(onRemove),
              }
            : undefined
        }
      />
      <AskToRemove
        what={what}
        open={asking}
        onOpenChange={setAsking}
        onConfirm={() => run(onRemove)}
      />
    </>
  );
}

/** The shared `DropTile`, saying what went wrong. */
export function DropTile({
  limits = WIKI,
  onFile,
  ...props
}: Pick<ComponentProps<typeof Slot>, "label" | "aspect"> & {
  /** When not what the Wiki takes. */
  limits?: PictureLimits;
  onFile: (file: File) => Promise<void>;
}) {
  const [busy, run] = useBusy();
  return (
    <Slot
      {...props}
      limits={limits}
      busy={busy}
      onFile={(file) => run(() => onFile(file))}
      onReject={onReject}
    />
  );
}

/** Whose pictures a new one joins. */
export interface MoodScope {
  /** The one it's in; their usual clothes without. */
  outfit: string | undefined;
  /** The words of every outfit they have. */
  outfits: readonly string[];
  taken: ReadonlySet<string>;
}

/**
 * What a picture of a mood is called: `<outfit>-<mood>`, as the character's
 * tools know it. One already there, or that would read as another outfit's, is
 * refused.
 */
export function nameByMood(
  mood: string,
  { outfit, outfits, taken }: MoodScope,
): {
  readonly word: string;
  readonly name: string;
  readonly taken: boolean;
  readonly otherOutfit: string | undefined;
} {
  const word = toPictureName(mood);
  const name = word ? (outfit ? `${outfit}-${word}` : word) : "";
  const { prefix, rest } = splitPictureName(name, new Set(outfits));
  return {
    word,
    name,
    taken: taken.has(name),
    otherOutfit: rest === word ? undefined : prefix,
  };
}

/** The mood a new picture is named by. */
export function MoodField({
  value,
  onChange,
  named: { name, taken, otherOutfit },
}: {
  value: string;
  onChange: (mood: string) => void;
  named: ReturnType<typeof nameByMood>;
}) {
  const t = useTranslations("wiki.pictures.addDialog");
  return (
    <TextField
      label={t("moodLabel")}
      value={value}
      autoFocus={!value}
      autoComplete="off"
      placeholder={t("moodPlaceholder")}
      error={
        taken
          ? t("nameTaken", { name })
          : otherOutfit
            ? t("otherOutfit", { outfit: otherOutfit })
            : undefined
      }
      description={name ? t("savedAs", { name }) : undefined}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** Where a picture is chosen inside a `PictureDrop`, showing the one that was. */
export function PictureSlot({
  dragging,
  preview,
}: {
  dragging: boolean;
  preview?: string | undefined;
}) {
  const t = useTranslations("wiki.pictures.addDialog");
  return (
    <PictureDropTrigger
      className={cx(
        "grid aspect-[4/3] place-items-center overflow-hidden rounded-[1rem] border-2 border-dashed border-ui-line text-sm font-bold text-ui-soft transition-colors hover:border-ui-primary hover:text-ui-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary",
        CHECKER,
        dragging && "border-ui-primary text-ui-primary",
      )}
    >
      {preview ? (
        <img src={preview} alt="" className="size-full object-contain" />
      ) : (
        <span className="flex flex-col items-center gap-1.5">
          <ImagePlusIcon aria-hidden className="size-6" />
          {t("chooseOrDrop")}
        </span>
      )}
    </PictureDropTrigger>
  );
}

/** Adds a portrait under a mood's name, in one outfit. */
export function AddPictureDialog({
  open,
  onOpenChange,
  ...form
}: Omit<ComponentProps<typeof AddPictureForm>, "onDone"> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <AddPictureForm {...form} onDone={() => onOpenChange(false)} />
      ) : null}
    </Dialog>
  );
}

function AddPictureForm({
  title,
  scope,
  onAdd,
  onDone,
}: {
  title: string;
  scope: MoodScope;
  onAdd: (name: string, mood: string, file: File) => Promise<void>;
  onDone: () => void;
}) {
  const t = useTranslations("wiki");
  const [mood, setMood] = useState("");
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const named = nameByMood(mood, scope);
  const preview = useMemo(
    () => (file ? URL.createObjectURL(file) : undefined),
    [file],
  );
  useEffect(
    () => () => (preview ? URL.revokeObjectURL(preview) : undefined),
    [preview],
  );
  const ready = file && named.name && !named.taken && !named.otherOutfit;
  return (
    <DialogPanel
      title={title}
      description={
        scope.outfit
          ? t("pictures.addDialog.outfitDescription", { outfit: scope.outfit })
          : t("pictures.addDialog.usualDescription")
      }
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          setBusy(true);
          void onAdd(named.name, named.word, file)
            .then(onDone)
            .catch((failure: unknown) => toast.error(failureText(failure)))
            .finally(() => setBusy(false));
        }}
      >
        <MoodField value={mood} onChange={setMood} named={named} />
        <PictureDrop limits={WIKI} onFile={setFile} onReject={onReject}>
          {({ dragging }) => (
            <PictureSlot dragging={dragging} preview={preview} />
          )}
        </PictureDrop>
        <DialogFoot>
          <DialogClose render={<Button tone="ghost" disabled={busy} />}>
            {t("actions.cancel")}
          </DialogClose>
          <Button type="submit" tone="primary" pending={busy} disabled={!ready}>
            {t("actions.confirm")}
          </Button>
        </DialogFoot>
      </form>
    </DialogPanel>
  );
}
