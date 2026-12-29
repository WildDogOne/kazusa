// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { SWRConfig } from "swr";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { messagesFor } from "@/lib/i18n/messages";
import { useHearLine } from "./use-voice";

const mocks = vi.hoisted(() => ({
  cast: { ids: new Set(["arona"]), auto: true },
  speakLine: vi.fn(),
  playVoice: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/source/voice/http", () => ({
  VOICE_CAST_KEY: "kazusa/voice/cast",
  fetchVoiceCast: () => Promise.resolve(mocks.cast),
  speakLine: mocks.speakLine,
}));
vi.mock("@/lib/voice/player", () => ({
  playVoice: mocks.playVoice,
  allowVoice: vi.fn(),
}));
vi.mock("@/ui/toast", () => ({ toast: { error: mocks.error } }));

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(IntlProvider, {
    locale: "en",
    messages: messagesFor("en"),
    timeZone: "UTC",
    children: createElement(
      SWRConfig,
      { value: { provider: () => new Map(), dedupingInterval: 0 } },
      children,
    ),
  });

describe("useHearLine", () => {
  beforeEach(() => {
    mocks.cast = { ids: new Set(["arona"]), auto: true };
    mocks.speakLine.mockReset();
    mocks.playVoice.mockReset();
    mocks.error.mockReset();
  });
  afterEach(cleanup);

  it("knows who has a voice, and plays a line again with its face", async () => {
    const clip = new Blob(["wav"]);
    mocks.speakLine.mockResolvedValue(clip);
    const { result } = renderHook(() => useHearLine(), { wrapper });
    await waitFor(() =>
      expect(result.current.cast.ids.has("arona")).toBe(true),
    );

    await act(() =>
      result.current.hear("m1", {
        speakerId: "arona",
        text: "先生！",
        face: "smug",
      }),
    );
    expect(mocks.speakLine).toHaveBeenCalledWith({
      id: "arona",
      text: "先生！",
      face: "smug",
    });
    expect(mocks.playVoice).toHaveBeenCalledWith(clip);
    expect(result.current.hearing).toBe(undefined);
  });

  it("says so when the line can't be heard", async () => {
    mocks.speakLine.mockResolvedValue(undefined);
    const { result } = renderHook(() => useHearLine(), { wrapper });
    await act(() =>
      result.current.hear("m1", { speakerId: "x", text: "はい" }),
    );
    expect(mocks.playVoice).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalled();
  });

  it("hears nobody the server leaves out", async () => {
    mocks.cast = { ids: new Set(), auto: false };
    const { result } = renderHook(() => useHearLine(), { wrapper });
    await waitFor(() => expect(result.current.cast.auto).toBe(false));
    expect(result.current.cast.ids.size).toBe(0);
  });
});
