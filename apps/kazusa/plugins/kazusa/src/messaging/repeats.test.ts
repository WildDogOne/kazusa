import { describe, expect, it } from "vitest";
import { createRepeats, lineKey, REPEAT_WINDOW, replayed } from "./repeats.ts";

describe("repeats", () => {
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
