// @vitest-environment jsdom
import type { MachineResource } from "@kazusa/client";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { createElement, Fragment } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/lib/i18n/testing";
import { Toasts } from "@/ui/toast";
import { MachineItem } from "./machine";

const mocks = vi.hoisted(() => ({
  desktop: true,
  shortages: [] as MachineResource[],
}));

vi.mock("@/hooks/use-media-query", () => ({
  useMediaQuery: () => mocks.desktop,
}));
vi.mock("../../settings/search-params", () => ({
  useOpenSettings: () => vi.fn(),
}));
vi.mock("@/hooks/use-machine", () => ({
  useShortages: () => mocks.shortages,
}));

const GB = 2 ** 30;
const LOW: MachineResource[] = [
  { resource: "memory", used: 3.8 * GB, limit: 4 * GB, isLow: true },
];
const DAY = 24 * 60 * 60_000;
const TITLE = "Running low on memory";

/** Its page, opened anew; gives back how to look again. */
function open() {
  cleanup();
  const page = () =>
    createElement(
      Fragment,
      null,
      createElement(Toasts),
      createElement(MachineItem),
    );
  const view = render(page());
  return () => view.rerender(page());
}

const notice = () => screen.queryByRole("region")?.textContent ?? "";

beforeAll(() => {
  Element.prototype.getAnimations = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia ??= () =>
    ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList;
});
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 25) });
  mocks.desktop = true;
  mocks.shortages = LOW;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("stays through a reload, and once closed says nothing for a week", () => {
  open();
  expect(notice()).toContain(TITLE);
  // Leaving the page isn't closing it.
  open();
  expect(notice()).toContain(TITLE);

  fireEvent.click(
    within(screen.getByRole("region")).getByRole("button", {
      name: /close|dismiss/i,
    }),
  );
  act(() => void vi.advanceTimersByTime(1000));
  vi.setSystemTime(Date.now() + 6 * DAY);
  open();
  expect(notice()).not.toContain(TITLE);
  expect(screen.getByRole("button", { name: "Low on memory" })).toBeTruthy();

  vi.setSystemTime(Date.now() + 2 * DAY);
  open();
  expect(notice()).toContain(TITLE);
});

it("keeps its numbers up to date while it's open", () => {
  // Long after the test above closed it.
  vi.setSystemTime(Date.now() + 60 * DAY);
  const look = open();
  expect(notice()).toContain("3.8 of 4");
  mocks.shortages = [{ ...LOW[0], used: 3.9 * GB }];
  look();
  expect(notice()).toContain("3.9 of 4");
  expect(notice()).not.toContain("3.8 of 4");
});

it("goes once there's enough again, and has no notice on a phone", () => {
  // Long after the test above closed it.
  vi.setSystemTime(Date.now() + 60 * DAY);
  const look = open();
  expect(notice()).toContain(TITLE);
  mocks.shortages = [];
  look();
  act(() => void vi.advanceTimersByTime(1000));
  expect(notice()).not.toContain(TITLE);
  expect(screen.queryByRole("button", { name: "Low on memory" })).toBeNull();

  mocks.shortages = LOW;
  mocks.desktop = false;
  open();
  expect(notice()).not.toContain(TITLE);
});
