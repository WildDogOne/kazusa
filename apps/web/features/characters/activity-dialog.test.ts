// @vitest-environment jsdom
import type { TaskSummary } from "@kazusa/client";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createElement } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { render } from "@/lib/i18n/testing";
import { closeActivityDialog, openActivityDialog } from "@/lib/state/ui-store";
import { ActivityDialog } from "./activity-dialog";

const mocks = vi.hoisted(() => ({
  activity: undefined as TaskSummary | undefined,
  canAct: true,
  playing: "sensei",
  change: vi.fn(async (_activity: unknown) => {}),
}));

vi.mock("@/hooks/use-my-activity", () => ({
  useMyActivity: () => ({
    activity: mocks.activity,
    kinds: ["sleeping", "eating", "studying", "working", "night patrol"],
    change: mocks.canAct ? mocks.change : undefined,
  }),
}));

vi.mock("@/hooks/use-play", () => ({
  usePlay: () => ({ player: { id: mocks.playing } }),
}));

beforeAll(() => {
  document.head.append(
    Object.assign(document.createElement("style"), {
      textContent: "[popover] { display: block !important }",
    }),
  );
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

beforeEach(() => {
  mocks.activity = undefined;
  mocks.canAct = true;
  mocks.playing = "sensei";
  mocks.change.mockClear();
});
afterEach(() => {
  cleanup();
  closeActivityDialog();
});

async function open() {
  openActivityDialog();
  const { rerender } = render(createElement(ActivityDialog));
  const dialog = await screen.findByRole("dialog", {
    name: "What are you doing?",
  });
  const details = within(dialog).getByRole<HTMLInputElement>("textbox", {
    name: "Details (optional)",
  });
  return {
    details,
    refresh: () => rerender(createElement(ActivityDialog)),
    pick: (name: string) =>
      fireEvent.click(within(dialog).getByRole("radio", { name })),
    write: (value: string) => fireEvent.input(details, { target: { value } }),
    confirm: () =>
      fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" })),
  };
}

const eating: TaskSummary = {
  id: "a1",
  type: "eating",
  description: "Pancakes",
  startedAt: 0,
};

describe("ActivityDialog", () => {
  it("sets an activity with its details, and closes", async () => {
    const form = await open();
    expect(form.details.disabled).toBe(true);
    form.confirm(); // Nothing changed yet.
    expect(mocks.change).not.toHaveBeenCalled();
    form.pick("Sleeping");
    form.write(" On the sofa ");
    form.confirm();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.change).toHaveBeenCalledExactlyOnceWith({
      type: "sleeping",
      description: "On the sofa",
    });
  });

  it("offers the world's own kinds, whatever they are", async () => {
    const form = await open();
    form.pick("Night patrol");
    form.confirm();
    await waitFor(() =>
      expect(mocks.change).toHaveBeenCalledWith({
        type: "night patrol",
        description: "",
      }),
    );
  });

  it("starts over when they play someone else meanwhile", async () => {
    const form = await open();
    form.pick("Sleeping");
    mocks.playing = "kazusa";
    form.refresh();
    expect(
      screen
        .getByRole("radio", { name: "Nothing" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("clears it with Nothing", async () => {
    mocks.activity = eating;
    const form = await open();
    expect(form.details.value).toBe("Pancakes");
    form.pick("Nothing");
    expect(form.details.value).toBe("");
    form.confirm();
    await waitFor(() => expect(mocks.change).toHaveBeenCalledWith(null));
  });

  it("drops the old details with the old activity, never what was just typed", async () => {
    mocks.activity = eating;
    const form = await open();
    form.pick("Studying");
    expect(form.details.value).toBe("");
    form.pick("Eating");
    expect(form.details.value).toBe("Pancakes");
    form.write("Waffles");
    form.pick("Working");
    expect(form.details.value).toBe("Waffles");
  });

  it("stays open with what was typed when it can't be saved", async () => {
    mocks.change.mockRejectedValueOnce(new Error("offline"));
    const form = await open();
    form.pick("Eating");
    form.write("Pancakes");
    form.confirm();
    await waitFor(() => expect(mocks.change).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(form.details.value).toBe("Pancakes");
  });

  it("isn't there for someone watching", () => {
    mocks.canAct = false;
    openActivityDialog();
    render(createElement(ActivityDialog));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
