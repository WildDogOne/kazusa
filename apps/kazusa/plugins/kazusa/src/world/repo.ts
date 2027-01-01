import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import path from "node:path";
import {
  findGit,
  plainGit,
  repoGit,
  streamGit,
  text,
  withConfig,
  type Git,
  type GitBinary,
  type GitProgress,
} from "./git.ts";
import { checkReleased } from "./release-files.ts";
import { compareVersions, kazusaRelease } from "./versions.ts";

/**
 * The live world is a plain git clone of its creator's repository (the kazusa
 * skill's `references/worlds.md` §4.5): `play` points at the creator's commit
 * the world stands on, and the game is the uncommitted changes on top. A
 * release is a version tag. Nothing of Kazusa's sits beside git's own pieces
 * but the saves an update makes (`refs/saves/*`).
 */
export const PLAY = "play";

/** Where a world started from scratch comes from. */
export const STARTER_ORIGIN =
  "https://github.com/f1yingbanana/kazusa-new-world.git";
/** A release is a tag named for its version: `v0.4.0` or `0.4.0`. */
export const RELEASE_TAG = /^v?\d+(\.\d+)*$/;

// ------------------------------------------------------------- the clone

/** Every world repository's own settings (worlds.md §4.5). */
const CONFIG: readonly (readonly [string, string])[] = [
  ["core.autocrlf", "false"],
  ["core.longpaths", "true"],
  ["core.quotePath", "false"],
  ["fetch.fsckObjects", "true"],
  // Git's own clean-up copies every save into a new pack, on a disk that may
  // not have the room, and packs replaced autosaves so they can't be freed
  // (`freeReplacedSaves`).
  ["maintenance.auto", "false"],
  ["commit.gpgSign", "false"],
  ["tag.gpgSign", "false"],
  ["user.name", "Kazusa"],
  ["user.email", "kazusa@localhost"],
];
/**
 * What the clone tracks: the creator's files. `openclaw.json` (this machine's
 * config) and `.state/` (databases) are local; a save adds them explicitly.
 */
const EXCLUDE = `# Written when the world was cloned.
/*
!/package.json
!/shared/
!/workspaces/
# The system agent's copy of the app's own skills, rewritten at every start.
/workspaces/*/.agents
.DS_Store
*.tmp
`;
/** What a world is made of: the creator's files, and the game's on top. */
export const WORLD_FILES = ["package.json", "shared", "workspaces"] as const;
// No delta between SQLite versions exists to find (worlds.md §4.6).
const ATTRIBUTES = "*.sqlite binary -delta\n";

/** Kazusa's root, from the live world's folder (`apps/kazusa/world`). */
const kazusaRoot = (world: string) => path.resolve(world, "..", "..", "..");

/**
 * Whether `world` is a clone of its creator's repository, as setup makes every
 * world. An older Kazusa's world isn't, and doesn't run (worlds.md §3). Reads
 * the config file, so it needs no git.
 */
export function isClone(world: string): boolean {
  try {
    return /^\[remote "origin"\]/m.test(
      readFileSync(path.join(world, ".git/config"), "utf8"),
    );
  } catch {
    return false;
  }
}

/** Git holds one for moments, so an older one is from a crash or a power cut. */
const STALE_LOCK_MS = 10 * 60_000;

/**
 * Deletes the locks a stopped git left in the world's repository, each of which
 * would refuse whatever it names for good.
 */
export function clearStaleLocks(world: string): void {
  const root = path.join(world, ".git");
  const walk = (dir: string) => {
    let entries: Dirent[] = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      // A git at work deletes folders it empties.
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (full !== path.join(root, "objects")) walk(full);
      } else if (entry.name.endsWith(".lock"))
        try {
          if (Date.now() - statSync(full).mtimeMs > STALE_LOCK_MS) rmSync(full);
        } catch {
          // Gone by now, or in use.
        }
    }
  };
  walk(root);
}

/**
 * Git pinned to the live world's repository, without locks nobody holds;
 * undefined without git or a repository.
 */
export function worldGit(world: string): Git | undefined {
  if (!existsSync(path.join(world, ".git"))) return undefined;
  const bin = findGit(kazusaRoot(world));
  if (!bin) return undefined;
  const git = repoGit(bin, world);
  try {
    git(["rev-parse", "--git-dir"]);
    clearStaleLocks(world);
    return git;
  } catch {
    return undefined;
  }
}

