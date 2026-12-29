"use client";

import type {
  WikiCharacterResponse,
  WikiPicture,
  WikiSticker,
} from "@kazusa/client";
import { CHECKER, PictureDrop, PictureDropTrigger } from "@kazusa/pages";
import { ImageUpIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { isAnimated, squarePicture } from "@/lib/square-picture";
import { saveStickers, uploadPicture } from "@/lib/source/wiki/editor";
import { Button } from "@/ui/button";
import { CheckBox } from "@/ui/checkbox";
import { cropImage, SquareCropper, type Square } from "@/ui/cropper";
import { cx } from "@/ui/cx";
import { Dialog, DialogClose, DialogFoot, DialogPanel } from "@/ui/dialog";
import { RadioCard, RadioList } from "@/ui/radio-list";
import { toast } from "@/ui/toast";
import { failureText } from "../wiki/failure";
import {
  MoodField,
  nameByMood,
  onReject,
  PictureSlot,
  WIKI,
} from "../wiki/pictures";
import { byOutfit } from "./by-outfit";

/** A sticker's side at most, as the Gateway cuts them from portraits. */
const STICKER_PX = 256;

/** The picture that isn't a portrait; no portrait can be called this. */
const PICTURE = "@picture";

/** A sticker being changed, or a new one in an outfit. */
export interface StickerDraft {
  readonly outfit: string | undefined;
  readonly sticker?: WikiSticker;
  /** The picture it was given on its tile. */
  readonly file?: File;
}

interface OwnPicture {
  readonly file: Blob;
  /** The whole of it on a square, to crop. */
  readonly url: string;
  readonly side: number;
  /** The file is that square already. */
  readonly square: boolean;
  readonly animated: boolean;
}

/** A picture of its own, made ready to crop: a file, or the sticker's URL. */
function useOwnPicture(from: File | string | undefined): {
  readonly own: OwnPicture | undefined;
  readonly failed: boolean;
} {
  const [read, setRead] = useState<{
    from: File | string;
    own?: OwnPicture;
  }>();
  useEffect(() => {
    if (!from) return;
    let gone = false;
    let url: string | undefined;
    const prepare = async (): Promise<OwnPicture> => {
      let file: Blob;
      if (typeof from === "string") {
        const answer = await fetch(from);
        if (!answer.ok) throw new Error(answer.statusText);
        file = await answer.blob();
      } else file = from;
      const animated = await isAnimated(file);
      const { picture, side } = animated
        ? { picture: file, side: 0 }
        : await squarePicture(file);
      url = URL.createObjectURL(picture);
      return { file, url, side, square: picture === file, animated };
    };
    void prepare().then(
      (own) => {
        if (gone) URL.revokeObjectURL(own.url);
        else setRead({ from, own });
      },
      () => {
        if (!gone) setRead({ from });
      },
    );
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [from]);
  const current = read && read.from === from ? read : undefined;
  return { own: current?.own, failed: Boolean(current && !current.own) };
}

/**
 * Adds a sticker or changes its picture: a square of any of their portraits, or
 * of a picture from this device.
 */
export function StickerDialog({
  character,
  draft,
  onClose,
  onChanged,
}: {
  character: WikiCharacterResponse;
  draft: StickerDraft | undefined;
  onClose: () => void;
  onChanged: () => Promise<unknown>;
}) {
  return (
    <Dialog
      open={draft !== undefined}
      onOpenChange={(open) => !open && onClose()}
    >
      {draft ? (
        <StickerForm
          character={character}
          draft={draft}
          onDone={onClose}
          onChanged={onChanged}
        />
      ) : null}
    </Dialog>
  );
}

function StickerForm({
  character: { id, name: characterName, portraits, stickers, outfits },
  draft: { outfit, sticker, file: given },
  onDone,
  onChanged,
}: {
  character: WikiCharacterResponse;
  draft: StickerDraft;
  onDone: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const t = useTranslations("characters.stickerDialog");
  const tEditor = useTranslations("characters.looksEditor");
  const tWiki = useTranslations("wiki.actions");
  const scope = {
    outfit,
    outfits: Object.keys(outfits),
    taken: new Set(stickers.map(({ name }) => name)),
  };
  // Those of the outfit it's in first.
  const groups = byOutfit(portraits, outfits)
    .filter(({ pictures }) => pictures.length)
    .sort((a, b) => Number(b.outfit === outfit) - Number(a.outfit === outfit));

  /** Where a sticker of that portrait would start: as those like it are cut. */
  const usualSquare = (portrait: WikiPicture | undefined) => {
    if (!portrait) return undefined;
    const cuts = stickers.filter(({ cut }) => cut);
    return (
      cuts.find(({ cut }) => cut?.portrait === portrait.name) ??
      cuts.find((one) => one.cut?.outfit && one.outfit === portrait.outfit)
    )?.cut?.square;
  };

  const [picture, setPicture] = useState<File | string | undefined>(
    given ?? (sticker && !sticker.cut ? sticker.url : undefined),
  );
  const [source, setSource] = useState<string | undefined>(() => {
    if (picture) return PICTURE;
    if (sticker) return sticker.cut?.portrait;
    const [first] = groups;
    return (
      first?.pictures.find(({ name }) => !scope.taken.has(name)) ??
      first?.pictures.find(({ mood }) => mood === "neutral") ??
      first?.pictures[0]
    )?.name;
  });
  const portrait = portraits.find(({ name }) => name === source);
  // Kept by picture: one that is looked at again is as it was left.
  const [squares, setSquares] = useState<Readonly<Record<string, Square>>>(
    sticker?.cut ? { [sticker.cut.portrait]: sticker.cut.square } : {},
  );
  const square = (source && squares[source]) || usualSquare(portrait);
  const [others, setOthers] = useState(false);
  const [typed, setTyped] = useState<string>();
  const [busy, setBusy] = useState(false);
  const { own, failed } = useOwnPicture(picture);

  const suggested = portrait && !nameByMood(portrait.mood, scope).taken;
  const mood = typed ?? (suggested ? portrait.mood : "");
  const named = nameByMood(mood, scope);
  const name = sticker?.name ?? named.name;
  const chosen = source === PICTURE ? own : portrait;
  const animated = source === PICTURE && own?.animated;
  const ready =
    chosen &&
    (animated || square) &&
    name &&
    (sticker || (!named.taken && !named.otherOutfit));
  // Those that show the same part of their own look as this one can.
  const sharing =
    source === name
      ? stickers.filter((one) => one.cut?.outfit && one.outfit === outfit)
      : [];
  const alike = sharing.filter((one) => one.name !== name);

  const take = (file: File) => {
    setPicture(file);
    setSource(PICTURE);
    setSquares(({ [PICTURE]: _last, ...rest }) => rest);
  };

  const save = async () => {
    if (source !== PICTURE) {
      if (!source || !square) return;
      const cut = {
        mood: sticker?.mood ?? named.word,
        portrait: source,
        square: [...square] as [number, number, number],
        // One left where they are keeps following them.
        outfit:
          (others && alike.length > 0) ||
          square.every((side, at) => side === sharing[0]?.cut?.square[at]),
      };
      await saveStickers({ id, cuts: { [name]: cut } });
    } else {
      if (!own) return;
      const whole = !square || square[2] === own.side;
      // The picture it already has, left as it was.
      if (typeof picture === "string" && (own.animated || whole)) return;
      const asIs =
        own.animated || (whole && own.square && own.side <= STICKER_PX);
      const cut =
        asIs || !square
          ? own.file
          : await cropImage(
              own.url,
              {
                x: square[0],
                y: square[1],
                width: square[2],
                height: square[2],
              },
              {
                type: "image/webp",
                quality: 0.9,
                width: Math.min(STICKER_PX, square[2]),
              },
            );
      await uploadPicture(
        {
          kind: "sticker",
          owner: id,
          name,
          ...(sticker ? {} : { mood: named.word }),
        },
        cut,
      );
    }
    await onChanged();
    if (!sticker) toast.success(tEditor("addedPicture", { picture: name }));
  };

  const shown = source === PICTURE ? own?.url : portrait?.url;
  // Named in the middle of a sentence elsewhere: "el sticker…" in Spanish.
  const title = sticker
    ? tEditor("stickerWhat", { name: characterName, picture: sticker.name })
    : tEditor("addStickerTitle", { name: characterName });
  return (
    <DialogPanel
      size="lg"
      title={title.charAt(0).toUpperCase() + title.slice(1)}
      description={
        sticker
          ? undefined
          : outfit
            ? t("outfitDescription", { outfit })
            : t("usualDescription")
      }
    >
      <form
        noValidate
        className="flex min-h-0 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready || busy) return;
          setBusy(true);
          void save()
            .then(onDone)
            .catch((failure: unknown) => toast.error(failureText(failure)))
            .finally(() => setBusy(false));
        }}
      >
        <PictureDrop limits={WIKI} onFile={take} onReject={onReject}>
          {({ dragging }) => (
            <div
              className={cx(
                "-mx-5 -my-1 grid min-h-0 gap-4 overflow-y-auto px-5 py-1 sm:-m-1 sm:rounded-[1.25rem] sm:p-1 sm:grid-cols-[17rem_minmax(0,1fr)] sm:grid-rows-[auto_minmax(0,1fr)] sm:gap-x-5 sm:overflow-visible",
                dragging && "bg-ui-tint",
              )}
            >
              {sticker ? null : (
                <div className={source ? "sm:col-start-2" : "sm:col-span-2"}>
                  <MoodField value={mood} onChange={setTyped} named={named} />
                </div>
              )}
              {source === undefined ? (
                <div className="grid sm:col-span-2">
                  <PictureSlot dragging={dragging} />
                </div>
              ) : (
                <>
                  <div className="flex min-w-0 flex-col gap-3 max-sm:mx-auto max-sm:w-64 sm:col-start-1 sm:row-span-2 sm:row-start-1">
                    {!shown || animated ? (
                      <div
                        className={cx(
                          "grid aspect-square place-items-center rounded-2xl text-center text-sm inset-ring inset-ring-ui-line",
                          CHECKER,
                        )}
                      >
                        {failed ? (
                          <p
                            role="alert"
                            className="px-4 font-bold text-ui-danger"
                          >
                            {t("unreadable")}
                          </p>
                        ) : shown ? (
                          <img
                            src={shown}
                            alt=""
                            className="size-full rounded-2xl object-contain"
                          />
                        ) : (
                          <LoaderCircleIcon
                            aria-hidden
                            className="size-5 text-ui-soft motion-safe:animate-ui-spin"
                          />
                        )}
                      </div>
                    ) : (
                      <SquareCropper
                        src={shown}
                        label={t("crop")}
                        zoomLabel={t("zoom")}
                        square={square}
                        onSquareChange={(next) =>
                          setSquares((last) => ({ ...last, [source]: next }))
                        }
                      />
                    )}
                    {animated ? (
                      <p className="text-sm text-ui-soft">{t("moving")}</p>
                    ) : sticker ? (
                      <div className="min-h-5">
                        {alike.length ? (
                          <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm leading-5 font-semibold">
                            <CheckBox
                              checked={others}
                              onCheckedChange={(checked) =>
                                setOthers(checked === true)
                              }
                            />
                            {t("cropOthers", { count: alike.length + 1 })}
                          </label>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <div
                    className={cx(
                      "flex min-w-0 flex-col gap-2 sm:col-start-2 sm:min-h-0",
                      sticker ? "sm:row-span-2 sm:h-84" : "sm:h-74",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-bold">{t("picture")}</h3>
                      <PictureDropTrigger
                        render={
                          <Button
                            size="sm"
                            tone="soft"
                            icon={<ImageUpIcon aria-hidden />}
                          />
                        }
                      >
                        {t("upload")}
                      </PictureDropTrigger>
                    </div>
                    <RadioList
                      label={t("picture")}
                      value={source}
                      onValueChange={setSource}
                      className="-mx-5 -my-1 gap-3 px-5 py-1 max-sm:flex-row max-sm:items-end max-sm:overflow-x-auto sm:-m-1 sm:min-h-0 sm:overflow-y-auto sm:p-1"
                    >
                      {own ? (
                        <div className={LOOKS}>
                          <Choice
                            value={PICTURE}
                            picked={source === PICTURE}
                            label={
                              typeof picture === "string"
                                ? t("ownPicture")
                                : t("uploaded")
                            }
                            url={own.url}
                          />
                        </div>
                      ) : null}
                      {groups.map((group) => (
                        <div
                          key={group.outfit ?? ""}
                          className="flex flex-col gap-1.5"
                        >
                          {groups.length > 1 ? (
                            <h4
                              className={cx(
                                "text-[0.8125rem] font-semibold text-ui-soft max-sm:sticky max-sm:left-0 max-sm:w-fit",
                                group.outfit && "capitalize",
                              )}
                            >
                              {group.outfit ?? tEditor("usualClothes")}
                            </h4>
                          ) : null}
                          <div className={LOOKS}>
                            {group.pictures.map((one) => (
                              <Choice
                                key={one.name}
                                value={one.name}
                                picked={source === one.name}
                                label={one.mood}
                                url={
                                  stickers.find(
                                    ({ cut }) => cut?.portrait === one.name,
                                  )?.url ?? one.url
                                }
                              />
                            ))}
                          </div>
                        </div>
                      ))}
                    </RadioList>
                  </div>
                </>
              )}
            </div>
          )}
        </PictureDrop>
        <DialogFoot>
          <DialogClose render={<Button tone="ghost" disabled={busy} />}>
            {tWiki("cancel")}
          </DialogClose>
          <Button type="submit" tone="primary" pending={busy} disabled={!ready}>
            {tWiki("confirm")}
          </Button>
        </DialogFoot>
      </form>
    </DialogPanel>
  );
}

/** A row to swipe through on a phone, a grid beside the crop elsewhere. */
const LOOKS =
  "flex gap-2 *:w-17 *:shrink-0 sm:grid sm:grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))] sm:*:w-auto";

/** One picture a sticker can be cut from: the face, where one is known. */
function Choice({
  value,
  picked,
  label,
  url,
}: {
  value: string;
  picked: boolean;
  label: string;
  url: string;
}) {
  const card = useRef<HTMLLabelElement>(null);
  // Brings it into sight in the list, and leaves the dialog where it is.
  useEffect(() => {
    const list = card.current?.closest('[role="radiogroup"]');
    if (!picked || !card.current || !list) return;
    const own = card.current.getBoundingClientRect();
    const seen = list.getBoundingClientRect();
    const below = own.bottom > seen.bottom || own.top < seen.top;
    list.scrollBy({
      left: (own.left + own.right - seen.left - seen.right) / 2,
      top: below ? (own.top + own.bottom - seen.top - seen.bottom) / 2 : 0,
    });
  }, [picked]);
  return (
    <RadioCard
      ref={card}
      value={value}
      label={label}
      className="gap-1 [&>span:nth-child(2)]:text-xs [&>span:nth-child(2)]:capitalize"
      frameClassName={cx("aspect-square flex-none rounded-xl", CHECKER)}
    >
      <img
        src={url}
        alt=""
        loading="lazy"
        draggable={false}
        className="size-full object-cover object-top"
      />
    </RadioCard>
  );
}
