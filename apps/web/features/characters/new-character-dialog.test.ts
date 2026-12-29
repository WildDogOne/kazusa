// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { render } from "@/lib/i18n/testing";
import en from "@/messages/en.json";
import { NewCharacterDialog } from "./new-character-dialog";

const mocks = vi.hoisted(() => ({
  create: vi.fn(async () => {}),
  past: vi.fn(async (id: string) =>
    id === "hina"
      ? { knownBy: ["ako"], used: true, name: "Hina" }
      : { knownBy: [], used: false },
  ),
}));
vi.mock("@/lib/source/characters/http", () => ({
  createCharacter: mocks.create,
  fetchCharacterPast: mocks.past,
}));
vi.mock("@/hooks/use-characters", () => ({
  useCastChange: () => (change: () => Promise<unknown>) => change(),
}));
vi.mock("@/hooks/use-wiki", () => ({ useSaveWikiPage: () => vi.fn() }));

beforeAll(() => {
  // jsdom has no popovers, which the dialog opens in.
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  document.head.append(
    Object.assign(document.createElement("style"), {
      textContent: "[popover] { display: block !important }",
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const ask = () => {
  const onCharacter = vi.fn();
  render(
    createElement(NewCharacterDialog, {
      open: true,
      onOpenChange: vi.fn(),
      existing: new Set<string>(),
      onCharacter,
      onPage: vi.fn(),
    }),
  );
  const name = screen.getByLabelText(en.characters.newDialog.nameLabel);
  /** Presses Confirm, and lets what it starts finish. */
  const confirm = () =>
    act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: en.characters.newDialog.confirm }),
      );
    });
  return { name, confirm, onCharacter };
};
const reading = () => new Promise((resolve) => setTimeout(resolve, 550));

it("warns once that an id was someone's, then lets it be used", async () => {
  const { name, confirm, onCharacter } = ask();
  fireEvent.change(name, { target: { value: "Hina" } });
  await confirm();
  screen.getByText("Hina had this id before");
  expect(mocks.create).not.toHaveBeenCalled();
  // Another id has its own answer.
  fireEvent.change(name, { target: { value: "Hina Two" } });
  expect(screen.queryByText("Hina had this id before")).toBeNull();
  fireEvent.change(name, { target: { value: "Hina" } });
  screen.getByText("Hina had this id before");
  // A double tap isn't an answer.
  await confirm();
  expect(mocks.create).not.toHaveBeenCalled();
  await reading();
  await confirm();
  await waitFor(() => expect(onCharacter).toHaveBeenCalledWith("hina"));
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
    id: "hina",
    name: "Hina",
  });
});

it("counts a warning as seen only once it shows", async () => {
  let answer = () => {};
  mocks.past.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = () => resolve({ knownBy: ["ako"], used: true, name: "Hina" });
      }),
  );
  const { name, confirm } = ask();
  fireEvent.change(name, { target: { value: "Hina" } });
  await confirm();
  // The id is changed before the answer comes, and changed back much later.
  fireEvent.change(name, { target: { value: "Hina Two" } });
  await act(async () => answer());
  await reading();
  fireEvent.change(name, { target: { value: "Hina" } });
  screen.getByText("Hina had this id before");
  await confirm();
  expect(mocks.create).not.toHaveBeenCalled();
});
