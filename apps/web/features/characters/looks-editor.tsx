"use client";

import {
  takenByOutfit,
  type WikiCharacterResponse,
  type WikiSticker,
} from "@kazusa/client";
import { AddTile } from "@kazusa/pages";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";
import { toast } from "@/ui/toast";
import {
  removePicture,
  saveStickers,
  uploadPicture,
} from "@/lib/source/wiki/editor";
import { toPictureName } from "@/lib/wiki/text";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";
import { AlertDialog, AlertPanel } from "@/ui/dialog";
import { TextArea, TextInput } from "@/ui/input";
import { failureText } from "../wiki/failure";
import { AddPictureDialog, PictureTile } from "../wiki/pictures";
import { byOutfit } from "./by-outfit";
import { StickerDialog, type StickerDraft } from "./sticker-dialog";

/** One line of words, shown whole. Saved on leaving, put back if that fails. */
function SavedOnLeave({
  value,
  label,
  placeholder,
  onSave,
  className,
}: {
  value: string;
  label: string;
  placeholder?: string;
  onSave: (text: string) => Promise<unknown>;
  className?: string;
}) {
  const [text, setText] = useState(value);
  const [saving, setSaving] = useState(false);
  return (
    <TextArea
      rows={1}
      value={text}
      aria-label={label}
      placeholder={placeholder}
      disabled={saving}
      className={className}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        if (saving || text === value) return;
        const next = text.trim().replace(/\s+/g, " ");
        if (next === value) return;
        setSaving(true);
        void onSave(next)
          .catch((failure: unknown) => {
            setText(value);
            toast.error(failureText(failure));
          })
          .finally(() => setSaving(false));
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.currentTarget.blur();
      }}
    />
  );
}

function OutfitHead({
  id,
  outfit,
  worn,
  empty,
  onChanged,
}: {
  id: string;
  outfit: string | undefined;
  worn: string;
  empty: boolean;
  onChanged: () => Promise<unknown>;
}) {
  const t = useTranslations("characters.looksEditor");
  const [asking, setAsking] = useState(false);
  if (!outfit)
    return (
      <h3 className="text-[0.9375rem] font-extrabold">{t("usualClothes")}</h3>
    );
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-[0.9375rem] font-extrabold capitalize">{outfit}</h3>
      <div className="flex items-start gap-2">
        <SavedOnLeave
          key={worn}
          value={worn}
          label={t("outfitDescriptionLabel", { outfit })}
          placeholder={t("whatIsWorn")}
          className="max-w-xl flex-1 resize-none py-2 text-sm leading-normal"
          onSave={async (text) => {
            if (!text) throw new Error(t("outfitDescriptionRequired"));
            await saveStickers({ id, outfits: { [outfit]: text } });
            await onChanged();
          }}
        />
        {empty ? (
          <Button
            tone="danger"
            size="sm"
            icon={<Trash2Icon aria-hidden />}
            onClick={() => setAsking(true)}
          >
            {t("removeOutfit")}
          </Button>
        ) : null}
      </div>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertPanel
          danger
          title={t("removeOutfitTitle", { outfit })}
          description={t("removeOutfitDescription")}
          onConfirm={() =>
            void saveStickers({ id, outfits: { [outfit]: null } })
              .then(onChanged)
              .catch((failure: unknown) => toast.error(failureText(failure)))
          }
        />
      </AlertDialog>
    </div>
  );
}

/**
 * Their looks, opened to be changed: each outfit's portraits, then the
 * stickers, pictures replaced by dropping one on them, new ones added by mood,
 * what a sticker shows and what an outfit is said in words, and outfits added
 * and taken away. Each change saves as it is made.
 */
