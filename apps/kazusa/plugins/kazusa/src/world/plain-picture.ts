import { crc32 } from "node:zlib";

/**
 * A picture's file without what it says besides the picture: where a photo was
 * taken, whose camera, the words an image model was given, who edited it. Only
 * the parts that draw it are kept, so nothing gets out for being in a part
 * nobody thought of. They're kept as they are: the picture isn't drawn again,
 * and never gets bigger or worse. A recording's file goes the same way.
 */

const EXIF = "Exif\0\0";
const RIFF = Buffer.from("RIFF");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Which way up a photo goes, as the only thing its Exif says. */
function exif(orientation: number): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write("II*\0", "latin1");
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(orientation, 18);
  return tiff;
}

/** Which way up `data`, an Exif part, says the photo goes; 1 when it doesn't. */
function orientationIn(data: Buffer): number {
  const tiff = data.toString("latin1", 0, 6) === EXIF ? data.subarray(6) : data;
  const isLittle = tiff.toString("latin1", 0, 2) === "II";
  const short = (at: number) =>
    isLittle ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at);
  try {
    const at = isLittle ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
    for (let entry = 0; entry < short(at); entry++)
      if (short(at + 2 + entry * 12) === 0x0112) {
        const orientation = short(at + 10 + entry * 12);
        return orientation <= 8 ? orientation : 1;
      }
  } catch {
    // Cut short.
  }
  return 1;
}

const broken = () => new Error("This file is broken.");

const PNG_PARTS = new Set([
  ...["IHDR", "PLTE", "tRNS", "IDAT", "IEND"],
  // Its colours.
  ...["cHRM", "cICP", "gAMA", "iCCP", "sBIT", "sRGB"],
  // An animation's frames.
  ...["acTL", "fcTL", "fdAT"],
]);

function pngPart(name: string, data: Buffer): Buffer {
  const part = Buffer.alloc(data.length + 12);
  part.writeUInt32BE(data.length);
  part.write(name, 4, "latin1");
  data.copy(part, 8);
  part.writeUInt32BE(crc32(part.subarray(4, data.length + 8)), data.length + 8);
  return part;
}

function plainPng(file: Buffer): Buffer {
  const parts: Buffer[] = [PNG];
  let orientation = 1;
  for (let at = PNG.length; ;) {
    if (at + 12 > file.length) throw broken();
    const end = at + 12 + file.readUInt32BE(at);
    if (end > file.length) throw broken();
    const name = file.toString("latin1", at + 4, at + 8);
    if (PNG_PARTS.has(name)) parts.push(file.subarray(at, end));
    if (name === "eXIf")
      orientation = orientationIn(file.subarray(at + 8, end - 4));
    if (name === "IEND") {
      // Right after its head, the first part.
      if (orientation > 1)
        parts.splice(2, 0, pngPart("eXIf", exif(orientation)));
      return Buffer.concat(parts);
    }
    at = end;
  }
}

/** The parts of a WebP file, or of one of its frames, from `at` to `end`. */
function* webpParts(file: Buffer, at: number, end: number) {
  while (at + 8 <= end) {
    const size = file.readUInt32LE(at + 4);
    if (at + 8 + size > end) throw broken();
    yield {
      name: file.toString("latin1", at, at + 4),
      data: file.subarray(at + 8, at + 8 + size),
    };
    // Each starts at an even byte.
    at += 8 + size + (size % 2);
  }
}

function riffPart(name: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(name, "latin1");
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
}

const WEBP_FRAME = new Set(["ALPH", "VP8 ", "VP8L"]);
const WEBP_PARTS = new Set([...WEBP_FRAME, "ANIM", "ICCP"]);
/** `VP8X`'s bits that say whether the file has Exif, and XMP. */
const HAS_EXIF = 0x08;
const HAS_XMP = 0x04;

function plainWebp(file: Buffer): Buffer {
  const parts: Buffer[] = [];
  const end = 8 + file.readUInt32LE(4);
  if (end > file.length) throw broken();
  let head: Buffer | undefined;
  let orientation = 1;
  for (const { name, data } of webpParts(file, 12, end))
    if (name === "EXIF") orientation = orientationIn(data);
    else if (name === "VP8X") {
      head = riffPart(name, data);
      head[8] &= ~(HAS_EXIF | HAS_XMP);
      parts.push(head);
    } else if (name === "ANMF") {
      const frame = [...webpParts(data, 16, data.length)]
        .filter((part) => WEBP_FRAME.has(part.name))
        .map((part) => riffPart(part.name, part.data));
      parts.push(
        riffPart(name, Buffer.concat([data.subarray(0, 16), ...frame])),
      );
    } else if (WEBP_PARTS.has(name)) parts.push(riffPart(name, data));
  // A file without `VP8X` can't have said which way up it goes.
  if (head && orientation > 1) {
    head[8] |= HAS_EXIF;
    parts.push(riffPart("EXIF", exif(orientation)));
  }
  return riffPart("RIFF", Buffer.concat([Buffer.from("WEBP"), ...parts]));
}

