import type { WikiPicture } from "@kazusa/client";

/** Pictures by outfit: those that name none first, then each outfit. */
export function byOutfit<P extends WikiPicture>(
  pictures: readonly P[],
  outfits: Readonly<Record<string, string>>,
): { readonly outfit: string | undefined; readonly pictures: P[] }[] {
  return [undefined, ...Object.keys(outfits).sort()].map((outfit) => ({
    outfit,
    pictures: pictures.filter((picture) => picture.outfit === outfit),
  }));
}
