// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createElement } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import pages from "../../messages/en.json";
import { PlaceMap, type MapResident } from "./place-map";
import type { MapPlace } from "./places";

beforeAll(() => {
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  document.elementsFromPoint = () => [];
  HTMLCanvasElement.prototype.getContext = () => null;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { value: 1200 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { value: 800 });
  HTMLElement.prototype.getBoundingClientRect = () =>
    new DOMRect(0, 0, 1200, 800);
  Object.defineProperty(document, "fonts", {
    value: Object.assign(new EventTarget(), { ready: Promise.resolve() }),
  });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
});
afterEach(cleanup);

const place = (
  id: string,
  name: string,
  more: Partial<MapPlace> = {},
): MapPlace => ({
  id,
  name,
  summary: "",
  entryMinutes: 0,
  connections: [],
  ...more,
});

const PLACES = [
  place("harbor", "Harbor", {
    connections: [{ to: "light", ways: [{ by: "walk", minutes: 12 }] }],
  }),
  place("light", "Lighthouse"),
  place("town", "Town"),
  place("square", "Square", { parent: "town" }),
  place("moon", "Moon", { map: { x: 0, y: 0, plane: "sky" } }),
];
const KEEPER: MapResident = {
  id: "keeper",
  name: "Ada Keeper",
  homeId: "light",
  summary: "Keeps the light.",
};

function show(startAt?: string) {
  const onOpenPlace = vi.fn();
  const onOpenPerson = vi.fn();
  render(
    createElement(
      IntlProvider,
      { locale: "en", messages: { pages }, children: null },
      createElement(PlaceMap, {
        places: PLACES,
        residents: [KEEPER],
        pictureOf: () => undefined,
        startAt,
        onOpenPlace,
        onOpenPerson,
      }),
    ),
  );
  return { onOpenPlace, onOpenPerson };
}

it("shows who lives where, and opens a place or a person", async () => {
  const { onOpenPlace, onOpenPerson } = show();
  fireEvent.click(
    await screen.findByRole("button", { name: "Lighthouse, 1 lives here" }),
  );
  expect(onOpenPlace).toHaveBeenCalledWith("light");
  fireEvent.click(await screen.findByRole("button", { name: "Ada Keeper" }));
  expect(onOpenPerson).toHaveBeenCalledWith("keeper");
});

it("looks inside an area before it opens its page", async () => {
  const { onOpenPlace } = show();
  const [town] = await screen.findAllByRole("button", { name: "Town" });
  fireEvent.click(town);
  fireEvent.click(await screen.findByRole("button", { name: "Square" }));
  expect(onOpenPlace.mock.calls).toEqual([["square"]]);
});

it("says who someone is and where they live", async () => {
  show();
  // Until the map has framed itself, faces come and go.
  await waitFor(() => {
    fireEvent.pointerEnter(screen.getByRole("button", { name: "Ada Keeper" }));
    expect(screen.getByText("Keeps the light.")).toBeTruthy();
    expect(screen.getByText("Lives at Lighthouse")).toBeTruthy();
  });
});

it("starts on the plane of the place it was asked for", async () => {
  show("moon");
  expect(await screen.findByRole("button", { name: "Moon" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Harbor" })).toBeNull();
});