export function LooksEditor({
  character,
  onChanged,
  onClose,
}: {
  character: WikiCharacterResponse;
  onChanged: () => Promise<unknown>;
  /** Back to the looks; each change is already saved by then. */
  onClose: () => void;
}) {
  const t = useTranslations("characters.looksEditor");
  const [addingLook, setAddingLook] = useState<{
    outfit: string | undefined;
  }>();
  const [sticker, setSticker] = useState<StickerDraft>();
  const [word, setWord] = useState("");
  const [worn, setWorn] = useState("");
  const wordError = useId();
  const { id, name } = character;
  const portraits = byOutfit(character.portraits, character.outfits);
  const stickers = byOutfit<WikiSticker>(character.stickers, character.outfits);
  const newWord = toPictureName(word);
  const outfits = Object.keys(character.outfits);
  const known = outfits.includes(newWord);
  const moved =
    newWord && !known
      ? takenByOutfit(
          newWord,
          outfits,
          [...character.portraits, ...character.stickers].map((p) => p.name),
        )
      : undefined;
  const canAdd = Boolean(newWord) && Boolean(worn.trim()) && !known && !moved;
  const uploadLook = async (picture: string, file: File, mood?: string) => {
    await uploadPicture(
      { kind: "portrait", owner: id, name: picture, mood },
      file,
    );
    await onChanged();
  };
  const remove = async (kind: "portrait" | "sticker", picture: string) => {
    await removePicture({ kind, owner: id, name: picture });
    await onChanged();
  };

  return (
    <div className="flex flex-col gap-9">
      {portraits.map(({ outfit, pictures }, index) => (
        <section
          key={outfit ?? ""}
          aria-label={outfit ?? t("usualClothes")}
          className="flex flex-col gap-4 motion-safe:animate-ui-rise"
        >
          <OutfitHead
            id={id}
            outfit={outfit}
            worn={outfit ? (character.outfits[outfit] ?? "") : ""}
            empty={pictures.length === 0 && !stickers[index]?.pictures.length}
            onChanged={onChanged}
          />
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-3">
            {pictures.map((portrait) => (
              <li key={portrait.name}>
                <PictureTile
                  url={portrait.url}
                  name={portrait.mood}
                  what={t("portraitWhat", {
                    name,
                    picture: portrait.name,
                  })}
                  aspect="aspect-[4/5]"
                  fit="face"
                  editable
                  onReplace={(file) => uploadLook(portrait.name, file)}
                  onRemove={() => remove("portrait", portrait.name)}
                />
              </li>
            ))}
            <li>
              <AddTile
                label={t("addLook")}
                aspect="aspect-[4/5]"
                onClick={() => setAddingLook({ outfit })}
              />
            </li>
          </ul>
        </section>
      ))}

      <form
        noValidate
        className="flex flex-wrap items-end gap-2 border-t border-ui-line pt-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canAdd) return;
          void saveStickers({ id, outfits: { [newWord]: worn.trim() } })
            .then(onChanged)
            .then(() => {
              setWord("");
              setWorn("");
            })
            .catch((failure: unknown) => toast.error(failureText(failure)));
        }}
      >
        <label className="flex w-40 flex-col gap-1.5 text-sm font-bold">
          {t("newOutfit")}
          <TextInput
            value={word}
            placeholder={t("newOutfitPlaceholder")}
            aria-invalid={moved ? true : undefined}
            aria-describedby={moved ? wordError : undefined}
            className={cx("h-9", moved && "inset-ring-ui-danger")}
            onChange={(event) => setWord(event.target.value)}
          />
        </label>
        {moved ? (
          <p
            id={wordError}
            role="alert"
            className="basis-full text-xs font-semibold text-ui-danger sm:order-last"
          >
            {t("outfitTakesPicture", { picture: moved })}
          </p>
        ) : null}
        <label className="flex min-w-60 flex-1 flex-col gap-1.5 text-sm font-bold">
          {t("whatIsWorn")}
          <TextInput
            value={worn}
            placeholder={t("whatIsWornPlaceholder")}
            className="h-9"
            onChange={(event) => setWorn(event.target.value)}
          />
        </label>
        <Button
          type="submit"
          tone="soft"
          icon={<PlusIcon aria-hidden />}
          disabled={!canAdd}
        >
          {t("addOutfit")}
        </Button>
      </form>

      <section
        aria-label={t("stickers")}
        className="flex flex-col gap-6 border-t border-ui-line pt-6"
      >
        <h3 className="text-[0.9375rem] font-extrabold">{t("stickers")}</h3>
        {stickers.map(({ outfit, pictures }) => (
          <section
            key={outfit ?? ""}
            aria-label={outfit ?? t("stickers")}
            className="flex flex-col gap-2"
          >
            {outfit ? (
              <h4 className="text-[0.8125rem] font-bold text-ui-soft capitalize">
                {outfit}
              </h4>
            ) : null}
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-3">
              {pictures.map((sticker) => (
                <li key={sticker.name}>
                  <PictureTile
                    url={sticker.url}
                    name={sticker.mood}
                    what={t("stickerWhat", {
                      name,
                      picture: sticker.name,
                    })}
                    editable
                    onChange={() => setSticker({ outfit, sticker })}
                    onReplace={async (file) =>
                      setSticker({ outfit, sticker, file })
                    }
                    onRemove={() => remove("sticker", sticker.name)}
                  >
                    <SavedOnLeave
                      key={sticker.look ?? ""}
                      value={sticker.look ?? ""}
                      label={t("stickerShowsLabel", {
                        sticker: sticker.name,
                      })}
                      placeholder={t("stickerShowsPlaceholder", {
                        mood: sticker.mood,
                      })}
                      className="resize-none px-2.5 py-1.5 text-xs leading-normal"
                      onSave={async (text) => {
                        await saveStickers({
                          id,
                          looks: { [sticker.name]: text || null },
                        });
                        await onChanged();
                      }}
                    />
                  </PictureTile>
                </li>
              ))}
              <li>
                <AddTile
                  label={t("addSticker")}
                  onClick={() => setSticker({ outfit })}
                />
              </li>
            </ul>
          </section>
        ))}
      </section>

      <AddPictureDialog
        open={addingLook !== undefined}
        onOpenChange={(open) => !open && setAddingLook(undefined)}
        title={t("addLookTitle", { name })}
        scope={{
          outfit: addingLook?.outfit,
          outfits,
          taken: new Set(character.portraits.map((p) => p.name)),
        }}
        onAdd={async (picture, mood, file) => {
          await uploadLook(picture, file, mood);
          toast.success(t("addedPicture", { picture }));
        }}
      />
      <StickerDialog
        character={character}
        draft={sticker}
        onClose={() => setSticker(undefined)}
        onChanged={onChanged}
      />
      <div
        role="region"
        aria-label={t("editingBarLabel")}
        className="sticky bottom-3 z-20 flex items-center gap-2 rounded-[1.25rem] ui-raised px-3 py-2"
      >
        <p className="min-w-0 flex-1 px-1 text-[0.8125rem] font-semibold text-ui-soft">
          {t("autosaveNote")}
        </p>
        <Button tone="primary" size="sm" onClick={onClose}>
          {t("closeEditor")}
        </Button>
      </div>
    </div>
  );
}
