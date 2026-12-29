// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import pages from "../messages/en.json";
import { PictureOverlay } from "./picture-editor";

afterEach(cleanup);

const show = (props: { missing: boolean; busy?: boolean }) => {
  const calls = { onFile: vi.fn(), onReject: vi.fn(), onRemove: vi.fn() };
  const { container } = render(
    createElement(IntlProvider, {
      locale: "en",
      messages: { pages },
      children: createElement(PictureOverlay, {
        what: "Hina's profile picture",
        limits: { types: ["image/webp", "image/png"], maxBytes: 1024 * 1024 },
        ...calls,
        ...props,
      }),
    }),
  );
  const give = (file: File) =>
    fireEvent.change(container.querySelector("input[type=file]")!, {
      target: { files: [file] },
    });
  return { ...calls, give };
};

describe("PictureOverlay", () => {
  it("adds the missing picture", () => {
    const { give, onFile } = show({ missing: true });
    expect(screen.getByRole("button", { name: "Add a picture" })).toBeTruthy();
    const file = new File(["x"], "hina.png", { type: "image/png" });
    give(file);
    expect(onFile).toHaveBeenCalledWith(file);
  });

  it("says what a picture may be when one can't go in", () => {
    const { give, onFile, onReject } = show({ missing: true });
    give(new File(["x"], "hina.gif", { type: "image/gif" }));
    expect(onFile).not.toHaveBeenCalled();
    expect(onReject).toHaveBeenCalledWith(
      "That picture can't go in",
      "Use WebP or PNG of at most 1 MB.",
    );
  });

  it("replaces and removes the one there, unless it is busy", () => {
    const { onRemove } = show({ missing: false });
    expect(
      screen.getByRole("button", { name: "Replace Hina's profile picture" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Hina's profile picture" }),
    );
    expect(onRemove).toHaveBeenCalledOnce();
    cleanup();
    const busy = show({ missing: false, busy: true });
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Hina's profile picture" }),
    );
    expect(busy.onRemove).not.toHaveBeenCalled();
  });
});
