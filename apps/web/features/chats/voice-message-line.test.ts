// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createElement } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { messagesFor } from "@/lib/i18n/messages";
import type { DisplayMessage } from "@/lib/source/chats/runs";
import { useOpenedVoices } from "@/lib/state/opened-voices";
import { VoiceMessageLine } from "./voice-message-line";

const mocks = vi.hoisted(() => ({
  canHear: undefined as boolean | undefined,
  speakLine: vi.fn(),
  playVoice: vi.fn(),
  seekVoice: vi.fn(),
  resumeVoice: vi.fn(),
}));
vi.mock("@/hooks/use-voice", () => ({ useCanHear: () => mocks.canHear }));
vi.mock("@/lib/source/voice/http", () => ({ speakLine: mocks.speakLine }));
vi.mock("@/lib/voice/player", () => ({
  playVoice: mocks.playVoice,
  seekVoice: mocks.seekVoice,
  resumeVoice: mocks.resumeVoice,
  stopVoice: vi.fn(),
  allowVoice: vi.fn(),
}));

const words = "He sat on the cake.";
const show = () =>
  render(
    createElement(IntlProvider, {
      locale: "en",
      messages: messagesFor("en"),
      timeZone: "UTC",
      children: createElement(VoiceMessageLine, {
        side: "start",
        tone: "theirs",
        message: {
          id: "m1",
          senderId: "akane",
          text: words,
          type: "voice",
          voice: { sound: "giggling" },
        } as DisplayMessage,
      }),
    }),
  );

const touch = {
  pointerId: 7,
  pointerType: "touch",
  isPrimary: true,
  clientX: 50,
};
/** What is pressed to move it, 100 pixels wide. */
const bars = () => {
  const [control, track] = ["control", "track"].map((part) =>
    document.querySelector(`[data-slot="slider-${part}"]`)!,
  );
  control.getBoundingClientRect = () => new DOMRect(0, 0, 100, 20);
  track.getBoundingClientRect = () => new DOMRect(0, 0, 100, 20);
  return control;
};

