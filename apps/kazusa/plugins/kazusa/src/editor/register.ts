import path from "node:path";
import { listAgentIds } from "openclaw/plugin-sdk/agent-scope-runtime";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import {
  WIKI_MAX_PICTURE_BYTES,
  WikiCharacterQuerySchema,
  WikiMemoryPayloadSchema,
  WikiRemovePayloadSchema,
  WikiStickersPayloadSchema,
  WikiUploadQuerySchema,
  splitPictureName,
  takenByOutfit,
  type WikiBackdropsResponse,
  type WikiCharacterResponse,
} from "@kazusa/client";
import { localAvatarUrl } from "../characters/avatar.ts";
import { currentConfig } from "../current-config.ts";
import {
  createRouteRegistrar,
  readBytes,
  readJsonBody,
  TEXT_BODY_BYTES,
  refuseSystemAgent,
  sendJson,
  type RouteRegistrar,
} from "../http/helpers.ts";
import { LOCATION_CONFIG } from "../location/config.ts";
import type { Place } from "../location/map.ts";
import { pictureBytes } from "../draw.ts";
import { pictureVersion } from "../pictures.ts";
import {
  backdropUrl,
  backdropsBeside,
  readBackdrops,
} from "../scene/backdrops.ts";
import { SCENE_CONFIG } from "../scene/config.ts";
import {
  isPacked,
  readPortraitFiles,
  readPortraitsJson,
  readPortraitsManifest,
  removePatch,
  STICKER_SQUARE,
  writePortraitsJson,
} from "../scene/portrait-files.ts";
import { portraitUrl, readPortraits } from "../scene/portraits.ts";
import {
  declaredOutfits,
  readStickerFiles,
  stickersProblem,
  stickerUrl,
  type StickerPicture,
} from "../stickers/stickers.ts";
import { readCharacterCard, worldWikiDir } from "../characters/card.ts";
import {
  EditConflict,
  pictureType,
  putPicture,
  readJsonObject,
  readText,
  removePicture,
  writeTextOver,
  writeWhole,
} from "./files.ts";

/** A request's bytes, refused past `limit`. */
const queryOf = (url: string | undefined): Record<string, string> =>
  Object.fromEntries(new URL(url ?? "/", "http://localhost").searchParams);

/** A refusal the person can act on: 400 with the reason. */
class Refusal extends Error {}

type StickersFile = {
  outfits?: Record<string, string>;
  stickers?: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
};

/**
 * What the Wiki edits beside pages, for the world's owner: a character's
 * MEMORY.md, looks and stickers, and the world's backdrops. Every path is built
 * from a roster id and names `WikiNameSchema` allows, so nothing reaches
 * outside a workspace or the backdrop library.
 */
