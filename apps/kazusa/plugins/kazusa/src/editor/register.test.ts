import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { pictureBytes } from "../draw.ts";
import { packPortraits } from "../scene/pack-portraits.ts";
import { readPortraits } from "../scene/portraits.ts";
import { readStickers } from "../stickers/stickers.ts";
import { registerWikiEditor } from "./register.ts";

type Handler = (req: unknown, res: unknown) => Promise<void>;

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

/** One character with a band outfit, a general sticker and a portrait. */
function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "kazusa-editor-"));
  const workspace = path.join(root, "aris");
  for (const dir of ["stickers", "portraits"])
    mkdirSync(path.join(workspace, dir), { recursive: true });
  const manifest = path.join(workspace, "stickers", "stickers.json");
  writeFileSync(manifest, JSON.stringify({ outfits: { band: "A shirt" } }));
  writeFileSync(path.join(workspace, "stickers", "rain-dance.png"), PNG);
  writeFileSync(path.join(workspace, "portraits", "snow-day.png"), PNG);

  const routes: Record<string, Handler> = {};
  const config = {
    gateway: { auth: { token: "test-service-token" } },
    agents: { list: [{ id: "aris", workspace }] },
  };
  registerWikiEditor(
    {
      config,
      pluginConfig: { location: { wikiDir: path.join(root, "wiki") } },
      runtime: {
        agent: { resolveAgentWorkspaceDir: () => workspace },
        config: { current: () => config },
      },
      registerHttpRoute: (opts: { path: string; handler: Handler }) => {
        routes[opts.path] = opts.handler;
      },
    } as unknown as OpenClawPluginApi,
    { places: () => undefined },
  );

  const post = async (url: string, body: Buffer, type: string) => {
    const req = Object.assign(new PassThrough(), {
      method: "POST",
      url,
      headers: {
        authorization: "Bearer test-service-token",
        "content-type": type,
      },
      socket: { remoteAddress: "127.0.0.1" },
    });
    const res = Object.assign(new PassThrough(), {
      status: 0,
      statusCode: 0,
      headersSent: false,
      setHeader: vi.fn(),
      writeHead(status: number) {
        res.status = status;
        res.headersSent = true;
        return res;
      },
    });
    const chunks: Buffer[] = [];
    res.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.end(body);
    await routes[url.split("?")[0]](req, res);
    return {
      status: res.status || res.statusCode,
      text: Buffer.concat(chunks).toString(),
    };
  };
  return {
    workspace,
    remove: (kind: string, name: string) =>
      post(
        "/kazusa/wiki/picture/remove",
        Buffer.from(JSON.stringify({ kind, owner: "aris", name })),
        "application/json",
      ),
    has: (file: string) => existsSync(path.join(workspace, file)),
    outfits: () =>
      Object.keys(JSON.parse(readFileSync(manifest, "utf8")).outfits),
    upload: (query: string) =>
      post(`/kazusa/wiki/picture?owner=aris&${query}`, PNG, "image/png"),
    save: (changes: object) =>
      post(
        "/kazusa/wiki/stickers/save",
        Buffer.from(JSON.stringify({ id: "aris", ...changes })),
        "application/json",
      ),
  };
}

it("refuses a new picture that would land in another outfit", async () => {
  const world = setup();
  const refused = await world.upload(
    "kind=sticker&name=band-practice&mood=band-practice",
  );
  expect(refused.status).toBe(400);
  expect(refused.text).toContain("start with band");
  expect(world.has("stickers/band-practice.png")).toBe(false);

  const added = await world.upload("kind=sticker&name=band-shy&mood=shy");
  expect(added.status).toBe(200);
  expect(world.has("stickers/band-shy.png")).toBe(true);
  // Replacing one that is there says no mood.
  expect((await world.upload("kind=sticker&name=band-shy")).status).toBe(200);
});

it("refuses a new outfit that would take a picture already there", async () => {
  const world = setup();
  for (const word of ["rain", "snow"])
    expect((await world.save({ outfits: { [word]: "New" } })).status).toBe(400);
  expect(world.outfits()).toEqual(["band"]);
  expect((await world.save({ outfits: { maid: "New" } })).status).toBe(200);
  // Describing one that is there again is no new outfit.
  expect((await world.save({ outfits: { band: "New" } })).status).toBe(200);
  expect(world.outfits()).toEqual(["band", "maid"]);
});

/** Gives the character three portraits that differ in the face, and packs them. */
async function packed(world: ReturnType<typeof setup>): Promise<void> {
  const face = (color: string) =>
    sharp({
      create: { width: 200, height: 400, channels: 3, background: "#d02020" },
    })
      .composite([
        {
          input: {
            create: { width: 40, height: 40, channels: 3, background: color },
          },
          left: 80,
          top: 80,
        },
      ])
      .png()
      .toBuffer();
  for (const [name, color] of [
    ["neutral", "#ffffff"],
    ["happy", "#20a020"],
    ["shy", "#2020d0"],
  ] as const)
    writeFileSync(
      path.join(world.workspace, "portraits", `${name}.png`),
      await face(color),
    );
  // The setup's own sticker would keep the outfit's square from being set.
  rmSync(path.join(world.workspace, "stickers/rain-dance.png"));
  await packPortraits(world.workspace);
}