/** Every world repository's own settings, and what it tracks. */
function configure(git: Git, dir: string): void {
  for (const [key, value] of CONFIG) git(["config", key, value]);
  mkdirSync(path.join(dir, ".git/info"), { recursive: true });
  writeFileSync(path.join(dir, ".git/info/exclude"), EXCLUDE);
  writeFileSync(path.join(dir, ".git/info/attributes"), ATTRIBUTES);
}

/** A repository in the folder `dir`, from `url`, with nothing committed. */
export function initWorld(bin: GitBinary, dir: string, url: string): Git {
  execFileSync(bin.binary, ["init", "--quiet"], { cwd: dir, env: bin.env });
  const git = repoGit(bin, dir);
  git(["symbolic-ref", "HEAD", `refs/heads/${PLAY}`]);
  configure(git, dir);
  git(["remote", "add", "origin", url]);
  return git;
}

/**
 * Setup's download: `url` cloned at `tag` (its newest release) into `into`,
 * `play` at that commit, with every world repository's settings. Nothing else
 * comes down: later releases arrive only through `fetchInto`.
 */
export async function cloneRelease(
  bin: GitBinary,
  url: string,
  tag: string | undefined,
  into: string,
  onProgress?: (progress: GitProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  await streamGit(
    bin,
    [
      "-c",
      "http.lowSpeedLimit=1000",
      "-c",
      "http.lowSpeedTime=60",
      "clone",
      "--progress",
      // The release and its history only: no branch, no other tag, nothing
      // the creator hasn't released.
      "--single-branch",
      "--no-tags",
      ...CONFIG.flatMap(([key, value]) => ["-c", `${key}=${value}`]),
      ...(tag ? ["--branch", tag] : []),
      url,
      path.basename(into),
    ],
    { cwd: path.dirname(into), onProgress, signal },
  );
  const git = repoGit(bin, into);
  git(["checkout", "--quiet", "-B", PLAY]);
  configure(git, into);
}

/**
 * Turns a bundled world folder into a git clone of `url` on `play`, with zero
 * network access, so dev/saves/updates work identically to remote clones.
 */
export function initBundledClone(
  bin: GitBinary,
  sourceDir: string,
  url: string,
  into: string,
): void {
  cpSync(sourceDir, into, { recursive: true });
  const git = initWorld(bin, into, url);
  git(["add", "-A"]);
  git(["commit", "--quiet", "-m", "Initial world"]);
}

/**
 * Downloads one tag or commit of `url` into the world as the ref `to`, and
 * nothing else, with a minimum speed so a stalled download fails. Nothing in
 * the world changes.
 */
export function fetchInto(
  bin: GitBinary,
  world: string,
  source: { readonly url: string; readonly from: string; readonly to: string },
  onProgress?: (progress: GitProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  return streamGit(
    bin,
    [
      "-c",
      "http.lowSpeedLimit=1000",
      "-c",
      "http.lowSpeedTime=60",
      "fetch",
      "--progress",
      // For worlds made before `CONFIG` said so.
      "--no-auto-maintenance",
      "--no-tags",
      source.url,
      `+${source.from}:${source.to}`,
    ],
    { cwd: world, repo: world, onProgress, signal },
  );
}

/** Where a registry's version waits until its files are checked. */
const INCOMING = "refs/kazusa/incoming";

/**
 * What a world leaves behind when it goes on from a published version: its
 * creator's own commits and version tags, which git would clear away.
 */
export const OWN = "refs/kazusa/own/";

/**
 * The versions a registry gave this world, by tag. For a registry's world these
 * alone count: its creator may make tags of any name.
 */
export const RELEASED = "refs/kazusa/released/";

/** Keeps what a tag names under `OWN`, by its ID too: one may be there. */
export function keepTag(git: Git, tag: string): void {
  const id = text(git, ["rev-parse", `refs/tags/${tag}`]);
  git(["update-ref", `${OWN}tags/${tag}/${id}`, id]);
}

/** Tags a version, and keeps another tag of its name. */
export function tagRelease(git: Git, tag: string, commit: string): void {
  const ref = `refs/tags/${tag}`;
  let named: string | undefined;
  try {
    // As git finds it: on a Mac, V1.2.0 and v1.2.0 are one file.
    named = text(git, ["rev-parse", "--verify", "--quiet", ref]);
  } catch {
    // No tag of that name.
  }
  if (named && named !== commit) keepTag(git, tag);
  // Both or neither, or trying again would take it for tagged.
  git(["update-ref", "--stdin"], {
    input: `update ${RELEASED}${tag} ${commit}\nupdate ${ref} ${commit}\n`,
  });
}

/**
 * Downloads the exact commit a registry says is version `tag` of its world. The
 * commit's ID is made from its files, so nobody who can write to `url` can put
 * others in their place, and it gets its tag once `checkReleased` takes all of
 * them.
 */
export async function fetchReleased(
  bin: GitBinary,
  world: string,
  release: {
    readonly url: string;
    readonly commit: string;
    readonly tag: string;
  },
  onProgress?: (progress: GitProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  const git = repoGit(bin, world);
  await fetchInto(
    // So it can't lead to what runs on this machine or beside it.
    withConfig(bin, { [`http.${release.url}.followRedirects`]: "false" }),
    world,
    { url: release.url, from: release.commit, to: INCOMING },
    onProgress,
    signal,
  );
  try {
    checkReleased(git, release.commit);
    tagRelease(git, release.tag, release.commit);
  } finally {
    git(["update-ref", "-d", INCOMING]);
  }
}

// -------------------------------------------------------------- releases

/** The commit `ref` names, or undefined when there's none. */
export function commitOf(git: Git, ref: string): string | undefined {
  try {
    return text(git, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    return undefined;
  }
}

/** Whether `ancestor` is in `of`'s history (or is it). */
export function contains(git: Git, of: string, ancestor: string): boolean {
  try {
    git(["merge-base", "--is-ancestor", ancestor, of]);
    return true;
  } catch {
    return false;
  }
}

/** What the world's git config says under `key`. */
function setting(git: Git, key: string): string | undefined {
  try {
    return text(git, ["config", key]) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where the world comes from: its `origin` as setup wrote it, whatever git on
 * this machine is told to use in its place.
 */
export const originOf = (git: Git): string | undefined =>
  setting(git, "remote.origin.url");

/** The public repository a world was in before it was published from here. */
export const movedFrom = (git: Git): string | undefined =>
  setting(git, "kazusa.published.from");

export const setMovedFrom = (git: Git, address: string): void => {
  git(["config", "kazusa.published.from", address]);
};

/** A world at a registry, as git's config here keeps it. */
export interface RegistryEntry {
  /** The registry's address (`https://example.com`). */
  readonly registry: string;
  /** The world's ID there, which never changes. */
  readonly world: string;
  /** The address of its page there, once it has been installed or published. */
  readonly page?: string;
}

/**
 * What the world was `installed` from, or is `published` as, at a registry, or
 * what a repository's is `sending` to one: until that's out, its updates still
 * come from the repository; undefined when at none.
 */
export function registryEntry(
  git: Git,
  as: "installed" | "published" | "sending",
): RegistryEntry | undefined {
  const read = (key: string) => setting(git, `kazusa.${as}.${key}`);
  const registry = read("registry");
  if (!registry) return undefined;
  const world = read("world");
  // Going on without it would skip what a registry's world is checked for.
  if (!world) throw new Error("This world's record of its registry is broken.");
  return { registry, world, page: read("page") };
}

/** Which of a registry's worlds this is: the one it goes to, or came from. */
export const registeredAs = (git: Git): RegistryEntry | undefined =>
  registryEntry(git, "published") ?? registryEntry(git, "installed");

export function setRegistryEntry(
  git: Git,
  as: "installed" | "published" | "sending",
  entry: RegistryEntry,
): void {
  git(["config", `kazusa.${as}.page`, entry.page ?? ""]);
  git(["config", `kazusa.${as}.world`, entry.world]);
  // Last, since without it there's no entry.
  git(["config", `kazusa.${as}.registry`, entry.registry]);
}

/**
 * The page where a registry this copy asks explains the code and skills of
 * `commit`, so people are told of them rather than warned.
 */
export const explainedAt = (git: Git, commit: string): string | undefined =>
  setting(git, `kazusa.${commit}.explained`);

/** Keeps what the registry says of `commit` now: it may take a page back. */
export function setExplained(
  git: Git,
  commit: string,
  page: string | null | undefined,
): void {
  if (explainedAt(git, commit) === (page ?? undefined)) return;
  const key = `kazusa.${commit}.explained`;
  git(page ? ["config", key, page] : ["config", "--unset-all", key]);
}

/** `owner/name` of a repository on GitHub. */
export const githubRepo = (url: string): string | undefined =>
  /^(?:[a-z+]+:\/\/)?(?:[^/@]+@)?(?:www\.)?github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(
    url,
  )?.[1];

/** A release's page on GitHub, for its notes in full; null off GitHub. */
export function releasePage(url: string, tag: string): string | null {
  const repo = githubRepo(url);
  return repo
    ? `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`
    : null;
}

/** A version tag and the commit it names. */
export interface Release {
  readonly tag: string;
  readonly version: string;
  readonly commit: string;
}

/** A release downloaded into the world: with its notes (the tag's message). */
export interface DownloadedRelease extends Release {
  readonly notes: string | null;
  readonly date: string | null;
  /** Its page on GitHub; null off GitHub. */
  readonly url: string | null;
}

const newest = <T extends { readonly tag: string }>(
  releases: Iterable<T>,
): T | undefined =>
  [...releases].sort((a, b) => compareVersions(b.tag, a.tag))[0];

/** The releases on a remote, by `ls-remote`: nothing downloaded. */
function remoteReleases(bin: GitBinary, url: string): Release[] {
  const tags = new Map<string, { tag: string; commit: string }>();
  for (const line of text(plainGit(bin), ["ls-remote", "--tags", url]).split(
    "\n",
  )) {
    const [sha, ref] = line.split("\t");
    const match = /^refs\/tags\/(.+?)(\^\{\})?$/.exec(ref ?? "");
    if (!sha || !match || !RELEASE_TAG.test(match[1])) continue;
    const entry = tags.get(match[1]) ?? { tag: match[1], commit: sha };
    // An annotated tag's own id first, then the commit it names.
    if (match[2]) entry.commit = sha;
    tags.set(match[1], entry);
  }
  return [...tags.values()].map((release) => ({
    ...release,
    version: release.tag.replace(/^v/, ""),
  }));
}

/** The newest release on a remote, by `ls-remote`: nothing downloaded. */
export const newestRemoteRelease = (
  bin: GitBinary,
  url: string,
): Release | undefined => newest(remoteReleases(bin, url));

/**
 * What was released at `url`, the repository a world is from: the newest
 * version, there or tagged here, and the newest release the world goes on from.
 * Only one that's there holds nothing but what its creator meant to give out.
 */
export function releasedAt(
  bin: GitBinary,
  git: Git,
  url: string,
): { readonly version?: string; readonly release?: Release } {
  let there: Release[] = [];
  try {
    there = remoteReleases(bin, url);
  } catch {
    // It's gone, or can't be reached: what's tagged here says enough.
  }
  return {
    version: newest([...there, ...releasesHere(git)])?.version,
    release: newest(there.filter(({ commit }) => contains(git, PLAY, commit))),
  };
}

/** A repository's address for people, without anyone's sign-in in it. */
export function publicAddress(url: string): string | undefined {
  const address = URL.parse(url);
  // Some are signed in to by what comes after the address, too.
  if (address)
    address.username = address.password = address.search = address.hash = "";
  const repo = githubRepo(address?.href ?? url);
  if (repo) return `https://github.com/${repo}`;
  return address?.protocol === "https:" ? address.href : undefined;
}

/** Where a world from a repository went, as its creator's `package.json` says. */
export function movedTo(git: Git): string | undefined {
  try {
    const { kazusa } = JSON.parse(
      text(git, ["show", `${PLAY}:package.json`]),
    ) as { kazusa?: { movedTo?: unknown } };
    return typeof kazusa?.movedTo === "string" ? kazusa.movedTo : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Has a world from a repository go on from its page at a registry. It stays on
 * the version it's on, which counts as one of that registry's from now on. Its
 * creator's is published there, when that's where they were sending it.
 */
export function moveTo(
  git: Git,
  repository: string,
  entry: RegistryEntry,
): void {
  const version = versionOf(git);
  if (version)
    git(["update-ref", `${RELEASED}v${version}`, `refs/heads/${PLAY}`]);
  const sending = registryEntry(git, "sending");
  if (sending?.registry === entry.registry && sending.world === entry.world) {
    // Trying again, its origin may be the new one already.
    const from = movedFrom(git) ?? publicAddress(originOf(git) ?? "");
    if (from) setMovedFrom(git, from);
    setRegistryEntry(git, "published", entry);
  }
  git(["config", "remote.origin.url", repository]);
  setRegistryEntry(git, "installed", entry);
  // Last, since the move isn't finished while it's there (`newestRelease`).
  if (sending) git(["config", "--remove-section", "kazusa.sending"]);
}

/** Where the versions here are: a registry's, or a repository's tags. */
const releaseRefs = (git: Git): string =>
  registeredAs(git) ? RELEASED : "refs/tags/";

/** The versions here, or those `which` of git's `for-each-ref` leaves. */
export function releasesHere(git: Git, ...which: string[]): Release[] {
  const refs = releaseRefs(git);
  // An annotated tag's commit is `*objectname`; a lightweight one's, its own.
  const format = "--format=%(refname)%00%(objectname)%00%(*objectname)";
  return text(git, ["for-each-ref", format, ...which, refs])
    .split("\n")
    .map((line) => line.split("\0"))
    .map(([ref, own, named]) => ({
      tag: ref.slice(refs.length),
      version: ref.slice(refs.length).replace(/^v/, ""),
      commit: named || own,
    }))
    .filter(({ tag }) => RELEASE_TAG.test(tag));
}

/** The newest version the world goes on from, at its registry. */
export const lastRelease = (git: Git): Release | undefined =>
  newest(releasesHere(git, `--merged=${PLAY}`));

/**
 * Whether `release` is downloaded: its tag is here and names its commit. The
 * one test of it, for the check and for `world_update`.
 */
export const isDownloaded = (git: Git, release: Release): boolean =>
  commitOf(git, releaseRefs(git) + release.tag) === release.commit;

/** A downloaded release's notes and date, from its tag. */
function described(git: Git, release: Release): DownloadedRelease {
  let notes: string | null = null;
  let date: string | null = null;
  try {
    const [message, created] = text(git, [
      "tag",
      "--list",
      release.tag,
      "--format=%(contents)%00%(creatordate:iso-strict)",
    ]).split("\0");
    notes = message?.trim() || null;
    date = created?.trim() || null;
  } catch {
    // A tag without a message: no notes.
  }
  // A registry's world has its versions there, not on GitHub's pages.
  const origin = registeredAs(git) ? undefined : originOf(git);
  return {
    ...release,
    notes,
    date,
    url: origin ? releasePage(origin, release.tag) : null,
  };
}

/** The Kazusa a version here was published with, when it says. */
export function madeWithAt(git: Git, commit: string): string | undefined {
  try {
    const manifest = JSON.parse(
      text(git, ["show", `${commit}:package.json`]),
    ) as { kazusa?: { madeWith?: unknown } } | null;
    return kazusaRelease(manifest?.kazusa?.madeWith) ?? undefined;
  } catch {
    return undefined;
  }
}

/** The release `release` as downloaded here, with its notes. */
export function downloaded(
  git: Git,
  release: Release,
): DownloadedRelease | undefined {
  return isDownloaded(git, release) ? described(git, release) : undefined;
}

/**
 * The newest release downloaded (Settings → Updates → World) that the world
 * hasn't taken: the highest one here, unless `play` already has it.
 */
export function downloadedRelease(git: Git): DownloadedRelease | undefined {
  let release: Release | undefined;
  try {
    release = newest(releasesHere(git));
  } catch {
    return undefined;
  }
  const head = commitOf(git, PLAY);
  if (!release || (head && contains(git, head, release.commit)))
    return undefined;
  return described(git, release);
}

/** The world's version: the release `play` is on, if it's on one. */
export function versionOf(git: Git): string | undefined {
  try {
    if (registeredAs(git))
      return newest(releasesHere(git, `--points-at=${PLAY}`))?.version;
    const tag = text(git, ["describe", "--tags", "--exact-match", PLAY]);
    return RELEASE_TAG.test(tag) ? tag.replace(/^v/, "") : undefined;
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------------ play

/**
 * Moves `play` to `commit` with the index there, the files untouched: what
 * differs from it is the game again.
 */
export function standOn(git: Git, commit: string): void {
  git(["update-ref", `refs/heads/${PLAY}`, commit]);
  git(["read-tree", commit]);
  leaveSent(git);
}

/** Here while the world's files are still those being published. */
export const PUBLISHING = "refs/kazusa/publishing";
/**
 * The version last sent, until the registry's answer has come: the world's
 * files go on from it, whether or not it was taken.
 */
export const SENT = "refs/kazusa/sent";
/** The newest version `SENT` is on top of without what it changed. */
export const OVER = "refs/kazusa/over";

/**
 * For whatever puts other files in the world's place. They may lack what went
 * out, so nothing being published goes on, and the world goes on from no more
 * than `play` does.
 */
export function leaveSent(git: Git): void {
  for (const ref of [PUBLISHING, SENT, OVER]) git(["update-ref", "-d", ref]);
}
