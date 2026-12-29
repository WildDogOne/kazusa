import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { splitPictureName } from "@kazusa/client";
import sharp from "sharp";
import { pictureBytes, pixelsOf, type Pixels } from "../draw.ts";
import {
  fileMtime,
  readPictures,
  type Picture,
  type Square,
} from "../pictures.ts";
import {
  cutStickers,
  declaredOutfits,
  readStickerFiles,
} from "../stickers/stickers.ts";
import {
  isPacked,
  portraitsDir,
  readPortraitFiles,
  readPortraitsJson,
  readPortraitsManifest,
  writePortraitsJson,
} from "./portrait-files.ts";
import { RESTING_MOODS } from "./portraits.ts";

/** Pictures are compared in cells this wide; even, so colours line up. */
const CELL = 8;
/**
 * A cell differs when its pixels do by more than this on average, out of 255:
 * two saves of one drawing as lossy WebP differ by up to 4.
 */
const NOISE = 4;
/** Past this share of the picture, a patch isn't worth the drawing. */
const MAX_SHARE = 0.4;
/**
 * A sticker's side against the part of the face that changes, and how much of
 * its side it sits higher: how 418 outfits of Blue Archive were cropped by
 * eye.
 */
const STICKER_TO_FACE = 1.9;
const STICKER_RISE = 0.08;

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface Body {
  /** Its name in `bodies/`. */
  readonly on: string;
  readonly pixels: Pixels;
  /** The whole portrait it still is, until something is patched onto it. */
  look?: Picture;
}

export interface Packed {
  /** Looks kept as a patch on a body, or as the body itself. */
  readonly looks: number;
  /** Looks that are still whole pictures of their own. */
  readonly whole: number;
  /** Sticker files deleted, as the portrait gives the same picture. */
  readonly stickers: number;
  /** Size on disk of the portraits and stickers, in bytes. */
  readonly before: number;
  readonly after: number;
}

/** The smallest box of whole cells around everything that differs. */
function difference(a: Pixels, b: Pixels): Box | undefined {
  const { width, height } = a.info;
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  for (let y0 = 0; y0 < height; y0 += CELL)
    for (let x0 = 0; x0 < width; x0 += CELL) {
      const y1 = Math.min(y0 + CELL, height);
      const x1 = Math.min(x0 + CELL, width);
      let sum = 0;
      for (let y = y0; y < y1; y++)
        for (
          let at = (y * width + x0) * 4;
          at < (y * width + x1) * 4;
          at += 4
        ) {
          const aAlpha = a.data[at + 3] ?? 0;
          const bAlpha = b.data[at + 3] ?? 0;
          sum += Math.abs(aAlpha - bAlpha);
          // As they show: what a see-through pixel holds is nobody's business.
          for (let channel = at; channel < at + 3; channel++)
            sum +=
              Math.abs(
                (a.data[channel] ?? 0) * aAlpha -
                  (b.data[channel] ?? 0) * bAlpha,
              ) / 255;
        }
      if (sum / ((x1 - x0) * (y1 - y0) * 4) <= NOISE) continue;
      left = Math.min(left, x0);
      top = Math.min(top, y0);
      right = Math.max(right, x1);
      bottom = Math.max(bottom, y1);
    }
  if (right === 0) return undefined;
  // One cell more each way, for the soft edge of what differs.
  left = Math.max(0, left - CELL);
  top = Math.max(0, top - CELL);
  right = Math.min(width, right + CELL);
  bottom = Math.min(height, bottom + CELL);
  return { left, top, width: right - left, height: bottom - top };
}

const patchOf = ({ data, info }: Pixels, box: Box): Promise<Buffer> =>
  sharp(data, { raw: info })
    .extract(box)
    .webp({ quality: 90, smartSubsample: true })
    .toBuffer();

