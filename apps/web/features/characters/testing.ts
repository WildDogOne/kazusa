import { fireEvent, waitFor } from "@testing-library/react";

/** What reads pictures in a browser, which jsdom lacks: each is this large. */
export function readsPicturesAs(width: number, height: number): void {
  URL.createObjectURL = () => "blob:picture";
  URL.revokeObjectURL = () => {};
  globalThis.createImageBitmap = async () => ({
    width,
    height,
    close: () => {},
  });
  Element.prototype.scrollBy = () => {};
}

/** Has the picture being cropped arrive, a square of this side. */
export async function loadPicture(
  dialog: HTMLElement,
  side: number,
): Promise<void> {
  const image = await waitFor(() => {
    const found = dialog.querySelector('[data-slot="image-cropper-image"]');
    if (!found) throw new Error("Nothing to crop yet");
    return found;
  });
  Object.defineProperties(image, {
    complete: { value: true, configurable: true },
    naturalWidth: { value: side, configurable: true },
    naturalHeight: { value: side, configurable: true },
  });
  fireEvent.load(image);
}
