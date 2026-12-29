import { afterEach, describe, expect, it, vi } from "vitest";
import { expectedLook, heardLook, loudness } from "./marks";

const long = "So I ran, and ran, and then the bridge was up! ".repeat(20);

describe("expectedLook", () => {
  it("rises and falls with the words, with a silence at each breath", () => {
    const { bars } = expectedLook("No, absolutely not! I was here first.");
    expect(Math.max(...bars)).toBe(1);
    expect(bars.every((bar) => bar >= 0 && bar <= 1)).toBe(true);
    const silences = bars.flatMap((bar, index) => (bar === 0 ? [index] : []));
    expect(silences.length).toBeGreaterThan(0);
    // It starts and ends on a word.
    expect(bars[0]).toBeGreaterThan(0);
    expect(bars.at(-1)).toBeGreaterThan(0);
  });

  it("has more bars the longer it is, and never more than a bubble holds", () => {
    const short = expectedLook("Night.");
    const longer = expectedLook(long);
    expect(longer.bars.length).toBeGreaterThan(short.bars.length);
    expect(longer.bars.length).toBeLessThanOrEqual(34);
    expect(longer.seconds).toBeGreaterThan(short.seconds);
  });

  it("reads Japanese by its words", () => {
    const { bars } = expectedLook("先生、おやすみなさい。また明日ね。");
    expect(bars.some((bar) => bar === 0)).toBe(true);
    expect(new Set(bars).size).toBeGreaterThan(3);
  });

  it("is a row of dots, and still a length, for a sound without words", () => {
    const { bars, seconds } = expectedLook("...!");
    expect(bars.length).toBeGreaterThan(0);
    expect(bars.every((bar) => bar === 0)).toBe(true);
    expect(seconds).toBe(1);
  });
});

describe("loudness", () => {
  it("is each part of a clip against its loudest", () => {
    const clip = new Float32Array(400);
    clip.fill(0.1, 100, 200).fill(0.4, 300, 400);
    expect(loudness(clip, 4)).toEqual([0, 0.25, 0, 1]);
  });

  it("is silent for a silent clip", () => {
    expect(loudness(new Float32Array(100), 4)).toEqual([0, 0, 0, 0]);
  });
});

describe("heardLook", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is what the clip sounds like", async () => {
    const samples = new Float32Array(200).fill(0.5, 100);
    vi.stubGlobal(
      "OfflineAudioContext",
      class {
        decodeAudioData = async () => ({
          duration: 7.2,
          getChannelData: () => samples,
        });
      },
    );
    expect(await heardLook(new Blob(["wav"]), 2)).toEqual({
      bars: [0, 1],
      seconds: 7.2,
    });
  });

  it("is nothing where the browser can't read it", async () => {
    expect(await heardLook(new Blob(["wav"]), 2)).toBeUndefined();
  });
});
