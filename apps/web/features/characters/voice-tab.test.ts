// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import type { VoiceModelOption, VoiceResponse } from "@kazusa/client";
import { act, createElement } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@/lib/i18n/testing";
import { createAgent } from "@/ui/agent";
import { VoiceTab } from "./voice-tab";

const mocks = vi.hoisted(() => ({
  voice: undefined as unknown as VoiceResponse,
  pickVoice: vi.fn(),
  describeVoice: vi.fn(),
  deleteVoice: vi.fn(),
  speakLine: vi.fn(),
  playVoice: vi.fn(),
}));

vi.mock("@/lib/source/voice/http", () => ({
  VOICE_KEY: "kazusa/voice",
  VOICE_CAST_KEY: "kazusa/voice/cast",
  fetchVoice: () => Promise.resolve(mocks.voice),
  pickVoice: mocks.pickVoice,
  describeVoice: mocks.describeVoice,
  recordVoice: vi.fn(),
  saveVoiceStyle: vi.fn(),
  deleteVoice: mocks.deleteVoice,
  speakLine: mocks.speakLine,
}));

vi.mock("@/lib/voice/player", () => ({
  playVoice: mocks.playVoice,
  stopVoice: vi.fn(),
}));

vi.mock("@/hooks/use-scene", () => ({
  usePortraits: () => ({
    data: {
      portraits: [
        { name: "happy", mood: "happy" },
        { name: "flustered", mood: "flustered" },
        { name: "maid-happy", mood: "happy", outfit: "maid" },
      ],
    },
  }),
}));

const akane = { id: "akane", name: "Akane Murokasa", kind: "agent" } as const;

const openai: VoiceModelOption = {
  ref: "openai/gpt-4o-mini-tts",
  provider: "openai",
  name: "gpt-4o-mini-tts",
  available: true,
  presets: true,
  clone: false,
  describe: false,
};
const irodori: VoiceModelOption = {
  ref: "local-8090/Irodori-TTS-v5-Small",
  provider: "local-8090",
  name: "Irodori-TTS-v5-Small",
  available: true,
  languages: ["ja"],
  presets: false,
  clone: true,
  describe: true,
};

const answer = (patch: Partial<VoiceResponse> = {}): VoiceResponse => ({
  voices: [],
  picks: [],
  ...patch,
});

function renderTab() {
  render(
    createElement(
      SWRConfig,
      { value: { provider: () => new Map(), dedupingInterval: 0 } },
      createElement(VoiceTab, { character: akane as never }),
    ),
  );
}

