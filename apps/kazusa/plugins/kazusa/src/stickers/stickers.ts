import { readFileSync } from "node:fs";
import path from "node:path";
import { splitPictureName } from "@kazusa/client";
import { z } from "zod";
import {
  fileMtime,
  PICTURE_NAME,
  pictureVersion,
  readPictures,
  type Picture,
  type PictureSource,
  type Square,
} from "../pictures.ts";
import {
  byFileName,
  isPacked,
  portraitsDir,
  readPortraitFiles,
  readPortraitsManifest,
  STICKER_SQUARE,
} from "../scene/portrait-files.ts";

/** `stickers/stickers.json`: what the files can't say. */
const MANIFEST = z.object({
  /** Every outfit but the usual clothes, by the word that prefixes its names. */
  outfits: z.record(z.string(), z.string().trim().min(1)).optional(),
  stickers: z
    .record(
      z.string(),
      z
        .object({
          look: z.string().trim().min(1).optional(),
          /** Not one of theirs, though their portrait could give it. */
          hidden: z.boolean().optional().catch(undefined),
          /** Any of their portraits it is cut from, and the square of it. */
          cut: z
            .object({ portrait: PICTURE_NAME, square: STICKER_SQUARE })
            .optional()
            .catch(undefined),
        })
        .loose(),
    )
    .optional(),
});

export interface Sticker extends PictureSource {
  readonly name: string;
  /** The file's mtime in base 36: a new file is a new URL. */
  readonly version: string;
  /** What it shows, mood first. */
  readonly look: string;
  /** What is worn, when it isn't the usual clothes. */
  readonly outfit?: string;
  /** That outfit's word, as a character's `outfit` state names it. */
  readonly outfitWord?: string;
}

export interface StickerSet {
  /** By name, sorted. */
  readonly stickers: ReadonlyMap<string, Sticker>;
  /** Outfit word → what is worn, for outfits some sticker shows. */
  readonly outfits: ReadonlyMap<string, string>;
}

const EMPTY: StickerSet = { stickers: new Map(), outfits: new Map() };

/** The manifest, or none when it is missing or broken: names alone. */
function readManifest(file: string): z.infer<typeof MANIFEST> {
  try {
    return MANIFEST.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return {};
  }
}

/** Where a `stickers.json` can't be read, which leaves all of it out. */
export function stickersProblem(value: unknown): string | undefined {
  return MANIFEST.safeParse(value).error?.issues[0]?.path.join(".");
}

/**
 * Outfit word → what is worn, as a workspace's `stickers/stickers.json`
 * declares them, whether or not a sticker shows them. Portraits share this
 * vocabulary.
 */
export function declaredOutfits(
  workspace: string,
): ReadonlyMap<string, string> {
  return new Map(
    Object.entries(
      readManifest(path.join(workspace, "stickers", "stickers.json")).outfits ??
        {},
      // A blank word names nothing anyone could wear or be told of.
    ).filter(([word]) => word.trim() !== ""),
  );
}

/** One of a workspace's stickers, before its words. */
export interface StickerPicture extends Picture {
  /** The portrait it is cut from, when it has no file. */
  readonly portrait?: string;
  /** That square is its outfit's, not its own. */
  readonly shared?: boolean;
}

/**
 * The stickers cut from a workspace's portraits: those `stickers.json` gives a
 * `cut`, and every packed look of an outfit with a `placement.sticker` in
 * `portraits.json`. A whole portrait gives none by itself, since one put there
 * by hand may be framed any way.
 */
export function cutStickers(workspace: string): StickerPicture[] {
  const portraits = readPortraitsManifest(workspace);
  const { placement = {} } = portraits;
  const manifestFile = path.join(workspace, "stickers", "stickers.json");
  const manifest = readManifest(manifestFile);
  const own = Object.entries(manifest.stickers ?? {}).filter(
    ([name, { cut, hidden }]) =>
      cut && !hidden && PICTURE_NAME.safeParse(name).success,
  );
  if (!own.length && !Object.values(placement).some(({ sticker }) => sticker))
    return [];
  const dir = portraitsDir(workspace);
  const looks = new Map(
    readPortraitFiles(workspace, portraits).map((look) => [look.name, look]),
  );
  const cuts = new Map<string, StickerPicture>();
  const add = (
    name: string,
    look: Picture | undefined,
    cut: Square | undefined,
    writtenIn: string,
    shared: boolean,
  ) => {
    if (!look || !cut || cuts.has(name)) return;
    const modified = Math.max(look.modified, fileMtime(writtenIn) ?? 0);
    const contentType = "image/webp";
    const portrait = look.name;
    cuts.set(name, {
      ...look,
      name,
      contentType,
      modified,
      cut,
      portrait,
      shared,
    });
  };
  for (const [name, { cut }] of own)
    if (cut)
      add(name, looks.get(cut.portrait), cut.square, manifestFile, false);
  const outfits = new Map(Object.entries(manifest.outfits ?? {}));
  const squaresFile = path.join(dir, "portraits.json");
  for (const [name, look] of looks) {
    if (!isPacked(workspace, look) || manifest.stickers?.[name]?.hidden)
      continue;
    const { prefix = "" } = splitPictureName(name, outfits);
    add(name, look, placement[prefix]?.sticker, squaresFile, true);
  }
  return [...cuts.values()];
}

