#!/usr/bin/env node
/**
 * Downloads a picture, crops an avatar from one and packs portraits, for
 * whoever builds a world from a shell (the console's `exec`; see the
 * `world-project` skill). It needs only what every Kazusa has, Node and
 * `sharp`, so the same commands work on a Mac, on Windows and in a container:
 *
 * - `node scripts/picture.mjs get <url> <file>`
 * - `node scripts/picture.mjs avatar <file> <out> [left,top,size]`
 * - `node scripts/picture.mjs pack [<workspace>...]`
 *
 * `get` saves the picture in the format `<file>` ends with, whatever the site
 * sent (many send WebP for an address ending `.png`), and says how large it is.
 * `avatar` cuts a square out of it and scales that to 512 px, in the format
 * `<out>` ends with: the square at the top by default, where a standing
 * figure's head is, or the one given in the picture's own pixels.
 *
 * `pack` keeps what an outfit's portraits share once, and drops the stickers
 * they can give (`packPortraits`). Without a folder it does every character of
 * the world it is run in.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { packPortraits } from "../apps/kazusa/plugins/kazusa/src/scene/pack-portraits.ts";

/** A character sheet is a few megabytes; nothing honest is larger than this. */
const MAX_BYTES = 40 * 1024 * 1024;
const AVATAR_PX = 512;
/** What sharp calls the format a file name ends with. */
const FORMATS = {
  ".png": "png",
  ".jpg": "jpeg",
  ".jpeg": "jpeg",
  ".webp": "webp",
  ".gif": "gif",
  ".avif": "heif",
};

const describe = async (file) => {
  const { width, height, format } = await sharp(file).metadata();
  return `${file}: ${width}x${height} ${format}`;
};

/**
 * Saves the picture at `url` as `file`, converted when the site sent another
 * format than the name says. Anything but a picture is refused.
 */
export async function get(url, file) {
  if (!/^https?:\/\//.test(url)) throw new Error(`Not a web address: ${url}`);
  const response = await fetch(url, {
    headers: { "User-Agent": "kazusa-picture", Accept: "image/*" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_BYTES)
    throw new Error(`${url} is over ${MAX_BYTES / 1024 / 1024} MB.`);
  let format;
  try {
    ({ format } = await sharp(bytes).metadata());
  } catch {
    throw new Error(
      `${url} isn't a picture (${response.headers.get("content-type") ?? "no type"}).`,
    );
  }
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const named = FORMATS[path.extname(file).toLowerCase()];
  if (named && named !== format) await sharp(bytes).toFile(file);
  else writeFileSync(file, bytes);
  return describe(file);
}

/**
 * Cuts a square from `file` and saves it at 512 px as `out`. `box` is
 * `left,top,size` in the picture's pixels; without one it is the widest square
 * at the top, centred.
 */
export async function avatar(file, out, box) {
  const picture = sharp(file);
  const { width, height } = await picture.metadata();
  let square;
  if (box === undefined) {
    const size = Math.min(width, height);
    square = { left: Math.floor((width - size) / 2), top: 0, size };
  } else {
    const [left, top, size] = box.split(",").map(Number);
    if (![left, top, size].every(Number.isInteger) || size < 1)
      throw new Error(`The square is left,top,size in pixels, not "${box}".`);
    if (left < 0 || top < 0 || left + size > width || top + size > height)
      throw new Error(
        `That square leaves the picture, which is ${width}x${height}.`,
      );
    square = { left, top, size };
  }
  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  await picture
    .extract({
      left: square.left,
      top: square.top,
      width: square.size,
      height: square.size,
    })
    .resize(AVATAR_PX, AVATAR_PX)
    .toFile(out);
  return `${await describe(out)}, from ${square.left},${square.top},${square.size} of ${width}x${height}`;
}

const megabytes = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Packs each workspace's portraits, and says what became of them in all. */
export async function pack(workspaces) {
  const total = { looks: 0, whole: 0, stickers: 0, before: 0, after: 0 };
  const left = [...workspaces];
  // A few at once: most of the time is spent in sharp's own threads.
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let next = left.pop(); next; next = left.pop()) {
        if (!existsSync(path.join(next, "portraits"))) continue;
        const packed = await packPortraits(next);
        for (const key of Object.keys(total)) total[key] += packed[key];
      }
    }),
  );
  return `${total.looks} portraits packed, ${total.whole} left whole, ${total.stickers} sticker files dropped: ${megabytes(total.before)} is now ${megabytes(total.after)}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === "get" && args.length === 2) console.log(await get(...args));
    else if (command === "avatar" && (args.length === 2 || args.length === 3))
      console.log(await avatar(...args));
    else if (command === "pack")
      console.log(
        await pack(
          args.length
            ? args
            : readdirSync("workspaces").map((id) =>
                path.join("workspaces", id),
              ),
        ),
      );
    else {
      console.error(
        "node picture.mjs get <url> <file>\nnode picture.mjs avatar <file> <out> [left,top,size]\nnode picture.mjs pack [<workspace>...]",
      );
      process.exit(2);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
