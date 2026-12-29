import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { buildPlugin, PLUGIN, refreshBundle } from "./build-plugin.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Inside the plugin, so `openclaw` resolves from it as it would.
const OUT = path.join(ROOT, PLUGIN, "dist", `test-${process.pid}`);

// The release job runs it from a checkout where nothing is installed yet.
it("starts packaging without any installed package", () => {
  const checkout = mkdtempSync(path.join(tmpdir(), "kazusa-package-"));
  mkdirSync(path.join(checkout, "scripts"));
  for (const script of ["package.mjs", "build-plugin.mjs"])
    copyFileSync(
      path.join(ROOT, "scripts", script),
      path.join(checkout, "scripts", script),
    );
  const { stderr } = spawnSync(
    process.execPath,
    ["scripts/package.mjs", "nowhere"],
    { cwd: checkout, encoding: "utf8" },
  );
  expect(stderr).toContain("Unknown target nowhere");
});

describe("the plugin bundle", () => {
  afterAll(() => {
    rmSync(OUT, { recursive: true, force: true });
  });

  // Bundling the whole plugin: a second or two alone, several on a busy machine.
  it(
    "loads as the plugin, and finds its files where the source does",
    {
      timeout: 60_000,
    },
    async () => {
      const { outfile, rewritten } = await buildPlugin(ROOT, OUT);
      expect(rewritten.sort()).toEqual([
        "src/context-engine/skill-loader.ts",
        "src/repo-search/register.ts",
        "src/shared-dir.ts",
      ]);
      const bundle = readFileSync(outfile, "utf8");
      // Every file that finds its own place does it through the bundle's place.
      const places = [
        ...bundle.matchAll(/new URL\("([^"]+)", import\.meta\.url\)\.href/g),
      ].map(([, relative]) => relative);
      expect(places).toHaveLength(3);
      for (const relative of places)
        expect(
          existsSync(fileURLToPath(new URL(relative, pathToFileURL(outfile)))),
        ).toBe(true);
      // OpenClaw is the host's own, never a copy.
      expect(bundle).not.toMatch(/function definePluginEntry\b/);
      const { default: entry } = await import(pathToFileURL(outfile).href);
      expect(entry).toMatchObject({ id: "kazusa" });
      expect(typeof entry.register).toBe("function");
    },
  );
});

describe("a checkout's bundle at launch", () => {
  it("stays the source when nobody built one", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "kazusa-bundle-"));
    expect(await refreshBundle(root)).toBe("source");
    expect(existsSync(path.join(root, PLUGIN, "dist"))).toBe(false);
  });

  it("is removed when it can't be built again, so the source runs", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "kazusa-bundle-"));
    const dist = path.join(root, PLUGIN, "dist");
    mkdirSync(dist, { recursive: true });
    writeFileSync(path.join(dist, "index.js"), "old code");
    expect(await refreshBundle(root)).toBe("source");
    expect(existsSync(dist)).toBe(false);
  });
});
