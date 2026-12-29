// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createElement } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/lib/i18n/testing";
import en from "@/messages/en.json";
import { DeletePageDialog } from "./page-dialogs";

const text = en.wiki.dialogs.delete;
const mocks = vi.hoisted(() => {
  const unchanged = { id: "", changed: [], relocated: [] };
  return {
    deleteCharacter: vi.fn(async () => unchanged),
    deletePage: vi.fn(async () => unchanged),
    past: vi.fn(async () => ({ knownBy: [] as string[], used: false })),
    apply: vi.fn(async () => true),
    offstage: new Set<string>(),
    castLoading: false,
    unchanged,
  };
});

vi.mock("@/hooks/use-characters", () => ({
  isCast: (one: { kind: string } | undefined) => one?.kind === "agent",
  useCharacters: () => ({
    byId: new Map(
      ["Hina", "Ako", "Iori", "Moe", "Miyako", "Saki"].map((name) => [
        name.toLowerCase(),
        { kind: "agent", name },
      ]),
    ),
    isLoading: mocks.castLoading,
  }),
}));
vi.mock("@/hooks/use-stage", () => ({
  useStage: () => ({ apply: mocks.apply }),
  useOffstage: () => mocks.offstage,
}));
vi.mock("@/lib/source/characters/http", () => ({
  fetchCharacterPast: mocks.past,
}));
vi.mock("@/lib/source/provider", () => ({
  useSources: () => ({ player: { id: "sensei" } }),
}));
vi.mock("@/hooks/use-wiki", () => ({
  useDeleteCharacter: () => mocks.deleteCharacter,
  useDeleteWikiPage: () => mocks.deletePage,
  useSaveWikiPage: () => vi.fn(),
}));

beforeAll(() => {
  // jsdom has no popovers, which the dialog opens in.
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  // Nor animations, which a toast measures itself without.
  HTMLElement.prototype.getAnimations = () => [];
  document.head.append(
    Object.assign(document.createElement("style"), {
      textContent: "[popover] { display: block !important }",
    }),
  );
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.castLoading = false;
});
afterEach(cleanup);

const ask = async (id: string, agent?: string) => {
  const onDeleted = vi.fn();
  const onOpenChange = vi.fn();
  render(
    createElement(
      SWRConfig,
      { value: { provider: () => new Map() } },
      createElement(DeletePageDialog, {
        page: { id, name: "Hina" },
        agent,
        onOpenChange,
        onDeleted,
      }),
    ),
  );
  const dialog = within(await screen.findByRole("alertdialog"));
  return { dialog, onDeleted, onOpenChange };
};

it("warns that a character goes with their page, then deletes them", async () => {
  const { dialog, onDeleted } = await ask("hina");
  dialog.getByText(text.characterDescription);
  expect(mocks.deleteCharacter).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(onDeleted).toHaveBeenCalledWith("hina"));
  expect(mocks.deleteCharacter).toHaveBeenCalledWith("hina");
  expect(mocks.deletePage).not.toHaveBeenCalled();
});

it("says who knows them, and can make them inactive instead", async () => {
  mocks.past.mockResolvedValueOnce({
    knownBy: ["ako", "iori", "sensei", "moe", "miyako", "saki"],
    used: true,
  });
  const { dialog, onDeleted, onOpenChange } = await ask("hina");
  dialog.getByText("Ako, Iori, Moe, and 2 others know them");
  fireEvent.click(dialog.getByRole("button", { name: text.makeInactive }));
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(mocks.apply).toHaveBeenCalledWith(["hina"], false);
  expect(mocks.deleteCharacter).not.toHaveBeenCalled();
  expect(onDeleted).not.toHaveBeenCalled();
});

it.each([
  ["only the player knows them", ["sensei"], false],
  ["they are inactive already", ["ako"], true],
])("doesn't offer it when %s", async (_, knownBy, inactive) => {
  mocks.past.mockResolvedValueOnce({ knownBy, used: true });
  if (inactive) mocks.offstage.add("hina");
  const { dialog } = await ask("hina");
  mocks.offstage.clear();
  expect(dialog.queryByText("Ako knows them") !== null).toBe(inactive);
  expect(dialog.queryByRole("button", { name: text.makeInactive })).toBeNull();
});

it("waits for the cast, to know whose page it is", async () => {
  mocks.castLoading = true;
  await expect(ask("hina")).rejects.toThrow("alertdialog");
});

it("still asks when who knows them can't be found out", async () => {
  mocks.past.mockRejectedValueOnce(new Error("offline"));
  const { dialog } = await ask("hina");
  expect(dialog.queryByText(text.characterDescription)).not.toBeNull();
});

it("stays open until the delete is done, and takes one press", async () => {
  let finish = (_: typeof mocks.unchanged) => {};
  mocks.deleteCharacter.mockReturnValueOnce(
    new Promise((resolve) => (finish = resolve)),
  );
  const { dialog, onDeleted, onOpenChange } = await ask("hina");
  const confirm = dialog.getByRole("button", { name: "Confirm" });
  fireEvent.click(confirm);
  await waitFor(() => expect(confirm.hasAttribute("data-pending")).toBe(true));
  fireEvent.click(confirm);
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(mocks.deleteCharacter).toHaveBeenCalledOnce();
  finish(mocks.unchanged);
  await waitFor(() => expect(onDeleted).toHaveBeenCalledWith("hina"));
  await waitFor(() => expect(onOpenChange.mock.calls[0]?.[0]).toBe(false));
});

it.each([
  ["someone who is only a page", "kei", undefined],
  ["a character's own page on someone in the cast", "hina", "ako"],
])("deletes only the page of %s", async (_, id, agent) => {
  const { dialog, onDeleted } = await ask(id, agent);
  dialog.getByText(text.description);
  fireEvent.click(dialog.getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(id));
  expect(mocks.deletePage).toHaveBeenCalledWith({
    id,
    ...(agent ? { agent } : {}),
  });
  expect(mocks.deleteCharacter).not.toHaveBeenCalled();
});
