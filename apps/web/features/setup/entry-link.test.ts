// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setEntry, useUiStore } from "@/lib/state/ui-store";
import { EntryLink } from "./entry-link";

describe("EntryLink", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
    setEntry(null);
  });

  it.each(["owner", "code"])(
    "enters with the code after #%s=, once it is off the address bar",
    async (name) => {
      window.history.replaceState(null, "", `/?x=1#${name}=se+cr&et=`);
      let seen = "";
      let during: unknown;
      const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
        seen = window.location.hash;
        during = useUiStore.getState().entry;
        // Refused, so the test page isn't reloaded.
        return Response.json({ error: "no" }, { status: 401 });
      });
      vi.stubGlobal("fetch", fetchMock);
      render(createElement(EntryLink));
      const code = "se+cr&et=";
      await vi.waitFor(() =>
        expect(useUiStore.getState().entry).toEqual({ code, state: "refused" }),
      );
      expect(during).toEqual({ code, state: "entering" });
      expect(fetchMock.mock.calls[0][0]).toBe("/sign-in");
      expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toEqual({
        code,
      });
      expect(seen).toBe("");
      expect(window.location.search).toBe("?x=1");
    },
  );

  it("does nothing without one", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    window.history.replaceState(null, "", "/#chats");
    render(createElement(EntryLink));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
