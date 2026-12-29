import { describe, expect, it } from "vitest";
import { formatBytes, shortName, shortVersion } from "./format";

describe("shortName", () => {
  it.each([
    ["Tsukiyuki Miyako", "Miyako"],
    ["Saiba Momoi", "Momoi"],
    ["Saiba Midori", "Midori"],
  ])("uses the preferred label for %s", (name, preferred) => {
    expect(shortName({ name, shortName: preferred })).toBe(preferred);
  });

  it("preserves single names and the first-word default for other worlds", () => {
    expect(shortName({ name: "Sensei" })).toBe("Sensei");
    expect(shortName({ name: "Ann Lee" })).toBe("Ann");
    expect(shortName("Ann Lee")).toBe("Ann");
  });
});

describe("formatBytes", () => {
  it("reads like a disk's sizes", () => {
    expect(formatBytes(512)).toBe("512 bytes");
    expect(formatBytes(35_400_000)).toBe("35 MB");
    expect(formatBytes(1_020_000_000)).toBe("1.0 GB");
  });
});

it("numbers a world's versions as its page does", () => {
  expect(["2.0.0", "1.4.0", "10.0.0"].map(shortVersion)).toEqual([
    "2",
    "1.4.0",
    "10",
  ]);
});
