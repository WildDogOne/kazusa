/**
 * A world's versions. Nothing here needs Node, so the frontend's pages can read
 * it too.
 */

/** A version as registries take them: three plain numbers, such as `1.2.0`. */
export const WORLD_VERSION = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/;

/** Dotted numbers, by number; a suffix such as `-beta` is ignored. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff) return Math.sign(diff);
  }
  return 0;
}

/**
 * The release a copy of Kazusa is, or goes on from: `0.12.0` of
 * `0.12.0-3-g5a32cac`. Null when its version names none.
 */
export const kazusaRelease = (version: unknown): string | null =>
  (typeof version === "string" &&
    /^v?(\d+\.\d+\.\d+)(?![\d.])/.exec(version)?.[1]) ||
  null;

/**
 * The Kazusa a world was made with (`kazusa.madeWith`), when it's newer than
 * the one `running`: the world may need what this copy doesn't have yet.
 */
export function newerKazusa(
  madeWith: unknown,
  running: string | null | undefined,
): string | null {
  const [made, mine] = [kazusaRelease(madeWith), kazusaRelease(running)];
  return made && mine && compareVersions(made, mine) > 0 ? made : null;
}

const parts = (version: string): number[] =>
  version
    .replace(/^v/, "")
    .split(/[-+]/)[0]
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);

type Files = readonly { readonly path: string }[];

/** The World Wiki's pages: everyone and everything players may rely on. */
const pagesOf = (files: Files): Set<string> =>
  new Set(
    files
      .map(({ path }) => path)
      .filter((path) => /^shared\/wiki\//.test(path)),
  );

/**
 * The version after `last`, which had the files `before`, for one that has the
 * files `now`: the next major when a page of the World Wiki is gone or renamed,
 * minor when one is new, patch otherwise. `1.0.0` when there's no `last`.
 */
export function nextVersion(
  last: string | null,
  before: Files,
  now: Files,
): string {
  if (!last) return "1.0.0";
  const [major = 0, minor = 0, patch = 0] = parts(last);
  const [had, has] = [pagesOf(before), pagesOf(now)];
  if (had.difference(has).size) return `${major + 1}.0.0`;
  if (has.difference(had).size) return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}
