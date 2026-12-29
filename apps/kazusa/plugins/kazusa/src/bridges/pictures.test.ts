import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { publicPictures } from "./pictures.ts";

const worlds: string[] = [];
afterEach(() => {
  for (const world of worlds.splice(0))
    rmSync(world, { recursive: true, force: true });
});

/** A world cloned from GitHub, holding `files`. */
function worldWith(files: readonly string[]) {
  const world = mkdtempSync(path.join(tmpdir(), "kazusa-pictures-"));
  worlds.push(world);
  for (const file of files) {
    mkdirSync(path.dirname(path.join(world, file)), { recursive: true });
    writeFileSync(path.join(world, file), "picture");
  }
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@localhost", ...args],
      { cwd: world, encoding: "utf8" },
    ).trim();
  git("init", "-q", "-b", "play");
  git("remote", "add", "origin", "https://github.com/someone/world.git");
  git("add", "-A");
  git("commit", "-q", "-m", "World");
  return {
    base: `https://raw.githubusercontent.com/someone/world/${git("rev-parse", "HEAD")}`,
    pictures: publicPictures({
      world,
      workspaceOf: (agentId) => path.join(world, "workspaces", agentId),
    }),
  };
}

describe("publicPictures", () => {
  it("shows someone's own avatar, whether or not they have stickers", () => {
    const { base, pictures } = worldWith([
      "workspaces/sensei/avatar.webp",
      "workspaces/hina/avatar.png",
      "workspaces/hina/stickers/happy.webp",
      "workspaces/nobody/MEMORY.md",
    ]);
    expect(pictures.avatarOf("sensei")).toBe(
      `${base}/workspaces/sensei/avatar.webp`,
    );
    expect(pictures.avatarOf("hina")).toBe(
      `${base}/workspaces/hina/avatar.png`,
    );
    expect(pictures.avatarOf("nobody")).toBeUndefined();
  });

  it("reads a sticker by its name", async () => {
    const { pictures } = worldWith(["workspaces/hina/stickers/happy.webp"]);
    expect(await pictures.stickerOf("hina", "happy")).toEqual({
      name: "happy.webp",
      data: Buffer.from("picture"),
    });
    expect(await pictures.stickerOf("hina", "angry")).toBeUndefined();
  });
});
