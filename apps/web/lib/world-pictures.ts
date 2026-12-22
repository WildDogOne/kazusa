import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  BackdropQuerySchema,
  PortraitQuerySchema,
  PortraitsQuerySchema,
} from "@kazusa/client";
import {
  PICTURE_NAME,
  pictureBehind,
  readPictures,
  type Picture,
} from "../../kazusa/plugins/kazusa/src/pictures.ts";
import {
  portraitsOnWire,
  readPortraits,
} from "../../kazusa/plugins/kazusa/src/scene/portraits.ts";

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
  const behind = picture && (await pictureBehind(picture.file));
  if (!picture || !behind) return undefined;
  // Untraced: Next would otherwise take the whole project for its files.
  const bytes = await readFile(/* turbopackIgnore: true */ behind.file).catch(
    () => undefined,
  );
  return (
    bytes &&
    new Response(bytes, {
      headers: {
        "Content-Type": picture.contentType,
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    })
  );
}

/**
 * The scene's art straight from the world's folder, so it never waits on a busy
 * Gateway. `undefined` for any other route, and for anything not found where a
 * world keeps it (a workspace somewhere else): the Gateway answers those.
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
    const dir = path.join(workspace, "portraits");
    return sendPicture(readPictures(dir), data.name);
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
