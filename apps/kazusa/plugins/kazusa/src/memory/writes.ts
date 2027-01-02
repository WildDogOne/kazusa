import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { Certainty } from "./page.ts";
import { noteWrite } from "../recorder/calls.ts";

const MAX_ATTEMPTS = 3;

const hash = (text: string): string =>
  createHash("sha256").update(text).digest("hex");
const read = (file: string): string | undefined =>
  existsSync(file) ? readFileSync(file, "utf8") : undefined;

/**
 * Applies one operation to a file: read, change, and if someone else wrote
 * meanwhile, start over from what they wrote, so a human edit always survives.
 */
export function applyOperation(
  file: string,
  operation: (current: string | undefined) => string,
): void {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const before = read(file);
    const next = operation(before);
    const current = read(file);
    if ((before && hash(before)) !== (current && hash(current))) continue;
    mkdirSync(path.dirname(file), { recursive: true });
    const temporary = path.join(
      path.dirname(file),
      `.${path.basename(file)}.${randomUUID()}.tmp`,
    );
    writeFileSync(temporary, next, { flag: "wx" });
    renameSync(temporary, file);
    noteWrite(file, next);
    return;
  }
  throw new Error(`${path.basename(file)} kept changing; try again.`);
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

export interface NewNote {
  readonly date: string;
  readonly source: string;
  readonly certainty: Certainty;
  readonly text: string;
}

