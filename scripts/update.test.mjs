import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyPending,
  buildOf,
  check,
  clearOtherBuildCaches,
  installKind,
  kazusaVersion,
  refOf,
  replaceTree,
  stage,
  updatePaths,
} from "./update.mjs";

/** Writes `{ "a/b.txt": "text" }` under a new folder. */
function tree(
  files,
  root = mkdtempSync(path.join(tmpdir(), "kazusa-update-")),
) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}
const read = (root, file) =>
  existsSync(path.join(root, file))
    ? readFileSync(path.join(root, file), "utf8")
    : undefined;

describe("a container", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("is its own kind, with the version it was built with, and never updates itself", async () => {
    const root = tree({ VERSION: "0.11.0\n" });
    vi.stubEnv("KAZUSA_CONTAINER", "");
    expect(installKind(root)).toBe("source");
    vi.stubEnv("KAZUSA_CONTAINER", "1");
    vi.stubEnv("KAZUSA_SUPERVISED", "1");
    expect(installKind(root)).toBe("container");
    expect(kazusaVersion(root)).toBe("0.11.0");
    await expect(stage(root, "release")).rejects.toThrow(
      "whoever runs it updates it",
    );
    expect(existsSync(updatePaths(root).dir)).toBe(false);
  });

  it("is updated on its host's page, if that's a web address, and still not here", async () => {
    // Nothing here is about GitHub.
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    const root = tree({ VERSION: "0.11.0\n" });
    const page = "https://host.example/worlds/1?change=update";
    vi.stubEnv("KAZUSA_CONTAINER", "1");
    vi.stubEnv("KAZUSA_UPDATE_URL", ` ${page} `);
    expect(await check(root)).toMatchObject({ blocked: null, updateUrl: page });
    await expect(stage(root, "release")).rejects.toThrow("runs in a container");
    for (const url of [
      "",
      "javascript:alert(1)",
      "https:host.example",
      "https://",
    ]) {
      vi.stubEnv("KAZUSA_UPDATE_URL", url);
      expect(await check(root)).toMatchObject({
        blockedCode: "container",
        updateUrl: null,
      });
    }
    vi.stubEnv("KAZUSA_UPDATE_URL", page);
    vi.stubEnv("KAZUSA_CONTAINER", "");
    expect((await check(root)).updateUrl).toBeNull();
  });

  it("empties the frontend's caches another build filled, and keeps its own", () => {
    const next = "apps/web/.next";
    const root = tree({
      [`${next}/BUILD_ID`]: "new\n",
      [`${next}/cache/.kazusa-build`]: "old\n",
      [`${next}/cache/fetch-cache/page`]: "An older build's.",
      [`${next}/server/route-cache/.kazusa-build`]: "new\n",
      [`${next}/server/route-cache/page`]: "This build's.",
    });
    clearOtherBuildCaches(root);
    expect(read(root, `${next}/cache/fetch-cache/page`)).toBeUndefined();
    expect(read(root, `${next}/cache/.kazusa-build`)).toBe("new\n");
    expect(read(root, `${next}/server/route-cache/page`)).toBe("This build's.");
  });

  it("marks a cache nobody marked, as a host's new storage is", () => {
    const next = "apps/web/.next";
    const root = tree({
      [`${next}/BUILD_ID`]: "new\n",
      [`${next}/cache/left`]: "An unmarked build's.",
    });
    clearOtherBuildCaches(root);
    expect(read(root, `${next}/cache/left`)).toBeUndefined();
    expect(read(root, `${next}/cache/.kazusa-build`)).toBe("new\n");
    // No folder, nothing to mark.
    expect(existsSync(path.join(root, next, "server"))).toBe(false);
  });
});

describe("refOf", () => {
  it("takes the commit from a describe name, else the tag itself", () => {
    expect(refOf("0.1.3-2-gef08f9b")).toBe("ef08f9b");
    expect(refOf("0.1.3")).toBe("0.1.3");
    expect(refOf("v0.2.0-beta")).toBe("v0.2.0-beta");
  });
});

describe("buildOf", () => {
  it("is ready once the downloads are up, whatever the workflow says", () => {
    expect(buildOf(true, { status: "in_progress" })).toBe("ready");
  });

  it("is building while the release workflow hasn't finished", () => {
    expect(buildOf(false, { status: "queued", conclusion: null })).toBe(
      "building",
    );
    expect(buildOf(false, { status: "in_progress", conclusion: null })).toBe(
      "building",
    );
  });

  it("failed when the workflow didn't succeed, else the downloads are missing", () => {
    expect(buildOf(false, { status: "completed", conclusion: "failure" })).toBe(
      "failed",
    );
    expect(buildOf(false, { status: "completed", conclusion: "success" })).toBe(
      "missing",
    );
    expect(buildOf(false, undefined)).toBe("missing");
  });
});