describe("VoiceTab", () => {
  beforeEach(() => {
    // jsdom has no Web Animations or scrolling; popups and menus use both.
    Element.prototype.getAnimations = () => [];
    Element.prototype.scrollIntoView = () => {};
    Element.prototype.checkVisibility = () => true;
    HTMLElement.prototype.showPopover = function () {};
    HTMLElement.prototype.hidePopover = function () {};
    document.elementsFromPoint = () => [];
    if (!document.getElementById("popovers-shown"))
      document.head.append(
        Object.assign(document.createElement("style"), {
          id: "popovers-shown",
          textContent: "[popover] { display: block !important }",
        }),
      );
    mocks.voice = answer();
    mocks.pickVoice.mockReset();
    mocks.describeVoice.mockReset();
    mocks.deleteVoice.mockReset();
    mocks.speakLine.mockReset();
    mocks.playVoice.mockReset();
  });
  afterEach(cleanup);

  it("says when voices are off", async () => {
    renderTab();
    expect(
      await screen.findByText(/No voice model can be heard right now/),
    ).toBeTruthy();
  });

  it("picks one of the model's own voices without playing it", async () => {
    mocks.voice = answer({
      model: openai,
      voices: [
        { id: "coral", name: "coral" },
        { id: "sage", name: "sage" },
      ],
    });
    mocks.pickVoice.mockResolvedValue(
      answer({
        model: openai,
        voices: mocks.voice.voices,
        voice: { id: "sage", name: "sage", source: "preset" },
      }),
    );
    renderTab();
    await screen.findByText("Voice");
    expect(screen.queryByRole("button", { name: "Record" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Voice Library" })).toBeNull();

    const res = await createAgent().act({
      steps: [{ ref: "Voice", action: "setValue", args: ["sage"] }],
    });
    expect(res.error?.message ?? "ok").toBe("ok");
    await screen.findByLabelText("Test voice");
    expect(mocks.pickVoice).toHaveBeenCalledWith("akane", "sage");
    // Hearing it may cost money: that is the Test voice's to ask for.
    expect(mocks.speakLine).not.toHaveBeenCalled();
  });

  it("takes a pasted id from the library it links to", async () => {
    const eleven: VoiceModelOption = {
      ref: "elevenlabs/eleven_v4",
      provider: "elevenlabs",
      name: "Eleven v4",
      available: true,
      presets: true,
      clone: false,
      describe: false,
      library: "https://elevenlabs.io/app/voice-library",
    };
    mocks.voice = answer({ model: eleven });
    mocks.pickVoice.mockResolvedValue(
      answer({
        model: eleven,
        voice: { id: "B8gJV1IhpuegLxdpXFOE", name: "Kuon", source: "preset" },
      }),
    );
    mocks.speakLine.mockResolvedValue(new Blob(["mp3"]));
    renderTab();
    await screen.findByText("Voice");
    expect(
      screen.getByRole("link", { name: "Voice Library" }).getAttribute("href"),
    ).toBe("https://elevenlabs.io/app/voice-library");

    const typed = await createAgent().act({
      steps: [
        { ref: "Voice", action: "setQuery", args: ["B8gJV1IhpuegLxdpXFOE"] },
        { ref: "Voice", action: "open" },
      ],
    });
    expect(typed.error?.message ?? "ok").toBe("ok");
    fireEvent.click(await screen.findByText("Use ID B8gJV1IhpuegLxdpXFOE"));
    await vi.waitFor(() =>
      expect(
        screen.getByRole<HTMLInputElement>("combobox", { name: "Voice" }).value,
      ).toBe("Kuon"),
    );
    expect(mocks.pickVoice).toHaveBeenCalledWith(
      "akane",
      "B8gJV1IhpuegLxdpXFOE",
    );
  });

  it("makes a voice from words where the model can, in its language", async () => {
    mocks.voice = answer({ model: irodori });
    mocks.describeVoice.mockResolvedValue(
      answer({
        model: irodori,
        recording: {
          source: "description",
          description: "a bright girl",
          seconds: 4,
          saved: "2026-12-13T12:00:00.000Z",
        },
        voice: { id: "kazusa-akane-1", source: "description" },
      }),
    );
    mocks.speakLine.mockResolvedValue(new Blob(["wav"]));
    renderTab();
    await screen.findByText("Voice");
    expect(screen.getByRole("button", { name: "Record" })).toBeTruthy();

    const res = await createAgent().act({
      steps: [
        { ref: "Design a voice", action: "press" },
        {
          ref: "Describe the voice",
          action: "setValue",
          args: ["明るい少女の声"],
        },
        { ref: "Make voice", action: "press" },
      ],
    });
    expect(res.error?.message ?? "ok").toBe("ok");
    await screen.findByLabelText("Test voice");
    expect(mocks.describeVoice).toHaveBeenCalledWith({
      id: "akane",
      description: "明るい少女の声",
      sample: "",
    });
  });

  it("tests a typed line with each mood of their usual faces", async () => {
    mocks.voice = answer({
      model: irodori,
      recording: {
        source: "recording",
        file: "kazusa.wav",
        seconds: 16,
        saved: "2026-12-13T12:00:00.000Z",
      },
      voice: { id: "kazusa-akane-1", source: "recording" },
    });
    mocks.speakLine.mockResolvedValue(new Blob(["wav"]));
    renderTab();
    await screen.findByText("kazusa.wav");
    expect(screen.getByText("Recording · 16 s · Dec 13")).toBeTruthy();
    expect(screen.getByText("In use")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "happy" })).toHaveLength(1);

    const res = await createAgent().act({
      steps: [
        { ref: "Test voice", action: "setValue", args: ["えっ、本当ですか？"] },
        { ref: "flustered", action: "press" },
      ],
    });
    expect(res.error?.message ?? "ok").toBe("ok");
    await vi.waitFor(() =>
      expect(mocks.speakLine).toHaveBeenCalledWith({
        id: "akane",
        text: "えっ、本当ですか？",
        mood: "flustered",
      }),
    );
  });

  it("lists every voice they have and removes one after asking", async () => {
    mocks.voice = answer({
      model: openai,
      voices: [{ id: "sage", name: "sage" }],
      voice: { id: "sage", name: "sage", source: "preset" },
      picks: [
        {
          kept: "openai",
          voice: { id: "sage", name: "sage", source: "preset" },
        },
        {
          kept: "elevenlabs",
          voice: { id: "moe", name: "Moe", source: "preset" },
        },
      ],
    });
    mocks.deleteVoice.mockResolvedValue(answer({ model: openai }));
    renderTab();
    await screen.findAllByText("sage");
    expect(screen.getByText("Moe")).toBeTruthy();
    expect(screen.getAllByText("In use")).toHaveLength(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Remove sage" }));
    });
    expect(mocks.deleteVoice).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
    });
    await vi.waitFor(() =>
      expect(mocks.deleteVoice).toHaveBeenCalledWith("akane", "openai"),
    );
  });
});