/** The newest note goes first, under `## Notes`, which is made if missing. */
export function withNote(raw: string, note: NewNote): string {
  const line = `- ${note.date} (${note.source}, ${note.certainty}): ${oneLine(note.text)}`;
  const heading = raw.match(/^## Notes[ \t]*\r?\n+/m);
  if (heading?.index !== undefined) {
    const at = heading.index + heading[0].length;
    return `${raw.slice(0, at)}${line}\n${raw.slice(at)}`;
  }
  return `${raw.trimEnd()}\n\n## Notes\n\n${line}\n`;
}

/** A plan goes under its day's heading in `MEMORY.md`, which is made if missing. */
export function withPlan(raw: string, date: string, plan: string): string {
  const title = `## Plans recorded for ${date}`;
  const at = raw.indexOf(title);
  const line = `- ${oneLine(plan)}`;
  if (at < 0) return `${raw.trimEnd()}\n\n${title}\n\n${line}\n`;
  const rest = raw.slice(at + title.length);
  const next = rest.search(/^## /m);
  const end = next < 0 ? raw.length : at + title.length + next;
  const section = raw.slice(at, end).trimEnd();
  return `${raw.slice(0, at)}${section}\n${line}\n${next < 0 ? "" : "\n"}${raw.slice(end)}`;
}

/** The plans under `date`'s heading in `MEMORY.md`, each one line. */
export function plansOn(raw: string, date: string): string[] {
  const title = `## Plans recorded for ${date}`;
  const at = raw.indexOf(title);
  if (at < 0) return [];
  const rest = raw.slice(at + title.length);
  const next = rest.search(/^## /m);
  return (next < 0 ? rest : rest.slice(0, next))
    .split(/\r?\n(?=- )/)
    .map((line) =>
      line
        .replace(/^\s*-\s*/, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean);
}

/**
 * The whole of a page that does not exist yet; `personId` for someone whose id
 * is not the page's (a visitor's `guest:<id>`).
 */
export function newPage(
  name: string,
  learned: string,
  personId?: string,
): string {
  const peer = personId ? `peer_id: ${JSON.stringify(personId)}\n` : "";
  return `---\nname: ${JSON.stringify(name)}\nlearned: ${JSON.stringify(learned)}\n${peer}---\n\n# ${name}\n`;
}

const OPENING = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Sets one simple front matter field, leaving the rest as it was written. */
export function withField(raw: string, field: string, value: string): string {
  const opening = raw.match(OPENING);
  const line = `${field}: ${value}`;
  if (!opening) return `---\n${line}\n---\n\n${raw}`;
  const newline = opening[0].includes("\r\n") ? "\r\n" : "\n";
  const lines = opening[1] !== undefined ? opening[1].split(/\r?\n/) : [];
  const key = new RegExp(`^${escapeRegExp(field)}:(?:\\s|$)`);
  const start = lines.findIndex((entry) => key.test(entry));
  if (start === -1) {
    lines.push(line);
  } else {
    // A YAML value can continue on indented lines (or unindented sequence items),
    // with blank lines inside a block scalar before another indented line.
    let end = start + 1;
    for (let probe = start + 1; probe < lines.length; probe++) {
      const entry = lines[probe];
      if (/^\s*$/.test(entry)) continue;
      if (/^(?:\s+\S|-(?:\s|$))/.test(entry)) {
        end = probe + 1;
        continue;
      }
      break;
    }
    lines.splice(start, end - start, line);
  }
  return `---${newline}${lines.join(newline)}${newline}---${newline}${raw.slice(opening[0].length)}`;
}

/** Replaces a page's lead, the text between the H1 and the first section. */
export function withLead(raw: string, lead: string): string {
  const opening = raw.match(OPENING)?.[0] ?? "";
  const body = raw.slice(opening.length);
  const title = body.match(/^\s*# .+\r?\n/)?.[0] ?? "";
  const rest = body.slice(title.length);
  const section = rest.search(/^## /m);
  const tail = section < 0 ? "" : rest.slice(section);
  return `${opening}${title ? `${title.trimEnd()}\n\n` : "\n"}${lead.trim()}\n${tail ? `\n${tail}` : ""}`;
}

/** A page's lead: the text between the H1 and the first section. */
export function leadOf(raw: string): string {
  const opening = raw.match(OPENING)?.[0] ?? "";
  const body = raw.slice(opening.length);
  const title = body.match(/^\s*# .+\r?\n/)?.[0] ?? "";
  const rest = body.slice(title.length);
  const section = rest.search(/^## /m);
  return (section < 0 ? rest : rest.slice(0, section)).trim();
}

/** The body of one `##` section, or "". */
export function sectionOf(raw: string, title: string): string {
  return (
    raw.match(
      new RegExp(
        `^## ${title}[ \\t]*\\r?\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`,
        "im",
      ),
    )?.[1] ?? ""
  );
}

/** Replaces one `##` section's body, or adds the section before `## Notes`. */
export function withSection(raw: string, title: string, body: string): string {
  const at = raw.search(new RegExp(`^## ${title}[ \\t]*$`, "im"));
  const block = `## ${title}\n\n${body.trim()}\n`;
  if (at >= 0) {
    const after = raw.slice(at + 3).search(/^## /m);
    const end = after < 0 ? raw.length : at + 3 + after;
    return `${raw.slice(0, at)}${block}${after < 0 ? "" : "\n"}${raw.slice(end)}`;
  }
  const notes = raw.search(/^## Notes[ \t]*$/m);
  return notes >= 0
    ? `${raw.slice(0, notes)}${block}\n${raw.slice(notes)}`
    : `${raw.trimEnd()}\n\n${block}`;
}

/**
 * The most open threads a page keeps: they show whole whenever that person is
 * in front of them, so a long list would cost every turn with them.
 */
export const THREADS_KEPT = 4;

/**
 * One more thread left open with them, the newest last: the same thread said
 * again is not doubled, and past `cap` the oldest goes.
 */
export function withThread(
  raw: string,
  thread: string,
  cap: number = THREADS_KEPT,
): string {
  const text = thread.replace(/\s+/g, " ").trim();
  const same = (line: string): boolean =>
    line.toLowerCase() === text.toLowerCase();
  const threads = sectionOf(raw, "Open threads")
    .split(/\r?\n/)
    .map((line) => line.match(/^\s*[-*]\s+(.*\S)\s*$/)?.[1])
    .filter((line): line is string => Boolean(line) && !same(line!));
  const kept = [...threads, text].slice(-cap);
  return withSection(
    raw,
    "Open threads",
    kept.map((line) => `- ${line}`).join("\n"),
  );
}

/** Words that tell no promise from another. */
const COMMON = new Set(
  "a an and are as at be been by did do done for from had has have i in is it its me my of on or our she he they the their them this that to us was we were will with you your hard_block soft_goal".split(
    " ",
  ),
);

const tellingWords = (text: string): Set<string> =>
  new Set(
    (
      text
        .toLowerCase()
        .replace(/['’]s\b/gu, "")
        .match(/[\p{L}\p{N}_]+/gu) ?? []
    ).filter((word) => !COMMON.has(word)),
  );

/** How much of what someone called it a line must hold to be meant. */
const MEANT_SHARE = 0.6;

/**
 * The lines `words` mean, as someone names what is done ("the birthday
 * parfait"): those holding the most of its telling words, and enough of them.
 * More than one when they fit equally well.
 */
export function linesMeant(lines: readonly string[], words: string): string[] {
  const wanted = [...tellingWords(words)];
  if (!wanted.length) return [];
  const shares = lines.map((line) => {
    const held = tellingWords(line);
    return wanted.filter((word) => held.has(word)).length / wanted.length;
  });
  const best = Math.max(0, ...shares);
  return best < MEANT_SHARE
    ? []
    : lines.filter((_line, at) => shares[at] === best);
}

/** The threads a page leaves open, each one line. */
export function threadsOf(raw: string): string[] {
  return sectionOf(raw, "Open threads")
    .split(/\r?\n(?=\s*[-*]\s)/)
    .map((line) => oneLine(line.replace(/^\s*[-*]\s+/, "")))
    .filter(Boolean);
}

/** The page with `thread` (as `threadsOf` gives it) no longer open. */
export function withoutThread(raw: string, thread: string): string {
  const open = threadsOf(raw);
  const kept = open.filter((line) => line !== thread);
  if (kept.length === open.length) return raw;
  return withSection(
    raw,
    "Open threads",
    kept.map((line) => `- ${line}`).join("\n"),
  );
}

/** The days `MEMORY.md` records plans for. */
export function planDays(raw: string): string[] {
  return [...raw.matchAll(/^## Plans recorded for (\d{4}-\d{2}-\d{2})/gm)].map(
    (match) => match[1],
  );
}

/** `MEMORY.md` without `plan` (as `plansOn` gives it) on `date`. */
export function withoutPlan(raw: string, date: string, plan: string): string {
  const plans = plansOn(raw, date);
  const kept = plans.filter((line) => line !== plan);
  if (kept.length === plans.length) return raw;
  const at = raw.indexOf(`## Plans recorded for ${date}`);
  const next = raw.slice(at + 3).search(/^## /m);
  const after = next < 0 ? "" : raw.slice(at + 3 + next);
  const before = raw.slice(0, at);
  if (!kept.length) return after ? before + after : `${before.trimEnd()}\n`;
  const lines = kept.map((line) => `- ${line}`).join("\n");
  return `${before}## Plans recorded for ${date}\n\n${lines}\n${after ? `\n${after}` : ""}`;
}

/**
 * `MEMORY.md` with each `## Plans recorded for <date>` heading replaced by
 * `heading(date)`: how the day reads to the character now. The file keeps the
 * date.
 */
export function withPlanHeadings(
  raw: string,
  heading: (date: string) => string,
): string {
  return raw.replace(
    /^## Plans recorded for (\d{4}-\d{2}-\d{2})[^\n]*$/gm,
    (_line: string, date: string) => `## ${heading(date)}`,
  );
}

/** Drops `## Plans recorded for <date>` sections for days already past. */
export function withoutPlansBefore(raw: string, date: string): string {
  return raw.replace(
    /^## Plans recorded for (\d{4}-\d{2}-\d{2})[^\n]*\n[\s\S]*?(?=^## |(?![\s\S]))/gm,
    (section: string, day: string) => (day < date ? "" : section),
  );
}
