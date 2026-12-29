// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { messagesFor } from "@/lib/i18n/messages";
import { useVoiceMessage } from "./use-voice-message";

const mocks = vi.hoisted(() => ({
  speakLine: vi.fn(),
  playVoice: vi.fn(),
  stopVoice: vi.fn(),
  allowVoice: vi.fn(),
  error: vi.fn(),
  heardLook: vi.fn(),
  onLook: vi.fn(),
}));
vi.mock("@/lib/source/voice/http", () => ({ speakLine: mocks.speakLine }));
vi.mock("@/lib/voice/player", () => ({
  playVoice: mocks.playVoice,
  stopVoice: mocks.stopVoice,
  allowVoice: mocks.allowVoice,
}));
vi.mock("@/lib/voice/marks", () => ({ heardLook: mocks.heardLook }));
vi.mock("@/ui/toast", () => ({ toast: { error: mocks.error } }));

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(IntlProvider, {
    locale: "en",
    messages: messagesFor("en"),
    timeZone: "UTC",
    children,
  });
const message = (text = "He sat on the cake.") =>
  renderHook(
    () =>
      useVoiceMessage({
        speakerId: "akane",
        text,
        sound: "giggling",
        bars: 20,
        onLook: mocks.onLook,
      }),
    { wrapper },
  );

/** A promise settled by hand. */
function held<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (settle = resolve));
  return { promise, settle };
}

describe("useVoiceMessage", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(cleanup);

  it("asks for no audio until it is played, then for how it sounded", async () => {
    mocks.speakLine.mockResolvedValue(new Blob(["wav"]));
    const playing = held<boolean>();
    mocks.playVoice.mockReturnValue(playing.promise);
    const look = { bars: [1], seconds: 7.2 };
    mocks.heardLook.mockResolvedValue(look);
    const { result } = message();
    expect(mocks.speakLine).not.toHaveBeenCalled();

    let heard: Promise<boolean> | undefined;
    await act(async () => {
      heard = result.current.toggle();
    });
    expect(mocks.speakLine).toHaveBeenCalledWith(
      {
        id: "akane",
        text: "He sat on the cake.",
        mood: "giggling",
        message: true,
      },
      expect.any(AbortSignal),
    );
    expect(result.current.phase).toBe("playing");
    expect(mocks.heardLook).toHaveBeenCalledWith(expect.any(Blob), 20);
    expect(mocks.onLook).toHaveBeenCalledWith(look);
    act(() => {
      mocks.playVoice.mock.calls[0][1](0.5, 7.2);
    });
    expect(result.current).toMatchObject({ progress: 0.5, seconds: 7.2 });
    await act(async () => playing.settle(true));
    expect(await heard).toBe(true);
    expect(result.current.phase).toBe("idle");
  });

  it("stops while its audio is being made, and never plays it after", async () => {
    const making = held<Blob>();
    mocks.speakLine.mockReturnValue(making.promise);
    const { result } = message();
    let first: Promise<boolean> | undefined;
    await act(async () => {
      first = result.current.toggle();
    });
    expect(result.current.phase).toBe("making");
    await act(async () => void result.current.toggle());
    expect(mocks.speakLine.mock.calls[0][1].aborted).toBe(true);
    await act(async () => making.settle(new Blob(["wav"])));
    expect(await first).toBe(false);
    expect(mocks.playVoice).not.toHaveBeenCalled();
    expect(result.current.phase).toBe("idle");
  });

  it("gives way to another one played after it", async () => {
    const making = held<Blob>();
    mocks.speakLine.mockReturnValueOnce(making.promise);
    mocks.speakLine.mockResolvedValueOnce(new Blob(["second"]));
    mocks.playVoice.mockResolvedValue(true);
    const one = message();
    const two = message("Night.");
    await act(async () => void one.result.current.toggle());
    await act(async () => void two.result.current.toggle());
    // The first stops there, so pressing it again plays it.
    expect(one.result.current.phase).toBe("idle");
    expect(mocks.speakLine.mock.calls[0][1].aborted).toBe(true);
    await act(async () => making.settle(new Blob(["first"])));
    expect(mocks.playVoice).toHaveBeenCalledTimes(1);
    expect(one.result.current.phase).toBe("idle");
  });

  it("says so when it can't be made, and counts as opened so its words show", async () => {
    mocks.speakLine.mockRejectedValue(new Error("No speech server."));
    const { result } = message();
    let opened: boolean | undefined;
    await act(async () => {
      opened = await result.current.toggle();
    });
    expect(opened).toBe(true);
    expect(mocks.error).toHaveBeenCalledWith(expect.any(String), {
      description: "No speech server.",
    });
  });

  it("says so when the browser won't play it", async () => {
    mocks.speakLine.mockResolvedValue(new Blob(["wav"]));
    mocks.playVoice.mockResolvedValue(false);
    const { result } = message();
    await act(async () => void (await result.current.toggle()));
    expect(mocks.allowVoice).toHaveBeenCalledBefore(mocks.speakLine);
    expect(mocks.error).toHaveBeenCalled();
  });

  it("stops when its chat is left", async () => {
    mocks.speakLine.mockReturnValue(new Promise(() => {}));
    const { result, unmount } = message();
    await act(async () => void result.current.toggle());
    unmount();
    expect(mocks.speakLine.mock.calls[0][1].aborted).toBe(true);
  });
});
