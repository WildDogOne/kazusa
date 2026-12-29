// @vitest-environment jsdom
import type { CharacterSummary, Person } from "@kazusa/client";
import { cleanup, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "@/lib/i18n/testing";
import { closePlayDialog, openPlayDialog } from "@/lib/state/ui-store";
import { PlayAsDialog } from "./play-as-dialog";

const ME: Person = { id: "user:invited-1", name: "Ichika" };

function character(id: string, name: string): CharacterSummary {
  return { id, name, kind: "agent", groups: [], aliases: [] };
}

const mocks = vi.hoisted(() => ({
  role: "collaborator",
  player: undefined as { id: string; name: string } | undefined,
  players: [] as { person: { id: string; name: string }; character: string }[],
  consoleFace: undefined as string | undefined,
}));

const cast = [character("hina", "Hina"), character("ako", "Ako")].map(
  (one) => ({
    ...one,
    get status() {
      const by = mocks.players.find(({ character }) => character === one.id);
      return { onstage: true, ...(by ? { playedBy: by.person.id } : {}) };
    },
  }),
) as CharacterSummary[];

vi.mock("@/hooks/use-access", () => ({
  useAccess: () => ({
    access: { role: mocks.role },
    isOwner: mocks.role === "owner",
    canPlay: mocks.role !== "visitor",
  }),
}));
vi.mock("@/hooks/use-characters", () => ({
  useCast: () => cast,
  useCharacters: () => ({ byId: new Map(cast.map((one) => [one.id, one])) }),
  useCharacterStatus: () => undefined,
}));
vi.mock("@/hooks/use-wiki", () => ({ usePageName: () => (id: string) => id }));
vi.mock("@kazusa/pages", async (original) => ({
  ...(await original<typeof import("@kazusa/pages")>()),
  usePlainText: () => (text: string) => text,
}));
vi.mock("@/lib/source/provider", () => ({
  WORLD_KEY: ["world"],
  CHARACTERS_KEY: ["characters"],
  useSources: () => ({
    watching: !mocks.player,
    player: mocks.player ?? { id: "", name: "You" },
    operator: ME,
    world: { consoleFace: mocks.consoleFace },
    worldResource: { data: { players: mocks.players } },
  }),
}));

beforeAll(() => {
  document.head.append(
    Object.assign(document.createElement("style"), {
      textContent: "[popover] { display: block !important }",
    }),
  );
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.checkVisibility = () => true;
  Element.prototype.scrollIntoView = function () {};
  window.matchMedia ??= () => ({ matches: false }) as MediaQueryList;
});

afterEach(() => {
  cleanup();
  closePlayDialog();
  mocks.role = "collaborator";
  mocks.player = undefined;
  mocks.players = [];
  mocks.consoleFace = undefined;
});

describe("Play as", () => {
  it("asks someone invited who to play when they arrive", async () => {
    render(createElement(PlayAsDialog));
    const dialog = await screen.findByRole("dialog", {
      name: "Play as character",
    });
    expect(
      within(dialog).getByRole("button", { name: "Just watch" }),
    ).toBeDefined();
  });

  it("asks nobody who plays already, owns the world or only watches", () => {
    mocks.player = { id: "hina", name: "Hina" };
    render(createElement(PlayAsDialog));
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    mocks.player = undefined;
    for (const role of ["owner", "visitor"]) {
      mocks.role = role;
      render(createElement(PlayAsDialog));
      expect(screen.queryByRole("dialog")).toBeNull();
      cleanup();
    }
  });

  it("says who plays someone, and lets nobody else pick them", async () => {
    mocks.players = [
      { person: { id: "user:sensei", name: "Sensei" }, character: "hina" },
    ];
    openPlayDialog("hina");
    render(createElement(PlayAsDialog));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Played by Sensei")).toBeDefined();
    const confirm = within(dialog).getByRole("button", { name: "Confirm" });
    expect(
      confirm.hasAttribute("disabled") ||
        confirm.getAttribute("aria-disabled") === "true",
    ).toBe(true);
  });

  it("keeps whoever the console wears from being played", async () => {
    mocks.consoleFace = "ako";
    openPlayDialog("ako");
    render(createElement(PlayAsDialog));
    expect(
      await screen.findByText(
        "Ako runs the owner's console, so nobody can play them.",
      ),
    ).toBeDefined();
  });
});
