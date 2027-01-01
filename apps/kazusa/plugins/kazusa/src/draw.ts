import { readFile } from "node:fs/promises";
import type sharp from "sharp";
import type { SharpOptions } from "sharp";
import { pictureBehind, type PictureSource } from "./pictures.ts";

/** A sticker's side at most: one cut from a smaller square stays that size. */
const STICKER_PX = 256;
/** Far over any portrait: a world's pictures can come from anyone. */
const LIMITS: SharpOptions = { limitInputPixels: 4096 * 4096 };
/** About 10 MB: a scene's cast and the stickers of a lively chat. */
const MAX_KEPT = 64;

const kept = new Map<string, Promise<Buffer | undefined>>();
/** Three are drawn at a time: a page asks for thirty at once, megabytes each. */
const lanes = Array<Promise<unknown>>(3).fill(Promise.resolve());
let asked = 0;

// Ignored: Next would leave a link to it in its build, and an installer can't
// hold links.
let loadSharp = async (): Promise<typeof sharp> =>
  (await import(/* turbopackIgnore: true */ "sharp")).default;

/** Has every picture drawn with the `sharp` this gives (`sharp.ts`). */
export function drawWith(load: () => Promise<typeof sharp>): void {
  loadSharp = load;
}

export interface Pixels {
  readonly data: Buffer;
  readonly info: {
    readonly width: number;
    readonly height: number;
    readonly channels: 1 | 2 | 3 | 4;
  };
}

async function bytesOf(file: string): Promise<Buffer | undefined> {
  const behind = await pictureBehind(file);
  // Untraced: Next would otherwise take the whole project for its files.
  return (
    behind &&
    readFile(/* turbopackIgnore: true */ behind.file).catch(() => undefined)
  );
}

/** A picture's pixels, four numbers each; `undefined` when it isn't one. */
export async function pixelsOf(file: string): Promise<Pixels | undefined> {
  const sharp = await loadSharp();
  const bytes = await bytesOf(file);
  // Never by its path: sharp would remember a picture replaced since.
  return (
    bytes &&
    sharp(bytes, LIMITS)
      // Upright, as a browser shows it: a phone's photo may lie on its side.
      .autoOrient()
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
      .catch(() => undefined)
  );
}

/** Copies `from` over `onto`, its top left corner at `[left, top]` there. */
function put(from: Pixels, onto: Pixels, left: number, top: number): void {
  const { width, height } = onto.info;
  const start = Math.max(0, -left);
  const end = Math.min(from.info.width, width - left);
  if (start >= end) return;
  for (let y = Math.max(0, -top); y < from.info.height && top + y < height; y++)
    // See-through parts replace what is there too: nothing is blended.
    from.data.copy(
      onto.data,
      ((top + y) * width + left + start) * 4,
      (y * from.info.width + start) * 4,
      (y * from.info.width + end) * 4,
    );
}

async function draw(source: PictureSource): Promise<Buffer | undefined> {
  // Loaded by the first picture that needs it; most worlds have none.
  const sharp = await loadSharp();
  const whole = await pixelsOf(source.file);
  if (!whole) return undefined;
  if (source.patch) {
    const patch = await pixelsOf(source.patch.file);
    if (!patch) return undefined;
    put(patch, whole, ...source.patch.at);
  }
  let picture = sharp(whole.data, { raw: whole.info });
  if (source.cut) {
    // What reaches past the picture's edge stays see-through.
    const [left, top, side] = source.cut;
    const square: Pixels = {
      data: Buffer.alloc(side * side * 4),
      info: { width: side, height: side, channels: 4 },
    };
    put(whole, square, -left, -top);
    picture = sharp(square.data, { raw: square.info }).resize(
      STICKER_PX,
      STICKER_PX,
      { withoutEnlargement: true },
    );
  }
  return picture
    .webp({ quality: 90, alphaQuality: 90, smartSubsample: true, effort: 2 })
    .toBuffer();
}

/**
 * A picture with a `patch` or a `cut`, drawn as WebP; `undefined` when a part
 * of it is gone or doesn't fit. The latest are kept, since everyone watching a
 * scene asks for the same ones.
 */
function drawPicture(source: PictureSource): Promise<Buffer | undefined> {
  const { file, modified, patch, cut } = source;
  const key = JSON.stringify([file, modified, patch, cut]);
  let drawn = kept.get(key);
  if (!drawn) {
    const lane = asked++ % lanes.length;
    drawn = (lanes[lane] ?? Promise.resolve())
      .then(() => draw(source))
      .catch((): undefined => {
        // Not a picture after all.
        return undefined;
      });
    lanes[lane] = drawn;
  }
  kept.delete(key);
  kept.set(key, drawn);
  for (const oldest of kept.keys()) {
    if (kept.size <= MAX_KEPT) break;
    kept.delete(oldest);
  }
  void drawn.then((bytes) => {
    if (!bytes) kept.delete(key);
  });
  return drawn;
}

/** Whether a picture has no file of its own to send. */
export const isDrawn = ({ patch, cut }: PictureSource): boolean =>
  patch !== undefined || cut !== undefined;

/** A picture as it is sent; `undefined` when it is gone or isn't one. */
export const pictureBytes = (
  source: PictureSource,
): Promise<Buffer | undefined> =>
  isDrawn(source) ? drawPicture(source) : bytesOf(source.file);
