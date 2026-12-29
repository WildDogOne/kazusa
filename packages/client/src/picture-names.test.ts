import { describe, expect, it } from "vitest";
import { splitPictureName, takenByOutfit } from "./picture-names.ts";

describe("a picture's name", () => {
  const outfits = new Map([
    ["swim", "A swimsuit"],
    ["school-uniform", "The school's uniform"],
    ["school", "A school jersey"],
  ]);

  it("starts with the longest declared outfit it fits", () => {
    expect(splitPictureName("school-uniform-happy", outfits)).toEqual({
      prefix: "school-uniform",
      rest: "happy",
    });
    expect(splitPictureName("school-sad", outfits)).toEqual({
      prefix: "school",
      rest: "sad",
    });
    expect(splitPictureName("swim-close-to-tears", outfits)).toEqual({
      prefix: "swim",
      rest: "close-to-tears",
    });
  });

  it("is all mood without a declared outfit, or with nothing after one", () => {
    expect(splitPictureName("close-to-tears", outfits)).toEqual({
      rest: "close-to-tears",
    });
    expect(splitPictureName("swim", outfits)).toEqual({ rest: "swim" });
    expect(splitPictureName("swimming-happy", outfits)).toEqual({
      rest: "swimming-happy",
    });
  });

  it("is taken by an outfit added later that it starts with", () => {
    const added = (word: string, ...names: string[]) =>
      takenByOutfit(word, outfits.keys(), names);
    expect(added("band", "happy", "band-practice")).toBe("band-practice");
    // Out of another outfit, too.
    expect(added("swim-meet", "swim-meet-happy")).toBe("swim-meet-happy");
    expect(added("band", "band", "bandana-happy", "swim-band")).toBeUndefined();
  });
});
