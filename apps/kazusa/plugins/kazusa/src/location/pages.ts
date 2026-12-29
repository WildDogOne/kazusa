import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { placeDirs } from "../wiki-layout.ts";
import YAML from "yaml";
import { z } from "zod";
import { readFrontmatter } from "../markdown/frontmatter.ts";
import { parsePage } from "../memory/page.ts";

/**
 * Editing place pages so the map stays whole: a rename follows the place into
 * every page and card that names it, and a removal hands its areas and homes up
 * to the place it was in. Text is changed line by line, never re-serialized, so
 * what a person or a world's author wrote keeps its shape.
 */

export const PLACE_ID = /^[a-z0-9][a-z0-9_-]*$/u;

const OPENING = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A page's text with ids renamed: its id, references to it, links, and the
 * group entries of `known` and `in`.
 */
export function renamedText(
  text: string,
  renames: Record<string, string>,
): string {
  let next = text;
  for (const [from, to] of Object.entries(renames)) {
    next = next
      .replace(
        new RegExp(
          `^(\\s*(?:-\\s+)?(?:place_id|parent|home|to):\\s*)"?${escape(from)}"?[ \\t]*$`,
          "gm",
        ),
        `$1${to}`,
      )
      .replace(
        new RegExp(`(\\{\\s*to:\\s*)"?${escape(from)}"?(\\s*,)`, "g"),
        `$1${to}$2`,
      )
      .replace(
        new RegExp(`\\bentity\\.place\\.${escape(from)}\\b`, "g"),
        `entity.place.${to}`,
      )
      .replace(
        new RegExp(`\\[\\[${escape(from)}(\\s*(?:\\|[^\\]]*)?\\]\\])`, "g"),
        `[[${to}$1`,
      )
      // A group's id where who knows a page, or who is in one, names it.
      .replace(
        new RegExp(
          `^(\\s+)"?${escape(from)}"?(\\s*:\\s*(?:heard of|knows|close|member)\\s*)$`,
          "gm",
        ),
        `$1${to}$2`,
      )
      .replace(
        new RegExp(
          `([{,]\\s*)"?${escape(from)}"?(\\s*:\\s*(?:heard of|knows|close|member)\\s*[,}])`,
          "g",
        ),
        `$1${to}$2`,
      );
  }
  return next;
}

/**
 * Front matter whose `known` and `in` no longer name `refs` (in lower case).
 * Only a field that named one is written again. One left empty goes, as it
 * would read as null and spoil the page.
 */
function withoutGroups(opening: string, refs: ReadonlySet<string>): string {
  const start = opening.indexOf("\n") + 1;
  const yaml = OPENING.exec(opening)?.[1] ?? "";
  // Most pages name none of them, and parsing thousands takes a while. An
  // escape (`"\u0063lub"`) can hide one.
  const lower = yaml.toLowerCase();
  if (!yaml.includes("\\") && ![...refs].some((ref) => lower.includes(ref)))
    return opening;
  const document = YAML.parseDocument(yaml);
  if (document.errors.length || !YAML.isMap(document.contents)) return opening;
  const gone = (ref: unknown) => refs.has(String(ref).trim().toLowerCase());
  let next = yaml;
  // From the last field up, so the earlier ones stay where they are.
  for (const { key, value } of document.contents.items.toReversed()) {
    if (!YAML.isScalar(key) || (key.value !== "known" && key.value !== "in"))
      continue;
    if (!YAML.isNode(value) || !key.range || !value.range) continue;
    const said: unknown = value.toJS(document);
    let kept: unknown;
    let left: number;
    let all: number;
    if (typeof said === "string" || Array.isArray(said)) {
      const list: unknown[] = Array.isArray(said) ? said : said.split(",");
      const rest = list.filter((ref) => !gone(ref));
      [all, left] = [list.length, rest.length];
      kept = Array.isArray(said) ? rest : rest.join(",").trim();
    } else if (said && typeof said === "object") {
      const entries = Object.entries(said);
      const rest = entries.filter(([ref]) => !gone(ref));
      [all, left] = [entries.length, rest.length];
      kept = Object.fromEntries(rest);
    } else continue;
    if (left === all) continue;
    const before = next.slice(0, key.range[0]);
    const after = next.slice(value.range[2]);
    const field = left
      ? YAML.stringify({ [key.value]: kept }, { lineWidth: 0 })
      : "";
    next = before + field + after.replace(/^[ \t]*\r?\n/u, "");
  }
  if (next === yaml) return opening;
  next = next.replace(/\r?\n$/u, "");
  // Whatever it was, a page is never left worse than it was found.
  if (YAML.parseDocument(next).errors.length) return opening;
  // `---` twice with nothing between reads as text.
  if (!next) return "";
  return opening.slice(0, start) + next + opening.slice(start + yaml.length);
}

