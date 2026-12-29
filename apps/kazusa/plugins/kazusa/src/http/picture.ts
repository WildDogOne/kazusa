import type { ServerResponse } from "node:http";
import { isDrawn, pictureBytes } from "../draw.ts";
import { pictureBehind, type PictureSource } from "../pictures.ts";
import { sendFile } from "./helpers.ts";

/**
 * Sends a picture cacheable forever (its URL carries a version) and never
 * sniffed into anything but its raster type. `false` when it is gone, or is a
 * link to something that isn't a picture.
 */
export async function sendPicture(
  res: ServerResponse,
  picture: PictureSource,
): Promise<boolean> {
  const head = (length: number) =>
    res.writeHead(200, {
      "Content-Type": picture.contentType,
      "Content-Length": length,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    });
  if (isDrawn(picture)) {
    const bytes = await pictureBytes(picture);
    if (!bytes) return false;
    head(bytes.length).end(bytes);
    return true;
  }
  const behind = await pictureBehind(picture.file);
  if (!behind) return false;
  head(behind.size);
  await sendFile(res, behind.file);
  return true;
}
