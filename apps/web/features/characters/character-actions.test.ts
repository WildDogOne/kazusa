// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { CharacterSummary } from "@kazusa/client";
import { withNuqsTestingAdapter } from "nuqs/adapters/testing";
import { createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "@/lib/i18n/testing";
import { CharacterActions } from "./character-actions";

let canManage = true;
let friendship: string | undefined;
let playing: string | undefined;
const release = vi.fn(async (_id: string) => {});

vi.mock("@/hooks/use-access", () => ({
  useAccess: () => ({ canPlay: true, canManage, canObserve: true }),
}));
vi.mock("@/hooks/use-characters", () => ({
  useCharacterStatus: () => ({ onstage: true }),
}));
vi.mock("@/hooks/use-chats", () => ({ useChats: () => ({ chats: [] }) }));
vi.mock("@/hooks/use-friends", () => ({
  useFriendship: () => () => friendship,
  useManageFriend: () => async () => "deleted",
}));
vi.mock("@/hooks/use-location", () => ({
  usePlace: () => undefined,
  usePlayer: () => ({ id: "operator", live: true }),
  usePosition: () => undefined,
}));
vi.mock("@/hooks/use-observed-chats", () => ({
  useObservedChat: () => ({ available: false }),
}));
vi.mock("@/hooks/use-play", () => ({ usePlayedBy: () => () => playing }));
vi.mock("@/lib/source/player/http", () => ({
  releaseCharacter: (id: string) => release(id),
}));
vi.mock("@/hooks/use-stage", () => ({
  useStage: () => ({ apply: canManage ? async () => true : undefined }),
}));
vi.mock("@/hooks/use-wiki", () => ({ usePageName: () => undefined }));
vi.mock("@/lib/source/provider", () => ({
  useSources: () => ({
    resolved: { chats: "live", brain: "live", location: "live" },
    watching: false,
    operator: { id: "operator" },
  }),
}));
vi.mock("@/lib/state/chat-draft", () => ({ useDraftChat: () => undefined }));
vi.mock("./brain-sheet", () => ({ BrainSheet: () => null }));
vi.mock("./stop", () => ({
  useStopBrain: () => ({ shown: false, stopping: false, stop: () => {} }),
}));
vi.mock("./stage-dialog", () => ({ StageDialog: () => null }));

declare global {
  var __UI_SDK_STRICT__: boolean | undefined;
}

beforeAll(() => {
  globalThis.__UI_SDK_STRICT__ = true;
  document.head.append(
    Object.assign(document.createElement("style"), {
      textContent: "[popover] { display: block !important }",
    }),
  );
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(cleanup);

const ARONA: CharacterSummary = {
  id: "arona",
  name: "ARONA",
  kind: "agent",
  groups: [],
  aliases: [],
};

async function more(): Promise<string[]> {
  render(createElement(CharacterActions, { character: ARONA }), {
    wrapper: withNuqsTestingAdapter(),
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "More for ARONA" }));
  });
  return screen
    .queryAllByRole("menuitem")
    .map((item) => item.textContent?.trim() ?? "");
}

describe("CharacterActions staging", () => {
  it("lets a manager make ARONA inactive like anyone else", async () => {
    canManage = true;
    expect(await more()).toContain("Make inactive");
  });

  it("offers it to nobody who can't change the stage", async () => {
    canManage = false;
    const items = await more();
    expect(items).toContain("Wiki page");
    expect(items).not.toContain("Make inactive");
  });
});

describe("CharacterActions friends", () => {
  afterEach(() => {
    friendship = undefined;
  });

  it("offers to delete a friend, and only a friend", async () => {
    expect(await more()).not.toContain("Delete friend");
    cleanup();
    friendship = "friends";
    expect(await more()).toContain("Delete friend");
  });
});

describe("CharacterActions while someone else plays them", () => {
  afterEach(() => {
    playing = undefined;
    canManage = true;
  });

  it("lets the owner end it, and only the owner", async () => {
    canManage = true;
    expect((await more()).join()).not.toContain("playing");
    cleanup();
    playing = "Ichika";
    expect(await more()).toContain("Stop Ichika playing");
    await act(async () => {
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Stop Ichika playing" }),
      );
    });
    expect(release).toHaveBeenCalledWith("arona");
    cleanup();
    canManage = false;
    expect(await more()).not.toContain("Stop Ichika playing");
  });
});
