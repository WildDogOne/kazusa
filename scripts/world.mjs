#!/usr/bin/env node
/**
 * The frontend's world commands, each run as its own process (`runScript`):
 *
 * - `list [given]`: the worlds `apps/kazusa/world-sources.json` offers, each
 *   peeked at for its `package.json` without downloading it, and the newest
 *   ones of the registries it names (`registry.mjs`). With the world a
 *   container was given, that one is `given` in the list, whichever of its
 *   addresses it was.
 * - `clone <id>`: setup's download of the picked world, its newest release cloned
 *   into `apps/kazusa/world/`. In place of an id, the address of a world's page
 *   at any registry, or an `https://` git URL, for a world nobody listed.
 * - `check`: whether the creator released something newer than the world stands
 *   on, nothing fetched.
 * - `download`: that release's tag fetched, once the player says so. The system
 *   agent's `world_update` merges it.
 * - `saves`: the game's saves, and the save or load under way, if any.
 * - `save [name]`, `save-before-update`, `load <ref>`: asks `scripts/dev.mjs`,
 *   which owns the Gateway, to stop it, save or load, and start it again
 *   (`src/world/saves.ts`). The save before an update goes in its own slot.
 * - `delete-save <ref>`: deletes a save, freeing what only it held.
 * - `publish-check`: what publishing the world would send, nothing sent.
 * - `publish [version] [commit] [current]`: publishes it, once its creator
 *   confirms on the registry's page that it names in its progress, and the code
 *   shown there comes in, a line on stdin. As `version`, or one worked out from
 *   what changed. Without what `commit` has, a version the world is behind,
 *   when they were warned of that one. Either may be empty. With `current`,
 *   characters go out with what they know now, playing included.
 *
 * `clone`, `download` and `publish` print git's progress as JSON lines
 * (`{"progress":{stage,percent}}`); every command ends with one JSON object,
 * whose `error` says why it failed. The git work itself is the plugin's
 * (`src/world/repo.ts`), which this imports as it is: Node runs TypeScript.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { findRegistry, isAddress, worldAt } from "./registry.mjs";
import { kazusaVersion } from "./update.mjs";
import { WorldPackageSchema } from "../packages/client/src/index.ts";
import {
  findGit,
  repoGit,
  streamGit,
  text,
} from "../apps/kazusa/plugins/kazusa/src/world/git.ts";
import { plainArt } from "../apps/kazusa/plugins/kazusa/src/world/plain-picture.ts";
import {
  blobId,
  commitRelease,
  contentsOf,
  goesOnFrom,
  includedIn,
  PublishError,
  pushRelease,
  readRelease,
  releaseManifest,
  releaseTitle,
  setTagsAside,
  signedIn,
  standOnPublished,
  startPublishing,
  startSending,
  storeRelease,
  withEarlier,
} from "../apps/kazusa/plugins/kazusa/src/world/publish.ts";
import {
  checkReleased,
  filesOf,
  overLimit,
} from "../apps/kazusa/plugins/kazusa/src/world/release-files.ts";
import {
  clearStaleLocks,
  cloneRelease,
  commitOf,
  contains,
  downloaded,
  downloadedRelease,
  fetchInto,
  fetchReleased,
  githubRepo,
  initBundledClone,
  initWorld,
  isClone,
  lastRelease,
  madeWithAt,
  movedFrom,
  movedTo,
  moveTo,
  newestRemoteRelease,
  originOf,
  PLAY,
  publicAddress,
  registeredAs,
  registryEntry,
  releasedAt,
  releasePage,
  SENT,
  setExplained,
  setMovedFrom,
  setRegistryEntry,
  STARTER_ORIGIN,
  versionOf,
} from "../apps/kazusa/plugins/kazusa/src/world/repo.ts";
import {
  deleteSave,
  isRunning,
  isUpdating,
  listSaves,
  readRequest,
  stageRequest,
} from "../apps/kazusa/plugins/kazusa/src/world/saves.ts";
import { dropStart } from "../apps/kazusa/plugins/kazusa/src/world/starts.ts";
import {
  compareVersions,
  kazusaRelease,
  newerKazusa,
  nextVersion,
} from "../apps/kazusa/plugins/kazusa/src/world/versions.ts";

const appDir = (root) =>
  process.env.KAZUSA_APP_DIR
    ? path.resolve(process.env.KAZUSA_APP_DIR)
    : path.join(root, "apps/kazusa");
/** Which worlds there are and where each lives, and the registries to ask. */
export const SOURCES = "apps/kazusa/world-sources.json";
export const WORLD = "apps/kazusa/world";
const STARTER_ID = "starter";

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** Bundled "Start from scratch" world directory when present in the app. */
function bundledStarter(root) {
  for (const candidate of [
    path.join(appDir(root), STARTER_ID),
    path.join(root, "apps/kazusa/starter"),
  ]) {
    if (existsSync(path.join(candidate, "package.json"))) return candidate;
  }
  return undefined;
}

const readSourcesFile = (root) => {
  const file = path.join(appDir(root), "world-sources.json");
  return existsSync(file) ? readJson(file) : {};
};

/** `[{ id, provider, url }]`: the worlds this copy offers. */
export const readSources = (root) => readSourcesFile(root).worlds ?? [];

const registryOrigins = (root) =>
  process.env.KAZUSA_REGISTRIES?.split(",").filter(Boolean) ??
  readSourcesFile(root).registries ??
  [];

/** Whether this copy asks the registry at `origin`. */
const isAsked = (root, origin) =>
  registryOrigins(root).some((one) => URL.parse(one)?.origin === origin);

/**
 * A world as the registry at `origin` has it. Any site can be a registry and
 * say that it explained what a world does, so only one this copy asks is
 * believed.
 */
