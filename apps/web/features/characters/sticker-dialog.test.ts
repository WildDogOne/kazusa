// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { WikiCharacterResponse, WikiSticker } from "@kazusa/client";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/lib/i18n/testing";
import { createAgent } from "@/ui/agent";
import { StickerDialog, type StickerDraft } from "./sticker-dialog";
import { loadPicture, readsPicturesAs } from "./testing";

const mocks = vi.hoisted(() => ({
  saveStickers: vi.fn(),
  uploadPicture: vi.fn(),
}));
vi.mock("@/lib/source/wiki/editor", () => mocks);

// What a dialog needs that jsdom lacks.
HTMLElement.prototype.showPopover = function () {};
HTMLElement.prototype.hidePopover = function () {};
Element.prototype.getAnimations = () => [];
Element.prototype.checkVisibility = () => true;

beforeEach(() => {
  readsPicturesAs(64, 64);
  mocks.saveStickers.mockReset().mockResolvedValue(undefined);
  mocks.uploadPicture.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

const shared = (portrait: string) => ({
  portrait,
  square: [10, 0, 100] as [number, number, number],
  outfit: true,
});
const hina: WikiCharacterResponse = {
  id: "hina",
  name: "Hina Sorasaki",
  memory: { text: "", hash: null },
  outfits: { dress: "a white dress" },
  portraits: ["happy", "shy", "sleepy"].map((name) => ({
    name,
    mood: name,
    url: `/${name}.webp`,
  })),
  stickers: [
    { name: "happy", mood: "happy", url: "/s/happy", cut: shared("happy") },
    { name: "shy", mood: "shy", url: "/s/shy", cut: shared("shy") },
  ],
  times: [],
};
const [happy] = hina.stickers;

async function open(draft: StickerDraft, character = hina) {
  const onClose = vi.fn();
  render(
    createElement(StickerDialog, {
      character,
      draft,
      onClose,
      onChanged: vi.fn().mockResolvedValue(undefined),
    }),
  );
  const dialog = await screen.findByRole("dialog", { hidden: true });
  return {
    dialog,
    within: within(dialog),
    onClose,
    confirm: () => fireEvent.submit(dialog.querySelector("form")!),
  };
}

it("cuts one sticker its own way, and leaves an unmoved one with its outfit", async () => {
  const {
    dialog,
    within: inside,
    confirm,
    onClose,
  } = await open({
    outfit: undefined,
    sticker: happy,
  });
  await loadPicture(dialog, 400);
  confirm();
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mocks.saveStickers).toHaveBeenLastCalledWith({
    id: "hina",
    cuts: { happy: { mood: "happy", ...shared("happy") } },
  });

  fireEvent.keyDown(
    inside.getByRole("slider", { name: "Crop", hidden: true }),
    {
      key: "ArrowRight",
    },
  );
  confirm();
  await waitFor(() =>
    expect(mocks.saveStickers).toHaveBeenLastCalledWith({
      id: "hina",
      cuts: {
        happy: {
          mood: "happy",
          portrait: "happy",
          square: [11, 0, 100],
          outfit: false,
        },
      },
    }),
  );
});

it("moves the outfit's other stickers too when asked", async () => {
  const {
    dialog,
    within: inside,
    confirm,
  } = await open({
    outfit: undefined,
    sticker: happy,
  });
  await loadPicture(dialog, 400);
  fireEvent.keyDown(
    inside.getByRole("slider", { name: "Crop", hidden: true }),
    {
      key: "ArrowRight",
    },
  );
  fireEvent.click(inside.getByLabelText("Same crop for both"));
  confirm();
  await waitFor(() =>
    expect(mocks.saveStickers).toHaveBeenCalledWith({
      id: "hina",
      cuts: {
        happy: {
          mood: "happy",
          portrait: "happy",
          square: [11, 0, 100],
          outfit: true,
        },
      },
    }),
  );
});

it("starts a new one on a look without a sticker, cut and named like the rest", async () => {
  const { dialog, within: inside, confirm } = await open({ outfit: undefined });
  await loadPicture(dialog, 400);
  expect(
    inside.getByRole<HTMLInputElement>("textbox", { hidden: true }).value,
  ).toBe("sleepy");
  confirm();
  await waitFor(() =>
    expect(mocks.saveStickers).toHaveBeenCalledWith({
      id: "hina",
      cuts: { sleepy: { mood: "sleepy", ...shared("sleepy") } },
    }),
  );
});

it("sends a moving picture whole", async () => {
  const file = new File(["GIF89a"], "wave.gif", { type: "image/gif" });
  const { within: inside, confirm } = await open({
    outfit: undefined,
    sticker: happy,
    file,
  });
  await inside.findByText("Animations are kept whole.");
  expect(inside.queryByRole("slider", { hidden: true })).toBeNull();
  confirm();
  await waitFor(() =>
    expect(mocks.uploadPicture).toHaveBeenCalledWith(
      { kind: "sticker", owner: "hina", name: "happy" },
      file,
    ),
  );
});

it("says so when a picture can't be read, and saves nothing", async () => {
  globalThis.createImageBitmap = async () => {
    throw new Error("not a picture");
  };
  const { within: inside, confirm } = await open({
    outfit: undefined,
    sticker: happy,
    file: new File(["x"], "x.png", { type: "image/png" }),
  });
  await inside.findByText("Couldn't open that picture.");
  confirm();
  expect(mocks.uploadPicture).not.toHaveBeenCalled();
});

it("takes a first picture for a character without any", async () => {
  const { within: inside } = await open(
    { outfit: undefined },
    { ...hina, portraits: [], stickers: [] },
  );
  expect(
    inside.getByRole("button", {
      name: "Choose or drop a picture",
      hidden: true,
    }),
  ).toBeTruthy();
});

it("names the crop and every look for an agent", async () => {
  await open({ outfit: undefined, sticker: happy });
  const seen = JSON.stringify(createAgent().snapshot());
  for (const name of ["Crop", "sleepy", "Upload"]) expect(seen).toContain(name);
});

it("keeps a crop while other portraits are looked at", async () => {
  const waving: WikiSticker = {
    name: "waving",
    mood: "waving",
    url: "/s/waving",
    cut: { portrait: "happy", square: [40, 0, 60], outfit: false },
  };
  const {
    dialog,
    within: inside,
    confirm,
  } = await open(
    { outfit: undefined, sticker: waving },
    { ...hina, stickers: [...hina.stickers, waving] },
  );
  await loadPicture(dialog, 400);
  for (const name of ["shy", "happy"]) {
    fireEvent.click(inside.getByRole("radio", { name, hidden: true }));
    await loadPicture(dialog, 400);
  }
  confirm();
  await waitFor(() =>
    expect(mocks.saveStickers).toHaveBeenCalledWith({
      id: "hina",
      cuts: { waving: { mood: "waving", ...waving.cut } },
    }),
  );
});

it("leaves the last one that follows its outfit following it", async () => {
  const { dialog, confirm } = await open(
    { outfit: undefined, sticker: happy },
    { ...hina, stickers: [happy] },
  );
  await loadPicture(dialog, 400);
  confirm();
  await waitFor(() =>
    expect(mocks.saveStickers).toHaveBeenCalledWith({
      id: "hina",
      cuts: { happy: { mood: "happy", ...shared("happy") } },
    }),
  );
});