/** The square a sticker shows, around the part of the faces that changes. */
function squareAround(boxes: readonly Box[], { info }: Pixels): Square {
  const left = Math.min(...boxes.map((box) => box.left));
  const top = Math.min(...boxes.map((box) => box.top));
  const right = Math.max(...boxes.map((box) => box.left + box.width));
  const bottom = Math.max(...boxes.map((box) => box.top + box.height));
  const side = Math.min(
    Math.round(Math.max(right - left, bottom - top) * STICKER_TO_FACE),
    info.width,
    info.height,
  );
  const within = (middle: number, length: number) =>
    Math.round(Math.min(Math.max(0, middle - side / 2), length - side));
  return [
    within((left + right) / 2, info.width),
    within((top + bottom) / 2 - side * STICKER_RISE, info.height),
    side,
  ];
}

/** Stickers are compared at this size, on grey. */
const SMALL = 24;
/** Out of 255: the same drawing cut twice differs by up to 6 on average. */
const SAME_SQUARE = 8;
/** And by up to 17 anywhere, past what all the outfit's stickers share. */
const SAME_FACE = 18;
/** In what is see-through, on average: past it, one has its own background. */
const SAME_OUTLINE = 32;

const smallOf = (picture: Buffer): Promise<Buffer> =>
  sharp(picture)
    .flatten({ background: "#808080" })
    .resize(SMALL, SMALL, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer();

async function hasSameOutline(a: Buffer, b: Buffer): Promise<boolean> {
  const [one, other] = await Promise.all(
    [a, b].map((picture) =>
      sharp(picture)
        .ensureAlpha()
        .extractChannel("alpha")
        .resize(SMALL, SMALL, { fit: "fill" })
        .raw()
        .toBuffer(),
    ),
  );
  const apart = [...(one ?? [])].reduce(
    (sum, value, at) => sum + Math.abs(value - (other?.[at] ?? 0)),
    0,
  );
  return apart / (SMALL * SMALL) <= SAME_OUTLINE;
}

/**
 * Which of an outfit's sticker files show what its square cuts. A square a
 * pixel off changes every sticker the same way, so that is taken out first:
 * what is left on one alone is another face, or something drawn onto it. Fewer
 * than three can't tell the two apart, and are only dropped when they match.
 */
async function sameStickers(
  pairs: readonly { readonly file: string; readonly cut: Buffer }[],
): Promise<string[]> {
  const differences = await Promise.all(
    pairs.map(async ({ file, cut }) => {
      const [own, given] = await Promise.all([
        smallOf(readFileSync(file)),
        smallOf(cut),
      ]);
      return Array.from(own, (value, at) => value - (given[at] ?? 0));
    }),
  );
  const shared = differences[0]?.map((_value, at) => {
    const values = differences.map((one) => one[at] ?? 0).sort((a, b) => a - b);
    return values.length < 3 ? 0 : (values[values.length >> 1] ?? 0);
  });
  return pairs.flatMap(({ file }, index) => {
    const one = differences[index] ?? [];
    const mean =
      one.reduce((sum, value) => sum + Math.abs(value), 0) / one.length;
    return mean <= SAME_SQUARE &&
      one.every(
        (value, at) => Math.abs(value - (shared?.[at] ?? 0)) <= SAME_FACE,
      )
      ? [file]
      : [];
  });
}

/** With two, packing the one in use would bring the other out. */
function hasOneFile(file: string): boolean {
  const { dir, name } = path.parse(file);
  return (
    readdirSync(dir).filter((entry) => path.parse(entry).name === name)
      .length === 1
  );
}

/** An animation would be left with its first picture alone. */
async function isStill(file: string): Promise<boolean> {
  const bytes = readFileSync(file);
  // sharp doesn't say when a PNG is one: that has this before its pixels.
  if (bytes.subarray(0, bytes.indexOf("IDAT")).includes("acTL")) return false;
  return ((await sharp(bytes).metadata()).pages ?? 1) === 1;
}

/** The body `pixels` takes the smallest patch on, when that is worth it. */
function bestFit(
  bodies: readonly Body[],
  pixels: Pixels,
): { readonly body: Body; readonly box?: Box } | undefined {
  const { width, height } = pixels.info;
  let best: { body: Body; box?: Box } | undefined;
  let least = width * height * MAX_SHARE;
  for (const body of bodies) {
    const { info } = body.pixels;
    if (info.width !== width || info.height !== height) continue;
    const box = difference(body.pixels, pixels);
    const area = box ? box.width * box.height : 0;
    if (area >= least) continue;
    least = area;
    best = { body, ...(box ? { box } : {}) };
  }
  return best;
}

const sizeOf = (dirs: readonly string[]): number =>
  dirs
    .flatMap((dir) => readPictures(dir) ?? [])
    .reduce((total, { file }) => total + statSync(file).size, 0);

/**
 * Keeps a workspace's portraits small: where an outfit's looks are the same
 * picture but for the face, one is kept whole as the body and the others as
 * only their patch on it. Pictures that don't line up stay as they are, and so
 * do animations and a look with two files.
 *
 * Looks packed this way need no sticker files. An outfit without any gets a
 * square around its faces, and files that show what the square does are
 * deleted. Running it again changes nothing.
 *
 * Someone may be changing the same pictures in the app, another process: until
 * all is drawn nothing is written, then only if nothing changed, and a file is
 * deleted only while what replaces it is there.
 */
export async function packPortraits(workspace: string): Promise<Packed> {
  const dir = portraitsDir(workspace);
  const stickersDir = path.join(workspace, "stickers");
  const bodiesDir = path.join(dir, "bodies");
  const patchesDir = path.join(dir, "patches");
  const folders = [dir, bodiesDir, patchesDir, stickersDir];
  const before = sizeOf(folders);

  const jsonFile = path.join(dir, "portraits.json");
  const written = fileMtime(jsonFile);
  const json = readPortraitsJson(workspace);
  const patches = { ...json.patches };
  const placement = { ...json.placement };
  const declared = declaredOutfits(workspace);
  const outfitOf = (name: string) =>
    splitPictureName(name, declared).prefix ?? "";
  // What a character rests in is asked for most, and a body is sent as it is.
  const restsAt = ({ name }: Picture) => {
    const at = RESTING_MOODS.indexOf(splitPictureName(name, declared).rest);
    return at < 0 ? RESTING_MOODS.length : at;
  };
  const withStickers = new Set(
    readStickerFiles(workspace).map(({ name }) => outfitOf(name)),
  );
  // The body a replaced look left behind may still have its name.
  const taken = new Set([
    ...Object.values(patches).map(({ on }) => on),
    ...(readPictures(bodiesDir) ?? []).map(({ name }) => name),
  ]);
  const packed: Picture[] = [];
  const copies: { readonly from: string; readonly to: string }[] = [];
  const drawing: Promise<{ readonly file: string; readonly bytes: Buffer }>[] =
    [];
  const looks = Map.groupBy(
    readPortraitFiles(workspace, readPortraitsManifest(workspace)),
    ({ name }) => outfitOf(name),
  );
  for (const [outfit, pictures] of looks) {
    const isWhole = (look: Picture) => !isPacked(workspace, look);
    const bodies: Body[] = [];
    for (const picture of pictures) {
      const on = patches[picture.name]?.on;
      if (isWhole(picture) || !on || bodies.some((body) => body.on === on))
        continue;
      const pixels = await pixelsOf(picture.file);
      if (pixels) bodies.push({ on, pixels });
    }
    const faces: Box[] = [];
    for (const look of pictures
      .filter(isWhole)
      .sort((a, b) => restsAt(a) - restsAt(b))) {
      const pixels = await pixelsOf(look.file);
      if (!pixels || !hasOneFile(look.file) || !(await isStill(look.file)))
        continue;
      const fit = bestFit(bodies, pixels);
      if (!fit) {
        let on = look.name;
        // Within the 64 characters a name may have.
        const short = on.slice(0, 60).replace(/-$/, "");
        for (let n = 2; taken.has(on); n++) on = `${short}-${n}`;
        taken.add(on);
        bodies.push({ on, pixels, look });
        continue;
      }
      const { body, box } = fit;
      if (body.look) {
        const { name, file } = body.look;
        copies.push({
          from: file,
          to: path.join(bodiesDir, `${body.on}${path.extname(file)}`),
        });
        patches[name] = { on: body.on };
        packed.push(body.look);
        delete body.look;
      }
      if (box) {
        const file = path.join(patchesDir, `${look.name}.webp`);
        drawing.push(patchOf(pixels, box).then((bytes) => ({ file, bytes })));
        faces.push(box);
      }
      patches[look.name] = {
        on: body.on,
        ...(box ? { at: [box.left, box.top] } : {}),
      };
      packed.push(look);
    }
    // One square can't fit bodies of different sizes.
    const [body, ...more] = bodies.filter(({ look }) => !look);
    if (
      body &&
      more.every(
        ({ pixels: { info } }) =>
          info.width === body.pixels.info.width &&
          info.height === body.pixels.info.height,
      ) &&
      faces.length > 0 &&
      !withStickers.has(outfit) &&
      placement[outfit]?.["sticker"] === undefined
    )
      placement[outfit] = {
        ...placement[outfit],
        sticker: squareAround(faces, body.pixels),
      };
  }
  const drawn = await Promise.all(drawing);
  if (packed.length > 0) {
    const checkUnchanged = () => {
      if (
        fileMtime(jsonFile) !== written ||
        packed.some(({ file, modified }) => fileMtime(file) !== modified)
      )
        throw new Error(`${dir} changed while it was packed. Run it again.`);
    };
    checkUnchanged();
    mkdirSync(bodiesDir, { recursive: true });
    mkdirSync(patchesDir, { recursive: true });
    for (const { from, to } of copies) copyFileSync(from, to);
    for (const { file, bytes } of drawn) writeFileSync(file, bytes);
    checkUnchanged();
    writePortraitsJson(workspace, {
      ...json,
      ...(Object.keys(placement).length ? { placement } : {}),
      patches,
    });
    // Last: a whole picture counts until it is gone, so stopping early is safe.
    const has = (folder: string, name: string) =>
      readPictures(folder)?.some((picture) => picture.name === name);
    for (const { name, file, modified } of packed) {
      const saved = readPortraitsManifest(workspace).patches?.[name];
      if (
        saved &&
        JSON.stringify(saved) === JSON.stringify(patches[name]) &&
        has(bodiesDir, saved.on) &&
        (!saved.at || has(patchesDir, name)) &&
        fileMtime(file) === modified
      )
        rmSync(file);
    }
  }

  const files = new Map(
    readPictures(stickersDir)?.map((sticker) => [sticker.name, sticker]),
  );
  let stickers = 0;
  for (const cuts of Map.groupBy(cutStickers(workspace), ({ name }) =>
    outfitOf(name),
  ).values()) {
    const pairs = [];
    for (const cut of cuts) {
      const { file, modified } = files.get(cut.name) ?? {};
      if (!file || !hasOneFile(file)) continue;
      // One that can't be read stays, whatever is wrong with it.
      if (!(await pixelsOf(file)) || !(await isStill(file))) continue;
      const bytes = await pictureBytes(cut);
      if (bytes && (await hasSameOutline(readFileSync(file), bytes)))
        pairs.push({ file, modified, from: JSON.stringify(cut), cut: bytes });
    }
    const same = new Set(await sameStickers(pairs));
    const given = new Set(
      cutStickers(workspace).map((cut) => JSON.stringify(cut)),
    );
    for (const { file, modified, from } of pairs) {
      // Or it, or its portrait, was changed while they were compared.
      if (!same.has(file) || !given.has(from) || fileMtime(file) !== modified)
        continue;
      rmSync(file);
      stickers++;
    }
  }
  return {
    looks: Object.keys(patches).length,
    whole: readPictures(dir)?.length ?? 0,
    stickers,
    before,
    after: sizeOf(folders),
  };
}
