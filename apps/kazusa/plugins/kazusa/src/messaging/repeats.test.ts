import { describe, expect, it } from "vitest";
import {
  createGestures,
  createRepeats,
  GESTURE_WINDOW,
  gestureOf,
  lineKey,
  REPEAT_WINDOW,
  replayed,
} from "./repeats.ts";

describe("repeats", () => {
  it("holds a line said again with an address or a mention more", () => {
    const repeats = createRepeats();
    repeats.note(
      "hina",
      ["I'm eating. I just... wasn't hungry the moment I sat down."],
      0,
    );
    repeats.note(
      "serika",
      ["@Nonomi-senpai Stop acting like we're some special ops team!"],
      0,
    );
    expect(
      repeats.repeated(
        "hina",
        "It's fine, Chinatsu. I'm eating. I just... wasn't hungry the moment I sat down.",
        120_000,
      ),
    ).toBe(true);
    expect(
      repeats.repeated(
        "serika",
        "@Nonomi-senpai @Ayane Stop acting like we're some special ops team!",
        480_000,
      ),
    ).toBe(true);
    // Sharing a few words is no repeat.
    expect(
      repeats.repeated("hina", "I'm eating. Leave it, Iori.", 120_000),
    ).toBe(false);
  });

  const momoi =
    "Calculus? Boring! Where's the combo meter? Where's the boss fight?!";

  it("holds a line said again word for word within the window", () => {
    const repeats = createRepeats();
    expect(repeats.repeated("momoi", momoi, 0)).toBe(false);
    repeats.note("momoi", [momoi], 1_000);
    expect(repeats.repeated("momoi", momoi, 1_000 + 14 * 60_000)).toBe(true);
    // Case, faces and punctuation aside, it is the same line.
    expect(
      repeats.repeated(
        "momoi",
        "[face=smug] calculus... boring!! where's the combo meter, where's the boss fight",
        2_000,
      ),
    ).toBe(true);
    expect(repeats.repeated("momoi", momoi, 1_000 + REPEAT_WINDOW)).toBe(false);
  });

  it("is theirs alone, and never a short line", () => {
    const repeats = createRepeats();
    repeats.note("momoi", [momoi, "giggles", "Good morning, Ako."], 0);
    expect(repeats.repeated("midori", momoi, 1)).toBe(false);
    expect(repeats.repeated("momoi", "giggles", 1)).toBe(false);
    expect(repeats.repeated("momoi", "Good morning, Ako.", 1)).toBe(false);
    expect(repeats.repeated("momoi", "Where's the boss fight?!", 1)).toBe(
      false,
    );
  });

  it("forgets lines past the window", () => {
    const repeats = createRepeats(100);
    repeats.note("momoi", [momoi], 0);
    repeats.note("momoi", ["a whole other line said later"], 200);
    expect(repeats.repeated("momoi", momoi, 50)).toBe(false);
  });

  it("keys a line by its words", () => {
    expect(lineKey("[face=happy] Waaah! A star-stamp! ☆")).toBe(
      "waaah a star stamp",
    );
  });

  it("calls a speak call mostly said before a replay", () => {
    expect(replayed(10, 8)).toBe(true);
    expect(replayed(3, 2)).toBe(true);
    expect(replayed(4, 2)).toBe(false);
    expect(replayed(5, 1)).toBe(false);
    expect(replayed(1, 0)).toBe(false);
  });
});

describe("gestures", () => {
  it("reads the gesture an action line opens with", () => {
    expect(gestureOf("*slams a digital folder shut* \u{1F4A2}")).toBe("slams");
    expect(gestureOf("slams both hands onto the console", true)).toBe("slams");
    expect(gestureOf("Slam it, then!")).toBeUndefined();
    expect(gestureOf("*I sit down at my desk*")).toBe("sit");
    expect(gestureOf("*I begin scrolling through the logs*")).toBe("begin");
    expect(gestureOf("she then slams the door", true)).toBe("slams");
  });

  it("holds the third of the same gesture lately, counting within a call", () => {
    const gestures = createGestures();
    gestures.note("arona", ["slams", undefined], 0);
    expect(
      gestures.held("arona", ["slams", undefined, "winks"], 60_000),
    ).toEqual([false, false, false]);
    gestures.note("arona", ["slams"], 60_000);
    expect(gestures.held("arona", ["slams", "sighs"], 120_000)).toEqual([
      true,
      false,
    ]);
    // Someone else's, or long enough ago, is theirs to make.
    expect(gestures.held("momoi", ["slams"], 120_000)).toEqual([false]);
    expect(gestures.held("arona", ["slams"], GESTURE_WINDOW + 1)).toEqual([
      false,
    ]);
    const fresh = createGestures();
    expect(fresh.held("arona", ["winks", "winks", "winks"], 0)).toEqual([
      false,
      false,
      true,
    ]);
  });
});
