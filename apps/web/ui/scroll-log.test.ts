// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScrollLog } from "./scroll-log";

const LINE_PX = 100;
let reachTop: () => void = () => {};

/** Lines stacked 100px each from the scroller's top, less what's scrolled. */
beforeEach(() => {
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
        reachTop = () => notify([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {
        reachTop = () => {};
      }
    },
  );
  Element.prototype.scrollTo = vi.fn();
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const log = this.closest("[role=log]");
      const at = log
        ? [...log.querySelectorAll("[data-line]")].indexOf(this)
        : -1;
      const top = at < 0 ? 0 : at * LINE_PX - (log?.scrollTop ?? 0);
      return { top, bottom: top + LINE_PX } as DOMRect;
    },
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function log(
  ids: string[],
  { load = () => {}, isLoading = false, hasMore = true, run = "run" } = {},
) {
  return createElement(ScrollLog, {
    label: "Messages",
    history: {
      first: ids[0],
      hasMore,
      isLoading,
      load,
      lineAttribute: "data-line",
    },
    children: createElement(
      "div",
      { key: run },
      ids.map((id) => createElement("p", { key: id, "data-line": id }, id)),
    ),
  });
}

describe("ScrollLog history", () => {
  it("loads earlier lines near the top, once until they arrive", () => {
    const load = vi.fn();
    const view = render(log(["d", "e"], { load }));
    act(() => reachTop());
    act(() => reachTop());
    expect(load).toHaveBeenCalledTimes(1);

    view.rerender(log(["d", "e"], { load, isLoading: true }));
    act(() => reachTop());
    expect(load).toHaveBeenCalledTimes(1);

    view.rerender(log(["c", "d", "e"], { load }));
    act(() => reachTop());
    expect(load).toHaveBeenCalledTimes(2);

    view.rerender(log(["b", "c", "d", "e"], { load, hasMore: false }));
    act(() => reachTop());
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps the line being read in place, even in a new element", () => {
    const view = render(log(["d", "e", "f"]));
    const scroller = view.getByRole("log");
    scroller.scrollTop = 130;
    // e is being read; g arrives below in the same update.
    view.rerender(log(["b", "c", "d", "e", "f", "g"], { run: "joined" }));
    expect(scroller.scrollTop).toBe(330);
  });

  it("doesn't scroll when lines are only added below", () => {
    const view = render(log(["d", "e", "f"]));
    const scroller = view.getByRole("log");
    scroller.scrollTop = 130;
    view.rerender(log(["d", "e", "f", "g"]));
    expect(scroller.scrollTop).toBe(130);
  });
});
