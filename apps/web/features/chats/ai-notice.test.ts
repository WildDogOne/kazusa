// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "@/lib/i18n/testing";
import { AiNotice, AiNoticeProvider } from "./ai-notice";

interface Mocks {
  played: string;
  world: { players?: readonly unknown[] };
}
const mocks = vi.hoisted((): Mocks => ({ played: "", world: { players: [] } }));

vi.mock("@/hooks/use-play", () => ({
  usePlayedBy: () => (id: string) => (id === mocks.played ? "Ren" : undefined),
}));

vi.mock("@/lib/source/provider", () => ({
  useSources: () => ({ worldResource: { data: mocks.world } }),
}));

afterEach(() => {
  cleanup();
  mocks.world = { players: [] };
  mocks.played = "";
});

const notice = (...members: string[]) =>
  render(
    createElement(AiNoticeProvider, {
      shown: true,
      children: createElement(AiNotice, { members }),
    }),
  );

const BY_AI = "Messages are written by AI, not a human.";
const WITH_PEOPLE = "Characters are written by AI unless a person plays them.";

describe("the AI notice", () => {
  it("draws nothing in a world that doesn't show it", () => {
    const { container } = render(createElement(AiNotice, { members: [] }));
    expect(container.textContent).toBe("");
  });

  it("says a chat's messages are written by AI", () => {
    notice("user:you", "kazusa");
    expect(screen.getByText(BY_AI)).toBeDefined();
  });

  it("doesn't call someone else who plays a member AI", () => {
    mocks.played = "kazusa";
    notice("user:you", "kazusa");
    expect(screen.getByText(WITH_PEOPLE)).toBeDefined();
    expect(screen.queryByText(BY_AI)).toBeNull();
  });

  it("doesn't call a guest writing from Discord AI", () => {
    notice("kazusa", "guest:discord-169ftalq9j");
    expect(screen.getByText(WITH_PEOPLE)).toBeDefined();
  });

  it("allows for players when a visitor can't be told of them", () => {
    mocks.world = {};
    notice("sensei", "kazusa");
    expect(screen.getByText(WITH_PEOPLE)).toBeDefined();
  });
});
