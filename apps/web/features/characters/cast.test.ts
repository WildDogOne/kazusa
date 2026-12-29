// @vitest-environment jsdom
import type { CharacterSummary } from "@kazusa/client";
import { cleanup, renderHook } from "@testing-library/react";
import { withNuqsTestingAdapter } from "nuqs/adapters/testing";
import { createElement, type ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isCast } from "@/hooks/use-characters";
import { SOURCE_LOCALE } from "@/lib/i18n/locales";
import { messagesFor } from "@/lib/i18n/messages";
import { useCastBook } from "./cast";

function withProviders(searchParams?: string) {
  const Nuqs = withNuqsTestingAdapter(
    searchParams ? { searchParams } : undefined,
  );
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(IntlProvider, {
      locale: SOURCE_LOCALE,
      messages: messagesFor(SOURCE_LOCALE),
      timeZone: "UTC",
      children: createElement(Nuqs, null, children),
    });
  };
}

const CHARACTERS: CharacterSummary[] = [
  { id: "hoshino", name: "Hoshino", kind: "agent", groups: [], aliases: [] },
  { id: "arona", name: "ARONA", kind: "agent", groups: [], aliases: [] },
  { id: "clerk", name: "Clerk", kind: "npc", groups: [], aliases: [] },
];

vi.mock("@/hooks/use-characters", async (original) => ({
  ...(await original<typeof import("@/hooks/use-characters")>()),
  useCharacters: () => ({ characters: CHARACTERS }),
}));
vi.mock("@/hooks/use-stage", () => ({ useOffstage: () => new Set(["arona"]) }));
vi.mock("@/hooks/use-wiki", () => ({ usePageName: () => (id: string) => id }));
afterEach(cleanup);

describe("useCastBook", () => {
  it("lists everyone who can be made active, NPCs left out", () => {
    const { result } = renderHook(() => useCastBook(), {
      wrapper: withProviders(),
    });
    expect(result.current.cast.map(({ id }) => id)).toEqual([
      "arona",
      "hoshino",
    ]);
    expect(CHARACTERS.filter(isCast).map(({ id }) => id)).toEqual([
      "hoshino",
      "arona",
    ]);
  });

  it("shows her among the inactive when she is", () => {
    const { result } = renderHook(() => useCastBook(), {
      wrapper: withProviders("?chars.show=offstage"),
    });
    expect(result.current.order).toEqual(["arona"]);
  });
});
