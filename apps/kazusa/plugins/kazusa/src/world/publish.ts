import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  streamGit,
  text,
  withConfig,
  type Git,
  type GitBinary,
  type GitProgress,
} from "./git.ts";
import {
  filesOf,
  RELEASE_MANIFEST,
  hasLongFront,
  includesOf,
  isTooBig,
  isCode,
  isKazusa,
  isPluginFolder,
  PLAYER_ID,
  releasedSettings,
  releaseRule,
  type Included,
  type OverLimit,
  type ReleaseLimits,
} from "./release-files.ts";
import {
  commitOf,
  contains,
  keepTag,
  OVER,
  OWN,
  PLAY,
  PUBLISHING,
  RELEASE_TAG,
  registeredAs,
  registryEntry,
  RELEASED,
  SENT,
  setRegistryEntry,
  tagRelease,
  type RegistryEntry,
} from "./repo.ts";
import { everyoneWhoSlept, isUpdating, wentOverADay } from "./saves.ts";
import { START } from "../wiki-layout.ts";

/**
 * What of a world its creator publishes (the kazusa skill's
 * `references/worlds.md` §4.3), and the commit that carries it. Files get in by
 * being the creator's: of a kind only they make, or in the version the world
 * stands on. The commit is built from them alone: its history holds earlier
 * releases and nothing else, so no chat, diary or save can travel with it.
 */

/** Why a world can't be published, named for the interface to say. */
export type PublishProblem =
  /** It came from another registry, which knows whose it is. */
  | "not-yours"
  | "updating"
  | "behind"
  | "unnamed"
  | "too-big"
  /** The version its creator typed isn't higher than the last. */
  | "too-low"
  /** Other files are in the world's place by now. */
  | "changed";

export class PublishError extends Error {
  readonly about: {
    readonly problem: PublishProblem;
    /** The version it's `behind`, or `too-low` for. */
    readonly version?: string;
    /** What it's `too-big` for. */
    readonly limit?: OverLimit;
  };
  constructor(message: string, about: PublishError["about"]) {
    super(message);
    this.about = about;
  }
}

/** Folders of a character's workspace that are the creator's work. */
const LOOKS = ["stickers", "portraits", "voice"] as const;

/** Folders of a character's own wiki that hold what they know. */
const KNOWS = ["characters", "concepts", "entities"] as const;

