import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { text, type Git } from "./git.ts";
import { WORLD_VERSION } from "./versions.ts";

/**
 * What may be in a world published to a registry: anything in its own folders
 * but diaries, stats, databases and this machine's config. What Kazusa reads
 * settings from has to be what it knows, and a world that brings code or skills
 * may, but says so (`includesOf`), so people are warned before they start it. A
 * registry goes by the same rules or stricter ones (`references/registry.md`).
 */

const MAX_FRONT_LENGTH = 4 * 1024;

const Limit = z
  .object({
    files: z.number().positive(),
    /** All of them together. */
    bytes: z.number().positive(),
    each: z.number().positive(),
  })
  .partial();

/**
 * How much a registry takes, by kind of file. Only it says: what comes in from
 * one is held to no limit, or a world would stop working once it lowered some.
 */
export const RELEASE_LIMITS = z
  .object({
    all: Limit,
    page: Limit,
    memory: Limit,
    settings: Limit,
    picture: Limit,
    voice: Limit,
  })
  .partial();

export type ReleaseLimits = z.infer<typeof RELEASE_LIMITS>;

/** Hidden files, and names Windows can't have or reads as something else. */
const BAD_NAME =
  /(?:^|\/)(?:\.|(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³]) *(?:\.|\/|$))|[\\:*?"<>|\p{Cc}]|[. ](?:\/|$)/iu;

/** Whether `id` can be a page's: its file's name, which leads to no folder. */
export const isPageId = (id: string): boolean =>
  !id.includes("/") && !BAD_NAME.test(`${id}.md`);

/** A plugin's folder: a path from the world that stays in `shared/`. */
export const isPluginFolder = (folder: string): boolean =>
  /^\.\/shared\/[^/]/.test(folder) &&
  !BAD_NAME.test(folder.replace(/^\.\/|\/$/g, ""));

/** Whether OpenClaw takes a plugin's ID for Kazusa's, however it's spelled. */
export const isKazusa = (id: string): boolean =>
  id.trim().toLowerCase() === "kazusa";

export const PLAYER_ID = /^user:[\w-]+$/;

/**
 * A world's `package.json`: who and what it is. Setup merges `config` into the
 * plugin's own, where some settings could send a player's key or chats
 * elsewhere, so only these may be there. `user` is whoever plays it next.
 * `plugins` are the world's own, which people are warned of.
 */
export const RELEASE_MANIFEST = z.object({
  name: z.string(),
  displayName: z.string(),
  version: z.string(),
  description: z.string().optional(),
  repository: z.object({ type: z.literal("git"), url: z.string() }),
  private: z.literal(true),
  kazusa: z.object({
    /** The Kazusa it was published with, so an older one can say so. */
    madeWith: z.string().regex(WORLD_VERSION).optional(),
    title: z.string().optional(),
    cover: z.string().optional(),
    avatar: z.string().optional(),
    systemAgent: z.string().optional(),
    language: z.string().optional(),
    defaultGroup: z.string().optional(),
    defaultGroups: z.array(z.string()).optional(),
    defaultCharacters: z.array(z.string()).optional(),
    defaultUserCharacter: z.string().optional(),
    defaultStartDate: z.string().optional(),
    renames: z
      .record(z.string().refine(isPageId), z.string().refine(isPageId))
      .optional(),
    plugins: z
      .object({
        allow: z.array(z.string()).optional(),
        load: z
          .object({ paths: z.array(z.string().refine(isPluginFolder)) })
          .optional(),
        entries: z
          .record(
            // Kazusa's own settings are `config`, which is held to a list.
            z.string().refine((id) => !isKazusa(id)),
            z.looseObject({}),
          )
          .optional(),
      })
      .optional(),
    config: z.object({
      welcome: z.array(z.string()).optional(),
      user: z
        .object({
          id: z.string().regex(PLAYER_ID),
          name: z.string().min(1),
        })
        .optional(),
      world: z
        .object({
          title: z.string().optional(),
          summary: z.string().optional(),
          accent: z.string().optional(),
        })
        .optional(),
    }),
  }),
});

const STICKERS = z.object({
  outfits: z.record(z.string(), z.string()).optional(),
  stickers: z
    .record(
      z.string(),
      z.object({
        look: z.string().optional(),
        hidden: z.boolean().optional(),
        cut: z
          .object({
            portrait: z.string(),
            square: z.tuple([z.number(), z.number(), z.number()]),
          })
          .optional(),
      }),
    )
    .optional(),
});

const PORTRAITS = z.object({
  size: z.tuple([z.number(), z.number()]).optional(),
  eyeline: z.number().optional(),
  placement: z
    .record(
      z.string(),
      z.object({
        centre: z.number().optional(),
        floor: z.number().optional(),
        eyes: z.number().optional(),
        scale: z.number().optional(),
        offset: z.tuple([z.number(), z.number()]).optional(),
        sticker: z.tuple([z.number(), z.number(), z.number()]).optional(),
      }),
    )
    .optional(),
  patches: z
    .record(
      z.string(),
      z.object({
        on: z.string(),
        at: z.tuple([z.number(), z.number()]).optional(),
      }),
    )
    .optional(),
});

const BACKDROPS = z.object({
  states: z.record(z.string(), z.string()).optional(),
});

const PRESET = z.object({
  id: z.string(),
  name: z.string().optional(),
  source: z.literal("preset"),
  description: z.string().optional(),
});
const VOICE = z.object({
  style: z.string().optional(),
  recording: z
    .object({
      source: z.enum(["recording", "description"]),
      description: z.string().optional(),
    })
    .optional(),
  // The others are in their maker's own account with a voice service.
  voices: z.preprocess(
    (voices) =>
      Object.fromEntries(
        Object.entries(voices ?? {}).filter(
          ([, voice]) => PRESET.safeParse(voice).success,
        ),
      ),
    z.record(z.string(), PRESET),
  ),
});

type Kind =
  "page" | "memory" | "picture" | "voice" | "settings" | "skill" | "other";

/** One kind of file a release may have. */
interface Rule {
  readonly path: RegExp;
  readonly kind: Kind;
  /** What's in it, for a file Kazusa reads settings from. */
  readonly schema?: z.ZodType;
}

const settings = (path: RegExp, schema: z.ZodType): Rule => ({
  path,
  kind: "settings",
  schema,
});

const RULES: readonly Rule[] = [
  settings(/^package\.json$/, RELEASE_MANIFEST),
  settings(/^workspaces\/[^/]+\/stickers\/stickers\.json$/, STICKERS),
  settings(/^workspaces\/[^/]+\/portraits\/portraits\.json$/, PORTRAITS),
  settings(/^workspaces\/[^/]+\/voice\/voice\.json$/, VOICE),
  settings(/^shared\/backdrops\/[^/]+\/backdrops\.json$/, BACKDROPS),
  { path: /^shared\/wiki\/.+\.md$/, kind: "page" },
  {
    path: /^workspaces\/[^/]+\/(?:MEMORY|wiki\/(?:characters|concepts|entities)\/.+)\.md$/,
    kind: "memory",
  },
  {
    path: /^(?:shared\/(?:cover|avatar)|shared\/backdrops\/[^/]+\/[^/]+|workspaces\/[^/]+\/(?:avatar|(?:stickers|portraits(?:\/(?:bodies|patches))?)\/[^/]+))\.(?:webp|png|jpe?g)$/,
    kind: "picture",
  },
  {
    path: /^workspaces\/[^/]+\/voice\/reference\.wav$/,
    kind: "voice",
  },
  {
    path: /^(?:shared|workspaces\/[^/]+)\/skills\/./,
    kind: "skill",
  },
];

/** The rest of a world's own folders. */
const OTHER: Rule = {
  path: /^(?:shared|workspaces\/[^/]+)\/./,
  kind: "other",
};

/** What Kazusa embedded the world's pages as, so nobody has to again. */
const VECTORS = "shared/memory-vectors.sqlite";

/** Diaries, stats, databases and this machine's config, which never go. */
const PRIVATE =
  /^workspaces\/[^/]+\/wiki\/(?:days|stories)\/|^shared\/stats\.json$|(?:^|\/)openclaw\.json[^/]*$|\.(?:sqlite|db)(?:-\w+)?$/iu;

/** `RULES` as a disk that takes capitals for small letters reads them. */
const ANY_CASE = RULES.map(({ path }) => new RegExp(path.source, "iu"));

/** The rule `file` may be in a release by; undefined when it may not. */
export function releaseRule(file: string): Rule | undefined {
  if (BAD_NAME.test(file)) return undefined;
  if (file !== VECTORS && PRIVATE.test(file)) return undefined;
  const rule = RULES.find((candidate) => candidate.path.test(file));
  if (rule) return rule;
  // Under another spelling, it would pass for a file nothing is held to.
  if (ANY_CASE.some((path) => path.test(file))) return undefined;
  return OTHER.path.test(file) ? OTHER : undefined;
}

/** Files that only hold something: any other could be run. */
const DATA =
  /\.(?:md|txt|json|jsonl|csv|tsv|ya?ml|toml|sqlite|webp|png|jpe?g|gif|avif|wav|mp3|ogg|opus|flac|m4a|mp4|webm)$/i;

/** Whether `file` is code, as far as its name tells. */
export const isCode = (file: string): boolean => !DATA.test(file);

/** What a world brings that acts on its own, which people are warned of. */
export type Included = "code" | "skills";

/**
 * Where a skill is read from, whatever the capitals: a repository's world is
 * held to no rules, and some disks take capitals for small letters.
 */
const SKILLS = /^(?:shared|workspaces\/[^/]+)\/(?:\.agents\/)?skills\/./iu;

/** What OpenClaw has a character's AI go by, besides who they are. */
const INSTRUCTIONS =
  /^workspaces\/[^/]+\/(?!(?:IDENTITY|MEMORY|SOUL)\.md$)[^/]+\.md$/iu;

/** What of that is in a world with these files and this `package.json`. */
export function includesOf(
  files: Iterable<string>,
  manifest: unknown,
): Included[] {
  const { kazusa } = (manifest ?? {}) as { kazusa?: { plugins?: unknown } };
  let code = Boolean(kazusa?.plugins);
  let skills = false;
  for (const file of files) {
    const isSkill = SKILLS.test(file);
    if (isSkill || INSTRUCTIONS.test(file)) skills = true;
    if ((isSkill || releaseRule(file)?.kind === "other") && isCode(file))
      code = true;
  }
  return [
    ...(code ? ["code" as const] : []),
    ...(skills ? ["skills" as const] : []),
  ];
}

/** Whether a page's front matter is longer than a registry reads. */
export const hasLongFront = (raw: string): boolean =>
  (/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw)?.[1].length ?? 0) >
  MAX_FRONT_LENGTH;

