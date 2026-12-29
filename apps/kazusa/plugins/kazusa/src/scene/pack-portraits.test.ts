import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { pictureBytes } from "../draw.ts";
import { readStickers } from "../stickers/stickers.ts";
import { packPortraits } from "./pack-portraits.ts";
import {
  readPortraitFiles,
  readPortraitsJson,
  readPortraitsManifest,
  removePatch,
} from "./portrait-files.ts";
import { defaultPortraitUrl, readPortraits } from "./portraits.ts";

const RED = "#d02020";
const BLUE = "#2020d0";
const GREEN = "#20a020";

/** A figure 200x400 in `body`, see-through around it, with a face of `face`. */
const figure = (body: string, face: string, left = 50) =>
  sharp({
    create: { width: 200, height: 400, channels: 4, background: "#0000" },
  })
    .composite([
      {
        input: {
          create: { width: 100, height: 360, channels: 4, background: body },
        },
        left,
        top: 40,
      },
      {
        input: {
          create: { width: 40, height: 30, channels: 4, background: face },
        },
        left: left + 30,
        top: 80,
      },
    ])
    .webp({ quality: 90 })
    .toBuffer();

/** A workspace with a gym outfit, holding `files`. */
async function workspaceWith(
  files: Record<string, Buffer | string>,
): Promise<string> {
  const workspace = mkdtempSync(path.join(tmpdir(), "kazusa-pack-"));
  const all = {
    "stickers/stickers.json": JSON.stringify({ outfits: { gym: "a shirt" } }),
    ...files,
  };
  for (const [file, content] of Object.entries(all)) {
    const target = path.join(workspace, file);
    mkdirSync(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return workspace;
}

/** Three faces of one figure, and an outfit where nothing lines up. */
const drawn = async () => ({
  "portraits/happy.webp": await figure(RED, GREEN),
  "portraits/neutral.webp": await figure(RED, BLUE),
  "portraits/shy.webp": await figure(RED, "#ffffff"),
  "portraits/gym-happy.webp": await figure(GREEN, RED, 0),
  "portraits/gym-shy.webp": await figure(BLUE, RED, 100),
});

const list = (workspace: string, dir: string) =>
  readdirSync(path.join(workspace, dir)).sort();

const pixel = async (picture: Buffer | undefined, left: number, top: number) =>
  [
    ...(await sharp(picture)
      .ensureAlpha()
      .extract({ left, top, width: 1, height: 1 })
      .raw()
      .toBuffer()),
  ].map((value) => Math.round(value / 100));
const seen = async (color: string) =>
  pixel(
    await sharp({
      create: { width: 1, height: 1, channels: 4, background: color },
    })
      .png()
      .toBuffer(),
    0,
    0,
  );

describe("packed portraits", () => {
  it("keeps what an outfit's looks share once, and draws each look again", async () => {
    const workspace = await workspaceWith(await drawn());
    const names = [...readPortraits(workspace).portraits.keys()];
    expect(await packPortraits(workspace)).toMatchObject({
      looks: 3,
      whole: 2,
      stickers: 0,
    });
    // What the character rests in is the body, sent as it is.
    expect(list(workspace, "portraits/bodies")).toEqual(["neutral.webp"]);
    expect(list(workspace, "portraits/patches")).toEqual([
      "happy.webp",
      "shy.webp",
    ]);
    expect(list(workspace, "portraits")).toEqual([
      "bodies",
      "gym-happy.webp",
      "gym-shy.webp",
      "patches",
      "portraits.json",
    ]);
    const { portraits } = readPortraits(workspace);
    expect([...portraits.keys()]).toEqual(names);
    expect(portraits.get("neutral")).not.toHaveProperty("patch");
    const happy = portraits.get("happy");
    const bytes = happy && (await pictureBytes(happy));
    expect(await sharp(bytes).metadata()).toMatchObject({
      width: 200,
      height: 400,
    });
    expect(await pixel(bytes, 100, 95)).toEqual(await seen(GREEN));
    expect(await pixel(bytes, 100, 300)).toEqual(await seen(RED));
    expect((await pixel(bytes, 5, 5))[3]).toBe(0);
    expect(defaultPortraitUrl("ami", workspace)).toMatch(/name=neutral&v=/);
  });

  it("gives the outfit its stickers, cut around the faces", async () => {
    const workspace = await workspaceWith(await drawn());
    await packPortraits(workspace);
    const { stickers } = readStickers(workspace);
    // None from pictures that share no framing.
    expect([...stickers.keys()]).toEqual(["happy", "neutral", "shy"]);
    const shy = stickers.get("shy");
    const bytes = shy && (await pictureBytes(shy));
    const { width = 0, height } = await sharp(bytes).metadata();
    expect(height).toBe(width);
    expect(await pixel(bytes, width / 2, width / 2)).toEqual(
      await seen("#ffffff"),
    );
  });

  it("leaves an outfit whose stickers have crops of their own as it is", async () => {
    const workspace = await workspaceWith({
      ...(await drawn()),
      "stickers/stickers.json": JSON.stringify({
        outfits: { gym: "a shirt" },
        stickers: { shy: { cut: { portrait: "shy", square: [40, 40, 120] } } },
      }),
    });
    expect(await packPortraits(workspace)).toMatchObject({ looks: 3 });
    const { stickers } = readStickers(workspace);
    expect([...stickers.keys()]).toEqual(["shy"]);
    const shy = stickers.get("shy");
    const bytes = shy && (await pictureBytes(shy));
    expect(await pixel(bytes, 60, 55)).toEqual(await seen("#ffffff"));
  });

  it("drops only the sticker files that show what the square does", async () => {
    const skin = "#d0b0a0";
    const faces = {
      happy: "#f0d0c0",
      neutral: "#b09080",
      sad: "#806050",
      shy: "#e0a090",
    };
    // All with the same edge, as when a square was found by eye.
    const sticker = async (face: string) =>
      sharp(await figure(skin, face))
        .extract({ left: 44, top: 40, width: 116, height: 120 })
        .extend({ left: 4, background: "#000" })
        .webp({ quality: 95 })
        .toBuffer();
    const workspace = await workspaceWith({
      "portraits/happy.webp": await figure(skin, faces.happy),
      "portraits/neutral.webp": await figure(skin, faces.neutral),
      "portraits/sad.webp": await figure(skin, faces.sad),
      "portraits/shy.webp": await figure(skin, faces.shy),
      "portraits/portraits.json": JSON.stringify({
        eyeline: 0.2,
        placement: { "": { centre: 0.5, sticker: [40, 40, 120] } },
      }),
      "stickers/happy.webp": await sticker(faces.happy),
      "stickers/neutral.webp": await sticker(faces.neutral),
      "stickers/sad.webp": await sticker(faces.sad),
      // Another face than the portrait's, and one with no portrait.
      "stickers/shy.webp": await sticker(faces.sad),
      "stickers/waving.webp": await sticker(faces.shy),
    });
    expect(await packPortraits(workspace)).toMatchObject({ stickers: 3 });
    expect(list(workspace, "stickers")).toEqual([
      "shy.webp",
      "stickers.json",
      "waving.webp",
    ]);
    const { stickers } = readStickers(workspace);
    expect([...stickers.keys()]).toEqual([
      "happy",
      "neutral",
      "sad",
      "shy",
      "waving",
    ]);
    expect(stickers.get("shy")).not.toHaveProperty("cut");
    expect(readPortraitsJson(workspace)).toMatchObject({
      eyeline: 0.2,
      placement: { "": { centre: 0.5, sticker: [40, 40, 120] } },
    });
  });

  it("leaves animations and a look with two files as they are", async () => {
    const skin = "#d0b0a0";
    const [happy, neutral, shy, sad] = await Promise.all(
      ["#f0d0c0", "#b09080", "#e0a090", "#806050"].map((face) =>
        figure(skin, face),
      ),
    );
    const animated = (...pictures: Buffer[]) =>
      sharp(pictures, { join: { animated: true } })
        .webp()
        .toBuffer();
    // What makes a PNG an animated one: an `acTL` chunk after its header.
    const still = await sharp(happy).png().toBuffer();
    const chunk = Buffer.alloc(20);
    chunk.writeUInt32BE(8, 0);
    chunk.write("acTL", 4);
    const workspace = await workspaceWith({
      "portraits/angry.png": Buffer.concat([
        still.subarray(0, 33),
        chunk,
        still.subarray(33),
      ]),
      "portraits/happy.webp": await animated(happy, shy),
      "portraits/neutral.webp": neutral,
      "portraits/sad.png": still,
      "portraits/sad.webp": sad,
      "portraits/shy.webp": shy,
    });
    await packPortraits(workspace);
    expect(list(workspace, "portraits")).toEqual([
      "angry.png",
      "bodies",
      "happy.webp",
      "patches",
      "portraits.json",
      "sad.png",
      "sad.webp",
    ]);
    expect(list(workspace, "portraits/patches")).toEqual(["shy.webp"]);

    const { stickers } = readStickers(workspace);
    const [cut, other] = await Promise.all(
      ["shy", "neutral"].map((name) => pictureBytes(stickers.get(name)!)),
    );
    const inStickers = (file: string) => path.join(workspace, "stickers", file);
    for (const files of [
      { "shy.webp": await animated(cut!, other!) },
      { "shy.png": cut!, "shy.webp": cut! },
      { "shy.webp": Buffer.from("not a picture") },
      { "shy.png": still.subarray(0, still.length * 0.6) },
    ]) {
      for (const [file, bytes] of Object.entries(files))
        await writeFile(inStickers(file), bytes);
      expect((await packPortraits(workspace)).stickers).toBe(0);
      for (const file of Object.keys(files)) await rm(inStickers(file));
    }
    // The same picture in one still file does go.
    await writeFile(inStickers("shy.webp"), cut!);
    expect((await packPortraits(workspace)).stickers).toBe(1);
  });

  it("sets no square for an outfit with sticker files of its own", async () => {
    const files = await drawn();
    const workspace = await workspaceWith({
      ...files,
      "stickers/happy.webp": files["portraits/happy.webp"],
    });
    await packPortraits(workspace);
    expect(readPortraitsJson(workspace)).not.toHaveProperty("placement");
    expect([...readStickers(workspace).stickers.keys()]).toEqual(["happy"]);
  });

  it("changes nothing again, and takes in a look added later", async () => {
    const workspace = await workspaceWith(await drawn());
    await packPortraits(workspace);
    const json = path.join(workspace, "portraits/portraits.json");
    const before = readFileSync(json, "utf8");
    await packPortraits(workspace);
    expect(readFileSync(json, "utf8")).toBe(before);

    await writeFile(
      path.join(workspace, "portraits/angry.webp"),
      await figure(RED, "#202020"),
    );
    expect(await packPortraits(workspace)).toMatchObject({ looks: 4 });
    expect(readPortraitsJson(workspace).patches?.["angry"]).toMatchObject({
      on: "neutral",
    });
  });

  it("lets a whole picture replace a look, even the one others are drawn on", async () => {
    const workspace = await workspaceWith(await drawn());
    await packPortraits(workspace);
    const replaced = path.join(workspace, "portraits/neutral.webp");
    await writeFile(replaced, await figure(GREEN, RED, 0));
    removePatch(workspace, "neutral");
    const files = () =>
      new Map(
        readPortraitFiles(workspace, readPortraitsManifest(workspace)).map(
          (picture) => [picture.name, picture],
        ),
      );
    expect(files().get("neutral")?.file).toBe(replaced);
    expect(files().get("happy")?.patch).toBeDefined();
    // Packed with one that lines up with it, it gets a body of its own.
    await writeFile(
      path.join(workspace, "portraits/calm.webp"),
      await figure(GREEN, BLUE, 0),
    );
    await packPortraits(workspace);
    const { patches } = readPortraitsJson(workspace);
    expect(patches?.["happy"]?.on).toBe("neutral");
    expect(patches?.["neutral"]?.on).toBe("neutral-2");
    expect(patches?.["calm"]?.on).toBe("neutral-2");
    // The last look on a body takes the body with it.
    removePatch(workspace, "happy");
    removePatch(workspace, "shy");
    expect(list(workspace, "portraits/bodies")).toEqual(["neutral-2.webp"]);
    expect(list(workspace, "portraits/patches")).toEqual(["calm.webp"]);
  });

  it("gives every body a name of its own, within what a name may be", async () => {
    const long = "n".repeat(64);
    const workspace = await workspaceWith({
      "portraits/happy.webp": await figure(RED, GREEN),
      "portraits/neutral.webp": await figure(RED, BLUE),
      [`portraits/${long}.webp`]: await figure(BLUE, RED),
      "portraits/shy.webp": await figure(BLUE, GREEN),
    });
    await packPortraits(workspace);
    // The bodies' looks are replaced: others are still drawn on them.
    const later = {
      neutral: await figure(GREEN, RED, 0),
      "neutral-2": await figure(BLUE, RED, 100),
      [long]: await figure("#808020", RED, 20),
      "z-calm": await figure(GREEN, BLUE, 0),
      "z-happy": await figure(BLUE, GREEN, 100),
      "z-long": await figure("#808020", BLUE, 20),
    };
    for (const [name, bytes] of Object.entries(later))
      await writeFile(path.join(workspace, `portraits/${name}.webp`), bytes);
    await packPortraits(workspace);
    const { portraits } = readPortraits(workspace);
    for (const [name, left, body] of [
      ["neutral", 10, GREEN],
      ["z-calm", 10, GREEN],
      ["neutral-2", 190, BLUE],
      ["z-happy", 190, BLUE],
      [long, 30, "#808020"],
      ["z-long", 30, "#808020"],
      ["happy", 60, RED],
    ] as const) {
      const look = portraits.get(name);
      const bytes = look && (await pictureBytes(look));
      expect([name, await pixel(bytes, left, 300)]).toEqual([
        name,
        await seen(body),
      ]);
    }
  });

  it("sets no square for bodies of different sizes", async () => {
    const files = await drawn();
    const large = (file: Buffer) =>
      sharp(file).resize(600, 1200).webp({ quality: 95 }).toBuffer();
    const workspace = await workspaceWith({
      ...files,
      "portraits/calm.webp": await large(files["portraits/neutral.webp"]),
      "portraits/smile.webp": await large(files["portraits/happy.webp"]),
    });
    expect(await packPortraits(workspace)).toMatchObject({ looks: 5 });
    expect(readPortraitsJson(workspace)).not.toHaveProperty("placement");
  });

  it("writes nothing when a portrait is replaced meanwhile", async () => {
    const workspace = await workspaceWith(await drawn());
    const happy = path.join(workspace, "portraits/happy.webp");
    const replaced = await figure(RED, "#202020");
    const packing = packPortraits(workspace);
    await writeFile(happy, replaced);
    await expect(packing).rejects.toThrow("Run it again");
    expect(readFileSync(happy)).toEqual(replaced);
    expect(list(workspace, "portraits")).toEqual([
      "gym-happy.webp",
      "gym-shy.webp",
      "happy.webp",
      "neutral.webp",
      "shy.webp",
    ]);
  });

  it("keeps stickers on a grey that their cuts leave see-through", async () => {
    const files = await drawn();
    const workspace = await workspaceWith({
      ...files,
      "portraits/portraits.json": JSON.stringify({
        placement: { "": { sticker: [0, 0, 200] } },
      }),
    });
    await packPortraits(workspace);
    for (const [name, sticker] of readStickers(workspace).stickers)
      await writeFile(
        path.join(workspace, `stickers/${name}.png`),
        await sharp(await pictureBytes(sticker))
          .flatten({ background: "#808080" })
          .png()
          .toBuffer(),
      );
    expect((await packPortraits(workspace)).stickers).toBe(0);
  });

  it("gives a look on another body another address", async () => {
    const workspace = await workspaceWith(await drawn());
    await packPortraits(workspace);
    const version = () =>
      readPortraits(workspace).portraits.get("neutral")?.version;
    const before = [version(), defaultPortraitUrl("ami", workspace)];
    const json = path.join(workspace, "portraits/portraits.json");
    const later = new Date(Date.now() + 60_000);
    await utimes(json, later, later);
    expect(version()).not.toBe(before[0]);
    expect(defaultPortraitUrl("ami", workspace)).not.toBe(before[1]);
  });

  it("leaves out a look whose body or patch is missing", async () => {
    const workspace = await workspaceWith(await drawn());
    await packPortraits(workspace);
    await rm(path.join(workspace, "portraits/patches/shy.webp"));
    expect(readPortraits(workspace).portraits.has("shy")).toBe(false);
    await rm(path.join(workspace, "portraits/bodies/neutral.webp"));
    expect([...readPortraits(workspace).portraits.keys()]).toEqual([
      "gym-happy",
      "gym-shy",
    ]);
  });

  it("leaves a sticker see-through past the portrait's edge", async () => {
    const workspace = await workspaceWith({
      ...(await drawn()),
      "portraits/portraits.json": JSON.stringify({
        placement: { "": { sticker: [140, -20, 100] } },
      }),
    });
    await packPortraits(workspace);
    const happy = readStickers(workspace).stickers.get("happy");
    const bytes = happy && (await pictureBytes(happy));
    expect(await sharp(bytes).metadata()).toMatchObject({
      width: 100,
      height: 100,
    });
    expect(await pixel(bytes, 5, 90)).toEqual(await seen(RED));
    expect((await pixel(bytes, 5, 10))[3]).toBe(0);
    expect((await pixel(bytes, 80, 90))[3]).toBe(0);
  });
});
