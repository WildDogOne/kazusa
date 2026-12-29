import path from "node:path";
import {
  BackdropQuerySchema,
  PortraitQuerySchema,
  PortraitsQuerySchema,
} from "@kazusa/client";
import {
  PICTURE_NAME,
  readPictures,
  type Picture,
} from "../../kazusa/plugins/kazusa/src/pictures.ts";
import { pictureBytes } from "../../kazusa/plugins/kazusa/src/draw.ts";
import {
  readPortraitFiles,
  readPortraitsManifest,
} from "../../kazusa/plugins/kazusa/src/scene/portrait-files.ts";
import {
  portraitsOnWire,
  readPortraits,
} from "../../kazusa/plugins/kazusa/src/scene/portraits.ts";
import { readStickerFiles } from "../../kazusa/plugins/kazusa/src/stickers/stickers.ts";

/**
 * The world this server's Gateway runs, when whoever started both says so
 * (`scripts/dev.mjs`). Never guessed: a frontend pointed at another Gateway
 * would show the wrong world's pictures.
 */
const worldDir = (): string | undefined =>
  process.env.KAZUSA_WORLD_DIR?.trim() || undefined;

async function sendPicture(
  pictures: readonly Picture[] | undefined,
  name: string,
): Promise<Response | undefined> {
  // Only names the folder lists reach the filesystem.
  const picture = pictures?.find((candidate) => candidate.name === name);
  const bytes = picture && (await pictureBytes(picture));
  return (
    bytes &&
    new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": picture.contentType,
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    })
  );
}

/**
 * The scene's art and stickers straight from the world's folder, so it never
 * waits on a busy Gateway. `undefined` for any other route, and for anything
 * not found where a world keeps it (a workspace somewhere else): the Gateway
 * answers those.
 */
export async function readWorldPicture(
  route: string,
  params: URLSearchParams,
): Promise<Response | undefined> {
  const world = worldDir();
  if (!world) return undefined;
  const query = Object.fromEntries(params);
  /** One folder name, so an id can't reach outside `workspaces/`. */
  const workspaceOf = (id: string): string | undefined =>
    PICTURE_NAME.safeParse(id).success
      ? path.join(world, "workspaces", id)
      : undefined;
  if (route === "backdrop") {
    const { data } = BackdropQuerySchema.safeParse(query);
    if (!data || !PICTURE_NAME.safeParse(data.set).success) return undefined;
    const dir = path.join(world, "shared/backdrops", data.set);
    return sendPicture(readPictures(dir), data.name);
  }
  if (route === "portrait") {
    const { data } = PortraitQuerySchema.safeParse(query);
    const workspace = data && workspaceOf(data.id);
    if (!workspace) return undefined;
    const pictures = readPortraitFiles(
      workspace,
      readPortraitsManifest(workspace),
    );
    return sendPicture(pictures, data.name);
  }
  if (route === "sticker") {
    // Asked for as a portrait is.
    const { data } = PortraitQuerySchema.safeParse(query);
    const workspace = data && workspaceOf(data.id);
    if (!workspace) return undefined;
    return sendPicture(readStickerFiles(workspace), data.name);
  }
  if (route === "portraits") {
    const { data } = PortraitsQuerySchema.safeParse(query);
    const workspace = data && workspaceOf(data.id);
    if (!workspace) return undefined;
    const set = readPortraits(workspace);
    // None here may only mean the workspace is kept somewhere else.
    if (set.portraits.size === 0) return undefined;
    return Response.json(portraitsOnWire(data.id, set), {
      headers: { "Cache-Control": "no-cache" },
    });
  }
  return undefined;
}