function jpegPart(marker: number, data: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
}

/** One of a JPEG's application parts as it goes out: only its colours do. */
function jpegColours(marker: number, data: Buffer): Buffer | undefined {
  const starts = (text: string) =>
    data.toString("latin1", 0, text.length) === text;
  // Without the small picture that can follow.
  if (marker === 0xe0 && starts("JFIF\0") && data.length >= 14)
    return Buffer.concat([data.subarray(0, 12), Buffer.alloc(2)]);
  if (marker === 0xe2 && starts("ICC_PROFILE\0")) return data;
  if (marker === 0xee && starts("Adobe")) return data.subarray(0, 12);
  return undefined;
}

/** Tables, frames, scans and restarts: what a JPEG is drawn from. */
const drawsJpeg = (marker: number) =>
  (marker >= 0xc0 && marker <= 0xcf) || (marker >= 0xda && marker <= 0xdd);

function plainJpeg(file: Buffer): Buffer {
  const parts: Buffer[] = [];
  let orientation = 1;
  for (let at = 2; ;) {
    // Any number of these can come before a part.
    while (file[at] === 0xff && file[at + 1] === 0xff) at++;
    const marker = file[at + 1];
    if (file[at] !== 0xff || marker === undefined) throw broken();
    if (marker === 0xd9) {
      const start = [file.subarray(0, 2)];
      if (orientation > 1)
        start.push(
          jpegPart(
            0xe1,
            Buffer.concat([Buffer.from(EXIF, "latin1"), exif(orientation)]),
          ),
        );
      return Buffer.concat([...start, ...parts, file.subarray(at, at + 2)]);
    }
    if (at + 4 > file.length) throw broken();
    let end = at + 2 + file.readUInt16BE(at + 2);
    if (end > file.length) throw broken();
    // After a scan's head comes the scan, up to the next part's marker.
    if (marker === 0xda)
      while (
        end < file.length &&
        (file[end] !== 0xff ||
          file[end + 1] === 0 ||
          (file[end + 1] >= 0xd0 && file[end + 1] <= 0xd7))
      )
        end++;
    if (drawsJpeg(marker)) parts.push(file.subarray(at, end));
    else {
      const data = file.subarray(at + 4, end);
      if (marker === 0xe1 && data.toString("latin1", 0, 6) === EXIF)
        orientation = orientationIn(data);
      const colours = jpegColours(marker, data);
      if (colours) parts.push(jpegPart(marker, colours));
    }
    at = end;
  }
}

/**
 * `file`, a PNG, WebP or JPEG, with only what draws it, and which way up it
 * goes. Throws for any other kind of file.
 */
function plainPicture(file: Buffer): Buffer {
  if (file.subarray(0, PNG.length).equals(PNG)) return plainPng(file);
  if (file[0] === 0xff && file[1] === 0xd8) return plainJpeg(file);
  if (
    file.subarray(0, 4).equals(RIFF) &&
    file.toString("latin1", 8, 12) === "WEBP"
  )
    return plainWebp(file);
  throw new Error("This isn't a PNG, WebP or JPEG picture.");
}

/** `file`, a WAV, with only its sound: no title, artist or program. */
function plainRecording(file: Buffer): Buffer {
  if (
    !file.subarray(0, 4).equals(RIFF) ||
    file.toString("latin1", 8, 12) !== "WAVE"
  )
    throw new Error("This isn't a WAV recording.");
  const parts: Buffer[] = [];
  for (let at = 12; at + 8 <= file.length;) {
    const name = file.toString("latin1", at, at + 4);
    // A program that streams it out can't say its size, and says too much.
    const size = file.readUInt32LE(at + 4);
    if (name === "data" && size === 0) throw broken();
    const end = Math.min(at + 8 + size, file.length);
    if (name === "fmt " || name === "data")
      parts.push(riffPart(name, file.subarray(at + 8, end)));
    at = end + (end % 2);
  }
  return riffPart("RIFF", Buffer.concat([Buffer.from("WAVE"), ...parts]));
}

/** `raw`, a picture or recording, as it's published: `name` says which it is. */
export const plainArt = (name: string, raw: Buffer): Buffer =>
  name.endsWith(".wav") ? plainRecording(raw) : plainPicture(raw);
