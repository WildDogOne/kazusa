/** Far more than a sticker needs, and safe for a phone's canvas. */
const MAX_SIDE = 2048;

/** Whether a picture moves. A canvas would keep only its first moment. */
export async function isAnimated(file: Blob): Promise<boolean> {
  if (file.type === "image/gif") return true;
  if (!["image/webp", "image/avif", "image/png"].includes(file.type))
    return false;
  const bytes = new TextDecoder("latin1").decode(await file.arrayBuffer());
  // A bit in the header of an extended WebP.
  if (file.type === "image/webp")
    return bytes.startsWith("VP8X", 12) && (bytes.charCodeAt(20) & 2) !== 0;
  if (file.type === "image/avif") return bytes.startsWith("ftypavis", 4);
  // A part of its own, anywhere before the first pixels.
  return bytes.split("IDAT", 1)[0]?.includes("acTL") ?? false;
}

/**
 * A picture on a see-through square that holds all of it, so any square of it
 * can be kept, the whole picture included. One already square stays as it is.
 */
export async function squarePicture(
  file: Blob,
): Promise<{ readonly picture: Blob; readonly side: number }> {
  const bitmap = await createImageBitmap(file);
  const long = Math.max(bitmap.width, bitmap.height);
  const side = Math.min(long, MAX_SIDE);
  if (bitmap.width === bitmap.height && side === long) {
    bitmap.close();
    return { picture: file, side };
  }
  const width = (bitmap.width * side) / long;
  const height = (bitmap.height * side) / long;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = side;
  canvas
    .getContext("2d")
    ?.drawImage(bitmap, (side - width) / 2, (side - height) / 2, width, height);
  bitmap.close();
  const picture = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!picture) throw new Error("The canvas gave no picture");
  return { picture, side };
}