const limitOf = (limits: ReleaseLimits, kind: Kind): z.infer<typeof Limit> =>
  kind === "skill" || kind === "other" ? {} : (limits[kind] ?? {});

/** Whether a file of `kind` is over what a registry takes of one. */
export const isTooBig = (
  { kind }: Rule,
  bytes: number,
  limits: ReleaseLimits,
): boolean =>
  bytes > (limits.all?.each ?? Infinity) ||
  bytes > (limitOf(limits, kind).each ?? Infinity);

/** The limit a whole release is over: how many files, or bytes, of what. */
export interface OverLimit {
  readonly of: keyof ReleaseLimits;
  readonly unit: "files" | "bytes";
  readonly most: number;
}

/** Which of `limits` on a whole release `files` are over, if any. */
export function overLimit(
  files: readonly Pick<CommittedFile, "path" | "bytes">[],
  limits: ReleaseLimits,
): OverLimit | undefined {
  const all = { files: 0, bytes: 0 };
  const byKind = new Map<string, typeof all>([["all", all]]);
  for (const { path, bytes } of files) {
    const kind = releaseRule(path)?.kind ?? "other";
    const has = byKind.get(kind) ?? { files: 0, bytes: 0 };
    byKind.set(kind, has);
    for (const one of [all, has]) {
      one.files++;
      one.bytes += bytes;
    }
  }
  for (const of of RELEASE_LIMITS.keyof().options)
    for (const unit of ["files", "bytes"] as const) {
      const most = limits[of]?.[unit];
      if (most !== undefined && (byKind.get(of)?.[unit] ?? 0) > most)
        return { of, unit, most };
    }
  return undefined;
}

