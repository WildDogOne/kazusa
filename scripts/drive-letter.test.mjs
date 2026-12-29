import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { capitalDrive, relinkWorkspaces } from "./drive-letter.mjs";

describe("capitalDrive", () => {
  it("capitalizes only a drive letter", () => {
    expect(capitalDrive("d:\\Downloads\\kazusa")).toBe("D:\\Downloads\\kazusa");
    expect(capitalDrive("d:/kazusa")).toBe("D:/kazusa");
    expect(capitalDrive("D:\\kazusa")).toBe("D:\\kazusa");
    expect(capitalDrive("/home/d:/kazusa")).toBe("/home/d:/kazusa");
    expect(capitalDrive("\\\\server\\d")).toBe("\\\\server\\d");
  });
});

describe.runIf(process.platform === "win32")("relinkWorkspaces", () => {
  const lower = (file) => file.replace(/^[A-Z]:/, (d) => d.toLowerCase());

  it("makes links to a small drive letter again, and keeps the rest", () => {
    const root = capitalDrive(
      realpathSync.native(mkdtempSync(path.join(tmpdir(), "kazusa-drive-"))),
    );
    const target = path.join(root, "packages/client");
    mkdirSync(target, { recursive: true });
    writeFileSync(path.join(target, "package.json"), "{}");
    mkdirSync(path.join(root, "node_modules/@kazusa"), { recursive: true });
    mkdirSync(path.join(root, "node_modules/next"));
    const link = (name) => path.join(root, "node_modules", name);
    symlinkSync(lower(target), link("@kazusa/client"), "junction");
    symlinkSync(lower(target), link("plain"), "junction");
    symlinkSync(target, link("@kazusa/fine"), "junction");

    expect(relinkWorkspaces(root).sort()).toEqual(["@kazusa/client", "plain"]);
    for (const name of ["@kazusa/client", "plain", "@kazusa/fine"]) {
      expect(capitalDrive(readlinkSync(link(name)))).toBe(
        readlinkSync(link(name)),
      );
      expect(readFileSync(path.join(link(name), "package.json"), "utf8")).toBe(
        "{}",
      );
    }
    expect(relinkWorkspaces(root)).toEqual([]);
  });

  it("does nothing before anything is installed", () => {
    const root = mkdtempSync(path.join(tmpdir(), "kazusa-drive-"));
    expect(relinkWorkspaces(root)).toEqual([]);
  });
});