it("replaces and removes looks kept as patches, and stickers cut from them", async () => {
  const world = setup();
  await packed(world);
  const stickers = () => readStickers(world.workspace).stickers;
  const portraits = () => readPortraits(world.workspace).portraits;
  expect([...stickers().keys()]).toEqual(["happy", "neutral", "shy"]);

  // A new portrait takes over, and the sticker stays as it was.
  expect((await world.upload("kind=portrait&name=happy")).status).toBe(200);
  expect(portraits().get("happy")?.file).toMatch(/portraits\/happy\.png$/);
  expect(world.has("portraits/patches/happy.webp")).toBe(false);
  expect(world.has("stickers/happy.webp")).toBe(true);

  // A look without a file of its own is removed all the same.
  expect((await world.remove("portrait", "neutral")).status).toBe(200);
  expect(portraits().has("neutral")).toBe(false);
  expect(portraits().has("shy")).toBe(true);

  // As is a sticker; one put there later shows again.
  expect((await world.remove("sticker", "shy")).status).toBe(200);
  expect(stickers().has("shy")).toBe(false);
  expect((await world.remove("sticker", "shy")).status).toBe(400);
  expect((await world.upload("kind=sticker&name=shy")).status).toBe(200);
  expect(stickers().has("shy")).toBe(true);
});

it("cuts a sticker from any portrait, or moves its whole outfit's square", async () => {
  const world = setup();
  await packed(world);
  const stickers = () => readStickers(world.workspace).stickers;
  const shared = stickers().get("shy")?.cut;
  expect(shared).toBeDefined();

  // Only the one that was moved, from a portrait of another name.
  const cut = { portrait: "shy", square: [10, 20, 90] };
  expect((await world.save({ cuts: { happy: cut } })).status).toBe(200);
  expect(stickers().get("happy")?.cut).toEqual([10, 20, 90]);
  expect(stickers().get("shy")?.cut).toEqual(shared);

  // A new one, and one that had a file: that would win if it were still there.
  expect((await world.upload("kind=sticker&name=neutral")).status).toBe(200);
  const own = { portrait: "neutral", square: [0, 0, 100] };
  expect(
    (await world.save({ cuts: { neutral: own, "band-calm": own } })).status,
  ).toBe(200);
  expect(world.has("stickers/neutral.png")).toBe(false);
  expect(stickers().get("neutral")?.cut).toEqual([0, 0, 100]);
  expect(stickers().get("band-calm")).toMatchObject({ outfitWord: "band" });

  // The outfit's square moves those that follow it, and takes this one back in.
  expect(
    (await world.save({ cuts: { neutral: { ...own, outfit: true } } })).status,
  ).toBe(200);
  for (const name of ["neutral", "shy"])
    expect(stickers().get(name)?.cut).toEqual([0, 0, 100]);
  expect(stickers().get("happy")?.cut).toEqual([10, 20, 90]);

  // Without its portrait, each stays as it was.
  expect((await world.remove("portrait", "shy")).status).toBe(200);
  expect(world.has("stickers/shy.webp")).toBe(true);
  expect(world.has("stickers/happy.webp")).toBe(true);
  expect((await world.save({ cuts: { happy: cut } })).status).toBe(400);

  // Removed and put back.
  expect((await world.remove("sticker", "band-calm")).status).toBe(200);
  expect(stickers().has("band-calm")).toBe(false);
  expect((await world.save({ cuts: { "band-calm": own } })).status).toBe(200);
  expect(stickers().has("band-calm")).toBe(true);
});

