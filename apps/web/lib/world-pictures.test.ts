import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PortraitsResponseSchema } from "@kazusa/client";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readWorldPicture } from "./world-pictures";

let root: string;
let world: string;

const put = async (file: string, text = file): Promise<void> => {
  const target = path.join(world, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, text);
};
const ask = (route: string, query: Record<string, string>) =>
  readWorldPicture(route, new URLSearchParams(query));

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "kazusa-world-pictures-"));
  world = path.join(root, "world");
  await put("workspaces/noa/portraits/calm.webp", "noa calm");
  await put("workspaces/noa/portraits/gym-happy.png", "noa gym");
  await put(
    "workspaces/noa/stickers/stickers.json",
    JSON.stringify({ outfits: { gym: "a gym uniform" } }),
  );
  await put("shared/backdrops/plaza/night.webp", "plaza night");
  vi.stubEnv("KAZUSA_WORLD_DIR", world);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe("the scene's art from the world's folder", () => {
  it("serves a portrait and a backdrop, cacheable forever", async () => {
    const portrait = await ask("portrait", { id: "noa", name: "gym-happy" });
    expect(await portrait?.text()).toBe("noa gym");
    expect(portrait?.headers.get("content-type")).toBe("image/png");
    const backdrop = await ask("backdrop", { set: "plaza", name: "night" });
    expect(await backdrop?.text()).toBe("plaza night");
    expect(backdrop?.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
  });

  it("serves stickers, from a file or cut from a packed portrait", async () => {
    await put("workspaces/noa/stickers/wink.webp", "noa wink");
    const wink = await ask("sticker", { id: "noa", name: "wink" });
    expect(await wink?.text()).toBe("noa wink");

    const body = await sharp({
      create: { width: 40, height: 80, channels: 3, background: "#d02020" },
    })
      .png()
      .toBuffer();
    await mkdir(path.join(world, "workspaces/noa/portraits/bodies"));
    await writeFile(
      path.join(world, "workspaces/noa/portraits/bodies/shy.png"),
      body,
    );
    await put(
      "workspaces/noa/portraits/portraits.json",
      JSON.stringify({
        placement: { "": { sticker: [10, 10, 20] } },
        patches: { shy: { on: "shy" } },
      }),
    );
    const portrait = await ask("portrait", { id: "noa", name: "shy" });
    expect(Buffer.from(await portrait!.arrayBuffer())).toEqual(body);
    const shy = await ask("sticker", { id: "noa", name: "shy" });
    expect(shy?.headers.get("content-type")).toBe("image/webp");
    expect(await sharp(await shy!.arrayBuffer()).metadata()).toMatchObject({
      width: 20,
      height: 20,
    });
  });

  it("lists a character's portraits as the Gateway does", async () => {
    const answer = await ask("portraits", { id: "noa" });
    const set = PortraitsResponseSchema.parse(await answer?.json());
    expect(set.default).toBe("calm");
    expect(set.portraits.map(({ name, outfit }) => [name, outfit])).toEqual([
      ["calm", undefined],
      ["gym-happy", "gym"],
    ]);
    expect(set.portraits[0]?.url).toMatch(
      /^\/kazusa\/portrait\?id=noa&name=calm&v=/,
    );
  });

  it("leaves everything it can't find to the Gateway", async () => {
    await put("workspaces/plain/IDENTITY.md");
    for (const [route, query] of [
      ["portrait", { id: "noa", name: "angry" }],
      ["portrait", { id: "nobody", name: "calm" }],
      ["portrait", { id: "../workspaces/noa", name: "calm" }],
      ["backdrop", { set: "../../workspaces/noa/portraits", name: "calm" }],
      ["backdrop", { set: "plaza", name: "../plaza/night" }],
      ["portraits", { id: "plain" }],
      ["portraits", {}],
      ["avatar", { id: "noa" }],
    ] as const)
      expect(await ask(route, query)).toBeUndefined();
  });

  it("follows a link to another picture, never to anything else", async () => {
    await put(".state/.env", "TOKEN=secret");
    await writeFile(path.join(root, "art.webp"), "noa angry");
    const link = (to: string, name: string) =>
      symlink(to, path.join(world, "workspaces/noa/portraits", name));
    await link("../../../.state/.env", "leak.webp");
    await link(path.join(root, "art.webp"), "angry.webp");
    expect(await ask("portrait", { id: "noa", name: "leak" })).toBeUndefined();
    const angry = await ask("portrait", { id: "noa", name: "angry" });
    expect(await angry?.text()).toBe("noa angry");
  });

  it("reads nothing unless told which world the Gateway runs", async () => {
    vi.stubEnv("KAZUSA_WORLD_DIR", "");
    expect(await ask("portrait", { id: "noa", name: "calm" })).toBeUndefined();
  });
});