/**
 * A workspace's stickers: the files in `stickers/`, and those cut from its
 * portraits, where a file of the same name wins.
 */
export function readStickerFiles(workspace: string): StickerPicture[] {
  const files = readPictures(path.join(workspace, "stickers")) ?? [];
  const names = new Set(files.map(({ name }) => name));
  const cuts = cutStickers(workspace).filter(({ name }) => !names.has(name));
  return cuts.length ? [...files, ...cuts].sort(byFileName) : files;
}

const sets = new Map<
  string,
  { readonly key: string; readonly set: StickerSet }
>();

/**
 * A workspace's stickers (`<workspace>/stickers/`), read from disk on every
 * call and parsed again whenever a picture or the manifest changes, so edits
 * apply from the next turn without a restart. Synchronous, for tool factories.
 * A broken manifest leaves the pictures usable under their bare names.
 */
export function readStickers(workspace: string): StickerSet {
  const dir = path.join(workspace, "stickers");
  const manifestFile = path.join(dir, "stickers.json");
  const pictures = readStickerFiles(workspace);
  if (pictures.length === 0) return EMPTY;
  const key = JSON.stringify([
    fileMtime(manifestFile) ?? null,
    pictures.map(({ name, file, modified }) => [name, file, modified]),
  ]);
  const cached = sets.get(dir);
  if (cached?.key === key) return cached.set;

  const manifest = readManifest(manifestFile);
  const declared = new Map(Object.entries(manifest.outfits ?? {}));
  const stickers = new Map<string, Sticker>();
  const outfits = new Map<string, string>();
  for (const picture of pictures) {
    const { name, modified } = picture;
    const { prefix: outfitWord, rest } = splitPictureName(name, declared);
    const mood = rest.replaceAll("-", " ");
    const outfit = outfitWord ? declared.get(outfitWord) : undefined;
    if (outfitWord && outfit) outfits.set(outfitWord, outfit);
    stickers.set(name, {
      ...picture,
      version: pictureVersion(modified),
      look: manifest.stickers?.[name]?.look ?? mood,
      ...(outfitWord && outfit ? { outfit, outfitWord } : {}),
    });
  }
  const set = { stickers, outfits };
  sets.set(dir, { key, set });
  return set;
}

/**
 * The stickers a character is offered: those of what they are wearing (`worn`,
 * an outfit's word, or nothing in the usual clothes), or where that outfit has
 * none, those that name no outfit. Not every world draws stickers per outfit.
 */
export function wornStickers(
  set: StickerSet,
  worn: string | undefined,
): Sticker[] {
  const of = (outfit: string | undefined) =>
    [...set.stickers.values()].filter(
      ({ outfitWord }) => outfitWord === outfit,
    );
  const theirs = of(worn);
  return theirs.length ? theirs : of(undefined);
}

/**
 * What everyone reads for a sticker, frozen when it is sent: "Aris, laughing
 * with eyes shut, in a maid dress".
 */
export function stickerText(senderName: string, sticker: Sticker): string {
  return [
    senderName,
    sticker.look,
    ...(sticker.outfit ? [`in ${sticker.outfit}`] : []),
  ].join(", ");
}

/** Browser URL of a sent sticker; the version keeps it cacheable forever. */
export function stickerUrl(
  agentId: string,
  sticker: { readonly name: string; readonly v: string },
): string {
  const query = new URLSearchParams({
    id: agentId,
    name: sticker.name,
    v: sticker.v,
  });
  return `/kazusa/sticker?${query}`;
}
