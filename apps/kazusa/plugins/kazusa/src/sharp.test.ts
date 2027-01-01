import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { pictureBytes } from "./draw.ts";
import { registerSharp } from "./sharp.ts";

const plugin = fileURLToPath(new URL("..", import.meta.url));
let folder: string;
beforeAll(async () => {
  folder = mkdtempSync(path.join(tmpdir(), "kazusa-sharp-"));
  await sharp({
    create: { width: 40, height: 40, channels: 4, background: "red" },
  })
    .webp()
    .toFile(path.join(folder, "portrait.webp"));
});
afterAll(() => {
  registerSharp({ rootDir: plugin, logger: console });
  rmSync(folder, { recursive: true, force: true });
});

/** A sticker cut from the portrait; `modified` keeps one from the next. */
const cut = (modified: number) =>
  pictureBytes({
    file: path.join(folder, "portrait.webp"),
    contentType: "image/webp",
    modified,
    cut: [10, 10, 20],
  });

/** A plugin folder whose `sharp` can't load, as in OpenClaw's copy. */
function brokenPlugin(): string {
  const root = path.join(folder, "plugin");
  const broken = path.join(root, "node_modules", "sharp");
  mkdirSync(broken, { recursive: true });
  writeFileSync(
    path.join(broken, "index.js"),
    'throw new Error("libvips-cpp.so: cannot open shared object file");',
  );
  return root;
}

it("draws with the sharp beside the plugin, and says once when it can't", async () => {
  const logger = { ...console, warn: vi.fn() };
  const broken = brokenPlugin();
  registerSharp({ rootDir: broken, logger });
  expect(await cut(1)).toBeUndefined();
  registerSharp({ rootDir: broken, logger });
  expect(await cut(2)).toBeUndefined();
  expect(logger.warn.mock.calls).toEqual([
    [expect.stringContaining("libvips-cpp.so")],
  ]);

  registerSharp({ rootDir: plugin, logger });
  const drawn = await cut(3);
  expect(drawn && (await sharp(drawn).metadata())).toMatchObject({
    format: "webp",
    width: 20,
    height: 20,
  });
});