describe("replaceTree", () => {
  it("replaces whole entries but keeps what only this copy has around the world", () => {
    const to = tree({
      "package.json": "old",
      "scripts/gone.mjs": "old",
      "apps/web/page.tsx": "old",
      "apps/kazusa/world/openclaw.json": "mine",
      "apps/kazusa/node_modules/x.js": "installed",
      ".env": "mine",
    });
    const from = tree({
      "package.json": "new",
      "scripts/dev.mjs": "new",
      "apps/web/page.tsx": "new",
      "apps/kazusa/world/openclaw.json": "template",
      "apps/kazusa/package.json": "new",
    });
    const trash = path.join(to, ".update/old-1");
    replaceTree(from, to, {
      keep: ["apps/kazusa/world"],
      within: ["apps", "apps/kazusa"],
      trash,
    });
    expect(read(to, "package.json")).toBe("new");
    expect(read(to, "scripts/dev.mjs")).toBe("new");
    expect(read(to, "scripts/gone.mjs")).toBeUndefined();
    expect(read(to, "apps/web/page.tsx")).toBe("new");
    expect(read(to, "apps/kazusa/package.json")).toBe("new");
    expect(read(to, "apps/kazusa/world/openclaw.json")).toBe("mine");
    expect(read(to, "apps/kazusa/node_modules/x.js")).toBe("installed");
    expect(read(to, ".env")).toBe("mine");
    expect(read(trash, "scripts/gone.mjs")).toBe("old");
  });

  it("puts everything back when a step fails", () => {
    const to = tree({ "a.txt": "old a", "b/c.txt": "old c" });
    const from = tree({ "a.txt": "new a", "b/c.txt": "new c" });
    // A file where the trash needs a folder makes the second move fail.
    const trash = path.join(to, ".update/old-1");
    tree({ b: "in the way" }, trash);
    expect(() => replaceTree(from, to, { trash })).toThrow();
    expect(read(to, "a.txt")).toBe("old a");
    expect(read(to, "b/c.txt")).toBe("old c");
    expect(read(from, "a.txt")).toBe("new a");
  });
});

describe("applyPending", () => {
  it("does nothing when nothing is staged", () => {
    expect(applyPending(tree({ "package.json": "{}" }))).toBeUndefined();
  });

  it("records a failure once, so the next start doesn't retry it", () => {
    const root = tree({ "package.json": "{}" });
    const paths = updatePaths(root);
    tree(
      {
        ".update/pending.json": JSON.stringify({
          kind: "packaged",
          to: "release",
          version: "0.2.0",
          dir: path.join(root, "missing/t"),
        }),
      },
      root,
    );
    expect(applyPending(root)).toEqual({
      ok: false,
      applied: false,
      version: "0.2.0",
      error: "The download is gone. Try updating again.",
    });
    expect(existsSync(paths.pending)).toBe(false);
    expect(JSON.parse(readFileSync(paths.failed, "utf8")).version).toBe(
      "0.2.0",
    );
  });

  it("swaps a packaged copy in, keeping the world, and clears an old failure", () => {
    const root = tree({
      VERSION: "0.1.3\n",
      "node_modules/a.js": "old",
      "apps/kazusa/world/AGENTS.md": "mine",
      ".update/failed.json": "{}",
    });
    const download = tree({
      "t/VERSION": "0.2.0\n",
      "t/node_modules/a.js": "new",
      "t/node/node": "binary",
    });
    tree(
      {
        ".update/pending.json": JSON.stringify({
          kind: "packaged",
          to: "release",
          version: "0.2.0",
          dir: path.join(download, "t"),
        }),
      },
      root,
    );
    expect(applyPending(root)).toEqual({ ok: true, version: "0.2.0" });
    expect(read(root, "VERSION")).toBe("0.2.0\n");
    expect(read(root, "node_modules/a.js")).toBe("new");
    expect(read(root, "node/node")).toBe("binary");
    expect(read(root, "apps/kazusa/world/AGENTS.md")).toBe("mine");
    expect(existsSync(updatePaths(root).failed)).toBe(false);
    // The download's folder goes once it's applied.
    expect(existsSync(download)).toBe(false);
  });

  it("removes a checkout's plugin bundle before it moves to another version", () => {
    const root = tree({ "package.json": "{}", "a.txt": "old" });
    const git = (...args) =>
      execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
    git("init", "--quiet", "-b", "main");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-qam",
      "x",
      "--allow-empty",
    );
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "old");
    writeFileSync(path.join(root, "a.txt"), "new");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "new");
    const commit = git("rev-parse", "HEAD~1");
    // Ignored, so git leaves it: built for the version being left.
    tree({ "apps/kazusa/plugins/kazusa/dist/index.js": "bundle" }, root);
    tree(
      {
        ".update/pending.json": JSON.stringify({
          kind: "git",
          to: "release",
          version: "0.1.0",
          commit,
        }),
      },
      root,
    );
    writeFileSync(path.join(root, ".git/info/exclude"), ".update/\ndist/\n");
    expect(applyPending(root)).toEqual({ ok: true, version: "0.1.0" });
    expect(read(root, "a.txt")).toBe("old");
    expect(existsSync(path.join(root, "apps/kazusa/plugins/kazusa/dist"))).toBe(
      false,
    );
  });

  it("keeps an update whose install failed, and leaves the install for next start", () => {
    const root = tree({ "package.json": "{}", VERSION: "0.1.3\n" });
    // No lockfile, so `npm ci` fails at once.
    const download = tree({ "t/package.json": '{"name":"new"}' });
    tree(
      {
        ".update/pending.json": JSON.stringify({
          kind: "source",
          to: "release",
          version: "0.2.0",
          dir: path.join(download, "t"),
        }),
      },
      root,
    );
    expect(applyPending(root)).toMatchObject({
      ok: false,
      applied: true,
      version: "0.2.0",
    });
    expect(read(root, "package.json")).toBe('{"name":"new"}');
    expect(read(root, "VERSION")).toBe("0.2.0\n");
    expect(existsSync(updatePaths(root).reinstall)).toBe(true);
    expect(existsSync(updatePaths(root).failed)).toBe(false);
  });
});
