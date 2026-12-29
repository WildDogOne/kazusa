// @vitest-environment jsdom
import type { CharacterSummary } from "@kazusa/client";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { render } from "@/lib/i18n/testing";
import { closeCastDialog, openCastDialog } from "@/lib/state/ui-store";
import { CastDialog } from "./stage-dialog";

const person = (id: string, name: string): CharacterSummary => ({
  id,
  name,
  kind: "agent",
  groups: [],
  aliases: [],
});
const CAST = [person("mika", "Mika"), person("ren", "Ren")];

const mocks = vi.hoisted(() => ({
  characters: [] as CharacterSummary[],
  apply: vi.fn(async (_ids: readonly string[], _on: boolean) => true),
}));
vi.mock("@/hooks/use-characters", () => ({
  useCharacters: () => ({ characters: mocks.characters }),
}));
vi.mock("@/hooks/use-stage", () => ({
  useOffstage: () => new Set(),
  useStage: () => ({ apply: mocks.apply }),
}));
vi.mock("@/hooks/use-wiki", () => ({
  usePageName: () => (id: string) => id,
}));
vi.mock("@/hooks/use-clock", () => ({ useClockAnchor: () => undefined }));

beforeAll(() => {
  // jsdom has no popovers, which the dialog opens in.
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  document.head.append(
    Object.assign(document.createElement("style"), {
      textContent: "[popover] { display: block !important }",
    }),
  );
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(() => {
  act(closeCastDialog);
  cleanup();
  vi.clearAllMocks();
});

const confirm = () => screen.getByRole("button", { name: "Confirm" });
const ticked = (name: string) =>
  screen
    .getByRole("checkbox", { name: new RegExp(`^${name}`) })
    .getAttribute("aria-checked");

it("waits for the characters, so nobody loses a tick they never had", () => {
  mocks.characters = [];
  const view = render(createElement(CastDialog));
  act(openCastDialog);
  expect(screen.queryByRole("dialog")).toBeNull();

  mocks.characters = CAST;
  view.rerender(createElement(CastDialog));
  expect(ticked("Mika")).toBe("true");
  expect(confirm()).toHaveProperty("disabled", true);
});

it("leaves alone whoever arrives while it's open", async () => {
  mocks.characters = CAST;
  const view = render(createElement(CastDialog));
  act(openCastDialog);
  mocks.characters = [...CAST, person("sora", "Sora")];
  view.rerender(createElement(CastDialog));

  fireEvent.click(screen.getByRole("checkbox", { name: /^Ren/ }));
  await act(async () => void fireEvent.click(confirm()));
  expect(mocks.apply).toHaveBeenCalledWith(["ren"], false);
});
