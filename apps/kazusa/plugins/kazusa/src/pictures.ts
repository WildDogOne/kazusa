import { readdirSync, statSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

/**
 * A picture's name, and a backdrop set's: lowercase words joined by `-`. A look
 * is `[<outfit>-]<mood>`, a backdrop `[<state>-]<time>`.
 */
export const PICTURE_NAME = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(64);

/** Raster formats only, as for avatars: an SVG could run script on our origin. */
const RASTER_TYPES: Readonly<Record<string, string>> = {
  webp: "image/webp",
  png: "image/png",
  gif: "image/gif",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  avif: "image/avif",
};

const rasterType = (file: string): string | undefined =>
  RASTER_TYPES[path.extname(file).slice(1).toLowerCase()];

/**
 * The file behind a picture, links followed, and its size: only when that is a
 * picture too, so a link named `calm.webp` can't serve the world's secrets.
 */
export async function pictureBehind(
  file: string,
): Promise<{ readonly file: string; readonly size: number } | undefined> {
  try {
    const real = await realpath(file);
    const info = await stat(real);
    return rasterType(real) && info.isFile()
      ? { file: real, size: info.size }
      : undefined;
  } catch {
    return undefined;
  }
}

export interface Picture {
  readonly name: string;
  readonly file: string;
  readonly contentType: string;
  readonly modified: number;
}

export const fileMtime = (file: string): number | undefined => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
};

/** The file's mtime in base 36: a new file is a new URL. */
export const pictureVersion = (modified: number): string =>
  Math.trunc(modified).toString(36);

/** The picture name an entry would serve under, if it is a raster picture. */
export function pictureEntry(
  entry: string,
): { readonly name: string; readonly contentType: string } | undefined {
  const ext = path.extname(entry).slice(1).toLowerCase();
  const name = entry.slice(0, -(ext.length + 1));
  const contentType = RASTER_TYPES[ext];
  return contentType && PICTURE_NAME.safeParse(name).success
    ? { name, contentType }
    : undefined;
}

/** A folder's entries, sorted, or `undefined` when it can't be listed. */
function listEntries(dir: string): string[] | undefined {
  try {
    return readdirSync(dir).sort();
  } catch {
    return undefined;
  }
}

/**
 * A folder's raster pictures by name, sorted, each with its mtime (one replaced
 * in place is a new version). When two files share a name, the first by file
 * name wins. `undefined` when the folder can't be listed.
 */
export function readPictures(dir: string): Picture[] | undefined {
  const entries = listEntries(dir);
  if (!entries) return undefined;
  const seen = new Set<string>();
  return entries.flatMap((entry) => {
    const picture = pictureEntry(entry);
    if (!picture || seen.has(picture.name)) return [];
    const file = path.join(dir, entry);
    const modified = fileMtime(file);
    if (modified === undefined) return [];
    seen.add(picture.name);
    return [{ ...picture, file, modified }];
  });
}

/**
 * Splits `<prefix>-<rest>` when the name starts with a declared prefix (an
 * outfit, a place's state) and something follows it; otherwise the whole name
 * is the rest. A prefix may have dashes of its own (`school-uniform`): the
 * longest declared one that fits wins. `rest` keeps its dashes.
 */
export function splitPictureName(
  name: string,
  declared: { keys(): Iterable<string> },
): { readonly prefix?: string; readonly rest: string } {
  let prefix: string | undefined;
  for (const word of declared.keys())
    if (
      word &&
      name.startsWith(`${word}-`) &&
      name.length > word.length + 1 &&
      word.length > (prefix?.length ?? 0)
    )
      prefix = word;
  return prefix === undefined
    ? { rest: name }
    : { prefix, rest: name.slice(prefix.length + 1) };
}