export function registerWikiEditor(
  api: OpenClawPluginApi,
  deps: {
    /** The map's places, for which show a backdrop. */
    readonly places: () => ReadonlyMap<string, Place> | undefined;
  },
): void {
  const route = createRouteRegistrar(api);
  const wikiDir = worldWikiDir(api);
  const { times } = SCENE_CONFIG.parse(api.pluginConfig?.scene ?? {});
  const backdropsDir = backdropsBeside(
    LOCATION_CONFIG.parse(api.pluginConfig?.location ?? {}).wikiDir,
  );

  const workspaceOf = (id: string | undefined): string => {
    const config = currentConfig(api);
    if (!id || !listAgentIds(config).includes(id))
      throw new Refusal(`${id ?? "Nobody"} isn't a character in this world.`);
    return api.runtime.agent.resolveAgentWorkspaceDir(config, id);
  };

  const stickersFile = (workspace: string) =>
    path.join(workspace, "stickers", "stickers.json");
  /**
   * `stickers.json` as it is, `{}` while there is none. One that can't be read
   * or isn't a JSON object reads as `{}` to show, but a save refuses it
   * (`forSave`): writing over it would lose every outfit and look in it.
   */
  const readStickersFile = (
    workspace: string,
    forSave = false,
  ): StickersFile => {
    const read = readJsonObject(stickersFile(workspace));
    const wrong = forSave && read.ok ? stickersProblem(read.value) : undefined;
    if (wrong !== undefined)
      throw new Refusal(
        `Kazusa can't read ${wrong} in stickers/stickers.json. Mend it first.`,
      );
    if (read.ok) return read.value;
    if (read.missing || !forSave) return {};
    throw new Refusal(
      `stickers/stickers.json ${read.problem}. Mend it first: saving now would lose what it holds.`,
    );
  };

  const writeStickersFile = (workspace: string, value: StickersFile) =>
    writeWhole(stickersFile(workspace), `${JSON.stringify(value, null, 2)}\n`);

  /** Forgets which portrait a sticker is cut from, for one that isn't now. */
  const dropCut = (workspace: string, name: string, hidden = false): void => {
    const manifest = readStickersFile(workspace, true);
    const { cut, ...rest } = manifest.stickers?.[name] ?? {};
    if (!cut && !hidden) return;
    writeStickersFile(workspace, {
      ...manifest,
      stickers: {
        ...manifest.stickers,
        [name]: { ...rest, ...(hidden ? { hidden } : {}) },
      },
    });
  };

  /**
   * Keeps a sticker cut from a portrait out of a character's set, once it has
   * no file of its own to delete; how many it hid.
   */
  const hideSticker = (workspace: string, name: string): number => {
    if (!readStickerFiles(workspace).some((one) => one.name === name)) return 0;
    dropCut(workspace, name, true);
    return 1;
  };

  const character = async (id: string): Promise<WikiCharacterResponse> => {
    const workspace = workspaceOf(id);
    const card = readCharacterCard(wikiDir, id)?.page;
    const outfits = declaredOutfits(workspace);
    const manifest = readStickersFile(workspace);
    const name = card?.name ?? id;
    const avatarUrl = await localAvatarUrl(api, id, currentConfig(api));
    const looks = manifest.stickers ?? {};
    return {
      id,
      name,
      ...(avatarUrl ? { avatarUrl } : {}),
      memory: readText(path.join(workspace, "MEMORY.md")),
      outfits: Object.fromEntries(outfits),
      portraits: [...readPortraits(workspace).portraits.values()].map(
        (portrait) => ({
          name: portrait.name,
          url: portraitUrl(id, portrait),
          ...(portrait.outfit ? { outfit: portrait.outfit } : {}),
          mood: portrait.mood,
        }),
      ),
      stickers: readStickerFiles(workspace).map((picture) => {
        const { prefix, rest } = splitPictureName(picture.name, outfits);
        const look = looks[picture.name]?.look;
        return {
          name: picture.name,
          url: stickerUrl(id, {
            name: picture.name,
            v: pictureVersion(picture.modified),
          }),
          ...(prefix ? { outfit: prefix } : {}),
          mood: rest,
          ...(typeof look === "string" ? { look } : {}),
          ...(picture.portrait && picture.cut
            ? {
                cut: {
                  portrait: picture.portrait,
                  square: [...picture.cut],
                  outfit: picture.shared,
                },
              }
            : {}),
        };
      }),
      times: times.map((time) => time.name),
    };
  };

  /** Runs a route's work; a refusal, conflict or bad payload says why. */
  const handle =
    (work: Parameters<RouteRegistrar>[2]): Parameters<RouteRegistrar>[2] =>
    async (req, res, viewer): Promise<void> => {
      try {
        await work(req, res, viewer);
      } catch (error) {
        if (error instanceof EditConflict)
          sendJson(res, 409, { error: error.message, current: error.current });
        else if (error instanceof Refusal)
          sendJson(res, 400, { error: error.message });
        else if (error instanceof Error && error.name === "ZodError")
          sendJson(res, 400, {
            error: "That isn't something the Wiki can save.",
          });
        else throw error;
      }
    };

  route(
    "wiki/character",
    "GET",
    handle(async (req, res, viewer) => {
      const { id } = WikiCharacterQuerySchema.parse(queryOf(req.url));
      refuseSystemAgent(currentConfig(api), viewer, id);
      sendJson(res, 200, (await character(id)) satisfies WikiCharacterResponse);
    }),
  );

  route(
    "wiki/memory/save",
    "POST",
    handle(async (req, res) => {
      const payload = WikiMemoryPayloadSchema.parse(
        await readJsonBody(req, TEXT_BODY_BYTES),
      );
      const file = path.join(workspaceOf(payload.id), "MEMORY.md");
      sendJson(res, 200, writeTextOver(file, payload.text, payload.base));
    }),
  );

  /** `portraits.json` to write again, refused when it can't be read. */
  const portraitsJson = (workspace: string) => {
    try {
      return readPortraitsJson(workspace);
    } catch {
      throw new Refusal(
        "Kazusa can't read all of portraits/portraits.json. Mend it first.",
      );
    }
  };

  /**
   * Replaces or removes a portrait with `change`. The stickers cut from it stay
   * as they were, in files of their own.
   */
  const changePortrait = async <T>(
    workspace: string,
    portrait: string,
    change: () => T,
  ): Promise<T> => {
    // One it can't read would hide the stickers cut from this portrait.
    readStickersFile(workspace, true);
    if (readPortraitsManifest(workspace).patches?.[portrait])
      portraitsJson(workspace);
    const drawn = new Map<string, Buffer | undefined>();
    const keyOf = ({ name, modified, cut }: StickerPicture) =>
      JSON.stringify([name, modified, cut]);
    // Another save may come in between while they are drawn, so they are read
    // again until nothing is new, and then written without waiting.
    for (;;) {
      const cuts = readStickerFiles(workspace).filter(
        (sticker) => sticker.portrait === portrait,
      );
      const waiting = cuts.filter((sticker) => !drawn.has(keyOf(sticker)));
      for (const sticker of waiting)
        drawn.set(keyOf(sticker), await pictureBytes(sticker));
      if (waiting.length) continue;
      for (const sticker of cuts) {
        const bytes = drawn.get(keyOf(sticker));
        if (!bytes) continue;
        const dir = path.join(workspace, "stickers");
        putPicture(dir, sticker.name, bytes, "webp");
        dropCut(workspace, sticker.name);
      }
      return change();
    }
  };

  /** Refuses a new picture whose outfit was dropped, or that names another. */
  const checkOutfit = (
    name: string,
    mood: string,
    outfits: Parameters<typeof splitPictureName>[1],
  ): void => {
    const { prefix, rest } = splitPictureName(name, outfits);
    if (rest !== mood)
      throw new Refusal(
        prefix
          ? `Names that start with ${prefix} belong to that outfit.`
          : "That outfit isn't there any more.",
      );
  };

  /** A character's portraits by name, whole and packed. */
  const looksOf = (workspace: string) =>
    new Map(
      readPortraitFiles(workspace, readPortraitsManifest(workspace)).map(
        (look) => [look.name, look],
      ),
    );
  const lookOf = (looks: ReturnType<typeof looksOf>, portrait: string) => {
    const look = looks.get(portrait);
    if (!look) throw new Refusal(`The ${portrait} look isn't there any more.`);
    return look;
  };

  /** Where a picture of this kind goes, and the name it is filed under. */
  const placeOf = (query: {
    readonly kind: string;
    readonly owner?: string | undefined;
    readonly set?: string | undefined;
    readonly name?: string | undefined;
  }): {
    readonly dir: string;
    readonly stem: string;
    readonly scope: string;
  } => {
    const need = <T>(value: T | undefined, what: string): T => {
      if (value === undefined) throw new Refusal(`Say which ${what}.`);
      return value;
    };
    switch (query.kind) {
      case "avatar":
        return {
          dir: workspaceOf(query.owner),
          stem: "avatar",
          scope: need(query.owner, "character"),
        };
      case "portrait":
        return {
          dir: path.join(workspaceOf(query.owner), "portraits"),
          stem: need(query.name, "look"),
          scope: `${need(query.owner, "character")}/portraits`,
        };
      case "sticker":
        return {
          dir: path.join(workspaceOf(query.owner), "stickers"),
          stem: need(query.name, "sticker"),
          scope: `${need(query.owner, "character")}/stickers`,
        };
      case "backdrop": {
        const set = need(query.set, "backdrop set");
        return {
          dir: path.join(backdropsDir, set),
          stem: need(query.name, "time of day"),
          scope: `backdrops/${set}`,
        };
      }
      default:
        throw new Refusal("That isn't a kind of picture.");
    }
  };

  route(
    "wiki/picture",
    "POST",
    handle(async (req, res) => {
      const query = WikiUploadQuerySchema.parse(queryOf(req.url));
      const where = placeOf(query);
      if (query.mood && query.name)
        checkOutfit(
          query.name,
          query.mood,
          declaredOutfits(workspaceOf(query.owner)),
        );
      let bytes: Buffer;
      try {
        bytes = await readBytes(req, WIKI_MAX_PICTURE_BYTES);
      } catch {
        throw new Refusal("That picture is larger than 20 MB.");
      }
      const type = pictureType(bytes, req.headers["content-type"]);
      if (!type)
        throw new Refusal(
          "That isn't a picture the Wiki takes: use WebP, PNG, JPEG, GIF or AVIF.",
        );
      const put = () => putPicture(where.dir, where.stem, bytes, type.ext);
      let file: string;
      if (query.kind === "portrait") {
        const workspace = workspaceOf(query.owner);
        file = await changePortrait(workspace, where.stem, () => {
          const written = put();
          removePatch(workspace, where.stem);
          return written;
        });
      } else if (query.kind === "sticker") {
        const workspace = workspaceOf(query.owner);
        // Refuses one it can't change before anything is.
        readStickersFile(workspace, true);
        file = put();
        dropCut(workspace, where.stem);
      } else file = put();
      sendJson(res, 200, { file });
    }),
  );

  route(
    "wiki/picture/remove",
    "POST",
    handle(async (req, res) => {
      const payload = WikiRemovePayloadSchema.parse(await readJsonBody(req));
      const name = payload.kind === "avatar" ? undefined : payload.name;
      const where = placeOf({ ...payload, name });
      const remove = () => removePicture(where.dir, where.stem);
      let removed: number;
      if (payload.kind === "portrait") {
        const workspace = workspaceOf(payload.owner);
        removed = await changePortrait(
          workspace,
          where.stem,
          () => Number(removePatch(workspace, where.stem)) + remove(),
        );
      } else if (payload.kind === "sticker") {
        const workspace = workspaceOf(payload.owner);
        // Refuses one it can't change before anything is.
        readStickersFile(workspace, true);
        removed = remove() + hideSticker(workspace, where.stem);
      } else removed = remove();
      if (removed === 0) throw new Refusal("There is no such picture.");
      sendJson(res, 200, { removed });
    }),
  );

  route(
    "wiki/stickers/save",
    "POST",
    handle(async (req, res) => {
      const payload = WikiStickersPayloadSchema.parse(await readJsonBody(req));
      const workspace = workspaceOf(payload.id);
      const cuts = Object.entries(payload.cuts ?? {});
      const drawnFrom = new Map<string, string>();
      // Drawn once before anything is saved: the sticker's own file goes.
      for (const [name, { portrait, square }] of cuts) {
        const look = lookOf(looksOf(workspace), portrait);
        drawnFrom.set(name, JSON.stringify(look));
        const drawn =
          STICKER_SQUARE.safeParse(square).success &&
          (await pictureBytes({ ...look, cut: square }));
        if (!drawn)
          throw new Refusal(
            `The ${portrait} look is too large to cut a sticker from.`,
          );
      }
      const manifest = readStickersFile(workspace, true);
      const outfits = { ...(manifest.outfits ?? {}) };
      const pictures = [
        ...readPortraitFiles(workspace, readPortraitsManifest(workspace)),
        ...readStickerFiles(workspace),
      ].map(({ name }) => name);
      for (const [word, worn] of Object.entries(payload.outfits ?? {}))
        if (worn === null) delete outfits[word];
        else {
          const moved = Object.hasOwn(outfits, word)
            ? undefined
            : takenByOutfit(word, Object.keys(outfits), pictures);
          if (moved)
            throw new Refusal(
              `The ${moved} picture would move into the ${word} outfit. Use another name.`,
            );
          outfits[word] = worn;
        }
      const stickers = { ...(manifest.stickers ?? {}) };
      for (const [name, look] of Object.entries(payload.looks ?? {})) {
        const { look: _old, ...rest } = stickers[name] ?? {};
        if (look === null || look === "") {
          if (Object.keys(rest).length) stickers[name] = rest;
          else delete stickers[name];
        } else stickers[name] = { ...rest, look };
      }
      if (cuts.length) {
        const looks = looksOf(workspace);
        const words = new Set(Object.keys(outfits));
        const json = portraitsJson(workspace);
        const placement = { ...json.placement };
        for (const [name, { portrait, square, outfit, mood }] of cuts) {
          const look = lookOf(looks, portrait);
          if (JSON.stringify(look) !== drawnFrom.get(name))
            throw new Refusal(
              `The ${portrait} look was changed just now. Try again.`,
            );
          if (mood) checkOutfit(name, mood, words);
          const { cut: _cut, hidden: _hidden, ...rest } = stickers[name] ?? {};
          if (outfit) {
            const { prefix = "" } = splitPictureName(name, words);
            placement[prefix] = { ...placement[prefix], sticker: square };
          }
          // A packed look then follows its outfit's square.
          if (!outfit || portrait !== name || !isPacked(workspace, look))
            stickers[name] = { ...rest, cut: { portrait, square } };
          else if (Object.keys(rest).length) stickers[name] = rest;
          else delete stickers[name];
        }
        if (cuts.some(([, { outfit }]) => outfit))
          writePortraitsJson(workspace, { ...json, placement });
      }
      const next: StickersFile = {
        ...manifest,
        ...(Object.keys(outfits).length ? { outfits } : { outfits: undefined }),
        ...(Object.keys(stickers).length
          ? { stickers }
          : { stickers: undefined }),
      };
      writeStickersFile(workspace, next);
      // Last: a file wins over the cut until it is gone.
      for (const [name] of cuts)
        removePicture(path.join(workspace, "stickers"), name);
      sendJson(res, 200, { ok: true });
    }),
  );

  route(
    "wiki/backdrops",
    "GET",
    handle(async (_req, res) => {
      const places = [...(deps.places()?.values() ?? [])];
      const library = readBackdrops(backdropsDir);
      sendJson(res, 200, {
        sets: [...library.sets].map(([name, set]) => ({
          name,
          files: [...set.files.values()].map((file) => ({
            name: file.name,
            url: backdropUrl(name, file),
            ...(file.state === undefined ? {} : { state: file.state }),
            time: file.time,
          })),
          states: Object.fromEntries(set.states),
          places: places
            .filter((place) => place.backdrop === name)
            .map((place) => ({ id: place.id, name: place.name })),
        })),
        times: times.map((time) => time.name),
      } satisfies WikiBackdropsResponse);
    }),
  );
}
