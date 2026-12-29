// @vitest-environment jsdom
import { act, cleanup, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/lib/i18n/testing";
import { skipUpdate } from "@/lib/update/skipped";
import { UpdateItem } from "./update";

const mocks = vi.hoisted(() => ({
  desktop: true,
  version: "1.2.3",
  toast: vi.fn(),
  dismiss: vi.fn(),
  open: vi.fn(),
}));

vi.mock("@/hooks/use-media-query", () => ({
  useMediaQuery: () => mocks.desktop,
}));
vi.mock("@/hooks/use-update", () => ({
  useAnnouncedRelease: () => ({ version: mocks.version }),
}));
vi.mock("@/lib/state/preferences-store", () => ({
  dismissUpdate: vi.fn(),
  useDismissedUpdateVersion: () => null,
}));
vi.mock("@/ui/toast", () => ({
  toast: { info: mocks.toast, dismiss: mocks.dismiss },
}));
vi.mock("../../settings/search-params", () => ({
  useOpenSettings: () => mocks.open,
}));

beforeEach(() => {
  mocks.desktop = true;
  mocks.version = "1.2.3";
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  document.cookie = "kazusa-skipped-update=; Path=/; Max-Age=0";
});

it("never announces app updates on mobile", () => {
  mocks.desktop = false;
  render(createElement(UpdateItem));
  expect(mocks.toast).not.toHaveBeenCalled();
});

it("hides a skipped release and its existing toast, then announces a later release", () => {
  const view = render(createElement(UpdateItem));
  expect(screen.getByRole("button", { name: "Update to 1.2.3" })).toBeDefined();
  expect(mocks.toast).toHaveBeenCalledOnce();
  act(() => skipUpdate("1.2.3"));
  expect(screen.queryByRole("button")).toBeNull();
  expect(mocks.dismiss).toHaveBeenCalledWith("update:1.2.3");
  mocks.version = "1.2.4";
  view.rerender(createElement(UpdateItem));
  expect(screen.getByRole("button", { name: "Update to 1.2.4" })).toBeDefined();
  expect(mocks.toast).toHaveBeenCalledTimes(2);
});
