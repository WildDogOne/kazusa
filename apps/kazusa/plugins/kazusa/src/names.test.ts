import { describe, expect, it } from "vitest";
import { calledIn } from "./names.ts";

describe("calledIn", () => {
  it("finds a name as people call it, drawn out or not", () => {
    for (const line of [
      "Plana, did you hear that?",
      "What you doing plana?",
      "Planaaa",
      "PLANA!",
    ])
      expect(calledIn("plana").test(line)).toBe(true);
    for (const line of ["Momoi!", "Momoiii, come here", "momoi-saiba"])
      expect(calledIn("momoi-saiba").test(line)).toBe(true);
  });

  it("does not find a name inside another word", () => {
    for (const line of ["A planar surface", "Planning ahead", "Planabc"])
      expect(calledIn("plana").test(line)).toBe(false);
    expect(calledIn("alice").test("Malice is a strong word.")).toBe(false);
    expect(calledIn("momoi-saiba").test("Saiba")).toBe(false);
  });
});
