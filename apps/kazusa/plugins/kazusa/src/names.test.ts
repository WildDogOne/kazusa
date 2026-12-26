import { describe, expect, it } from "vitest";
import { calledIn, callsOut } from "./names.ts";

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

describe("callsOut", () => {
  const master = ["sensei", "Sensei", "Master"];
  it.each([
    "Master?! You were asleep at the desk this whole time?",
    "Pastry alone is a trap, Master, don't let anyone tell you otherwise.",
    "Master, your neat pile's getting tall.",
    "Hey Master!",
    "Morning, Sensei.",
    "See you later, Masterrr~",
    "*waves* Sensei!",
  ])("calls them out: %s", (line) => {
    expect(callsOut(line, master)).toBe(true);
  });
  it.each([
    "Here, Master gets the neat pile, we get the messy one.",
    "I only sorted Master's pile.",
    "Sensei's off to the Training Wing?",
    "Neru-san, if you see Sensei before I do, tell them tea waits.",
    "*slides the stack toward Master's empty chair*",
    "Mastery takes practice.",
  ])("only talks about them: %s", (line) => {
    expect(callsOut(line, master)).toBe(false);
  });
  it("hears an honorific", () => {
    expect(callsOut("Chinatsu-chan, save me some!", ["Chinatsu"])).toBe(true);
  });
});
