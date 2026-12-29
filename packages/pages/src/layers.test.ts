import { describe, expect, it } from "vitest";
import { isOwnSection, leadAfterSummary } from "./layers";

describe("leadAfterSummary", () => {
  it("strips the summary even when whitespace or newlines differ in lead", () => {
    expect(
      leadAfterSummary({
        summary: "Airi loves mint chocolate.",
        lead: "Airi   loves\nmint chocolate.\n\nShe is in the sweets club.",
      }),
    ).toBe("She is in the sweets club.");
  });

  it("does not strip a prefix that splits a word", () => {
    expect(
      leadAfterSummary({
        summary: "Airi",
        lead: "Airis is another character entirely.",
      }),
    ).toBe("Airis is another character entirely.");
  });
});

describe("isOwnSection", () => {
  it("is someone's own only when they alone know it", () => {
    const section = (knownBy: string[]) => ({ title: "t", text: "x", knownBy });
    expect(isOwnSection(section(["hina"]), "hina")).toBe(true);
    expect(isOwnSection(section([]), "hina")).toBe(false);
    expect(isOwnSection(section(["hina", "ako"]), "hina")).toBe(false);
    expect(isOwnSection(section(["hina"]), undefined)).toBe(false);
  });
});
