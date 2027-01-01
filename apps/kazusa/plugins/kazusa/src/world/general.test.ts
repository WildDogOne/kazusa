import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { fakePlayer } from "../player-fake.ts";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { describe, expect, it, vi } from "vitest";
import {
  applyGeneral,
  generalOf,
  registerGeneral,
  worldPicture,
} from "./general.ts";

const CAST = ["arona", "hoshino", "sensei"];
const RAW = {
  name: "kivotos",
  displayName: "Kivotos",
  version: "0.6.0",
  kazusa: {
    systemAgent: "arona",
    defaultUserCharacter: "sensei",
    defaultGroup: "Club",
    config: { user: { id: "user:sensei" } },
  },
};

describe("applyGeneral", () => {
  it("writes under the manifest's own names, keeping the rest", () => {
    const next = applyGeneral(
      RAW,
      { displayName: " Kivotos Nights ", systemAgent: "hoshino" },
      { cast: CAST, playing: "sensei" },
    );
    expect(next).toEqual({
      ...RAW,
      displayName: "Kivotos Nights",
      kazusa: { ...RAW.kazusa, systemAgent: "hoshino" },
    });
  });

  it("sets the language characters speak, and drops it again", () => {
    const next = applyGeneral(RAW, { language: "zh-Hans" }, { cast: CAST });
    expect(next.kazusa).toEqual({ ...RAW.kazusa, language: "zh-Hans" });
    expect(applyGeneral(next, { language: null }, { cast: CAST })).toEqual(RAW);
  });

  it("sets the day new games start on, and drops it again", () => {
    const next = applyGeneral(
      RAW,
      { defaultStartDate: "2031-04-08" },
      { cast: CAST },
    );
    expect(next.kazusa).toHaveProperty("defaultStartDate", "2031-04-08");
    expect(
      applyGeneral(next, { defaultStartDate: null }, { cast: CAST }),
    ).toEqual(RAW);
  });

  it("drops the field for nobody", () => {
    const next = applyGeneral(
      RAW,
      { systemAgent: null, defaultUserCharacter: null, description: "" },
      { cast: CAST },
    );
    expect(next.kazusa).not.toHaveProperty("systemAgent");
    expect(next.kazusa).not.toHaveProperty("defaultUserCharacter");
    expect(next).not.toHaveProperty("description");
  });

  it("never makes the one played the system agent, now or in a new game", () => {
    expect(() =>
      applyGeneral(
        RAW,
        { systemAgent: "hoshino" },
        { cast: CAST, playing: "hoshino" },
      ),
    ).toThrow(/You're already playing as them/);
    expect(() =>
      applyGeneral(RAW, { systemAgent: "sensei" }, { cast: CAST }),
    ).toThrow(/A new game plays them/);
    expect(() =>
      applyGeneral(RAW, { defaultUserCharacter: "arona" }, { cast: CAST }),
    ).toThrow(/A new game plays them/);
  });

  it("keeps starting groups in one field", () => {
    const next = applyGeneral(
      RAW,
      { defaultGroups: ["club", "prefect_team"] },
      { cast: CAST },
    );
    expect(next.kazusa).not.toHaveProperty("defaultGroup");
    expect(next.kazusa).toHaveProperty("defaultGroups", [
      "club",
      "prefect_team",
    ]);
    expect(
      applyGeneral(RAW, { defaultGroups: [] }, { cast: CAST }).kazusa,
    ).not.toHaveProperty("defaultGroups");
  });

  it("refuses anyone outside the cast", () => {
    expect(() =>
      applyGeneral(RAW, { defaultCharacters: ["console"] }, { cast: CAST }),
    ).toThrow(/Character not found: console/);
  });
});

describe("generalOf", () => {
  it("reads a face no longer in the cast as nobody", () => {
    expect(
      generalOf(
        {
          name: "kivotos",
          kazusa: {
            systemAgent: "gone",
            defaultCharacters: ["hoshino", "gone"],
            config: {},
          },
        },
        CAST,
      ),
    ).toEqual({
      displayName: "kivotos",
      description: "",
      systemAgent: null,
      language: null,
      defaultUserCharacter: null,
      defaultGroups: [],
      defaultCharacters: ["hoshino"],
      defaultStartDate: null,
      pictures: {},
    });
  });

  it("starts groups from both of the manifest's fields", () => {
    expect(
      generalOf(
        {
          name: "kivotos",
          kazusa: {
            defaultGroup: "Club",
            defaultGroups: ["Club", "Prefect Team"],
            config: {},
          },
        },
        CAST,
      ).defaultGroups,
    ).toEqual(["Club", "Prefect Team"]);
  });
});

describe("worldPicture", () => {
  it("finds a cover or display picture only inside the world", () => {
    const root = mkdtempSync(path.join(tmpdir(), "kazusa-general-"));
    const dir = path.join(root, "world");
    mkdirSync(path.join(dir, "shared"), { recursive: true });
    writeFileSync(path.join(dir, "shared/cover.webp"), "RIFF");
    writeFileSync(path.join(root, "secret.webp"), "secret");
    symlinkSync(
      path.join(root, "secret.webp"),
      path.join(dir, "shared/link.webp"),
    );
    const world = (kazusa: Record<string, unknown>) => ({
      name: "w",
      kazusa: { config: {}, ...kazusa },
    });
    expect(
      worldPicture(dir, world({ cover: "shared/cover.webp" }), "cover"),
    ).toMatchObject({ type: "image/webp" });
    expect(
      generalOf(world({ cover: "shared/cover.webp" }), [], dir).pictures,
    ).toHaveProperty("cover");
    for (const named of [
      "shared/link.webp",
      "../secret.webp",
      "shared/missing.webp",
      "package.json",
    ])
      expect(worldPicture(dir, world({ avatar: named }), "avatar")).toBe(
        undefined,
      );
  });
});

type Handler = (req: unknown, res: unknown) => Promise<boolean>;

const PNG = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  Buffer.from("png"),
]);
const WEBP = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.alloc(4),
  Buffer.from("WEBPVP8 "),
]);