describe("VoiceMessageLine", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.canHear = true;
    useOpenedVoices.setState({ ids: [], looks: {} });
  });
  afterEach(cleanup);

  it("keeps its words until it is played, and shows them from then on", async () => {
    mocks.speakLine.mockResolvedValue(new Blob(["wav"]));
    mocks.playVoice.mockResolvedValue(true);
    const { unmount } = show();
    expect(document.body.textContent).not.toContain(words);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: /play/i })),
    );
    expect(document.body.textContent).toContain(words);
    expect(document.body.textContent).not.toContain("giggling");
    unmount();
    show();
    expect(document.body.textContent).toContain(words);
  });

  it("opens its words for whoever can't listen now, without making audio", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: /words/i }));
    expect(document.body.textContent).toContain(words);
    expect(mocks.speakLine).not.toHaveBeenCalled();
  });

  it("moves while it plays, held until let go, keeping the words said", async () => {
    mocks.speakLine.mockResolvedValue(new Blob(["wav"]));
    mocks.playVoice.mockReturnValue(new Promise(() => {}));
    show();
    // Nothing to move in one never heard.
    expect(screen.queryByRole("slider")).toBeNull();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: /play/i })),
    );
    const report = mocks.playVoice.mock.calls[0][1] as (
      fraction: number,
      seconds: number,
    ) => void;
    act(() => report(0.6, 10));
    const said = document.querySelector("p")?.firstChild?.textContent;
    expect(said?.length).toBeGreaterThan(4);
    const slider = screen.getByRole("slider", { name: "Position" });
    act(() => slider.focus());
    fireEvent.keyDown(slider, { key: "Home" });
    expect(mocks.seekVoice).toHaveBeenLastCalledWith(0);
    expect(mocks.resumeVoice).not.toHaveBeenCalled();
    fireEvent.keyUp(slider, { key: "Home" });
    expect(mocks.resumeVoice).toHaveBeenCalledOnce();
    expect(document.querySelector("p")?.firstChild?.textContent).toBe(said);
    expect(mocks.playVoice).toHaveBeenCalledOnce();
  });

  it("plays from where it is pressed, once it was opened", async () => {
    useOpenedVoices.setState({ ids: ["m1"], looks: {} });
    mocks.speakLine.mockResolvedValue(new Blob(["wav"]));
    mocks.playVoice.mockReturnValue(new Promise(() => {}));
    show();
    const slider = screen.getByRole("slider", { name: "Position" });
    act(() => slider.focus());
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(mocks.speakLine).not.toHaveBeenCalled();
    await act(async () => fireEvent.keyUp(slider, { key: "ArrowRight" }));
    const from = mocks.playVoice.mock.calls[0][2] as number;
    expect(from).toBeGreaterThan(0);
    expect(from).toBeLessThan(0.1);
    // Its words were already out.
    expect(document.body.textContent).toContain(words);
  });

  it("isn't played, or moved, by a touch that scrolls the chat", async () => {
    useOpenedVoices.setState({ ids: ["m1"], looks: {} });
    show();
    const control = bars();
    fireEvent.pointerDown(control, { ...touch, button: 0, buttons: 1 });
    const slider = screen.getByRole<HTMLInputElement>("slider");
    expect(Number(slider.value)).toBeGreaterThan(0);
    await act(async () => fireEvent.pointerCancel(control, touch));
    expect(slider.value).toBe("0");
    expect(mocks.speakLine).not.toHaveBeenCalled();
  });

  it("plays from its start when its bars are pressed there, opened or not", async () => {
    mocks.speakLine.mockResolvedValue(new Blob(["wav"]));
    mocks.playVoice.mockResolvedValue(true);
    show();
    await act(async () =>
      fireEvent.click(document.querySelector("[aria-hidden][style]")!),
    );
    expect(mocks.playVoice).toHaveBeenCalledOnce();
    const control = bars();
    const start = { ...touch, clientX: 0 };
    fireEvent.pointerDown(control, { ...start, button: 2, buttons: 2 });
    await act(async () => fireEvent.pointerUp(control, start));
    expect(mocks.playVoice).toHaveBeenCalledOnce();
    fireEvent.pointerDown(control, { ...start, button: 0, buttons: 1 });
    // Held there, it says so, and not how long it is.
    expect(document.body.textContent).toContain("0:00");
    await act(async () => fireEvent.pointerUp(control, start));
    expect(mocks.playVoice).toHaveBeenCalledTimes(2);
    expect(mocks.playVoice.mock.lastCall?.[2]).toBe(0);
  });

  it("shows no words ahead of it for a touch that scrolls the chat", async () => {
    mocks.speakLine.mockResolvedValue(new Blob(["wav"]));
    mocks.playVoice.mockReturnValue(new Promise(() => {}));
    show();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: /play/i })),
    );
    const shown = () => document.querySelector("p")?.firstChild?.textContent;
    act(() => void mocks.playVoice.mock.calls[0][1](0.2, 10));
    const said = shown();
    const control = bars();
    const far = { ...touch, clientX: 95 };
    fireEvent.pointerDown(control, { ...far, button: 0, buttons: 1 });
    expect(mocks.seekVoice.mock.lastCall?.[0]).toBeGreaterThan(0.8);
    await act(async () => fireEvent.pointerCancel(control, far));
    expect(mocks.seekVoice).toHaveBeenLastCalledWith(0.2);
    expect(mocks.resumeVoice).toHaveBeenCalledOnce();
    expect(shown()).toBe(said);
  });

  it("goes on when let go of where it was picked up", async () => {
    useOpenedVoices.setState({ ids: ["m1"], looks: {} });
    mocks.speakLine.mockResolvedValue(new Blob(["wav"]));
    mocks.playVoice.mockReturnValue(new Promise(() => {}));
    show();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: /play/i })),
    );
    const control = bars();
    const at = (clientX: number) => ({ ...touch, clientX, buttons: 1 });
    fireEvent.pointerDown(control, { ...at(0), button: 0 });
    fireEvent.pointerMove(control, at(50));
    await waitFor(() => expect(mocks.seekVoice).toHaveBeenCalled());
    fireEvent.pointerMove(control, at(0));
    await waitFor(() => expect(mocks.seekVoice).toHaveBeenLastCalledWith(0));
    // Another finger isn't the one holding it.
    fireEvent.pointerUp(document.body, { ...at(0), pointerId: 8 });
    expect(mocks.resumeVoice).not.toHaveBeenCalled();
    // Off its bars, too.
    await act(async () => fireEvent.pointerUp(document.body, at(0)));
    expect(mocks.resumeVoice).toHaveBeenCalledOnce();
  });

  it("waits to be let go when its audio comes while it is moved", async () => {
    useOpenedVoices.setState({ ids: ["m1"], looks: {} });
    let made!: (clip: Blob) => void;
    mocks.speakLine.mockReturnValue(
      new Promise<Blob>((resolve) => (made = resolve)),
    );
    mocks.playVoice.mockReturnValue(new Promise(() => {}));
    show();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: /play/i })),
    );
    const control = bars();
    fireEvent.pointerDown(control, { ...touch, button: 0, buttons: 1 });
    await act(async () => made(new Blob(["wav"])));
    expect(mocks.playVoice).not.toHaveBeenCalled();
    await act(async () => fireEvent.pointerUp(control, touch));
    expect(mocks.playVoice).toHaveBeenCalledOnce();
    expect(mocks.playVoice.mock.calls[0][2]).toBeCloseTo(0.5, 1);
  });

  it("is its words, and how they sounded, where it can't be played", () => {
    mocks.canHear = false;
    show();
    expect(document.body.textContent).toContain(words);
    expect(document.body.textContent).toContain("giggling");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
