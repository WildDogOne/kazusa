import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { spokenByCharacters } from "./language.ts";
import { readWorldPackage } from "./package.ts";

describe("spokenByCharacters", () => {
  const world = (kazusa: Record<string, unknown>): string => {
    const dir = mkdtempSync(path.join(tmpdir(), "kazusa-language-"));
    writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "test", kazusa }),
    );
    return dir;
  };

  it("names the language by its code, or as a creator wrote it", () => {
    expect(spokenByCharacters(world({ language: "zh-Hans" }))).toBe(
      "Simplified Chinese",
    );
    expect(spokenByCharacters(world({ language: "Old English" }))).toBe(
      "Old English",
    );
    expect(spokenByCharacters(world({}))).toBe(undefined);
  });

  it("reads the rest of a world whose language is left empty", () => {
    const dir = world({ language: "", systemAgent: "alice" });
    expect(spokenByCharacters(dir)).toBe(undefined);
    expect(readWorldPackage(dir)?.kazusa.systemAgent).toBe("alice");
  });
});
