import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { avatar, get, pack } from "./picture.mjs";

/** A 300x600 picture: red above y = 300, blue below. */
const tall = () =>
  sharp({
    create: { width: 300, height: 300, channels: 3, background: "#ff0000" },
  })
    .extend({ bottom: 300, background: "#0000ff" })
    .png()
    .toBuffer();

const pixel = async (file, left, top) => {
  const { data } = await sharp(file)
    .extract({ left, top, width: 1, height: 1 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [...data.subarray(0, 3)];
};

let server;
let base;
beforeAll(async () => {
  const picture = await tall();
  const webp = await sharp(picture).webp().toBuffer();
  server = createServer((request, response) => {
    if (request.url === "/tall.png") {
      response.setHeader("Content-Type", "image/png");
      response.end(picture);
    } else if (request.url === "/served-as-webp.png") {
      response.setHeader("Content-Type", "image/webp");
      response.end(webp);
    } else if (request.url === "/page") {
      response.setHeader("Content-Type", "text/html");
      response.end("<html>Not a picture.</html>");
    } else {
      response.statusCode = 404;
      response.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

const scratch = () => mkdtempSync(path.join(tmpdir(), "kazusa-picture-"));

describe("get", () => {
  it("saves a picture as it is, making the folder, and says its size", async () => {
    const file = path.join(scratch(), "art-sources/ami.png");
    expect(await get(`${base}/tall.png`, file)).toBe(`${file}: 300x600 png`);
  });

  it("saves in the format the name ends with when the site sent another", async () => {
    const dir = scratch();
    const png = path.join(dir, "ami.png");
    expect(await get(`${base}/served-as-webp.png`, png)).toBe(
      `${png}: 300x600 png`,
    );
    const kept = path.join(dir, "ami.webp");
    expect(await get(`${base}/served-as-webp.png`, kept)).toBe(
      `${kept}: 300x600 webp`,
    );
  });

  it("refuses what isn't a picture, and an address that doesn't answer", async () => {
    const file = path.join(scratch(), "page.png");
    await expect(get(`${base}/page`, file)).rejects.toThrow(
      "isn't a picture (text/html)",
    );
    await expect(get(`${base}/gone.png`, file)).rejects.toThrow("answered 404");
    await expect(get("file:///etc/hosts", file)).rejects.toThrow(
      "Not a web address",
    );
  });
});

describe("avatar", () => {
  it("cuts the square at the top by default, scaled to 512 px", async () => {
    const dir = scratch();
    const file = path.join(dir, "tall.png");
    await get(`${base}/tall.png`, file);
    const out = path.join(dir, "workspaces/ami/avatar.png");
    expect(await avatar(file, out)).toBe(
      `${out}: 512x512 png, from 0,0,300 of 300x600`,
    );
    expect(await pixel(out, 256, 500)).toEqual([255, 0, 0]);
  });

  it("cuts the square it is given, in the format the name ends with", async () => {
    const dir = scratch();
    const file = path.join(dir, "tall.png");
    await get(`${base}/tall.png`, file);
    const out = path.join(dir, "avatar.webp");
    expect(await avatar(file, out, "100,350,200")).toBe(
      `${out}: 512x512 webp, from 100,350,200 of 300x600`,
    );
    const [red, , blue] = await pixel(out, 256, 256);
    expect(red).toBeLessThan(10);
    expect(blue).toBeGreaterThan(245);
  });

  it("says the picture's size when the square leaves it", async () => {
    const dir = scratch();
    const file = path.join(dir, "tall.png");
    await get(`${base}/tall.png`, file);
    await expect(
      avatar(file, path.join(dir, "a.png"), "200,0,200"),
    ).rejects.toThrow("which is 300x600");
    await expect(avatar(file, path.join(dir, "a.png"), "face")).rejects.toThrow(
      "left,top,size",
    );
  });
});

describe("pack", () => {
  it("packs each workspace with portraits, and says what it saved", async () => {
    const dir = scratch();
    const ami = path.join(dir, "ami");
    mkdirSync(path.join(ami, "portraits"), { recursive: true });
    const picture = await tall();
    for (const name of ["calm", "happy"])
      writeFileSync(path.join(ami, "portraits", `${name}.png`), picture);
    expect(await pack([ami, path.join(dir, "nobody")])).toMatch(
      /^2 portraits packed, 0 left whole, 0 sticker files dropped: /,
    );
    expect(existsSync(path.join(ami, "portraits/happy.png"))).toBe(false);
    expect(existsSync(path.join(ami, "portraits/bodies/calm.png"))).toBe(true);
  });
});
