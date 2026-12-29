import { existsSync } from "node:fs";
import path from "node:path";
import { AVATAR_TYPES } from "../characters/avatar.ts";
import { pictureBytes } from "../draw.ts";
import { readStickers } from "../stickers/stickers.ts";
import {
  commitOf,
  githubRepo,
  originOf,
  PLAY,
  worldGit,
} from "../world/repo.ts";
import type { BridgeDeps } from "./bridge.ts";

/** A file in the world on GitHub, at the creator's commit the world stands on. */
export interface WorldOnGitHub {
  readonly repo: string;
  readonly commit: string;
  readonly root: string;
}

/** The world's repository on GitHub and its commit; none off GitHub. */
export function worldOnGitHub(world: string): WorldOnGitHub | undefined {
  const git = worldGit(world);
  if (!git) return undefined;
  const origin = originOf(git);
  const repo = origin ? githubRepo(origin) : undefined;
  const commit = commitOf(git, PLAY) ?? commitOf(git, "HEAD");
  return repo && commit ? { repo, commit, root: world } : undefined;
}

/** A world file's public address, or none when it is outside the world. */
export function rawUrl(world: WorldOnGitHub, file: string): string | undefined {
  const relative = path.relative(world.root, file);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
    return undefined;
  const parts = relative.split(path.sep).map(encodeURIComponent).join("/");
  return `https://raw.githubusercontent.com/${world.repo}/${world.commit}/${parts}`;
}

/**
 * Characters' pictures as a platform shows them. Discord takes an avatar only
 * as an address anyone on the internet can fetch: the world's own file on
 * GitHub, looked up at most once a minute. One the creator never committed has
 * no address there, and shows nothing. A sticker is uploaded with its line.
 */
export function publicPictures(deps: {
  readonly world: string;
  readonly workspaceOf: (agentId: string) => string | undefined;
}): {
  readonly avatarOf: (agentId: string) => string | undefined;
  readonly stickerOf: BridgeDeps["stickerOf"];
} {
  let cached: { at: number; value: WorldOnGitHub | undefined } | undefined;
  const github = () => {
    if (!cached || Date.now() - cached.at > 60_000)
      cached = { at: Date.now(), value: worldOnGitHub(deps.world) };
    return cached.value;
  };
  return {
    avatarOf: (agentId) => {
      const world = github();
      const workspace = deps.workspaceOf(agentId);
      if (!world || !workspace) return undefined;
      const file = AVATAR_TYPES.map(([ext]) =>
        path.join(workspace, `avatar.${ext}`),
      ).find((candidate) => existsSync(candidate));
      return file ? rawUrl(world, file) : undefined;
    },
    stickerOf: async (agentId, name) => {
      const workspace = deps.workspaceOf(agentId);
      const sticker = workspace && readStickers(workspace).stickers.get(name);
      const data = sticker && (await pictureBytes(sticker));
      return data
        ? { name: `${name}.${sticker.contentType.split("/")[1]}`, data }
        : undefined;
    },
  };
}