const fromRegistry = (root, origin, world) => ({
  ...world,
  explained: isAsked(root, origin) ? world.explained : null,
  registry: origin,
});

/** The registries this copy asks that answer, in the order it names them. */
async function readRegistries(root, signal) {
  const found = await Promise.all(
    registryOrigins(root).map((origin) => findRegistry(origin, signal)),
  );
  return found.filter(Boolean);
}

/** The most registry worlds setup shows; the rest open by their address. */
const REGISTRY_CARDS = 4;

/** How long setup waits for the registries: it opens without them then. */
const REGISTRIES_MS = 5000;

/** A registry's version, as the release it is here. */
const releaseOf = ({ version, commit, madeWith, explained }) => ({
  tag: `v${version}`,
  version,
  commit,
  madeWith,
  explained,
});

function gitOrFail(root) {
  const bin = findGit(root);
  if (!bin) throw new Error("git isn't installed.");
  return bin;
}

/** The URL the live world was cloned from; undefined when it isn't a clone. */
function clonedFrom(bin, world) {
  return isClone(world) ? originOf(repoGit(bin, world)) : undefined;
}

/**
 * What a world says about itself, without downloading it: a shallow clone with
 * no file contents, from which only `package.json` (and the cover it names) is
 * read. About a second.
 */
