import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { pictureBytes } from "../draw.ts";
import { readStickers } from "../stickers/stickers.ts";
import { packPortraits } from "./pack-portraits.ts";
import { removePatch } from "./portrait-files.ts";
import { readPortraits } from "./portraits.ts";

type Fs = typeof import("node:fs");
/** Someone else's change, right after packing read or wrote a file. */
const other = vi.hoisted(() => ({
  change: undefined as ((file: string, fs: Fs) => void) | undefined,
}));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<Fs>();
  return {
    ...fs,
    readFileSync: (...args: Parameters<Fs["readFileSync"]>) => {
      const content = fs.readFileSync(...args);
      other.change?.(String(args[0]), fs);
      return content;
    },
    writeFileSync: (...args: Parameters<Fs["writeFileSync"]>) => {
      fs.writeFileSync(...args);
      other.change?.(String(args[0]), fs);
    },
    renameSync: (...args: Parameters<Fs["renameSync"]>) => {
      fs.renameSync(...args);
      other.change?.(String(args[1]), fs);
    },
  };
});
afterEach(() => {
  other.change = undefined;
});

const figure = (face: string, body = "#d02020") =>
  sharp({
    create: { width: 200, height: 400, channels: 4, background: body },
  })
    .composite([
      {
        input: {
          create: { width: 40, height: 40, channels: 4, background: face },
        },
        left: 80,
        top: 80,
      },
    ])
    .png()
    .toBuffer();

async function drawn() {
  const workspace = mkdtempSync(path.join(tmpdir(), "kazusa-pack-"));
  for (const dir of ["portraits", "stickers"])
    mkdirSync(path.join(workspace, dir));
  const portrait = (name: string) =>
    path.join(workspace, "portraits", `${name}.png`);
  for (const [name, face] of [
    ["happy", "#20a020"],
    ["neutral", "#2020d0"],
    ["shy", "#ffffff"],
  ] as const)
    await writeFile(portrait(name), await figure(face));
  return { workspace, portrait };
}

it("keeps a portrait that is replaced while the packed ones are written", async () => {
  for (const moment of [path.join("patches", "shy.webp"), "portraits.json"]) {
    const { workspace, portrait } = await drawn();
    const replaced = await figure("#202020");
    other.change = (file, fs) => {
      if (!file.endsWith(moment)) return;
      other.change = undefined;
      fs.writeFileSync(portrait("happy"), replaced);
      const later = new Date(Date.now() + 60_000);
      fs.utimesSync(portrait("happy"), later, later);
    };
    await packPortraits(workspace).catch(() => {});
    expect(other.change).toBeUndefined();
    expect(readFileSync(portrait("happy"))).toEqual(replaced);
    expect([...readPortraits(workspace).portraits.keys()]).toHaveLength(3);
  }
});

it("keeps every portrait when an older portraits.json is written over it", async () => {
  const { workspace } = await drawn();
  other.change = (file, fs) => {
    if (!file.endsWith("portraits.json")) return;
    other.change = undefined;
    fs.writeFileSync(file, "{}");
  };
  await packPortraits(workspace);
  expect([...readPortraits(workspace).portraits.keys()]).toHaveLength(3);
});

it("keeps a portrait whose parts are gone by the time they are written", async () => {
  for (const part of ["bodies/neutral.png", "patches/shy.webp"]) {
    const { workspace } = await drawn();
    other.change = (file, fs) => {
      if (!file.endsWith("portraits.json")) return;
      other.change = undefined;
      fs.rmSync(path.join(workspace, "portraits", part));
    };
    await packPortraits(workspace);
    expect([...readPortraits(workspace).portraits.keys()]).toHaveLength(3);
  }
});

it("keeps a sticker whose portrait goes while it is compared", async () => {
  const { workspace } = await drawn();
  await packPortraits(workspace);
  const file = path.join(workspace, "stickers/shy.webp");
  const shy = readStickers(workspace).stickers.get("shy");
  await writeFile(file, (await pictureBytes(shy!))!);
  other.change = (read) => {
    if (read !== file) return;
    other.change = undefined;
    removePatch(workspace, "shy");
  };
  expect((await packPortraits(workspace)).stickers).toBe(0);
  expect(existsSync(file)).toBe(true);
});

it("doesn't take a body left behind for the new one", async () => {
  const { workspace } = await drawn();
  mkdirSync(path.join(workspace, "portraits/bodies"));
  await sharp(await figure("#ffffff", "#2020d0"))
    .jpeg()
    .toFile(path.join(workspace, "portraits/bodies/neutral.jpg"));
  await packPortraits(workspace);
  const neutral = readPortraits(workspace).portraits.get("neutral");
  const { channels } = await sharp(await pictureBytes(neutral!)).stats();
  // Red, as it was drawn.
  expect(channels[0].mean).toBeGreaterThan(channels[2].mean);
});
