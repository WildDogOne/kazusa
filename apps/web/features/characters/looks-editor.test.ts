// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { WikiCharacterResponse } from "@kazusa/client";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "@/lib/i18n/testing";
import { createAgent } from "@/ui/agent";
import { LooksEditor } from "./looks-editor";
import { loadPicture, readsPicturesAs } from "./testing";

const mocks = vi.hoisted(() => ({
  saveStickers: vi.fn(),
  uploadPicture: vi.fn(),
}));
vi.mock("@/lib/source/wiki/editor", () => ({
  removePicture: vi.fn(),
  saveStickers: mocks.saveStickers,
  uploadPicture: mocks.uploadPicture,
}));

// What a dialog needs that jsdom lacks.
HTMLElement.prototype.showPopover = function () {};
HTMLElement.prototype.hidePopover = function () {};
Element.prototype.getAnimations = () => [];
Element.prototype.checkVisibility = () => true;

afterEach(() => {
  cleanup();
  mocks.saveStickers.mockReset();
  mocks.uploadPicture.mockReset();
});

const hina = {
  id: "hina",
  name: "Hina Sorasaki",
  portraits: [],
  stickers: [{ name: "shy", mood: "shy", look: "shy", url: "/s.webp" }],
  outfits: { dress: "a white  dress" },
} as unknown as WikiCharacterResponse;

function open(character = hina) {
  mocks.saveStickers.mockResolvedValue(undefined);
  mocks.uploadPicture.mockResolvedValue(undefined);
  render(
    createElement(LooksEditor, {
      character,
      onChanged: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
    }),
  );
}

it("saves what a sticker shows on Enter, on one line", async () => {
  open();
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "What the shy sticker shows",
  });
  field.focus();
  fireEvent.change(field, { target: { value: "shy,\nblushing hard " } });
  expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(false);
  await waitFor(() =>
    expect(mocks.saveStickers).toHaveBeenCalledWith({
      id: "hina",
      looks: { shy: "shy, blushing hard" },
    }),
  );
});

it("leaves the field alone while Enter picks a word in an input method", () => {
  open();
  const field = screen.getByRole("textbox", {
    name: "What the shy sticker shows",
  });
  field.focus();
  fireEvent.change(field, { target: { value: "はずかしい" } });
  fireEvent.keyDown(field, { key: "Enter", isComposing: true });
  expect(document.activeElement).toBe(field);
  expect(mocks.saveStickers).not.toHaveBeenCalled();
});

it("saves nothing when a field is left as it was", () => {
  open();
  const field = screen.getByRole("textbox", { name: /dress/ });
  field.focus();
  field.blur();
  expect(mocks.saveStickers).not.toHaveBeenCalled();
});

it("names every outfit and sticker field for an agent", () => {
  open();
  const seen = JSON.stringify(createAgent().snapshot());
  expect(seen).toContain("What the shy sticker shows");
  expect(seen).toContain("dress");
});

it("doesn't call a sticker without an outfit usual clothes", async () => {
  open();
  const stickers = within(
    screen.getAllByRole("region", { name: "Stickers" })[0],
  );
  const [any, dress] = stickers.getAllByRole("button", {
    name: "Add a sticker",
  });
  const says = async () =>
    (await screen.findByRole("dialog", { hidden: true })).textContent;
  fireEvent.click(any);
  expect(await says()).toContain(
    "Sent in any outfit without stickers of its own.",
  );
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { hidden: true })).toBeNull(),
  );
  fireEvent.click(dress);
  expect(await says()).toContain(
    "In the dress outfit, only its own stickers are sent.",
  );
});

it("refuses a sticker whose name would read as another outfit's", async () => {
  readsPicturesAs(64, 64);
  open();
  const stickers = within(
    screen.getAllByRole("region", { name: "Stickers" })[0],
  );
  fireEvent.click(
    stickers.getAllByRole("button", { name: "Add a sticker" })[0],
  );
  const dialog = await screen.findByRole("dialog", { hidden: true });
  const mood = within(dialog).getByRole("textbox", {
    name: "Mood",
    hidden: true,
  });
  const confirm = within(dialog).getByRole<HTMLButtonElement>("button", {
    name: "Confirm",
    hidden: true,
  });
  const file = new File(["x"], "x.png", { type: "image/png" });
  fireEvent.change(dialog.querySelector('input[type="file"]')!, {
    target: { files: [file] },
  });
  fireEvent.change(mood, { target: { value: "Dress up" } });
  expect(dialog.textContent).toContain(
    "Names that start with dress belong to that outfit.",
  );
  fireEvent.submit(dialog.querySelector("form")!);
  expect(confirm.disabled).toBe(true);
  expect(mocks.uploadPicture).not.toHaveBeenCalled();

  fireEvent.change(mood, { target: { value: "dressing up" } });
  expect(confirm.disabled).toBe(true);
  await loadPicture(dialog, 64);
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.submit(dialog.querySelector("form")!);
  await waitFor(() =>
    expect(mocks.uploadPicture).toHaveBeenCalledWith(
      {
        kind: "sticker",
        owner: "hina",
        name: "dressing-up",
        mood: "dressing-up",
      },
      file,
    ),
  );
});

it("refuses an outfit whose word would take a picture already there", async () => {
  open({
    ...hina,
    stickers: [{ name: "band-practice", mood: "band-practice", url: "/b" }],
  });
  const word = screen.getByRole("textbox", { name: "New outfit" });
  fireEvent.change(screen.getByRole("textbox", { name: "What is worn" }), {
    target: { value: "A band shirt" },
  });
  fireEvent.change(word, { target: { value: "Band" } });
  expect(screen.getByRole("alert").textContent).toBe(
    "The band-practice picture would move into this outfit. Use another name.",
  );
  fireEvent.submit(word.closest("form")!);
  expect(mocks.saveStickers).not.toHaveBeenCalled();

  fireEvent.change(word, { target: { value: "Stage" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.submit(word.closest("form")!);
  await waitFor(() =>
    expect(mocks.saveStickers).toHaveBeenCalledWith({
      id: "hina",
      outfits: { stage: "A band shirt" },
    }),
  );
});