/** `value` with only what its schema knows; undefined when it doesn't fit. */
function known(schema: z.ZodType, raw: string): unknown {
  try {
    return schema.parse(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/** A settings file as it may go out; undefined when it can't be read. */
export function releasedSettings(rule: Rule, raw: string): string | undefined {
  const value = rule.schema && known(rule.schema, raw);
  return value === undefined
    ? undefined
    : `${JSON.stringify(value, null, 2)}\n`;
}

export interface CommittedFile {
  readonly path: string;
  readonly mode: string;
  readonly blob: string;
  readonly bytes: number;
}

/** Every file of `commit`, or of the folders and files of it named. */
export const filesOf = (
  git: Git,
  commit: string,
  within: readonly string[] = [],
): CommittedFile[] =>
  text(git, ["ls-tree", "-r", "-l", "-z", commit, "--", ...within])
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      // A name can have tabs of its own.
      const tab = entry.indexOf("\t");
      const [mode, , blob, size] = entry.slice(0, tab).split(/ +/);
      return { path: entry.slice(tab + 1), mode, blob, bytes: Number(size) };
    });

/** What of a world that acts on its own changes between two of its commits. */
export function includesChanged(
  git: Git,
  from: string,
  to: string,
): Included[] {
  const pluginsOf = (commit: string) => {
    try {
      const { kazusa } = JSON.parse(
        text(git, ["show", `${commit}:package.json`]),
      ) as {
        kazusa?: { plugins?: { load?: { paths?: readonly string[] } } };
      };
      return kazusa?.plugins;
    } catch {
      // A repository's release can hold anything.
      return undefined;
    }
  };
  const plugins = [pluginsOf(from), pluginsOf(to)] as const;
  const changed = text(git, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    from,
    to,
    "--",
    "shared",
    "workspaces",
  ]);
  const files = changed.split("\0").filter(Boolean);
  const folders = plugins
    .flatMap((one) => one?.load?.paths ?? [])
    .map((folder) => path.posix.normalize(`${`${folder}`.trim()}/`));
  return includesOf(files, {
    kazusa: {
      plugins:
        !isDeepStrictEqual(...plugins) ||
        // Its code may do whatever a file beside it says.
        files.some((file) => folders.some((folder) => file.startsWith(folder))),
    },
  });
}

/**
 * Throws unless all of `commit` may be in a published world. For one a registry
 * offers, before any of it is used: whoever runs the registry could be anyone.
 */
export function checkReleased(git: Git, commit: string): void {
  const files = filesOf(git, commit);
  const refuse = (what: string) =>
    new Error(`This world can't be used: ${what}.`);
  for (const file of files) {
    // An ordinary file: not a link, another repository or something to run.
    const rule = file.mode === "100644" ? releaseRule(file.path) : undefined;
    if (!rule) throw refuse(`${file.path} isn't something a world may have`);
    if (!rule.schema) continue;
    const raw = text(git, ["cat-file", "blob", file.blob]);
    const value = known(rule.schema, raw);
    if (value === undefined || !isDeepStrictEqual(value, JSON.parse(raw)))
      throw refuse(`${file.path} has settings a world may not have`);
  }
  if (!files.some(({ path }) => path === "package.json"))
    throw refuse("it has no package.json");
}
