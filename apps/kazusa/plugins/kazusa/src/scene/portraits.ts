import path from "node:path";
import type { PortraitsResponse } from "@kazusa/client";
import { splitPictureName } from "@kazusa/client";
import { fileMtime, pictureVersion, type PictureSource } from "../pictures.ts";
import { declaredOutfits } from "../stickers/stickers.ts";
import {
  isPacked,
  portraitsDir,
  readPortraitFiles,
  readPortraitsManifest,
  type PortraitPlacement,
} from "./portrait-files.ts";

/** The moods a figure rests in when nothing else is asked for, best first. */
export const RESTING_MOODS = ["neutral", "calm", "content", "happy"];

export interface Portrait extends PictureSource {
  /** `[<outfit>-]<mood>`, the same name as the sticker of the same look. */
  readonly name: string;
  /** The file's mtime in base 36: a new file is a new URL. */
  readonly version: string;
  /** The outfit's word, when `stickers.json` declares the name's first word. */
  readonly outfit?: string;
  /** The rest of the name, dashes kept. */
  readonly mood: string;
  /** From `portraits.json`, when it says anything for this picture. */
  readonly placement?: PortraitPlacement;
}

export interface PortraitSet {
  /** By name, sorted. */
  readonly portraits: ReadonlyMap<string, Portrait>;
  /**
   * What the figure rests in (`restingPortrait`); absent when no picture is in
   * the usual clothes, and such a character isn't drawn.
   */
  readonly default?: string;
  readonly size?: readonly [number, number];
  readonly eyeline?: number;
}

/**
 * The picture a figure rests in: in the usual clothes, since nobody changes
 * outfit yet (§6.4), in the first of `RESTING_MOODS` there is, else the first
 * usual picture by name. None when every picture is of an outfit.
 */
function restingPortrait<
  P extends { readonly outfit?: string; readonly mood: string },
>(pictures: readonly P[]): P | undefined {
  const usual = pictures.filter(({ outfit }) => outfit === undefined);
  for (const resting of RESTING_MOODS) {
    const found = usual.find(({ mood }) => mood === resting);
    if (found) return found;
  }
  return usual[0];
}

/** A placement's set fields, or nothing when it has none. */
function definedOf(
  placement: PortraitPlacement | undefined,
): PortraitPlacement | undefined {
  if (placement === undefined) return undefined;
  const { centre, floor, eyes, scale, offset } = placement;
  const set = {
    ...(centre === undefined ? {} : { centre }),
    ...(floor === undefined ? {} : { floor }),
    ...(eyes === undefined ? {} : { eyes }),
    ...(scale === undefined ? {} : { scale }),
    ...(offset === undefined ? {} : { offset }),
  };
  return Object.keys(set).length > 0 ? set : undefined;
}

/**
 * A workspace's portraits (`<workspace>/portraits/`), whole figures named as
 * its stickers are, read from disk on every call: per scene member, never per
 * roster row. Outfits are the ones `stickers/stickers.json` declares. A broken
 * or missing manifest leaves the whole pictures usable.
 */
export function readPortraits(workspace: string): PortraitSet {
  const manifest = readPortraitsManifest(workspace);
  const { size, eyeline, placement } = manifest;
  const pictures = readPortraitFiles(workspace, manifest);
  if (pictures.length === 0) return { portraits: new Map() };
  const outfits = declaredOutfits(workspace);
  const portraits = new Map<string, Portrait>();
  for (const picture of pictures) {
    const { name, modified } = picture;
    const { prefix, rest } = splitPictureName(name, outfits);
    const placed = definedOf(placement?.[name] ?? placement?.[prefix ?? ""]);
    portraits.set(name, {
      ...picture,
      version: pictureVersion(modified),
      ...(prefix === undefined ? {} : { outfit: prefix }),
      mood: rest,
      ...(placed === undefined ? {} : { placement: placed }),
    });
  }
  const resting = restingPortrait([...portraits.values()]);
  return {
    portraits,
    ...(resting === undefined ? {} : { default: resting.name }),
    ...(size === undefined ? {} : { size }),
    ...(eyeline === undefined ? {} : { eyeline }),
  };
}

/** Browser URL of a portrait; the version keeps it cacheable forever. */
export function portraitUrl(
  agentId: string,
  portrait: { readonly name: string; readonly version: string },
): string {
  const query = new URLSearchParams({
    id: agentId,
    name: portrait.name,
    v: portrait.version,
  });
  return `/kazusa/portrait?${query}`;
}

/** A character's set as `GET /kazusa/portraits` sends it. */
export function portraitsOnWire(
  agentId: string,
  set: PortraitSet,
): PortraitsResponse {
  return {
    portraits: [...set.portraits.values()].map((portrait) => ({
      name: portrait.name,
      url: portraitUrl(agentId, portrait),
      ...(portrait.outfit === undefined ? {} : { outfit: portrait.outfit }),
      mood: portrait.mood,
      ...(portrait.placement === undefined
        ? {}
        : { placement: portrait.placement }),
    })),
    ...(set.default === undefined ? {} : { default: set.default }),
    ...(set.size === undefined ? {} : { size: [set.size[0], set.size[1]] }),
    ...(set.eyeline === undefined ? {} : { eyeline: set.eyeline }),
  };
}

/** The default per portraits folder, while what it was chosen by stands. */
const defaults = new Map<
  string,
  { readonly key: string; readonly portrait?: Portrait }
>();

/**
 * The default portrait's URL, for the roster, and absent for a character who
 * isn't drawn: one `stat` for a character without portraits, and a few with
 * them. The folders are listed again only when they change (a picture added,
 * removed or renamed) or a manifest does; a picture replaced in place changes
 * only its own mtime, which is read each time.
 */
export function defaultPortraitUrl(
  agentId: string,
  workspace: string,
): string | undefined {
  const dir = portraitsDir(workspace);
  const listed = fileMtime(dir);
  if (listed === undefined) return undefined;
  const manifest = path.join(dir, "portraits.json");
  const written = fileMtime(manifest);
  const key = [
    listed,
    fileMtime(path.join(dir, "patches")),
    fileMtime(path.join(dir, "bodies")),
    written,
    fileMtime(path.join(workspace, "stickers", "stickers.json")),
  ].join(":");
  let cached = defaults.get(dir);
  if (cached?.key !== key) {
    const set = readPortraits(workspace);
    const portrait =
      set.default === undefined ? undefined : set.portraits.get(set.default);
    cached = { key, ...(portrait ? { portrait } : {}) };
    defaults.set(dir, cached);
  }
  const { portrait } = cached;
  if (!portrait) return undefined;
  const parts = [
    fileMtime(portrait.file),
    ...(portrait.patch ? [fileMtime(portrait.patch.file)] : []),
    ...(isPacked(workspace, portrait) ? [written] : []),
  ];
  const times = parts.filter((time) => time !== undefined);
  if (times.length < parts.length) {
    // Gone since the listing, within the folder's mtime resolution.
    defaults.delete(dir);
    return undefined;
  }
  return portraitUrl(agentId, {
    name: portrait.name,
    version: pictureVersion(Math.max(...times)),
  });
}
