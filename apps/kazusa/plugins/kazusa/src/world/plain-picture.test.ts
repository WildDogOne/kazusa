import { randomBytes } from "node:crypto";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { plainArt } from "./plain-picture.ts";

const plainPicture = (file: Buffer) => plainArt("cover.webp", file);
const plainRecording = (file: Buffer) => plainArt("reference.wav", file);

const SECRET = Buffer.from("made at 12 Main St");

const picture = sharp(randomBytes(48 * 32 * 3), {
  raw: { width: 48, height: 32, channels: 3 },
}).blur(2);

const drawn = (file: Buffer) =>
  sharp(file, { animated: true }).autoOrient().raw().toBuffer();

function pngPart(name: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(name), data]);
  const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  size.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, sum]);
}

function jpegPart(marker: number, data: Buffer): Buffer {
  const size = Buffer.alloc(2);
  size.writeUInt16BE(data.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), size, data]);
}

const inserted = (file: Buffer, at: number, part: Buffer) =>
  Buffer.concat([file.subarray(0, at), part, file.subarray(at)]);

/** A WebP file with one more part at its end. */
function webpWith(file: Buffer, name: string): Buffer {
  const head = Buffer.alloc(8);
  head.write(name);
  head.writeUInt32LE(SECRET.length, 4);
  const whole = Buffer.concat([file, head, SECRET]);
  whole.writeUInt32LE(whole.length - 8, 4);
  return whole;
}

describe("plainPicture", () => {
  it.each([
    ["a PNG", () => picture.clone().png()],
    ["a PNG with a palette", () => picture.clone().png({ palette: true })],
    ["a JPEG", () => picture.clone().jpeg()],
    [
      "a JPEG in several scans",
      () => picture.clone().jpeg({ progressive: true }),
    ],
    ["a WebP", () => picture.clone().webp()],
    ["a lossless WebP", () => picture.clone().webp({ lossless: true })],
    [
      "a WebP with see-through parts",
      () => picture.clone().ensureAlpha(0.5).webp(),
    ],
  ])(
    "draws %s the same, without its Exif, XMP or profile's lost",
    async (_, make) => {
      const file = await make()
        .withExif({ IFD0: { ImageDescription: SECRET.toString() } })
        .withXmp(
          `<x:xmpmeta xmlns:x="adobe:ns:meta/">${SECRET.toString()}</x:xmpmeta>`,
        )
        .withIccProfile("p3")
        .toBuffer();
      expect(file.includes(SECRET)).toBe(true);
      const plain = plainPicture(file);
      expect(plain.includes(SECRET)).toBe(false);
      expect(plain.length).toBeLessThan(file.length);
      const { exif, xmp, icc } = await sharp(plain).metadata();
      expect({ exif, xmp }).toEqual({ exif: undefined, xmp: undefined });
      expect(icc).toBeDefined();
      expect(await drawn(plain)).toEqual(await drawn(file));
      // Nothing is left to take out.
      expect(plainPicture(plain).equals(plain)).toBe(true);
    },
  );

  it("leaves out parts nobody reads as metadata", async () => {
    const png = await picture.clone().png().toBuffer();
    const jpeg = await picture.clone().jpeg().toBuffer();
    const webp = await picture.clone().webp().toBuffer();
    const files = [
      inserted(png, 33, pngPart("tEXt", SECRET)),
      inserted(png, png.length - 12, pngPart("tEXt", SECRET)),
      inserted(png, 33, pngPart("caBX", SECRET)),
      Buffer.concat([png, SECRET]),
      inserted(jpeg, 2, jpegPart(0xfe, SECRET)),
      inserted(jpeg, 2, jpegPart(0xeb, SECRET)),
      inserted(jpeg, 2, jpegPart(0xec, SECRET)),
      Buffer.concat([jpeg, SECRET]),
      webpWith(webp, "PROM"),
      Buffer.concat([webp, SECRET]),
    ];
    for (const [at, file] of files.entries()) {
      const plain = plainPicture(file);
      expect(plain.includes(SECRET), `file ${at}`).toBe(false);
      expect(await drawn(plain), `file ${at}`).toEqual(await drawn(file));
    }
  });

  it("keeps an animation's frames", async () => {
    const frames = await Promise.all(
      ["red", "blue"].map((background) =>
        sharp({ create: { width: 16, height: 16, channels: 3, background } })
          .png()
          .toBuffer(),
      ),
    );
    const file = await sharp(frames, { join: { animated: true } })
      .withExif({ IFD0: { ImageDescription: SECRET.toString() } })
      .webp()
      .toBuffer();
    const plain = plainPicture(file);
    expect(plain.includes(SECRET)).toBe(false);
    expect((await sharp(plain, { animated: true }).metadata()).pages).toBe(2);
    expect(await drawn(plain)).toEqual(await drawn(file));
  });

  it.each(["png", "jpeg", "webp"] as const)(
    "keeps a %s the right way up",
    async (format) => {
      const file = await picture
        .clone()
        .withMetadata({ orientation: 6 })
        .withExifMerge({ IFD0: { ImageDescription: SECRET.toString() } })
        .toFormat(format)
        .toBuffer();
      const { orientation } = await sharp(file).metadata();
      expect(orientation).toBe(6);
      const plain = plainPicture(file);
      expect(plain.includes(SECRET)).toBe(false);
      expect((await sharp(plain).metadata()).orientation).toBe(6);
      expect(await drawn(plain)).toEqual(await drawn(file));
    },
  );

  it("refuses what isn't one, or is cut short", async () => {
    expect(() => plainPicture(Buffer.from("<svg/>"))).toThrow("isn't a PNG");
    for (const format of ["png", "jpeg", "webp"] as const) {
      const file = await picture.clone().toFormat(format).toBuffer();
      expect(() => plainPicture(file.subarray(0, file.length - 20))).toThrow(
        "broken",
      );
    }
  });
});

describe("plainRecording", () => {
  const part = (name: string, data: Buffer, size = data.length) => {
    const head = Buffer.alloc(8);
    head.write(name, "latin1");
    head.writeUInt32LE(size, 4);
    return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
  };
  const wav = (...parts: Buffer[]) =>
    part("RIFF", Buffer.concat([Buffer.from("WAVE"), ...parts]));
  const format = part("fmt ", randomBytes(16));
  const sound = randomBytes(64);

  it("keeps the sound and nothing said about it", () => {
    const clean = wav(format, part("data", sound));
    const tagged = wav(
      format,
      part("LIST", Buffer.concat([Buffer.from("INFOIART"), SECRET])),
      part("data", sound),
      part("id3 ", SECRET),
    );
    expect(plainRecording(tagged)).toEqual(clean);
    expect(plainRecording(clean)).toEqual(clean);
    // One written as it was made has no size.
    expect(
      plainRecording(wav(format, part("data", sound, 0xffffffff))),
    ).toEqual(clean);
  });

  it("refuses what isn't one", () => {
    expect(() => plainRecording(SECRET)).toThrow("isn't a WAV");
    expect(() => plainRecording(wav(format, part("data", sound, 0)))).toThrow(
      "broken",
    );
  });
});
