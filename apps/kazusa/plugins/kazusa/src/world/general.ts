import { readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import {
  GeneralSettingsSavePayloadSchema,
  WORLD_MAX_PICTURE_BYTES,
  WorldPictureKindSchema,
  type GeneralSettings,
  type GeneralSettingsSavePayload,
  type WorldPackage,
  type WorldPictureKind,
} from "@kazusa/client";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { castOf, createConsole } from "../console.ts";
import { currentConfig } from "../current-config.ts";
import { pictureType, putPicture, writeWhole } from "../editor/files.ts";
import {
  createRouteRegistrar,
  readBytes,
  readJsonBody,
  sendFile,
  sendJson,
} from "../http/helpers.ts";
import { pictureVersion } from "../pictures.ts";
import type { Players } from "../player.ts";
import { readWorldPackage, WORLD_PACKAGE } from "./package.ts";

const PICTURE_TYPES: Readonly<Record<string, string>> = {
  ".avif": "image/avif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

/**
 * The picture a world's `kazusa.cover` or `kazusa.avatar` names, when it is one
 * inside the world (links resolved): its file and type.
 */
export function worldPicture(
  dir: string,
  world: WorldPackage,
  kind: WorldPictureKind,
): { readonly file: string; readonly type: string } | undefined {
  const named = world.kazusa[kind];
  const type =
    typeof named === "string"
      ? PICTURE_TYPES[path.extname(named).toLowerCase()]
      : undefined;
  if (!type || typeof named !== "string") return undefined;
  try {
    const file = realpathSync(path.join(dir, named));
    const inside = path.relative(realpathSync(dir), file);
    if (inside.startsWith("..") || path.isAbsolute(inside)) return undefined;
    return statSync(file).isFile() ? { file, type } : undefined;
  } catch {
    return undefined;
  }
}

/** What General shows of a world's `package.json`. */
export function generalOf(
  world: WorldPackage,
  cast: readonly string[],
  dir?: string,
): GeneralSettings {
  const { kazusa } = world;
  const inCast = (id: string | undefined) =>
    id && cast.includes(id) ? id : null;
  return {
    displayName: world.displayName ?? world.name,
    description: world.description ?? "",
    ...(world.version ? { version: world.version } : {}),
    systemAgent: inCast(kazusa.systemAgent),
    language: kazusa.language ?? null,
    defaultUserCharacter: inCast(kazusa.defaultUserCharacter),
    defaultGroups: [
      ...new Set([
        ...(kazusa.defaultGroup ? [kazusa.defaultGroup] : []),
        ...(kazusa.defaultGroups ?? []),
      ]),
    ],
    defaultCharacters: (kazusa.defaultCharacters ?? []).filter((id) =>
      cast.includes(id),
    ),
    defaultStartDate: kazusa.defaultStartDate ?? null,
    pictures: Object.fromEntries(
      WorldPictureKindSchema.options.flatMap((kind) => {
        const picture = dir ? worldPicture(dir, world, kind) : undefined;
        return picture
          ? [[kind, pictureVersion(statSync(picture.file).mtimeMs)]]
          : [];
      }),
    ),
  };
}

/**
 * `raw`, the parsed `package.json`, with `change` applied under the manifest's
 * own names. Refuses ids outside the cast, and the system agent being who is
 * played (now, or in a new game): one person can't be both.
 */
export function applyGeneral(
  raw: Record<string, unknown>,
  change: GeneralSettingsSavePayload,
  context: {
    readonly cast: readonly string[];
    readonly playing?: string;
    /** Everyone a person plays, the operator's included. */
    readonly played?: readonly string[];
  },
): Record<string, unknown> {
  const kazusa = { ...(raw.kazusa as Record<string, unknown>) };
  const next: Record<string, unknown> = { ...raw, kazusa };
  const known = (id: string) => {
    if (!context.cast.includes(id))
      throw new Error(`Character not found: ${id}`);
    return id;
  };
  const set = (
    target: Record<string, unknown>,
    key: string,
    value: unknown,
  ) => {
    if (value === null || value === undefined) delete target[key];
    else target[key] = value;
  };
  if (change.displayName !== undefined)
    set(next, "displayName", change.displayName.trim());
  if (change.description !== undefined)
    set(next, "description", change.description.trim() || undefined);
  if (change.systemAgent !== undefined)
    set(kazusa, "systemAgent", change.systemAgent && known(change.systemAgent));
  if (change.language !== undefined) set(kazusa, "language", change.language);
  if (change.defaultUserCharacter !== undefined)
    set(
      kazusa,
      "defaultUserCharacter",
      change.defaultUserCharacter && known(change.defaultUserCharacter),
    );
  if (change.defaultGroups !== undefined) {
    delete kazusa.defaultGroup;
    set(
      kazusa,
      "defaultGroups",
      change.defaultGroups.length ? change.defaultGroups : undefined,
    );
  }
  if (change.defaultCharacters !== undefined)
    set(kazusa, "defaultCharacters", change.defaultCharacters.map(known));
  if (change.defaultStartDate !== undefined)
    set(kazusa, "defaultStartDate", change.defaultStartDate);
  const face = kazusa.systemAgent;
  if (face !== undefined && face === context.playing)
    throw new Error(
      "You're already playing as them. Play someone else, or nobody, to make them the console operator.",
    );
  if (typeof face === "string" && context.played?.includes(face))
    throw new Error(
      "Someone is playing them. End their play first to make them the console operator.",
    );
  if (face !== undefined && face === kazusa.defaultUserCharacter)
    throw new Error(
      "A new game plays them, so they can't be the console operator too.",
    );
  return next;
}

/**
 * Settings → General (`GET /kazusa/general`, `POST /kazusa/general/save`): the
 * world's `package.json`, who the system agent appears as among it. A change of
 * who it wears stops the console's turn and what waited for it: the next starts
 * as the new one.
 */
export function registerGeneral(
  api: OpenClawPluginApi,
  deps: {
    readonly players: Pick<Players, "owner" | "all">;
    /** Stops the console's turn and clears what waits for it. */
    readonly restartConsole: (agentId: string) => Promise<void>;
    readonly worldDir?: string;
  },
): void {
  const route = createRouteRegistrar(api);
  const dir = deps.worldDir ?? process.cwd();
  const file = path.join(dir, WORLD_PACKAGE);
  const systemConsole = createConsole(api, dir);
  const read = (): GeneralSettings => {
    const world = readWorldPackage(dir);
    if (!world) throw new Error(`This world has no ${WORLD_PACKAGE}.`);
    return generalOf(world, castOf(currentConfig(api)), dir);
  };
  const rawPackage = () =>
    JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const writePackage = (next: Record<string, unknown>) =>
    writeWhole(file, `${JSON.stringify(next, null, 2)}\n`);
  const kindOf = (url: string | undefined) =>
    WorldPictureKindSchema.parse(
      new URL(url ?? "/", "http://localhost").searchParams.get("kind"),
    );
  /** Where an uploaded picture of `kind` lives: `shared/<kind>.<ext>`. */
  const shared = path.join(dir, "shared");

  route("general", "GET", async (_req, res) => {
    sendJson(res, 200, read());
  });

  // `GET /kazusa/general/picture?kind=&v=`: the world's cover or display picture.
  route("general/picture", "GET", async (req, res: ServerResponse) => {
    const world = readWorldPackage(dir);
    const picture = world && worldPicture(dir, world, kindOf(req.url));
    if (!picture) {
      sendJson(res, 404, { error: "This world has no such picture." });
      return;
    }
    res.writeHead(200, {
      "Content-Type": picture.type,
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    });
    await sendFile(res, picture.file);
  });

  // The picture's bytes become `shared/<kind>.<ext>`, which the manifest names.
  route("general/picture/upload", "POST", async (req, res) => {
    const kind = kindOf(req.url);
    let bytes: Buffer;
    try {
      bytes = await readBytes(req, WORLD_MAX_PICTURE_BYTES);
    } catch {
      throw new Error("That picture is larger than 1 MB.");
    }
    const type = pictureType(bytes, req.headers["content-type"]);
    if (!type || type.ext === "gif")
      throw new Error("Use a WebP, PNG, JPEG or AVIF picture.");
    const entry = `${kind}.${type.ext}`;
    const target = path.join(shared, entry);
    let before: Buffer | undefined;
    try {
      before = readFileSync(target);
    } catch {
      before = undefined;
    }
    writeWhole(target, bytes);
    try {
      const raw = rawPackage();
      writePackage({
        ...raw,
        kazusa: {
          ...(raw.kazusa as Record<string, unknown>),
          [kind]: `shared/${entry}`,
        },
      });
    } catch (error) {
      // The manifest didn't take it: the old picture comes back as it was.
      if (before) writeWhole(target, before);
      else rmSync(target, { force: true });
      throw error;
    }
    // Saved: the name now means this picture alone, in whatever type.
    putPicture(shared, kind, bytes, type.ext);
    sendJson(res, 200, read());
  });

  // The manifest stops naming it; a picture uploaded here is deleted too, and
  // one the creator keeps elsewhere (a backdrop, say) stays.
  route("general/picture/remove", "POST", async (req, res) => {
    const kind = kindOf(req.url);
    const raw = rawPackage();
    const { [kind]: named, ...kazusa } = raw.kazusa as Record<string, unknown>;
    writePackage({ ...raw, kazusa });
    // Only the file uploaded here, by its exact name.
    if (
      typeof named === "string" &&
      path.dirname(named) === "shared" &&
      path.parse(named).name === kind &&
      PICTURE_TYPES[path.extname(named).toLowerCase()]
    )
      rmSync(path.join(dir, named), { force: true });
    sendJson(res, 200, read());
  });

  route("general/save", "POST", async (req, res) => {
    const change = GeneralSettingsSavePayloadSchema.parse(
      await readJsonBody(req),
    );
    // Asked first: from reading the manifest to writing it, nothing waits, so
    // two saves never write over each other with a stale copy.
    const playing = (await deps.players.owner.playing())?.id;
    const played = (await deps.players.all()).map(({ character }) => character);
    const before = systemConsole.member();
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<
      string,
      unknown
    >;
    const next = applyGeneral(raw, change, {
      cast: castOf(currentConfig(api)),
      ...(playing ? { playing } : {}),
      played,
    });
    writeWhole(file, `${JSON.stringify(next, null, 2)}\n`);
    const agent = systemConsole.agent();
    if (agent && systemConsole.member() !== before)
      await deps.restartConsole(agent);
    sendJson(res, 200, read());
  });
}