/** A world on disk, its General routes, and a way to call them. */
function pictureRoutes(kazusa: Record<string, unknown> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "kazusa-general-routes-"));
  const manifest = path.join(dir, "package.json");
  writeFileSync(
    manifest,
    JSON.stringify({ name: "w", kazusa: { config: {}, ...kazusa } }),
  );
  const routes: Record<string, Handler> = {};
  const api = {
    config: { gateway: { auth: { token: "t" } } },
    registerHttpRoute: (opts: { path: string; handler: Handler }) => {
      routes[opts.path] = opts.handler;
    },
    runtime: { config: { current: () => ({}) } },
  } as unknown as OpenClawPluginApi;
  registerGeneral(api, {
    players: fakePlayer(),
    restartConsole: async () => {},
    worldDir: dir,
  });
  const call = async (route: string, kind: string, body?: Buffer) => {
    const req = Object.assign(Readable.from(body ? [body] : []), {
      method: "POST",
      url: `/kazusa/${route}?kind=${kind}`,
      headers: { authorization: "Bearer t" },
      socket: new Socket(),
    });
    let status = 0;
    const res = {
      headersSent: false,
      setHeader: vi.fn(),
      writeHead: (code: number) => {
        status = code;
      },
      end: () => {},
    };
    await routes[`/kazusa/${route}`]?.(req, res);
    return status;
  };
  const named = () =>
    (JSON.parse(readFileSync(manifest, "utf8")) as { kazusa: object })
      .kazusa as Record<string, unknown>;
  return { dir, manifest, call, named };
}

describe("General's picture routes", () => {
  it("names an uploaded picture, keeping one name to one picture", async () => {
    const world = pictureRoutes();
    expect(await world.call("general/picture/upload", "cover", PNG)).toBe(200);
    expect(world.named().cover).toBe("shared/cover.png");
    expect(await world.call("general/picture/upload", "cover", WEBP)).toBe(200);
    expect(world.named().cover).toBe("shared/cover.webp");
    expect(existsSync(path.join(world.dir, "shared/cover.png"))).toBe(false);
  });

  it("keeps the old picture when the manifest can't be saved", async () => {
    const world = pictureRoutes();
    await world.call("general/picture/upload", "cover", PNG);
    const old = readFileSync(path.join(world.dir, "shared/cover.png"));
    writeFileSync(world.manifest, "{");
    const changed = Buffer.concat([PNG, Buffer.from("new")]);
    expect(await world.call("general/picture/upload", "cover", changed)).toBe(
      400,
    );
    expect(readFileSync(path.join(world.dir, "shared/cover.png"))).toEqual(old);
  });

  it("deletes only a picture uploaded here when one is removed", async () => {
    const world = pictureRoutes({ cover: "shared/custom.webp" });
    mkdirSync(path.join(world.dir, "shared"), { recursive: true });
    writeFileSync(path.join(world.dir, "shared/custom.webp"), WEBP);
    writeFileSync(path.join(world.dir, "shared/cover.webp"), WEBP);
    expect(await world.call("general/picture/remove", "cover")).toBe(200);
    expect(world.named()).not.toHaveProperty("cover");
    expect(existsSync(path.join(world.dir, "shared/custom.webp"))).toBe(true);
    expect(existsSync(path.join(world.dir, "shared/cover.webp"))).toBe(true);

    await world.call("general/picture/upload", "avatar", PNG);
    expect(await world.call("general/picture/remove", "avatar")).toBe(200);
    expect(existsSync(path.join(world.dir, "shared/avatar.png"))).toBe(false);
  });
});