it("keeps a sticker's file unless its new crop is there to replace it", async () => {
  const world = setup();
  await packed(world);
  const manifest = path.join(world.workspace, "stickers/stickers.json");
  await world.upload("kind=sticker&name=happy");
  const square = [0, 0, 100];

  // A portrait that can't be drawn, and more of one than may be.
  for (const cut of [
    { portrait: "snow-day", square },
    { portrait: "happy", square: [0, 0, 5000] },
  ]) {
    const { status, text } = await world.save({ cuts: { happy: cut } });
    expect(status).toBe(400);
    expect(text).toContain("too large to cut");
  }
  // Settings that would be left out, the crop with them.
  const saved = readFileSync(manifest, "utf8");
  writeFileSync(manifest, JSON.stringify({ stickers: { shy: { look: "" } } }));
  const refused = await world.save({
    cuts: { happy: { portrait: "happy", square } },
  });
  expect(refused.text).toContain("stickers.shy.look");
  // Nor may the portrait go that its unread crops are cut from.
  for (const { status } of [
    await world.upload("kind=portrait&name=shy"),
    await world.remove("portrait", "shy"),
    await world.remove("sticker", "happy"),
  ])
    expect(status).toBe(400);
  expect(readPortraits(world.workspace).portraits.has("shy")).toBe(true);
  expect(world.has("portraits/shy.png")).toBe(false);
  writeFileSync(manifest, "{");
  expect((await world.upload("kind=sticker&name=happy")).status).toBe(400);
  expect(world.has("stickers/happy.png")).toBe(true);
  writeFileSync(manifest, saved);

  // Put by hand over a packed look: whole, so it doesn't follow the outfit.
  await sharp({
    create: { width: 200, height: 400, channels: 3, background: "#d02020" },
  })
    .png()
    .toFile(path.join(world.workspace, "portraits/happy.png"));
  const cut = { portrait: "happy", square, outfit: true };
  expect((await world.save({ cuts: { happy: cut } })).status).toBe(200);
  expect(world.has("stickers/happy.png")).toBe(false);
  expect(readStickers(world.workspace).stickers.get("happy")?.cut).toEqual(
    square,
  );
});

it("refuses a crop whose outfit was dropped meanwhile", async () => {
  const world = setup();
  await packed(world);
  const cuts = {
    "band-shy": { portrait: "shy", square: [0, 0, 100], mood: "shy" },
  };
  expect((await world.save({ outfits: { band: null } })).status).toBe(200);
  expect((await world.save({ cuts })).status).toBe(400);
  expect((await world.save({ outfits: { band: "A shirt" } })).status).toBe(200);
  expect((await world.save({ cuts })).status).toBe(200);
});

it("loses no sticker saved while its portrait is being removed", async () => {
  const world = setup();
  await packed(world);
  const cut = { portrait: "shy", square: [0, 0, 100] };
  await world.save({ cuts: { happy: cut } });
  const removing = world.remove("portrait", "shy");
  // Until it draws the stickers it keeps.
  for (let turn = 0; turn < 3; turn++) await new Promise(setImmediate);
  const answers = await Promise.all([
    removing,
    world.upload("kind=sticker&name=happy"),
    world.save({ cuts: { neutral: cut } }),
  ]);
  expect(answers.map(({ status }) => status)).toEqual([200, 200, 200]);
  // The crop of the portrait that is gone, not the one it had before.
  expect(world.has("stickers/neutral.webp")).toBe(true);
  expect(world.has("stickers/happy.png")).toBe(true);
  expect(world.has("stickers/happy.webp")).toBe(false);
  expect([...readStickers(world.workspace).stickers.keys()]).toEqual([
    "happy",
    "neutral",
    "shy",
  ]);
});

it("refuses a crop of a portrait that was replaced while it was drawn", async () => {
  const world = setup();
  await packed(world);
  await world.upload("kind=sticker&name=happy");
  const save = world.save({
    cuts: { happy: { portrait: "shy", square: [0, 0, 100] } },
  });
  for (let turn = 0; turn < 3; turn++) await new Promise(setImmediate);
  writeFileSync(path.join(world.workspace, "portraits/shy.png"), PNG);
  expect((await save).text).toContain("changed just now");
  expect(world.has("stickers/happy.png")).toBe(true);
});

it("changes nothing when a patch in portraits.json can't be read", async () => {
  const world = setup();
  await packed(world);
  const json = path.join(world.workspace, "portraits/portraits.json");
  const { patches, ...rest } = JSON.parse(readFileSync(json, "utf8"));
  const broken = JSON.stringify({
    ...rest,
    patches: { ...patches, sad: null },
  });
  writeFileSync(json, broken);
  const cut = { portrait: "shy", square: [0, 0, 100], outfit: true };
  for (const { status, text } of [
    await world.save({ cuts: { shy: cut } }),
    await world.upload("kind=portrait&name=shy"),
    await world.remove("portrait", "shy"),
  ]) {
    expect(status).toBe(400);
    expect(text).toContain("portraits/portraits.json");
  }
  expect(readFileSync(json, "utf8")).toBe(broken);
  expect(world.has("portraits/patches/shy.webp")).toBe(true);
  expect(world.has("portraits/shy.png")).toBe(false);
});

it("cuts a photo that lies on its side as it is shown", async () => {
  const world = setup();
  await sharp({
    create: { width: 400, height: 200, channels: 3, background: "#d02020" },
  })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toFile(path.join(world.workspace, "portraits/calm.jpg"));
  const cut = { portrait: "calm", square: [0, 200, 200] };
  expect((await world.save({ cuts: { calm: cut } })).status).toBe(200);
  const calm = readStickers(world.workspace).stickers.get("calm");
  const { channels } = await sharp(calm && (await pictureBytes(calm))).stats();
  expect(channels[3]?.min ?? 255).toBe(255);
});
