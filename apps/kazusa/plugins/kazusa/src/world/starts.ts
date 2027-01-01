import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { START } from "../wiki-layout.ts";
import { keptNights, turnsOfNights, type KeptNight } from "./saves.ts";

/**
 * How each character started, kept in `.start/` for publishing (the kazusa
 * skill's `references/worlds.md`, "Publishing"): copied before their first
 * story, or put together from the nights an older Kazusa kept.
 *
 * Imports only Node's own modules at run time, so `scripts/dev.mjs` uses it.
 */

/** How many nights an older Kazusa kept of each character, latest first. */
export const NIGHTS_KEPT = 7;

/** A page a night can have changed, by its path in their folder. */
const OWN_PAGE = /^(?:MEMORY|wiki\/(?:characters|concepts|entities)\/.+)\.md$/;
const DIARY = "wiki/days";
/** What playing made, and nobody publishes. */
const LIVED = [DIARY, "wiki/stories"];

/**
 * Copies `MEMORY.md` and `wiki/` of `workspace` to its `.start/`, all or
 * nothing, with `before` in place of the pages it names (null: there was
 * none).
 */
export function writeStart(
  workspace: string,
  before: ReadonlyMap<string, string | null> = new Map(),
): void {
  const start = path.join(workspace, START);
  const copy = `${start}.tmp`;
  rmSync(copy, { recursive: true, force: true });
  mkdirSync(copy, { recursive: true });
  const memory = path.join(workspace, "MEMORY.md");
  writeFileSync(
    path.join(copy, "MEMORY.md"),
    existsSync(memory) ? readFileSync(memory, "utf8") : "",
  );
  const wiki = path.join(workspace, "wiki");
  const lived = LIVED.map((folder) => path.join(workspace, folder));
  if (existsSync(wiki))
    cpSync(wiki, path.join(copy, "wiki"), {
      recursive: true,
      filter: (file) => !lived.includes(file),
    });
  for (const [file, content] of before) {
    const to = path.join(copy, file);
    rmSync(to, { force: true });
    if (content === null) continue;
    mkdirSync(path.dirname(to), { recursive: true });
    writeFileSync(to, content);
  }
  renameSync(copy, start);
}

/**
 * Drops the copy of how the character of `workspace` started: from here on,
 * they go out as the last version has them. A diary, empty or not, still says
 * they slept.
 */
export function dropStart(workspace: string): void {
  const start = path.join(workspace, START);
  if (!existsSync(start)) return;
  const diary = path.join(workspace, DIARY);
  mkdirSync(diary, { recursive: true });
  writeFileSync(path.join(diary, ".gitkeep"), "");
  rmSync(start, { recursive: true });
}

/**
 * The lines of a page that tell it from others: no headings, and of its front
 * matter none short.
 */
function linesOf(content: string): string[] {
  const front = /^---\r?\n[^]*?\r?\n---(?=\r?\n|$)/.exec(content)?.[0] ?? "";
  const lines = (text: string) =>
    text.split(/\r?\n/).map((line) => line.trim());
  return [
    ...lines(front).filter((line) => line.length >= 20),
    ...lines(content.slice(front.length)),
  ].filter((line) => line && !line.startsWith("#"));
}

/**
 * Every page `id`'s nights changed that is still there, as it was before the
 * first of them. Undefined unless that's certain, since a page mistaken for its
 * creator's would be published with what `id` lived through:
 *
 * - An older night may be gone once `NIGHTS_KEPT` are there.
 * - A night cut short changed pages and wasn't kept, nor was one undone: then
 *   their transcript has more turns that went over a day than nights.
 * - A page renamed or merged since holds what a night wrote, under a name no
 *   night knows.
 */
function beforeNights(
  world: string,
  id: string,
  nights: readonly KeptNight[],
): Map<string, string | null> | undefined {
  if (!nights.length || nights.length >= NIGHTS_KEPT) return undefined;
  const home = path.join(world, "workspaces", id);
  const pages = readdirSync(home, { recursive: true, encoding: "utf8" })
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => OWN_PAGE.test(file));
  const before = new Map<string, string | null>();
  const written = new Set<string>();
  // Latest first, so the first night's is what stays.
  for (const { preimages, postimages } of nights)
    for (const [kept, content] of Object.entries(preimages)) {
      // As the machine they slept on writes it.
      const file = kept.replaceAll("\\", "/");
      if (file.startsWith(`${DIARY}/`)) continue;
      if (!OWN_PAGE.test(file)) return undefined;
      if (pages.includes(file)) before.set(file, content);
      const had = new Set(linesOf(content ?? ""));
      for (const line of linesOf(postimages[kept] ?? ""))
        if (!had.has(line)) written.add(line);
    }
  for (const file of pages)
    if (
      !before.has(file) &&
      linesOf(readFileSync(path.join(home, file), "utf8")).some((line) =>
        written.has(line),
      )
    )
      return undefined;
  return turnsOfNights(world, id) === nights.length ? before : undefined;
}

/**
 * Puts together `.start/` for everyone who slept in a Kazusa that kept none,
 * where their nights say for certain how they started. Returns who got one.
 * Only with the Gateway stopped, and for a world no version of which is
 * published: from then on, that version is how they started.
 */
export function recoverStarts(world: string): string[] {
  const workspaces = path.join(world, "workspaces");
  if (!existsSync(workspaces)) return [];
  const nights = keptNights(world);
  const recovered: string[] = [];
  for (const entry of readdirSync(workspaces, { withFileTypes: true })) {
    const id = entry.name;
    const home = path.join(workspaces, id);
    // What stories wrote since is no night's, and would pass for how they began.
    if (
      !entry.isDirectory() ||
      [START, "wiki/stories"].some((made) => existsSync(path.join(home, made)))
    )
      continue;
    const before = beforeNights(world, id, nights.get(id) ?? []);
    if (!before) continue;
    writeStart(home, before);
    recovered.push(id);
  }
  return recovered;
}