/** What a provider key or token looks like, wherever it was pasted. */
const SECRET = new RegExp(
  [
    String.raw`\bsk-[A-Za-z0-9_-]{20,}`,
    String.raw`\b[sr]k_live_[A-Za-z0-9]{20,}`,
    String.raw`\bgh[pousr]_[A-Za-z0-9]{30,}`,
    String.raw`\bgithub_pat_\w{30,}`,
    String.raw`\bAIza[\w-]{30,}`,
    String.raw`\bxox[abpr]-[\w-]{20,}`,
    String.raw`\b(?:xai-|gsk_|hf_)[A-Za-z0-9]{30,}`,
    String.raw`\bAKIA[A-Z0-9]{16}\b`,
    // A Discord bot's.
    String.raw`\b[MNO][A-Za-z\d_-]{23,27}\.[\w-]{6}\.[\w-]{27,}`,
    String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`,
  ].join("|"),
);

/** A key by the name of its setting, unless it's read from elsewhere. */
const NAMED_SECRET =
  /"[^"]*(?:api_?key|token|secret|password)"\s*:\s*"(?!\$\{)[^"]{8,}"/i;

/** What git calls a file that holds `content`. */
export const blobId = (content: Buffer): string =>
  createHash("sha1")
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest("hex");

/**
 * One file of a release: its `content` as it goes out, or as the last release
 * had it (`blob`, git's id), or, with neither, as it is on disk. `storeRelease`
 * makes blobs of them all.
 */
export interface ReleaseFile {
  readonly path: string;
  readonly bytes: number;
  readonly content?: string | Buffer;
  readonly blob?: string;
  /** Git's id of what was looked at, for one that goes as it is on disk. */
  readonly seen?: string;
}

/** A file of a release that is in the world's repository (`storeRelease`). */
export type StoredFile = ReleaseFile & { readonly blob: string };

/** What a release holds, for its creator to look over before it goes out. */
export interface Release {
  readonly files: readonly ReleaseFile[];
  readonly characters: readonly string[];
  /** Characters who slept in this world, so play has changed what they know. */
  readonly slept: readonly string[];
  /**
   * Those of them who slept before Kazusa kept how they started (`START`). A
   * night rewrites what they think of people and places, so nothing in their
   * own pages is sure to be the creator's writing: they're `withheld`.
   */
  readonly lived: readonly string[];
  /**
   * Files and folders play has written in. They go out as an earlier version
   * had them (`withEarlier`), or not at all.
   */
  readonly withheld: readonly string[];
  /** Files that would belong to the world but can't be published. */
  readonly skipped: readonly string[];
}

function walk(root: string, relative: string, found: string[]): void {
  let entries;
  try {
    entries = readdirSync(path.join(root, relative), { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name.endsWith(".tmp")) continue;
    const child = `${relative}/${entry.name}`;
    // A link could point anywhere on this machine.
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) walk(root, child, found);
    else if (entry.isFile()) found.push(child);
  }
}

/** The names of the files right in `dir`. */
function filesIn(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map(({ name }) => name);
  } catch {
    return [];
  }
}

const NOTE =
  /^- \d{4}-\d{2}-\d{2} \((.+?), (?:sure|think so|suspect|doubt it)\): /;

/**
 * A character's own page as its creator wrote it: without the notes, contact
 * dates and plans that living adds by day. Undefined for a page that playing
 * made. Only for one no night has rewritten.
 */
export function authoredPage(raw: string): string | undefined {
  const learned = /^learned:\s*(.+?)\s*$/m.exec(
    /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw)?.[1] ?? "",
  )?.[1];
  if (learned && learned.replace(/["']/g, "") !== "always known")
    return undefined;
  const kept: string[] = [];
  let section = "";
  let dropping = false;
  let inFront = false;
  let inChats = false;
  for (const [at, line] of raw.split(/\r?\n/).entries()) {
    if (line === "---" && (at === 0 || inFront)) inFront = at === 0;
    // Chats never go, so neither does which of them it came from.
    inChats =
      inFront &&
      (/^(?:seen|said):/.test(line) ||
        // The lines its value goes on for.
        (inChats && /^(?:\s|-(?:\s|$)|$)/.test(line)));
    if (inChats) continue;
    const heading = /^## (.+?)\s*$/.exec(line)?.[1];
    if (heading !== undefined) {
      section = heading;
      dropping = heading.startsWith("Plans recorded for ");
    } else if (section === "Notes" && line.trim() && !/^\s/.test(line)) {
      // A note's wrapped lines go or stay with it.
      const source = NOTE.exec(line)?.[1];
      dropping = source !== "always known";
    }
    if (!dropping) kept.push(line);
  }
  return `${kept
    .join("\n")
    .replace(/^## Notes\s*(?=^## |(?![\s\S]))/m, "")
    .trimEnd()}\n`;
}

const keyIn = (file: string): string =>
  `${file} holds what looks like a key or password. Take it out, then publish.`;

function refuseSecrets(file: string, content: string): void {
  if (SECRET.test(content)) throw new Error(keyIn(file));
}

/**
 * The page the starter had for whoever is at the keyboard, who has none now. It
 * stays behind in a world where nobody wrote on it.
 */
const STARTERS_PLAYER = `---
name: Player
home: console_room
---

# Player

The person this world is being built for.
`;

/** What OpenClaw reads of a plugin, beside its code. */
const PLUGIN_MANIFEST = /\/(?:package|openclaw\.plugin)\.json$/;

/**
 * The files a release of `world` holds. With `released`, a version that was
 * given out, also what else that one has in its folders, as those files are
 * now: no other commit will do, since one its creator made by hand may have
 * what play wrote. The rest they name in `files`, as npm's packages do. With
 * `current`, everyone knows what they know now, whatever they learned by
 * playing: only its creator can choose that.
 */
export function readRelease(
  world: string,
  {
    git,
    released,
    limits = {},
    current = false,
  }: {
    readonly git?: Git;
    readonly released?: string;
    readonly limits?: ReleaseLimits;
    readonly current?: boolean;
  } = {},
): Release {
  const files: ReleaseFile[] = [];
  const skipped: string[] = [];
  const inside = realpathSync(world);
  const othersOf = (commit: string | undefined, ...folders: string[]) =>
    (git && commit ? filesOf(git, commit, folders) : [])
      .filter((file) => releaseRule(file.path)?.kind === "other")
      .map((file) => file.path);
  const others = new Set(othersOf(released, "shared", "workspaces"));
  for (const named of readManifest(world).files ?? []) {
    const one = path.posix.normalize(named).replace(/\/$/, "");
    if (!/^(shared|workspaces)\//.test(one)) continue;
    const full = path.join(world, one);
    if (!existsSync(full)) continue;
    const inIt: string[] = [];
    if (statSync(full).isDirectory()) walk(world, one, inIt);
    else inIt.push(one);
    for (const file of inIt)
      if (releaseRule(file)?.kind === "other") others.add(file);
  }
  const plugins = pluginPaths(world);
  const isPlugins = (file: string) =>
    plugins.some((one) => file === one || file.startsWith(`${one}/`));
  /** Whether a file of no kind Kazusa knows is the creator's, not play's. */
  const isTheirs = (file: string) =>
    others.has(file) ||
    // What else is beside a plugin's code may be what it wrote in play.
    (isPlugins(file) && (isCode(file) || PLUGIN_MANIFEST.test(file)));

  const add = (
    file: string,
    change?: (raw: string) => string | undefined,
    from = file,
  ) => {
    const full = path.join(world, from);
    // Some folder on the way is a link, and could lead anywhere.
    if (realpathSync(full) !== path.join(inside, from)) return;
    const { size } = statSync(full);
    const known = releaseRule(file);
    const rule = known && isTooBig(known, size, limits) ? undefined : known;
    if (rule?.kind === "picture" || rule?.kind === "voice") {
      files.push({ path: file, bytes: size });
      return;
    }
    if (rule?.kind === "skill" || (rule?.kind === "other" && isTheirs(file))) {
      // It may be no text at all. Not kept, since all of them can be 1 GB.
      const content = readFileSync(full);
      refuseSecrets(from, content.toString("latin1"));
      files.push({
        path: file,
        bytes: content.length,
        seen: blobId(content),
      });
      return;
    }
    const raw =
      rule && rule.kind !== "other" ? readFileSync(full, "utf8") : undefined;
    if (raw === STARTERS_PLAYER) return;
    const content =
      raw === undefined || hasLongFront(raw)
        ? undefined
        : rule?.schema
          ? releasedSettings(rule, raw)
          : raw;
    if (content === undefined) {
      skipped.push(file);
      return;
    }
    const written = change ? change(content) : content;
    if (written === undefined) return;
    refuseSecrets(from, written);
    files.push({
      path: file,
      content: written,
      bytes: Buffer.byteLength(written),
    });
  };
  const addAll = (folder: string) => {
    const found: string[] = [];
    walk(world, folder, found);
    for (const file of found) add(file);
  };

  // The cover and display picture Settings saves sit right under `shared/`.
  for (const name of filesIn(path.join(world, "shared")))
    if (/^(cover|avatar)\./.test(name)) add(`shared/${name}`);
  addAll("shared/wiki");
  addAll("shared/backdrops");
  addAll("shared/skills");

  const characters: string[] = [];
  const sleepers: string[] = [];
  const lived: string[] = [];
  const withheld: string[] = [];
  const workspaces = path.join(world, "workspaces");
  const ids = existsSync(workspaces)
    ? readdirSync(workspaces, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map(({ name }) => name)
        .sort()
    : [];
  const nights = everyoneWhoSlept(world);
  for (const id of ids) {
    const home = `workspaces/${id}`;
    // Without a page in the World Wiki, a workspace is what's left of someone
    // taken out of the cast. One whose page can't go stays here with it.
    const page = `shared/wiki/characters/${id}.md`;
    if (!files.some((file) => file.path === page)) continue;
    characters.push(id);
    const own = filesIn(path.join(world, home));
    for (const name of own)
      if (name.startsWith("avatar.")) add(`${home}/${name}`);
    for (const folder of LOOKS) addAll(`${home}/${folder}`);
    addAll(`${home}/skills`);
    const start = `${home}/${START}`;
    /** Adds what they know as `folder` has it: theirs, or how they started. */
    const addKnown = (folder: string) => {
      const pages: string[] = [];
      for (const kind of KNOWS) walk(world, `${folder}/wiki/${kind}`, pages);
      if (filesIn(path.join(world, folder)).includes("MEMORY.md"))
        pages.push(`${folder}/MEMORY.md`);
      for (const page of pages)
        add(`${home}${page.slice(folder.length)}`, authoredPage, page);
    };
    const hasStart = () => existsSync(path.join(world, start));
    const slept = () =>
      hasStart() ||
      nights.has(id) ||
      ["wiki/days", "wiki/stories"].some((lived) =>
        existsSync(path.join(world, home, lived)),
      ) ||
      wentOverADay(world, id);
    const before = [files.length, skipped.length] as const;
    if (current || !slept()) addKnown(home);
    // Looked for again, since their first story may come while they are read.
    if (!slept()) continue;
    sleepers.push(id);
    if (current) continue;
    [files.length, skipped.length] = before;
    if (hasStart()) addKnown(start);
    else {
      lived.push(id);
      withheld.push(`${home}/wiki`, `${home}/MEMORY.md`);
    }
  }

  // What stays behind is named: here, what its creator committed.
  const found = [...others, ...othersOf(PLAY, "workspaces")].filter((file) => {
    const [, who, own] = /^workspaces\/([^/]+)\/(.*)$/.exec(file) ?? [];
    // Not a list of what somebody knows by now, nor of who left the cast.
    return (
      existsSync(path.join(world, file)) &&
      (!who || (characters.includes(who) && !own.startsWith("wiki/")))
    );
  });
  // And all there is in `shared/`. A character's folder has too much of play's.
  const shared: string[] = [];
  walk(world, "shared", shared);
  for (const file of shared)
    if (releaseRule(file)?.kind === "other") found.push(file);
  const done = new Set([...files.map((file) => file.path), ...skipped]);
  for (const file of new Set(found)) if (!done.has(file)) add(file);

  return {
    files: files.sort((a, b) => (a.path < b.path ? -1 : 1)),
    characters,
    slept: sleepers,
    lived,
    withheld,
    skipped,
  };
}

/** The folders and files of the world's own plugins, from the world. */
const pluginPaths = (world: string): string[] =>
  (readManifest(world).kazusa?.plugins?.load?.paths ?? [])
    .map(pluginPath)
    .filter(isPluginFolder)
    .map((folder) => folder.replace(/^\.\/|\/$/g, ""));

/** One as a release has it: Kazusa takes it with spaces or no `./` too. */
function pluginPath(folder: string): string {
  const trimmed = folder.trim();
  return path.isAbsolute(trimmed)
    ? trimmed
    : `./${path.posix.normalize(trimmed)}`;
}

/** What of a world with these files people are warned of. */
export const includedIn = (
  world: string,
  files: Release["files"],
): Included[] =>
  includesOf(
    files.map((file) => file.path),
    readManifest(world),
  );

/** How much of what `files` hold. */
export function contentsOf(files: Release["files"]) {
  const contents = { pages: 0, pictures: 0, voices: 0, bytes: 0 };
  for (const file of files) {
    contents.bytes += file.bytes;
    const kind = releaseRule(file.path)?.kind;
    if (kind === "page") contents.pages++;
    if (kind === "picture") contents.pictures++;
    if (kind === "voice") contents.voices++;
  }
  return contents;
}

interface Manifest {
  readonly name?: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly files?: readonly string[];
  readonly kazusa?: {
    readonly cover?: string;
    readonly avatar?: string;
    readonly plugins?: {
      readonly load?: { readonly paths?: readonly string[] };
      readonly entries?: Readonly<Record<string, object>>;
    };
    readonly config?: {
      readonly welcome?: readonly string[];
      readonly user?: { readonly id?: string };
      readonly world?: object;
    };
  };
}

const readManifest = (world: string) =>
  JSON.parse(
    readFileSync(path.join(world, "package.json"), "utf8"),
  ) as Manifest;

/** What people know a world by, as it's published. */
export function releaseTitle(world: string) {
  const { displayName, name, description } = readManifest(world);
  return {
    name: (displayName ?? name ?? "").trim(),
    description: (description ?? "").trim(),
  };
}

/**
 * The manifest a release carries. Only what's listed goes: the rest could be a
 * setting of this install, or its creator's address. What `starter` says of an
 * empty world, its greeting for one, stays behind too.
 */
export function releaseManifest(
  world: string,
  release: {
    readonly package: string;
    readonly version: string;
    readonly repository: string;
    /** This Kazusa's release, when it's known. */
    readonly madeWith?: string | null;
    readonly files: readonly Pick<ReleaseFile, "path">[];
  },
  starter?: string,
): string {
  const { kazusa = {} } = readManifest(world);
  const { name, description } = releaseTitle(world);
  const { config = {}, plugins } = kazusa;
  const empty = starter ? readManifest(starter).kazusa?.config : undefined;
  const unlessEmpty = <T>(value: T, starters: unknown) =>
    isDeepStrictEqual(value, starters) ? undefined : value;
  const picture = (file: string | undefined) =>
    release.files.some((one) => one.path === file?.replace(/^\.\//, ""))
      ? file
      : undefined;
  const { success, data, error } = RELEASE_MANIFEST.safeParse({
    name: release.package,
    displayName: name,
    version: release.version,
    description,
    repository: { type: "git", url: release.repository },
    private: true,
    kazusa: {
      ...kazusa,
      madeWith: release.madeWith ?? undefined,
      cover: picture(kazusa.cover),
      avatar: picture(kazusa.avatar),
      plugins: plugins && {
        ...plugins,
        load: plugins.load?.paths && {
          paths: plugins.load.paths.map(pluginPath),
        },
        entries:
          plugins.entries &&
          Object.fromEntries(
            Object.entries(plugins.entries).filter(([id]) => !isKazusa(id)),
          ),
      },
      config: {
        welcome: unlessEmpty(config.welcome, empty?.welcome),
        user: {
          name: "Player",
          ...config.user,
          // Their name can be in any script, and an ID made of it can't.
          id: PLAYER_ID.test(config.user?.id ?? "")
            ? config.user?.id
            : "user:player",
        },
        world: unlessEmpty(config.world, empty?.world),
      },
    },
  });
  if (!success)
    throw new Error(
      `package.json has something a published world can't: ${error.issues.map((issue) => issue.path.join(".")).join(", ")}.`,
    );
  const manifest = `${JSON.stringify(data, null, 2)}\n`;
  refuseSecrets("package.json", manifest);
  if (NAMED_SECRET.test(JSON.stringify(data.kazusa.plugins ?? {})))
    throw new Error(keyIn("package.json"));
  return manifest;
}

/**
 * Every file of `release` as a blob in the world's repository, so what goes out
 * is what its creator was told of, whatever play writes while they confirm it.
 */
export function storeRelease(
  git: Git,
  world: string,
  release: Pick<Release, "files">,
): StoredFile[] {
  // Git takes them all at once, as files.
  const written = path.join(world, ".git", "kazusa-publish");
  rmSync(written, { recursive: true, force: true });
  mkdirSync(written);
  try {
    const waiting = release.files.filter(({ blob }) => blob === undefined);
    const sources = waiting.map((file, at) => {
      if (file.content === undefined) return file.path;
      const name = `.git/kazusa-publish/${at}`;
      writeFileSync(path.join(world, name), file.content);
      return name;
    });
    const ids = sources.length
      ? text(git, ["hash-object", "-w", "--no-filters", "--stdin-paths"], {
          input: `${sources.join("\n")}\n`,
        }).split("\n")
      : [];
    for (const [at, { path, seen }] of waiting.entries())
      if (seen && seen !== ids[at])
        throw new Error(`${path} changed meanwhile. Publish again.`);
    const stored = new Map(waiting.map(({ path }, at) => [path, ids[at]]));
    return release.files.map((file) => ({
      ...file,
      blob: file.blob ?? stored.get(file.path)!,
    }));
  } finally {
    rmSync(written, { recursive: true, force: true });
  }
}

/**
 * Commits a release on top of the last one published, or as the first commit of
 * a new history. The live files, the index and `play` aren't touched.
 */
export function commitRelease(
  git: Git,
  world: string,
  files: readonly StoredFile[],
  manifest: string,
  version: string,
  parent: string | undefined,
): string {
  const index = path.join(world, ".git", "kazusa-publish-index");
  for (const leftover of [index, `${index}.lock`])
    rmSync(leftover, { force: true });
  const entries = files.map((file) => [file.path, file.blob]);
  entries.push([
    "package.json",
    text(git, ["hash-object", "-w", "--stdin"], { input: manifest }),
  ]);
  try {
    git(["read-tree", "--empty"], { index });
    git(["update-index", "-z", "--index-info"], {
      index,
      input: entries.map(([file, id]) => `100644 ${id}\t${file}\0`).join(""),
    });
    const tree = text(git, ["write-tree"], { index });
    return text(
      git,
      [
        "commit-tree",
        tree,
        ...(parent ? ["-p", parent] : []),
        "-m",
        `Release ${version}`,
      ],
      // Anyone can read who made a commit, and their time zone. These come
      // before any name in the owner's own git settings.
      {
        env: {
          TZ: "UTC",
          GIT_AUTHOR_NAME: "Kazusa",
          GIT_AUTHOR_EMAIL: "kazusa@localhost",
          GIT_COMMITTER_NAME: "Kazusa",
          GIT_COMMITTER_EMAIL: "kazusa@localhost",
        },
      },
    );
  } finally {
    rmSync(index, { force: true });
  }
}

/**
 * `release` with what it withholds as `earlier` had it, a version that was
 * published, or without one as the folder `starter` has it: living in a world
 * doesn't take away what a character was published knowing. Never as a commit
 * its creator made has it, which may hold what they lived through. One left
 * with nothing starts over as somebody new, since who has a folder is who is in
 * the cast.
 */
export function withEarlier(
  git: Git,
  release: Release,
  earlier: string | undefined,
  starter?: string,
  limits: ReleaseLimits = {},
): Release & {
  /** The names of those who slept and go out remembering nothing. */
  readonly blank: readonly string[];
} {
  const files = [...release.files];
  const skipped = [...release.skipped];
  /** Each `MEMORY.md` of an earlier version that holds a name at most. */
  const bare = new Set<string>();
  if (!earlier && starter)
    files.push(
      ...readRelease(starter).files.filter((file) =>
        release.withheld.some((held) => `${file.path}/`.startsWith(`${held}/`)),
      ),
    );
  if (earlier && release.withheld.length)
    for (const file of filesOf(git, earlier, release.withheld)) {
      // It may hold more than can be published by now.
      const rule = releaseRule(file.path);
      if (!rule) continue;
      if (isTooBig(rule, file.bytes, limits)) {
        skipped.push(file.path);
        continue;
      }
      const raw = text(git, ["cat-file", "blob", file.blob]);
      if (/^(#.*)?$/.test(raw)) bare.add(file.path);
      // Nobody can take a key out of an earlier version, so the file stays.
      if (SECRET.test(raw)) skipped.push(file.path);
      else files.push(file);
    }
  const blank: string[] = [];
  for (const id of release.characters) {
    const own = files.filter(
      (file) =>
        file.path.startsWith(`workspaces/${id}/`) &&
        releaseRule(file.path)?.kind === "memory",
    );
    if (own.some((file) => !bare.has(file.path))) continue;
    const page = files.find(
      (file) => file.path === `shared/wiki/characters/${id}.md`,
    );
    const name =
      /^name:\s*["']?(.+?)["']?\s*$/m.exec(String(page?.content))?.[1] ?? id;
    if (release.lived.includes(id)) blank.push(name);
    if (own.length) continue;
    const content = `# ${name}\n`;
    files.push({
      path: `workspaces/${id}/MEMORY.md`,
      content,
      bytes: Buffer.byteLength(content),
    });
  }
  return { ...release, files, skipped, blank };
}

/**
 * Uploads a release as the repository's `main`. The key goes in the
 * environment, never on a command line another program could read.
 */
export function pushRelease(
  bin: GitBinary,
  world: string,
  to: { readonly repository: string; readonly key: string },
  commit: string,
  onProgress?: (progress: GitProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  return streamGit(
    signedIn(bin, to),
    [
      "push",
      "--progress",
      "--force",
      // A tag there says a version is approved, whatever this machine's git does.
      "--no-follow-tags",
      to.repository,
      `${commit}:refs/heads/main`,
    ],
    { cwd: world, repo: world, onProgress, signal },
  );
}

/**
 * Whether the world goes on from version `commit`: `play` has it, or it was
 * sent from here and the answer never came. Published without it, what it
 * changed would be undone, as what was sent on top of `OVER` does.
 */
export const goesOnFrom = (git: Git, commit: string): boolean =>
  contains(git, PLAY, commit) ||
  (contains(git, SENT, commit) && !contains(git, OVER, commit));

/** Changes refs all at once, or none when one isn't as `changes` has it. */
function changeRefs(git: Git, changes: readonly string[]): boolean {
  try {
    git(["update-ref", "--stdin"], { input: `${changes.join("\n")}\n` });
    return true;
  } catch {
    return false;
  }
}

/**
 * Before a version's files are read: whatever takes their place until it's sent
 * lets go of `PUBLISHING` (`leaveSent`). Returns the commit they stand on.
 */
export function startPublishing(git: Git): string {
  const from = commitOf(git, PLAY);
  if (!from) throw new Error("This world isn't standing on a release.");
  git(["update-ref", PUBLISHING, from]);
  return from;
}

/**
 * Before `commit` is sent, made of the files that stood on `from`. Refused when
 * they aren't the world's any more: a save was loaded, or an update taken.
 * `over` is the version it goes on top of without what that changed.
 */
export function startSending(
  git: Git,
  world: string,
  commit: string,
  from: string,
  over?: string,
): void {
  if (
    isUpdating(world) ||
    !changeRefs(git, [
      `verify refs/heads/${PLAY} ${from}`,
      `delete ${PUBLISHING} ${from}`,
      `update ${SENT} ${commit}`,
      ...(over ? [`update ${OVER} ${over}`] : []),
    ])
  )
    throw new PublishError("The world changed meanwhile.", {
      problem: "changed",
    });
}

/**
 * Before a world's first version: the version tags here are its creator's own,
 * or of a world that's gone, and would be taken for later ones.
 */
export function setTagsAside(git: Git): void {
  for (const tag of text(git, ["tag", "--list"]).split("\n"))
    if (RELEASE_TAG.test(tag)) {
      keepTag(git, tag);
      git(["update-ref", "-d", `refs/tags/${tag}`]);
    }
  const released = ["for-each-ref", "--format=%(refname)", RELEASED];
  for (const ref of text(git, released).split("\n"))
    if (ref) git(["update-ref", "-d", ref]);
}

/**
 * Stands the world on the version just published from it, as its copies do, so
 * what is published elsewhere next reaches it as an update. Unless it has other
 * files by now (`leaveSent`), which may lack what the version has: then false.
 */
export function standOnPublished(
  git: Git,
  release: {
    readonly commit: string;
    readonly version: string;
    readonly repository: string;
    readonly entry: RegistryEntry;
  },
  from: string,
): boolean {
  const { commit, version, repository, entry } = release;
  if (!registeredAs(git)) setTagsAside(git);
  tagRelease(git, `v${version}`, commit);
  git(["config", "remote.origin.url", repository]);
  setRegistryEntry(git, "installed", entry);
  setRegistryEntry(git, "published", entry);
  if (registryEntry(git, "sending"))
    git(["config", "--remove-section", "kazusa.sending"]);
  if (!contains(git, commit, from)) git(["update-ref", `${OWN}${from}`, from]);
  const stands = changeRefs(git, [
    `update refs/heads/${PLAY} ${commit} ${from}`,
    `delete ${SENT} ${commit}`,
    `delete ${OVER}`,
  ]);
  if (stands) git(["read-tree", commit]);
  return stands;
}

/** Git with a registry's key for one repository, and no other sign-in. */
export function signedIn(
  bin: GitBinary,
  to: { readonly repository: string; readonly key: string },
): GitBinary {
  const login = Buffer.from(`x-access-token:${to.key}`).toString("base64");
  return withConfig(bin, {
    [`http.${to.repository}.extraHeader`]: `Authorization: Basic ${login}`,
    // Never this machine's own.
    "credential.helper": "",
    // Many send all of GitHub over SSH, with a key of theirs.
    [`url.${to.repository}.insteadOf`]: to.repository,
    [`url.${to.repository}.pushInsteadOf`]: to.repository,
    [`http.${to.repository}.followRedirects`]: "false",
  });
}