async function peek(bin, url) {
  const scratch = mkdtempSync(path.join(tmpdir(), "kazusa-peek-"));
  try {
    const dir = path.join(scratch, "world");
    await streamGit(
      bin,
      [
        "clone",
        "--quiet",
        "--depth=1",
        "--filter=blob:none",
        "--no-checkout",
        url,
        dir,
      ],
      { cwd: scratch },
    );
    const git = repoGit(bin, dir);
    const pkg = JSON.parse(text(git, ["show", "HEAD:package.json"]));
    return {
      package: pkg,
      ...coverOf(pkg, (file) => git(["show", `HEAD:${file}`])),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * A world on disk: its `package.json`, and the cover that names, read only
 * where it resolves inside the world (a link can point anywhere).
 */
function readWorld(dir) {
  const pkg = readJson(path.join(dir, "package.json"));
  const root = realpathSync(dir);
  return {
    package: pkg,
    ...coverOf(pkg, (file) => {
      const real = realpathSync(path.join(dir, file));
      const inside = path.relative(root, real);
      if (inside.startsWith("..") || path.isAbsolute(inside))
        throw new Error(`${file} is outside the world.`);
      return readFileSync(real);
    }),
  };
}

/** An entry of the list, or why it can't be read. */
function listed(id, url, read) {
  try {
    return { id, url, ...read() };
  } catch (error) {
    return { id, url, error: error.message.trim() };
  }
}

/** Two URLs of one repository: `.git` and a trailing slash are optional. */
const sameRepo = (a, b) =>
  a.replace(/\/+$/, "").replace(/\.git$/, "") ===
  b.replace(/\/+$/, "").replace(/\.git$/, "");

const PICTURES = {
  ".avif": "image/avif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

/**
 * `{ cover }`: the picture a world's `kazusa.cover` names in its repository, as
 * a data URL, so a world shows itself before it's downloaded. Left out when it
 * isn't a picture inside the repository, can't be read, or passes 1 MB.
 */
function coverOf(pkg, read) {
  const file = pkg?.kazusa?.cover;
  if (typeof file !== "string") return {};
  const type = PICTURES[path.extname(file).toLowerCase()];
  const inside = path.posix.normalize(file);
  if (
    !type ||
    file.includes("\\") ||
    inside.startsWith("../") ||
    path.isAbsolute(inside)
  )
    return {};
  try {
    const bytes = read(inside);
    return bytes.length > 1 << 20
      ? {}
      : { cover: `data:${type};base64,${bytes.toString("base64")}` };
  } catch {
    return {};
  }
}

/** A registry's world as `listWorlds` gives it. */
const asListed = (world) => ({
  id: world.page,
  url: world.repository,
  downloaded: false,
  ...(world.cover ? { cover: world.cover } : {}),
  includes: world.includes,
  ...(world.explained ? { explained: world.explained } : {}),
  package: {
    name: world.id,
    displayName: world.name,
    description: world.description,
    kazusa: { madeWith: world.madeWith ?? undefined },
  },
});

/** The first worlds of each registry. */
async function listRegistryWorlds(root, signal) {
  const listed = await Promise.all(
    registryOrigins(root).map(async (origin) => {
      try {
        // Each on its own, so one that never answers holds up no other.
        const registry = await findRegistry(origin, signal);
        if (!registry) return [];
        // One is picked by its page, so that must be where this registry
        // answers, and not where a repository could be (`findRegistryWorld`).
        return (await registry.list())
          .filter(
            ({ page }) =>
              new URL(page).origin === registry.origin &&
              !page.endsWith(".git"),
          )
          .slice(0, REGISTRY_CARDS);
      } catch {
        // Setup still has the rest, and says what it can't reach if picked.
        return [];
      }
    }),
  );
  return listed.flat().map(asListed);
}

/** Whether a world from a registry (its git's entry) is the one at `address`. */
const isInstalled = (entry, address) =>
  isAddress(address) &&
  new URL(address).origin === entry.registry &&
  worldAt([{ id: entry.world, page: entry.page }], address) !== undefined;

/**
 * Every listed world with its `package.json`: the one cloned into `world/`
 * already reads its own, the rest are peeked at, all at once. One that can't be
 * reached says why instead. A registry's worlds come after, by what it says of
 * them, each going by its page's address. The one `given` names, by its id or
 * any of its addresses, says so (`given`) and is there even when it's not among
 * the first; when its registry can't be reached, none does.
 */
export async function listWorlds(root, given) {
  const bin = gitOrFail(root);
  const world = path.join(appDir(root), "world");
  const here = clonedFrom(bin, world);
  const sources = readSources(root);
  const within = AbortSignal.timeout(REGISTRIES_MS);
  const [remote, registered, found] = await Promise.all([
    Promise.all(
      sources.map(async ({ id, url }) => {
        try {
          return here === url
            ? { id, url, downloaded: true, ...readWorld(world) }
            : { id, url, downloaded: false, ...(await peek(bin, url)) };
        } catch (error) {
          return { id, url, error: error.message.trim() };
        }
      }),
    ),
    listRegistryWorlds(root, within),
    given && isAddress(given)
      ? findRegistryWorld(root, given, within).catch(() => undefined)
      : undefined,
  ]);
  // The world here, unless it's a listed one, goes by its page at the registry
  // it came from, or by its repository's URL.
  const isOwn =
    here && here !== STARTER_ORIGIN && !sources.some((s) => s.url === here);
  const entry = isOwn && registryEntry(repoGit(bin, world), "installed");
  const own = isOwn ? (entry?.page ?? here) : undefined;
  const isOwnGiven =
    given &&
    isOwn &&
    (sameRepo(here, given) || (entry && isInstalled(entry, given)));
  if (found && !isOwnGiven && !registered.some(({ id }) => id === found.page))
    registered.unshift(asListed(found));
  // One listed here that moved to a registry is there once.
  const moved = remote.flatMap(({ url, error, package: manifest }) => {
    const { repository } = manifest ?? {};
    return error ? [] : [url, repository?.url ?? repository];
  });
  remote.push(
    ...registered.filter(
      ({ id, url }) =>
        id !== own &&
        !moved.some((one) => typeof one === "string" && sameRepo(one, url)),
    ),
  );
  if (own)
    remote.push(
      listed(own, here, () => ({ downloaded: true, ...readWorld(world) })),
    );
  const starter = bundledStarter(root);
  if (starter && !sources.some((entry) => entry.id === STARTER_ID)) {
    remote.push(
      listed(STARTER_ID, STARTER_ORIGIN, () => ({
        downloaded: true,
        bundled: true,
        ...readWorld(
          here === STARTER_ORIGIN &&
            existsSync(path.join(world, "package.json"))
            ? world
            : starter,
        ),
      })),
    );
  }
  const running = kazusaVersion(root);
  /** The only one in a repository: it may hold several, each with its page. */
  const onlyIn = (repository) => {
    const all = remote.filter(
      ({ id, url }) => id !== own && sameRepo(url, repository),
    );
    return all.length === 1 ? all[0] : undefined;
  };
  const isAt = (address) => remote.find(({ id }) => sameRepo(id, address));
  const givenOne = !given
    ? undefined
    : isOwnGiven
      ? isAt(own)
      : found
        ? (isAt(found.page) ?? onlyIn(found.repository))
        : (isAt(given) ?? onlyIn(given));
  return remote.map((world) => ({
    ...world,
    ...(world === givenOne ? { given: true } : {}),
    newerKazusa:
      newerKazusa(world.package?.kazusa?.madeWith, running) ?? undefined,
  }));
}

/** The Kazusa the world here was made with, when it's newer than this one. */
export function newerKazusaOf(root) {
  const { kazusa } = readJson(path.join(appDir(root), "world/package.json"));
  return newerKazusa(kazusa?.madeWith, kazusaVersion(root));
}

/**
 * A world's parts with `.git` last: its origin is what marks a folder as that
 * world (`clonedFrom`), so one moved part by part counts only once whole.
 */
const gitLast = (parts) =>
  parts.toSorted((a, b) => Number(a === ".git") - Number(b === ".git"));

/**
 * Renames, waiting out a file another program holds for a moment: on Windows,
 * antivirus and the search indexer open what a clone just wrote. Across disks
 * (in a container, `world/` is a volume of its own) it copies into `staging`, a
 * folder on the target's disk that is no world's part, then renames, so what is
 * at the target is always whole, and only then removes the source.
 */
function move(from, to, staging) {
  for (let wait = 100; ; wait *= 2) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (error.code === "EXDEV") {
        rmSync(staging, { recursive: true, force: true });
        mkdirSync(staging, { recursive: true });
        const copying = path.join(staging, path.basename(to));
        cpSync(from, copying, { recursive: true, verbatimSymlinks: true });
        renameSync(copying, to);
        rmSync(staging, { recursive: true, force: true });
        rmSync(from, { recursive: true, force: true });
        return;
      }
      if (!["EPERM", "EACCES", "EBUSY"].includes(error.code) || wait > 6400)
        throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
}

/** What in `world/` is this machine's own, which no world brings or takes. */
const machines = (part) =>
  part === ".state" || part.startsWith("openclaw.json");

/** Where setup keeps a whole listed world it set back. */
const libraryOf = (root, id) => path.join(appDir(root), "library", id);

/** Where a copy across disks into `library/` is staged (`move`). */
const libraryStaging = (root) =>
  path.join(appDir(root), "library", ".world.copying");

/**
 * Refuses a clone at `dir` that isn't a Kazusa world, or that would bring this
 * machine's own config or state with it.
 */
function checkWorld(dir, url) {
  let pkg;
  try {
    pkg = readJson(path.join(dir, "package.json"));
  } catch {
    // None, or not JSON: said below.
  }
  if (!WorldPackageSchema.safeParse(pkg).success)
    throw new Error(
      `${url} isn't a Kazusa world: its package.json doesn't describe one.`,
    );
  const local = readdirSync(dir).find(machines);
  if (local)
    throw new Error(
      `${url} can't be installed: it carries ${local}, which is this machine's own.`,
    );
}

/**
 * The world whose page is at `address`, when a registry is there: any site can
 * be one. Undefined for a site that isn't, whose address is a repository's.
 */
async function findRegistryWorld(root, address, signal) {
  const { origin } = new URL(address);
  const registry = await findRegistry(origin, signal);
  if (!registry) {
    // Taken for a repository, its files wouldn't be checked.
    if (isAsked(root, origin))
      throw new Error(`Couldn't reach ${new URL(origin).host}.`);
    return undefined;
  }
  const world = await registry.at(address);
  // Its host may hold repositories too.
  if (!world && address.endsWith(".git")) return undefined;
  if (!world) throw new Error("That world isn't available.");
  return fromRegistry(root, registry.origin, world);
}

/**
 * A registry's world in `into`: exactly the commit it names, its files checked
 * before any of them is written out.
 */
async function cloneRegistryWorld(bin, world, into, report, signal) {
  mkdirSync(into);
  const git = initWorld(bin, into, world.repository);
  const release = releaseOf(world);
  setExplained(git, release.commit, release.explained);
  await fetchReleased(
    bin,
    into,
    { url: world.repository, ...release },
    report,
    signal,
  );
  git(["checkout", "--quiet", "-B", PLAY, release.commit]);
  setRegistryEntry(git, "installed", {
    registry: world.registry,
    world: world.id,
    page: world.page,
  });
}

/**
 * Setup's download: the picked world cloned at its newest release into
 * `world/`, branch `play` at that commit. Cloned in `library/` and moved in
 * whole, so a failed clone leaves nothing (`library/` and `world/` are all a
 * container on a read-only image can write to; see `Dockerfile`). It replaces
 * all that is in `world/` but what this machine keeps there (`.state/`, the
 * Gateway's token), so an install cut short is finished by the next. A world
 * already set up is never replaced; another pick that wasn't is. An address
 * clones a world nobody listed, by its page at a registry or its git URL, or
 * the listed one it names. A listed one it replaces goes to `library/`, and
 * moves in from there when it's picked again. Returns the id the world is
 * listed by. What a registry says of it is reported as soon as it does
 * (`world`, with the id it was picked by).
 */
export async function cloneWorld(root, picked, report, signal) {
  const bin = gitOrFail(root);
  const world = path.join(appDir(root), "world");
  const sources = readSources(root);
  const id =
    sources.find((entry) => entry.id === picked || sameRepo(entry.url, picked))
      ?.id ?? (sameRepo(picked, STARTER_ORIGIN) ? STARTER_ID : picked);
  const starter = id === STARTER_ID ? bundledStarter(root) : undefined;
  const listing = sources.find((entry) => entry.id === id);
  if (!starter && !listing && !isAddress(id))
    throw new Error(`No world ${id} is listed.`);
  /** What the world here is listed by, when `id` is only its repository. */
  const here = () =>
    listing
      ? id
      : (registryEntry(repoGit(bin, world), "installed")?.page ?? id);
  if (!starter && clonedFrom(bin, world) === (listing?.url ?? id))
    return here();
  const registered =
    starter || listing ? undefined : await findRegistryWorld(root, id, signal);
  if (registered)
    report?.({
      stage: "preparing",
      percent: 0,
      world: {
        id: picked,
        page: registered.page,
        title: registered.name,
        description: registered.description,
        ...(registered.cover ? { cover: registered.cover } : {}),
      },
    });
  const source = registered
    ? { id: registered.page, url: registered.repository }
    : (listing ?? { id, url: id });
  if (!starter && clonedFrom(bin, world) === source.url) {
    const entry = registered && registryEntry(repoGit(bin, world), "installed");
    // A repository may hold other worlds, or have been cloned unchecked.
    if (
      !registered ||
      (entry?.registry === registered.registry && entry.world === registered.id)
    ) {
      if (registered)
        setExplained(
          repoGit(bin, world),
          registered.commit,
          registered.explained,
        );
      return here();
    }
  }
  if (starter && clonedFrom(bin, world) === STARTER_ORIGIN) return id;
  if (existsSync(path.join(world, "openclaw.json")))
    throw new Error("A world is set up already.");
  const partial = path.join(appDir(root), "library", ".world.cloning");
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(path.dirname(partial), { recursive: true });
  try {
    if (starter) {
      initBundledClone(bin, starter, STARTER_ORIGIN, partial);
    } else if (registered) {
      await cloneRegistryWorld(bin, registered, partial, report, signal);
      checkWorld(partial, registered.page);
    } else if (listing && clonedFrom(bin, libraryOf(root, id)) === source.url) {
      move(libraryOf(root, id), partial, libraryStaging(root));
    } else {
      const release = newestRemoteRelease(bin, source.url);
      await cloneRelease(
        bin,
        source.url,
        release?.tag,
        partial,
        report,
        signal,
      );
      checkWorld(partial, source.url);
    }
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
  // Another page may have set a world up while this one downloaded.
  if (existsSync(path.join(world, "openclaw.json"))) {
    rmSync(partial, { recursive: true, force: true });
    throw new Error("A world is set up already.");
  }
  mkdirSync(world, { recursive: true });
  const parts = readdirSync(world).filter((part) => !machines(part));
  // A listed world picked before, never set up, goes back to the library
  // whole; only this machine's config and state stay. A shelf without its
  // `.git` is one a stop cut short: the rest joins it. A part already there
  // is whole (`move`), so what is left of it here is only what a stop kept
  // from being removed, and never replaces it.
  const before = clonedFrom(bin, world);
  const shelf = sources.find((entry) => entry.url === before);
  if (shelf && clonedFrom(bin, libraryOf(root, shelf.id)) !== shelf.url) {
    const into = libraryOf(root, shelf.id);
    mkdirSync(into, { recursive: true });
    for (const part of gitLast(parts))
      if (!existsSync(path.join(into, part)))
        move(
          path.join(world, part),
          path.join(into, part),
          libraryStaging(root),
        );
  }
  for (const part of parts)
    rmSync(path.join(world, part), { recursive: true, force: true });
  // `.state/` is no world's part (`checkWorld`), and on `world/`'s disk.
  const staging = path.join(world, ".state", "copying");
  for (const part of gitLast(readdirSync(partial)))
    move(path.join(partial, part), path.join(world, part), staging);
  rmSync(partial, { recursive: true, force: true });
  return source.id;
}

/** Every file of a commit, `path → { sha, size }`, from GitHub's API. */
async function githubTree(repo, commit) {
  const response = await fetch(
    `https://api.github.com/repos/${repo}/git/trees/${commit}?recursive=1`,
    {
      headers: { "User-Agent": "kazusa-world-check" },
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (!response.ok)
    throw new Error(`GitHub answered ${response.status} for ${commit}.`);
  const tree = await response.json();
  if (tree.truncated) throw new Error(`${commit} has too many files to list.`);
  return new Map(
    tree.tree
      .filter((entry) => entry.type === "blob")
      .map((entry) => [entry.path, { sha: entry.sha, size: entry.size ?? 0 }]),
  );
}

/**
 * Roughly what downloading `to` costs from `from`: every file `to` has that
 * `from` lacks, by content. Commits between the two can add a little more.
 */
export function downloadSize(from, to) {
  const had = new Set([...from.values()].map(({ sha }) => sha));
  let size = 0;
  for (const { sha, size: bytes } of to.values())
    if (!had.has(sha)) {
      had.add(sha);
      size += bytes;
    }
  return size;
}

/**
 * The newest version of a registry's world: the one it lists, if any, or one
 * here on top of it. That one waits for approval, and its creator's machines
 * know of it. Elsewhere, one that's no longer listed was taken back.
 */
function newestKnown(git, listed) {
  const here = downloadedRelease(git);
  if (!listed) return here;
  const isWaiting =
    here &&
    registryEntry(git, "published") &&
    here.commit !== listed.commit &&
    contains(git, here.commit, listed.commit);
  return isWaiting ? here : listed;
}

/**
 * The page a world from a repository moved to, once its creator said so in a
 * release this one took, or is the creator's own and out: the answer to its
 * upload may never have come. Until it can be started there, updates go on as
 * before.
 */
async function findMoved(root, git) {
  const sending = registryEntry(git, "sending");
  if (sending) {
    const registry = await findRegistry(sending.registry);
    const world = await registry?.world(sending.world).catch(() => undefined);
    if (world) return fromRegistry(root, sending.registry, world);
  }
  const address = movedTo(git);
  if (!address || !isAddress(address)) return undefined;
  return findRegistryWorld(root, address).catch(() => undefined);
}

/** The newest release of the live world: its registry's word, or its tags. */
async function newestRelease(root, bin, git, url) {
  const entry = registeredAs(git);
  if (!entry || registryEntry(git, "sending")) {
    const moved = await findMoved(root, git);
    if (moved)
      return {
        url: moved.repository,
        registered: true,
        moved,
        ...releaseOf(moved),
      };
  }
  if (!entry) return newestRemoteRelease(bin, url);
  const registry = await findRegistry(entry.registry);
  if (!registry) throw new Error(`Couldn't reach ${entry.registry}.`);
  const world = await registry.world(entry.world);
  const newest = newestKnown(git, world);
  if (world && newest === world)
    return {
      url: world.repository,
      registered: true,
      ...releaseOf(fromRegistry(root, registry.origin, world)),
    };
  return newest && { ...newest, registered: true };
}

/**
 * Whether the creator released something newer than the commit the world stands
 * on, nothing fetched: the newest release (`newestRelease`), new unless it's
 * `play`'s commit or in its history. Downloaded (its tag is here, as
 * `world_update` reads it): with its notes. Not downloaded: its size from
 * GitHub's file lists, display only, absent when GitHub can't say.
 */
export async function checkLiveWorld(root) {
  const world = path.join(root, WORLD);
  const bin = findGit(root);
  const url = bin && clonedFrom(bin, world);
  if (!url) return { checked: false };
  const git = repoGit(bin, world);
  const head = commitOf(git, PLAY);
  if (!head) return { checked: false };
  const current = { commit: head, version: versionOf(git) ?? null };
  const release = await newestRelease(root, bin, git, url);
  if (!release) return { checked: true, current, latest: null, newer: false };
  try {
    // It may be here already, from before anybody explained it.
    setExplained(git, release.commit, release.explained);
  } catch {
    // Git's config is locked for now. The next check says it again.
  }
  // Newer by version when the world stands on one: a release tag moved to
  // another commit (a re-release, a local dry run) is not a new version, and
  // couldn't be fetched over the tag here anyway.
  const newer =
    release.commit !== head &&
    !(commitOf(git, release.commit) && contains(git, head, release.commit)) &&
    (!current.version || compareVersions(release.version, current.version) > 0);
  const latest = {
    commit: release.commit,
    version: release.version,
    // A registry's world has its versions there, not on GitHub's pages.
    url: release.registered ? null : releasePage(url, release.tag),
    madeWith: release.madeWith ?? undefined,
  };
  if (!newer) return { checked: true, current, latest, newer: false };
  // Of one that moved, downloading again is what finishes the move.
  const here = !release.moved && downloaded(git, release);
  if (here)
    return {
      checked: true,
      current,
      latest: {
        ...latest,
        madeWith: madeWithAt(git, release.commit),
        notes: here.notes,
        date: here.date,
      },
      newer: true,
      downloaded: true,
    };
  let size;
  const github = githubRepo(url);
  if (github)
    try {
      const [from, to] = await Promise.all([
        githubTree(github, head).catch(() => new Map()),
        githubTree(github, release.commit),
      ]);
      size = downloadSize(from, to);
    } catch {
      // Shown without its size.
    }
  return {
    checked: true,
    current,
    latest,
    newer: true,
    downloaded: false,
    ...(size === undefined ? {} : { size }),
  };
}

/** Downloads the newest release, once the player says so. */
export async function downloadLiveWorld(root, report) {
  const world = path.join(root, WORLD);
  const bin = gitOrFail(root);
  const url = clonedFrom(bin, world);
  if (!url) throw new Error("This world isn't a clone, so it can't download.");
  const git = repoGit(bin, world);
  const release = await newestRelease(root, bin, git, url);
  if (!release) throw new Error("The creator hasn't released anything yet.");
  clearLocks(world);
  // First, so nobody is warned of it for a moment once it's here.
  setExplained(git, release.commit, release.explained);
  if (!release.moved && downloaded(git, release)) return;
  const tag = `refs/tags/${release.tag}`;
  try {
    if (release.registered) await fetchReleased(bin, world, release, report);
    else await fetchInto(bin, world, { url, from: tag, to: tag }, report);
  } catch (error) {
    throw new Error(`Couldn't download it: ${error.message}`);
  }
  if (release.moved) {
    const { registry, id, page, repository } = release.moved;
    moveTo(git, repository, { registry, world: id, page });
  }
}

/** Git on the live world, which saves need. */
function liveGit(root) {
  const world = path.join(root, WORLD);
  if (!isClone(world))
    throw new Error("This world isn't set up yet, so it has no saves.");
  return { world, git: repoGit(gitOrFail(root), world) };
}

/** Before writing. A save or load under way may hold its own locks for long. */
function clearLocks(world) {
  if (!isRunning(readRequest(world))) clearStaleLocks(world);
}

/** `liveGit` for a command that writes. */
function writableGit(root) {
  const live = liveGit(root);
  clearLocks(live.world);
  return live;
}

/**
 * The game's saves, the save or load under way or last finished, and the
 * versions now running, which a save made with others may not suit.
 */
export function liveSaves(root) {
  const { world, git } = liveGit(root);
  return {
    saves: listSaves(git),
    request: readRequest(world) ?? null,
    current: {
      kazusaVersion: kazusaVersion(root),
      version: versionOf(git) ?? null,
    },
  };
}

/** What a world started from scratch is called until its creator names it. */
function starterName(root) {
  const starter = bundledStarter(root);
  return starter && readJson(path.join(starter, "package.json")).displayName;
}

/** The registry this copy publishes worlds to: the first that takes them. */
async function publishingRegistry(root, signal) {
  return (await readRegistries(root, signal)).find(
    ({ publishes }) => publishes,
  );
}

/**
 * What publishing the live world would send, and why it can't, if it can't. A
 * world goes where it was last published, or where this copy was started from:
 * the registry only takes it from its creator, so a copy never becomes a new
 * world there. One from a repository does, and whoever publishes it is asked
 * whether it's theirs. `over` is the version its creator chose to go without,
 * and `current` whether they chose to send what characters learned by playing.
 */
async function readPublish(root, signal, over, current) {
  const { world, git } = liveGit(root);
  const registry = await publishingRegistry(root, signal);
  const title = releaseTitle(world);
  const installed = registryEntry(git, "installed");
  const published =
    registryEntry(git, "published") ?? registryEntry(git, "sending");
  const entry = published ?? installed;
  // Another registry has none of the last one's IDs.
  const known = entry?.registry === registry?.origin ? entry?.world : undefined;
  // Without an answer, `publishWorld` finds out before it sends anything. One
  // nobody is shown yet is known here once it was sent or fetched.
  const listed = known && (await registry.world(known).catch(() => undefined));
  const newest = known && published ? newestKnown(git, listed) : listed;
  const origin = originOf(git);
  /** The repository it's from, until a registry has it. */
  const source =
    origin && origin !== STARTER_ORIGIN && !installed
      ? {
          url: publicAddress(origin) ?? null,
          ...releasedAt(gitOrFail(root), git, origin),
        }
      : undefined;
  // Its last release there may be higher than any here.
  const from = movedFrom(git);
  const beforeIt = source ?? (from && releasedAt(gitOrFail(root), git, from));
  // Until it's in a registry, any version here is a tag its creator made.
  const last = (registeredAs(git) && lastRelease(git)) ?? source?.release;
  // Else it was sent from here on top of that one, and waits or was refused.
  const isListed =
    newest && !(last && contains(git, last.commit, newest.commit));
  const isBehind = newest && !goesOnFrom(git, newest.commit);
  // Undefined until it's downloaded.
  const theirs = newest && commitOf(git, newest.commit);
  const earlier =
    isListed && !isBehind ? newest.commit : (last?.commit ?? theirs);
  const own = readRelease(world, {
    git,
    released: earlier && commitOf(git, earlier),
    limits: registry?.limits,
    current,
  });
  const release = withEarlier(
    git,
    own,
    earlier,
    bundledStarter(root),
    registry?.limits,
  );
  const contents = contentsOf(release.files);
  const limit = overLimit(
    [...release.files, { path: "package.json", bytes: 0 }],
    registry?.limits ?? {},
  );
  const problem =
    entry && !published && registry && !known
      ? "not-yours"
      : isUpdating(world)
        ? "updating"
        : isBehind && newest.commit !== over
          ? "behind"
          : title.name === starterName(root)
            ? "unnamed"
            : limit
              ? "too-big"
              : null;
  return {
    world,
    git,
    registry,
    title,
    published,
    entry,
    known,
    newest,
    /** Its newest version, as far as is known here. */
    latest: isListed || !entry?.page ? newest : last,
    last,
    source,
    /** The highest version of the repository it was in, which players may have. */
    before: beforeIt?.version,
    own,
    release,
    includes: includedIn(world, release.files),
    /** Who starts knowing nobody, once what they'd start from is here. */
    blank: newest && !earlier ? [] : release.blank,
    contents,
    problem,
    limit,
  };
}

/** The highest of the versions there are; null when there's none. */
const highestOf = (...versions) =>
  versions.filter(Boolean).toSorted((a, b) => compareVersions(b, a))[0] ?? null;

/** How many files `commit` changed since the world left it, if that's known. */
function countChanged(git, commit) {
  // One sent from here that's in it was no change of theirs.
  const left = contains(git, commit, SENT) ? SENT : PLAY;
  try {
    const changed = text(git, [
      "diff",
      "--name-only",
      `${left}...${commit}`,
      "--",
      "shared",
      "workspaces",
    ])
      .split("\n")
      .filter(Boolean).length;
    return changed || null;
  } catch {
    // It isn't here yet.
    return null;
  }
}

/** The World Wiki of a version, for `nextVersion`. */
const pagesOf = (git, commit) => filesOf(git, commit, ["shared/wiki"]);

/** What `publish` would send, for its creator to look over. */
export async function checkPublish(root) {
  const {
    git,
    registry,
    title,
    entry,
    newest,
    latest,
    before: elsewhere,
    source,
    release,
    includes,
    blank,
    contents,
    problem,
    limit,
  } = await readPublish(root);
  if (!registry) return { problem: "unavailable" };
  const last = latest?.version ?? null;
  // One published elsewhere may not be here yet.
  const since = latest ?? source?.release;
  const before = pagesOf(git, commitOf(git, since?.commit ?? PLAY) ?? PLAY);
  return {
    problem,
    limit: problem === "too-big" ? limit : null,
    ...title,
    page: entry?.page ?? null,
    version: last,
    next: nextVersion(highestOf(last, elsewhere), before, release.files),
    from: source ? (source.url ?? "") : (movedFrom(git) ?? null),
    behind:
      problem === "behind"
        ? { commit: newest.commit, changed: countChanged(git, newest.commit) }
        : null,
    characters: release.characters.length,
    ...contents,
    includes,
    slept: release.slept.length > 0,
    blank,
    skipped: release.skipped,
  };
}

/** How many are in memory at once, since a world's can be 1 GB. */
const ART_AT_ONCE = 50;

/** `release` with its pictures and recordings stored, without what they hide. */
function storeArt(git, world, release) {
  const files = new Map(release.files.map((file) => [file.path, file]));
  const waiting = release.files.filter(
    ({ blob, content, seen }) => (blob ?? content ?? seen) === undefined,
  );
  const clean = (file) => {
    try {
      const raw = readFileSync(path.join(world, file.path));
      const content = plainArt(file.path, raw);
      // One with nothing to hide goes from where it is, if it's still that.
      return content.equals(raw)
        ? { ...file, seen: blobId(raw) }
        : { ...file, content, bytes: content.length };
    } catch (error) {
      throw new Error(`${file.path} can't be read.`, { cause: error });
    }
  };
  for (let at = 0; at < waiting.length; at += ART_AT_ONCE)
    for (const { path, bytes, blob } of storeRelease(git, world, {
      files: waiting.slice(at, at + ART_AT_ONCE).map(clean),
    }))
      files.set(path, { path, bytes, blob });
  return { ...release, files: [...files.values()] };
}

/** How often an upload that fails starts again, with a new key. */
const UPLOADS = 3;

/**
 * Publishes the live world: the registry is told what's coming, its creator
 * confirms there and gives Kazusa the code it shows them (`codes`), and Kazusa
 * uploads it to where the registry says. The game and its saves stay as they
 * are; `play` moves to the version once it's out (`standOnPublished`). It goes
 * out as the version its creator `typed`, or else the one after the last. On
 * top of `over`, a version the world is behind, it goes out without what that
 * one changed. With `current`, characters go with what they know now, and the
 * next version has them as this one does.
 */
export async function publishWorld(
  root,
  { codes, over, version: typed, current },
  report,
  signal,
) {
  const stood = startPublishing(writableGit(root).git);
  const {
    world,
    git,
    registry,
    title,
    published,
    entry,
    known,
    own,
    release,
    contents,
    problem,
    limit,
    latest,
    before: elsewhere,
    last,
    source,
  } = await readPublish(root, signal, over, current);
  if (!registry) throw new Error("Couldn't connect. Check your connection.");
  if (problem)
    throw new PublishError(`This world can't be published: ${problem}.`, {
      problem,
      version: latest?.version,
      limit,
    });
  const checkTyped = (after) => {
    if (typed && after && compareVersions(typed, after) <= 0)
      throw new PublishError(`The version must be higher than ${after}.`, {
        problem: "too-low",
        version: after,
      });
  };
  // Its copies from there take only a higher one.
  checkTyped(highestOf(latest?.version, elsewhere));
  const madeWith = kazusaRelease(kazusaVersion(root));
  const manifestOf = (about) =>
    releaseManifest(world, { ...about, madeWith }, bundledStarter(root));
  // What's wrong with it is better known before anyone confirms anything.
  manifestOf({ ...own, package: "", version: "", repository: "" });
  const bin = gitOrFail(root);
  const stored = {
    ...own,
    files: storeRelease(git, world, storeArt(git, world, own)),
  };
  let asked = known ?? null;
  const start = (id) => {
    asked = id;
    return registry.publish({
      ...title,
      world: id,
      contents: { characters: release.characters.length, ...contents },
      ...(source?.url ? { from: source.url } : {}),
    });
  };
  const publish = await start(asked).catch((error) => {
    if (!known || error.status !== 404) throw error;
    // Gone there, so it's a new world, for the one who made it.
    if (published) return start(null);
    throw new Error("This world's page is gone, so it can't be updated.");
  });
  report({ stage: "confirming", percent: 0, url: publish.page });
  let right;
  let upload;
  for await (const code of codes) {
    try {
      upload = await publish.upload(code);
      right = code;
      break;
    } catch (error) {
      if (error.code !== "kazusa_publish_code_wrong") throw error;
      report({
        stage: "confirming",
        percent: 0,
        url: publish.page,
        wrong: true,
      });
    }
  }
  if (!upload) throw new Error("Cancelled.");
  if (asked && upload.world !== asked)
    throw new Error("This was taken for another world. Try again later.");
  if (!upload.last && !source) setTagsAside(git);
  // Before anything is sent, so trying again goes to the same place.
  setRegistryEntry(git, source ? "sending" : "published", {
    registry: registry.origin,
    world: upload.world,
    page: upload.world === known ? entry.page : undefined,
  });
  const isBehind = upload.parent && !goesOnFrom(git, upload.parent);
  if (isBehind) {
    const release = {
      url: upload.repository,
      ...releaseOf({ version: upload.last, commit: upload.parent }),
    };
    // Nobody is shown a world's first version until it's approved, so that one
    // is fetched now, to update to. If it can't be, Updates may still find it.
    // To go on top of it, it has to be here too.
    if (!downloaded(git, release))
      await fetchReleased(
        signedIn(bin, upload),
        world,
        release,
        undefined,
        signal,
      ).catch((error) => {
        if (upload.parent === over) throw error;
      });
    if (upload.parent !== over)
      throw new PublishError(
        `Version ${upload.last} was published from elsewhere.`,
        { problem: "behind", version: upload.last },
      );
  }
  checkTyped(upload.last);
  report({ stage: "sending", percent: 0 });
  // Later than `parent` when the registry goes back past one it refused.
  const isLater =
    last && (!upload.parent || contains(git, last.commit, upload.parent));
  const before = isLater ? last.commit : upload.parent;
  const files = storeRelease(
    git,
    world,
    withEarlier(
      git,
      stored,
      isBehind ? (last?.commit ?? upload.parent) : before,
      bundledStarter(root),
      registry.limits,
    ),
  );
  const version =
    typed ??
    nextVersion(
      highestOf(upload.last, elsewhere),
      before ? pagesOf(git, before) : [],
      files,
    );
  const commit = commitRelease(
    git,
    world,
    files,
    manifestOf({
      package: upload.package,
      version,
      repository: upload.repository,
      files,
    }),
    version,
    upload.parent ?? undefined,
  );
  // As the registry will, before anything is sent.
  checkReleased(git, commit);
  startSending(git, world, commit, stood, isBehind ? upload.parent : undefined);
  for (let tries = 1; ; tries++)
    try {
      await pushRelease(
        bin,
        world,
        upload,
        commit,
        // Git first counts and packs what it sends, in no time to speak of.
        (sent) => sent.stage === "sending" && report(sent),
        signal,
      );
      break;
    } catch (error) {
      if (signal?.aborted || tries === UPLOADS) throw error;
      const next = await publish.upload(right);
      // The commit is made for these, and would replace someone else's.
      if (
        ["world", "package", "last", "parent"].some(
          (key) => next[key] !== upload[key],
        )
      )
        throw new Error(
          "It was published from elsewhere meanwhile. Try again.",
        );
      upload = next;
    }
  report({ stage: "checking", percent: 100 });
  // The version it answers with may be a later one, when it's asked twice.
  const { status, page } = await publish.finish(commit, version);
  const stands = standOnPublished(
    git,
    {
      commit,
      version,
      repository: upload.repository,
      entry: { registry: registry.origin, world: upload.world, page },
    },
    stood,
  );
  if (source?.url) setMovedFrom(git, source.url);
  if (current && stands)
    for (const id of own.slept) dropStart(path.join(world, "workspaces", id));
  return { version, listed: status === "released", page };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const [command, id, over, current] = process.argv.slice(2);
  const controller = new AbortController();
  process.once("SIGTERM", () => controller.abort());
  const progress = (value) =>
    process.stdout.write(`${JSON.stringify({ progress: value })}\n`);
  const commands = {
    list: async () => ({ worlds: await listWorlds(root, id) }),
    clone: async () => ({
      id: await cloneWorld(root, id, progress, controller.signal),
      newerKazusa: newerKazusaOf(root),
      cover: readWorld(path.join(appDir(root), "world")).cover,
    }),
    check: () => checkLiveWorld(root),
    download: async () => (await downloadLiveWorld(root, progress), {}),
    saves: () => liveSaves(root),
    save: () => {
      const { world, git } = writableGit(root);
      return {
        request: stageRequest(git, world, { op: "save", name: id }),
      };
    },
    "save-before-update": () => {
      const { world, git } = writableGit(root);
      return {
        request: stageRequest(git, world, { op: "save", beforeUpdate: true }),
      };
    },
    load: () => {
      const { world, git } = writableGit(root);
      return {
        request: stageRequest(git, world, { op: "load", ref: id ?? "" }),
      };
    },
    "delete-save": () => {
      const { world, git } = writableGit(root);
      deleteSave(git, world, id ?? "");
      return {};
    },
    "publish-check": () => checkPublish(root),
    publish: () =>
      publishWorld(
        root,
        {
          codes: createInterface({
            input: process.stdin,
            signal: controller.signal,
          }),
          version: id || undefined,
          over,
          current: current === "current",
        },
        progress,
        controller.signal,
        // Left open, it would keep this running after the last code.
      ).finally(() => process.stdin.destroy()),
  };
  if (command in commands)
    try {
      process.stdout.write(`${JSON.stringify(await commands[command]())}\n`);
    } catch (error) {
      process.exitCode = 1;
      process.stdout.write(
        `${JSON.stringify({ error: error.message.trim(), about: error.about })}\n`,
      );
    }
  else {
    console.error(`Unknown command: ${command ?? "(none)"}`);
    process.exitCode = 2;
  }
}
