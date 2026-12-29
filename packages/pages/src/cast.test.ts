import { describe, expect, it } from "vitest";
import { placeInCast } from "./cast";

describe("placeInCast", () => {
  it("wraps round at either end", () => {
    expect(placeInCast(["a", "b", "c"], "a")).toEqual({
      index: 0,
      total: 3,
      prev: "c",
      next: "b",
    });
    expect(placeInCast(["a", "b", "c"], "c")).toMatchObject({ next: "a" });
  });

  it("has nowhere to turn with one character", () => {
    expect(placeInCast(["a"], "a")).toEqual({
      index: 0,
      total: 1,
      prev: undefined,
      next: undefined,
    });
  });

  it("is undefined for someone the order leaves out", () => {
    expect(placeInCast(["a", "b"], "z")).toBeUndefined();
  });
});
