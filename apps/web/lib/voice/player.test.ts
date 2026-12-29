// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playVoice, resumeVoice, seekVoice, stopVoice } from "./player";

const play = vi.fn(async () => {});
const pause = vi.fn();
let player: HTMLAudioElement;

describe("moving a playing voice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    URL.createObjectURL = () => "blob:voice";
    URL.revokeObjectURL = () => {};
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
      this: HTMLAudioElement,
    ) {
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      player = this;
      return play();
    });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause);
    vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(10);
  });
  afterEach(() => {
    stopVoice();
    vi.restoreAllMocks();
  });

  it("starts where it is told to, once its length is known", () => {
    void playVoice(new Blob(["wav"]), undefined, 0.4);
    player.dispatchEvent(new Event("loadedmetadata"));
    expect(player.currentTime).toBe(4);
    void playVoice(new Blob(["wav"]), undefined, 1);
    player.dispatchEvent(new Event("loadedmetadata"));
    expect(player.currentTime).toBeLessThan(10);
  });

  it("holds where it is moved, never at its very end, until it goes on", () => {
    void playVoice(new Blob(["wav"]));
    seekVoice(0.5);
    expect(pause).toHaveBeenCalledOnce();
    expect(player.currentTime).toBe(5);
    seekVoice(1);
    expect(player.currentTime).toBeLessThan(10);
    expect(play).toHaveBeenCalledOnce();
    resumeVoice();
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("outlives a move made before it started sounding", async () => {
    play.mockRejectedValueOnce(
      Object.assign(new Error("paused"), { name: "AbortError" }),
    );
    const heard = vi.fn();
    const ended = vi.fn();
    void playVoice(new Blob(["wav"]), heard).then(ended);
    seekVoice(0.5);
    await new Promise((resolve) => setTimeout(resolve));
    expect(ended).not.toHaveBeenCalled();
    resumeVoice();
    await vi.waitFor(() => expect(heard).toHaveBeenCalledWith(0.5, 10));
  });

  it("does nothing when nothing plays", () => {
    seekVoice(0.5);
    resumeVoice();
    expect(pause).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
  });
});
