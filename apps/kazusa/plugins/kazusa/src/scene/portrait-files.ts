import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { writeWhole } from "../editor/files.ts";
import {
  fileMtime,
  PICTURE_NAME,
  readPictures,
  type Picture,
} from "../pictures.ts";

const PIXEL = z.number().int().nonnegative();
/** A sticker is drawn in memory first, four bytes a pixel. */
const MAX_SQUARE = 4096;

/**
 * The square of a portrait a sticker shows, `[left, top, side]` in its own
 * pixels; past its edges is see-through.
 */
export const STICKER_SQUARE = z.tuple([
  z.int(),
  z.int(),
  z.int().positive().max(MAX_SQUARE),
]);

/** How a picture is stood in a scene; every field has a default. */
const PLACEMENT = z.object({
  /** Where the figure is across the picture: 0 its left edge, 1 its right. */
  centre: z.number().min(0).max(1).optional().catch(undefined),
  /** Where it stands down the picture: 0 its top edge, 1 its bottom. */
  floor: z.number().gt(0).max(1).optional().catch(undefined),
  /** Where its eyes are down the picture, the same way. */
  eyes: z.number().min(0).max(1).optional().catch(undefined),
  /** Drawn this many times its size, about that point on the floor. */
  scale: z.number().positive().optional().catch(undefined),
  /** Moved `[right, down]`, in the picture's own pixels. */
  offset: z.tuple([z.number(), z.number()]).optional().catch(undefined),
  /** An outfit's only: what the stickers its packed looks give show. */
  sticker: STICKER_SQUARE.optional().catch(undefined),
});
export type PortraitPlacement = z.infer<typeof PLACEMENT>;

const PATCH = z.object({
  on: PICTURE_NAME,
  at: z.tuple([PIXEL, PIXEL]).optional(),
});

/**
 * `portraits/portraits.json`: what the pictures share. Each field is only a
 * layout hint, so a bad one is dropped, never the set.
 */
const MANIFEST = z.object({
  /** Width and height the pictures are drawn at, in pixels. */
  size: z
    .tuple([z.number().positive(), z.number().positive()])
    .optional()
    .catch(undefined),
  /** The eyes' height as a fraction of the picture's, from the top. */
  eyeline: z.number().min(0).max(1).optional().catch(undefined),
  /**
   * Placement by outfit word (`""` for pictures without one), or by one
   * picture's name, which wins. The importer writes `centre`, `floor`, `eyes`
   * and, from the character's height, `scale`; any can be corrected by hand, as
   * `offset` always is.
   */
  placement: z
    .record(z.string(), PLACEMENT.catch({}))
    .optional()
    .catch(undefined),
  /**
   * Looks kept as only what sets them apart: `patches/<look>` replaces that
   * part of `bodies/<on>`, its top left corner `at` (`[right, down]`). Without
   * `at`, the look is that body as it is. `picture.mjs pack` writes them.
   */
  patches: z
    .record(z.string(), PATCH.optional().catch(undefined))
    .optional()
    .catch(undefined),
});
export type PortraitsManifest = z.infer<typeof MANIFEST>;

export const portraitsDir = (workspace: string): string =>
  path.join(workspace, "portraits");

/** Whether a portrait is made of parts; one with a file of its own is whole. */
export const isPacked = (workspace: string, { file }: Picture): boolean =>
  path.dirname(file) !== portraitsDir(workspace);

/** Missing or not an object: the pictures alone. */
export function readPortraitsManifest(workspace: string): PortraitsManifest {
  try {
    return MANIFEST.parse(
      JSON.parse(
        readFileSync(
          path.join(portraitsDir(workspace), "portraits.json"),
          "utf8",
        ),
      ),
    );
  } catch {
    return {};
  }
}

/** By file name, as a folder is listed: `gym-happy.webp` before `gym.webp`. */
export const byFileName = (a: Picture, b: Picture): number =>
  `${a.name}.` < `${b.name}.` ? -1 : 1;

const filesIn = (dir: string): ReadonlyMap<string, Picture> =>
  new Map(readPictures(dir)?.map((picture) => [picture.name, picture]));

/**
 * A workspace's portraits: the whole ones in `portraits/`, and those kept as a
 * patch on a body. A whole one wins, so putting a picture there replaces a look
 * whatever it was made of.
 */
export function readPortraitFiles(
  workspace: string,
  { patches = {} }: Pick<PortraitsManifest, "patches">,
): Picture[] {
  const dir = portraitsDir(workspace);
  const whole = readPictures(dir) ?? [];
  const looks = Object.entries(patches);
  if (looks.length === 0) return whole;
  const names = new Set(whole.map(({ name }) => name));
  const bodies = filesIn(path.join(dir, "bodies"));
  const files = filesIn(path.join(dir, "patches"));
  const written = fileMtime(path.join(dir, "portraits.json")) ?? 0;
  const packed = looks.flatMap(([name, look]): Picture[] => {
    const body = look && bodies.get(look.on);
    if (!body || names.has(name) || !PICTURE_NAME.safeParse(name).success)
      return [];
    if (!look.at)
      return [{ ...body, name, modified: Math.max(body.modified, written) }];
    const patch = files.get(name);
    return patch
      ? [
          {
            name,
            file: body.file,
            contentType: "image/webp",
            modified: Math.max(body.modified, patch.modified, written),
            patch: { file: patch.file, at: look.at },
          },
        ]
      : [];
  });
  return [...whole, ...packed].sort(byFileName);
}

/** `portraits.json` as written, with whatever else it holds. */
export interface PortraitsJson {
  placement?: Record<string, Record<string, unknown>>;
  patches?: Record<string, { on: string; at?: [number, number] }>;
  [field: string]: unknown;
}

/**
 * Throws when it can't be read, or a patch in it can't: writing it again would
 * lose that, and its files with it.
 */
export function readPortraitsJson(workspace: string): PortraitsJson {
  const file = path.join(portraitsDir(workspace), "portraits.json");
  if (!existsSync(file)) return {};
  return z
    .looseObject({ patches: z.record(z.string(), PATCH).optional() })
    .parse(JSON.parse(readFileSync(file, "utf8")));
}

/** Writes `portraits.json`, and deletes the bodies and patches it leaves out. */
export function writePortraitsJson(
  workspace: string,
  json: PortraitsJson,
): void {
  const dir = portraitsDir(workspace);
  const looks = Object.entries(json.patches ?? {});
  const { patches, ...rest } = json;
  writeWhole(
    path.join(dir, "portraits.json"),
    `${JSON.stringify(looks.length ? { ...rest, patches } : rest, null, 2)}\n`,
  );
  const used = {
    bodies: new Set(looks.map(([, { on }]) => on)),
    patches: new Set(looks.flatMap(([name, { at }]) => (at ? [name] : []))),
  };
  for (const [folder, names] of Object.entries(used))
    for (const [name, { file }] of filesIn(path.join(dir, folder)))
      if (!names.has(name)) rmSync(file, { force: true });
}

/** Forgets the patch of a look that is a whole picture now, or gone. */
export function removePatch(workspace: string, name: string): boolean {
  if (!readPortraitsManifest(workspace).patches?.[name]) return false;
  const json = readPortraitsJson(workspace);
  const { [name]: _gone, ...patches } = json.patches ?? {};
  writePortraitsJson(workspace, { ...json, patches });
  return true;
}