/**
 * A page's text once `page` is gone: links to it, by its id or one of `names`,
 * become the words they showed or its name, and `known` and `in` no longer name
 * it.
 */
export function withoutLinks(
  text: string,
  page: {
    readonly id: string;
    readonly name: string;
    readonly names: readonly string[];
  },
): string {
  const { id, name } = page;
  const refs = new Set([id, ...page.names].map((ref) => ref.toLowerCase()));
  const plain = (part: string, fallback: string) =>
    part.replace(
      /\[\[([^[\]|]+)(?:\|([^[\]]*))?\]\]/gu,
      (link, ref: string, words?: string) =>
        refs.has(ref.trim().toLowerCase()) ? words?.trim() || fallback : link,
    );
  const opening = OPENING.exec(text)?.[0] ?? "";
  // `everyone` there is the whole world, whatever a page is called.
  const groups = new Set([...refs].filter((ref) => ref !== "everyone"));
  const head = withoutGroups(opening, groups);
  // A name with YAML's own marks or a line break could break a summary.
  return (
    plain(head, /["'\\:#\r\n]/u.test(name) ? id : name) +
    plain(text.slice(opening.length), name)
  );
}

/** Which of `names` (in lower case) a page among `files` goes by too. */
function takenNames(
  files: readonly string[],
  names: readonly string[],
): Set<string> {
  const taken = new Set<string>();
  if (!names.length) return taken;
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    // Its file, front matter and, without a name there, its title.
    const head = [
      path.basename(file),
      OPENING.exec(text)?.[0],
      ...(text.match(/^# .+$/gmu) ?? []),
    ].join("\n");
    // Only one that says it somewhere, or may in an escape, is worth parsing.
    const lower = head.toLowerCase();
    if (!head.includes("\\") && !names.some((name) => lower.includes(name)))
      continue;
    const page = parsePage(text, file);
    for (const name of [page.id, page.name, ...page.aliases])
      taken.add(name.toLowerCase());
  }
  return taken;
}

/**
 * Takes the links to a deleted page out of each of `wikis`: every delete ends
 * here. One that still has a page of that id, as a character's own on someone
 * gone, keeps its links to it, and a name another page goes by still leads
 * there (`world` is the World Wiki). Returns what it rewrote.
 */
export function unlinkPage(params: {
  readonly world: string;
  readonly wikis: readonly string[];
  readonly page: {
    readonly id: string;
    readonly name: string;
    readonly aliases: readonly string[];
  };
  readonly cwd: string;
}): PageEdit[] {
  const { world, wikis, page, cwd } = params;
  const names = [page.name, ...page.aliases]
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  const inWorld = takenNames(markdownUnder(world), names);
  /** The names that lead nowhere now, for each page. */
  const lost = new Map<string, readonly string[]>();
  for (const wiki of wikis) {
    const files = markdownUnder(wiki);
    if (files.some((file) => path.basename(file) === `${page.id}.md`)) continue;
    const here = wiki === world ? inWorld : takenNames(files, names);
    const only = names.filter((name) => !inWorld.has(name) && !here.has(name));
    for (const file of files) lost.set(file, only);
  }
  return rewriteAll([...lost.keys()], cwd, (text, file) =>
    withoutLinks(text, {
      id: page.id,
      name: page.name,
      names: lost.get(file) ?? [],
    }),
  );
}

/**
 * A page's text once the place `id` is gone: an area it held is in `parent`
 * instead (top level when it had none), a home there moves to `parent`, and
 * connections to it go.
 */
export function withoutPlace(
  text: string,
  removed: {
    readonly id: string;
    readonly parent?: string;
  },
): string {
  const { id, parent } = removed;
  const opening = OPENING.exec(text);
  if (!opening) return text;
  const newline = opening[0].includes("\r\n") ? "\r\n" : "\n";
  const lines = opening[1].split(/\r?\n/u);
  const value = `"?${escape(id)}"?[ \\t]*$`;
  const out: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const key = new RegExp(`^(parent|home):\\s*${value}`).exec(line);
    if (key) {
      if (parent !== undefined) out.push(`${key[1]}: ${parent}`);
      // Without an area above it a home stays named, for lint to report.
      else if (key[1] === "home") out.push(line);
      continue;
    }
    if (new RegExp(`^\\s*-\\s*\\{\\s*to:\\s*"?${escape(id)}"?\\s*,`).test(line))
      continue;
    const item = new RegExp(`^(\\s*)-\\s+to:\\s*${value}`).exec(line);
    if (item) {
      // The rest of the item is indented further than its dash.
      const indent = item[1].length;
      while (
        index + 1 < lines.length &&
        /^\s*\S/u.test(lines[index + 1]) &&
        /^\s*/u.exec(lines[index + 1])![0].length > indent
      )
        index++;
      continue;
    }
    out.push(line);
  }
  // `connections:` with every item gone would read as null.
  const listed = out.findIndex((line) => /^connections:\s*$/u.test(line));
  if (listed !== -1 && !/^\s*-/u.test(out[listed + 1] ?? ""))
    out[listed] = "connections: []";
  return `---${newline}${out.join(newline)}${newline}---${newline}${text.slice(opening[0].length)}`;
}

/** Writes a page whole or not at all. */
function writeAtomic(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${randomUUID()}.tmp`,
  );
  writeFileSync(temporary, text, { flag: "wx" });
  renameSync(temporary, file);
}

/**
 * Mends the other pages once `file` is deleted or changed. If that fails, the
 * page is as it was, so the same change can be tried again.
 */
export function orRestore<T>(file: string, text: string, mend: () => T): T {
  try {
    return mend();
  } catch (error) {
    writeAtomic(file, text);
    throw error;
  }
}

/** Every Markdown file under a wiki, hidden folders (trash, temp) skipped. */
function markdownUnder(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && entry.name.endsWith(".md")) found.push(file);
    }
  };
  walk(root);
  return found.sort();
}

/** A page rewritten, by its path from the Gateway's working directory. */
interface PageEdit {
  readonly path: string;
  readonly before: string;
  readonly after: string;
}

/** Puts pages just rewritten back as they were. */
function undoEdits(edits: readonly PageEdit[], base: string): void {
  for (const { path: page, before } of edits)
    writeAtomic(path.resolve(base, page), before);
}

/** Rewrites each page `change` changes: all of them, or none if one fails. */
function rewriteAll(
  files: readonly string[],
  base: string,
  change: (text: string, file: string) => string,
): PageEdit[] {
  const edits = files.flatMap((file) => {
    const before = readFileSync(file, "utf8");
    const after = change(before, file);
    const page = path.relative(base, file).split(path.sep).join("/");
    return after === before ? [] : [{ path: page, before, after }];
  });
  try {
    for (const { path: page, after } of edits)
      writeAtomic(path.resolve(base, page), after);
  } catch (error) {
    undoEdits(edits, base);
    throw error;
  }
  return edits;
}

const pathsOf = (edits: readonly PageEdit[]): string[] =>
  edits.map((edit) => edit.path);

const PLACE_FIELDS = z.object({
  place_id: z.string().optional(),
  name: z.string().optional(),
  parent: z.string().optional(),
});

/** The page holding a place: `<id>.md`, else whichever says `place_id: <id>`. */
export function placeFile(wikiDir: string, id: string): string | undefined {
  const fields = (file: string) => {
    try {
      return readFrontmatter(readFileSync(file, "utf8"), PLACE_FIELDS).data;
    } catch {
      return {};
    }
  };
  for (const dir of placeDirs(wikiDir)) {
    const named = path.join(dir, `${id}.md`);
    if (existsSync(named) && fields(named).place_id === id) return named;
  }
  return placeDirs(wikiDir)
    .flatMap((dir) => markdownUnder(dir))
    .find((file) => fields(file).place_id === id);
}

/**
 * Renames a place everywhere it is written: its page (moved to `<to>.md`),
 * every World Wiki page that names it, and in each wiki under `workspaces`, the
 * character's card and their links. Returns the pages rewritten besides its
 * own, relative to the Gateway's working directory.
 */
export function renamePlacePages(params: {
  readonly wikiDir: string;
  readonly workspaces: readonly string[];
  readonly from: string;
  readonly to: string;
  readonly cwd: string;
}): string[] {
  const { wikiDir, from, to, cwd } = params;
  if (!PLACE_ID.test(to))
    throw new Error(
      `"${to}" can't be a place id: use lowercase letters, digits, _ or -.`,
    );
  const source = placeFile(wikiDir, from);
  if (!source) throw new Error(`No place page for ${from}.`);
  const target = path.join(path.dirname(source), `${to}.md`);
  if (placeFile(wikiDir, to) || existsSync(target))
    throw new Error(`There is already a place called ${to}.`);
  // Characters, places and concepts share one namespace of ids.
  const taken = markdownUnder(wikiDir).find(
    (file) => path.basename(file) === `${to}.md`,
  );
  if (taken)
    throw new Error(
      `There is already a page called ${to} (${path.relative(wikiDir, taken)}).`,
    );
  const renames = { [from]: to };
  // The new page first: there is never a moment with neither.
  writeAtomic(target, renamedText(readFileSync(source, "utf8"), renames));
  unlinkSync(source);
  const change = (text: string) => renamedText(text, renames);
  const changed = pathsOf(
    rewriteAll(
      markdownUnder(wikiDir).filter((file) => file !== target),
      cwd,
      change,
    ),
  );
  for (const workspace of params.workspaces) {
    const root = path.join(workspace, "wiki");
    const card =
      markdownUnder(root).find(
        (file) => path.basename(file) === `${from}.md`,
      ) ?? path.join(root, "concepts", `${from}.md`);
    const moved = path.join(path.dirname(card), `${to}.md`);
    if (existsSync(card) && !existsSync(moved)) {
      writeAtomic(moved, change(readFileSync(card, "utf8")));
      unlinkSync(card);
      changed.push(path.relative(cwd, moved).split(path.sep).join("/"));
    }
    changed.push(...pathsOf(rewriteAll(markdownUnder(root), cwd, change)));
  }
  return changed;
}

/**
 * A place's new name on each character's card for it, so their own wiki calls
 * it what the world now does. Returns the cards rewritten, relative to `cwd`.
 */
export function renameCards(params: {
  readonly workspaces: readonly string[];
  readonly id: string;
  readonly name: string;
  readonly cwd: string;
}): string[] {
  const changed: string[] = [];
  const line = `name: ${JSON.stringify(params.name)}`;
  for (const workspace of params.workspaces)
    for (const dir of ["concepts", path.join("entities", "places")]) {
      const card = path.join(workspace, "wiki", dir, `${params.id}.md`);
      if (!existsSync(card)) continue;
      const text = readFileSync(card, "utf8");
      const next = text.replace(
        /^(---\r?\n[\s\S]*?)^name:.*$/mu,
        (_, head: string) => `${head}${line}`,
      );
      if (next === text) continue;
      writeAtomic(card, next);
      changed.push(path.relative(params.cwd, card).split(path.sep).join("/"));
    }
  return changed;
}

/**
 * Deletes a place page for good and mends the World Wiki around it. Characters'
 * own cards stay, since they remember a place that's gone; in a wiki without
 * one (`workspaces`), links to it go as they do in the world's. `file` picks
 * one page when two say the same `place_id`; while another still does, the
 * place stays and nothing else changes. Returns the pages rewritten, relative
 * to the Gateway's working directory.
 */
export function removePlacePages(params: {
  readonly wikiDir: string;
  readonly workspaces: readonly string[];
  readonly id: string;
  readonly file?: string;
  readonly cwd: string;
  /**
   * The page as it is to stay, no longer a place: kept, and links to it with
   * it; else the page is deleted.
   */
  readonly keepAs?: string;
}): { readonly parent?: string; readonly changed: string[] } {
  const { wikiDir, id, cwd, keepAs } = params;
  const source = params.file ?? placeFile(wikiDir, id);
  if (!source || !existsSync(source))
    throw new Error(`No place page for ${id}.`);
  const text = readFileSync(source, "utf8");
  let fields: z.infer<typeof PLACE_FIELDS> = {};
  try {
    fields = readFrontmatter(text, PLACE_FIELDS).data;
  } catch {
    // A page that doesn't parse held nothing the map used.
  }
  const parent = fields.parent === id ? undefined : fields.parent;
  if (keepAs === undefined) unlinkSync(source);
  else writeAtomic(source, keepAs);
  if (placeFile(wikiDir, id)) return { changed: [] };
  const changed = orRestore(source, text, () => {
    const mended = rewriteAll(
      markdownUnder(wikiDir).filter((file) => file !== source),
      cwd,
      (page) =>
        withoutPlace(page, {
          id,
          ...(parent === undefined ? {} : { parent }),
        }),
    );
    if (keepAs !== undefined) return mended;
    try {
      const unlinked = unlinkPage({
        world: wikiDir,
        wikis: [
          wikiDir,
          ...params.workspaces.map((dir) => path.join(dir, "wiki")),
        ],
        page: { ...parsePage(text, source), id },
        cwd,
      });
      return [...mended, ...unlinked];
    } catch (error) {
      undoEdits(mended, cwd);
      throw error;
    }
  });
  return {
    ...(parent === undefined ? {} : { parent }),
    changed: [...new Set(pathsOf(changed))],
  };
}
