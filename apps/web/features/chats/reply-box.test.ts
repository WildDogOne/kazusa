// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { render } from "@/lib/i18n/testing";
import { createAgent } from "@/ui/agent";
import { createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ReplyBox } from "./reply-box";

beforeAll(() => {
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
  URL.createObjectURL = () => "blob:picture";
  URL.revokeObjectURL = () => {};
});
afterEach(cleanup);

const agent = createAgent();

function box(
  onSendPicture?: (file: File, caption: string) => void,
  onSend = vi.fn(),
) {
  return render(
    createElement(ReplyBox, {
      chatId: `chat-${crypto.randomUUID()}`,
      onSend,
      onTyping: () => {},
      ...(onSendPicture ? { onSendPicture } : {}),
    }),
  );
}

async function choose(file: File) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("No file input.");
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
  });
}

const PICTURE = new File(["png"], "cat.png", { type: "image/png" });

describe("ReplyBox pictures", () => {
  it("names every control, the picture button among them", () => {
    box(vi.fn());
    const labels = agent
      .snapshot()
      .filter((entry) => !entry.offPage)
      .map((entry) => entry.label);
    for (const label of labels) expect(label).toMatch(/\S/);
    expect(labels).toEqual(
      expect.arrayContaining(["Attach a picture", "Message", "Send message"]),
    );
  });

  it("sends a chosen picture with the words beside it, then clears both", async () => {
    const sent = vi.fn();
    const said = vi.fn();
    box(sent, said);
    await choose(PICTURE);
    expect(screen.getByAltText("Picture to send")).toBeTruthy();
    expect(screen.getByPlaceholderText("Add a message")).toBeTruthy();

    const result = await agent.act({
      steps: [
        { ref: "Message", action: "setValue", args: ["my cat Mochi"] },
        { ref: "Send picture", action: "press" },
      ],
    });
    expect(result.error?.message).toBeUndefined();
    expect(sent).toHaveBeenCalledExactlyOnceWith(PICTURE, "my cat Mochi");
    expect(said).not.toHaveBeenCalled();
    expect(screen.queryByAltText("Picture to send")).toBeNull();
    expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe(
      "",
    );
  });

  it("sends a picture alone, and goes back to words once it is removed", async () => {
    const sent = vi.fn();
    const said = vi.fn();
    box(sent, said);
    await choose(PICTURE);
    fireEvent.click(screen.getByRole("button", { name: "Remove picture" }));
    expect(screen.queryByAltText("Picture to send")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Send message" })
        .hasAttribute("disabled") ||
        screen
          .getByRole("button", { name: "Send message" })
          .getAttribute("aria-disabled") === "true",
    ).toBe(true);

    await choose(PICTURE);
    fireEvent.click(screen.getByRole("button", { name: "Send picture" }));
    expect(sent).toHaveBeenCalledExactlyOnceWith(PICTURE, "");
    expect(said).not.toHaveBeenCalled();
  });

  it("offers no picture where none can be sent", () => {
    box();
    expect(screen.queryByRole("button", { name: "Attach a picture" })).toBe(
      null,
    );
  });
});
