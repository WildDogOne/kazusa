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

/** The whole of a page that does not exist yet. */
export function newPage(name: string, learned: string): string {
  return `---\nname: ${JSON.stringify(name)}\nlearned: ${JSON.stringify(learned)}\n---\n\n# ${name}\n`;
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

/** How memory changes a view in a night: one line rewritten, or a new one. */
export interface ViewEdit {
  /** What they now know of them, joined to the view as its own paragraph. */
  readonly add?: string;
  /** A line of the view, as written, that stopped being true. */
  readonly replace?: string;
  /** What `replace` is now; empty lets the line go. */
  readonly with?: string;
}

/**
 * `text` as a quote is matched: letters and digits, lower case, one space for
 * any run of space or line break, punctuation left out; `from` and `to` are
 * where each of its characters came from in `text`.
 */
function matchable(text: string): {
  readonly flat: string;
  readonly from: number[];
  readonly to: number[];
} {
  let flat = "";
  const from: number[] = [];
  const to: number[] = [];
  let at = 0;
  for (const char of text) {
    const end = at + char.length;
    if (/[\p{L}\p{N}]/u.test(char))
      // One entry per UTF-16 unit, as `indexOf` and `length` count.
      for (const unit of char.toLowerCase().split("")) {
        flat += unit;
        from.push(at);
        to.push(end);
      }
    else if (/\s/.test(char) && flat && !flat.endsWith(" ")) {
      flat += " ";
      from.push(at);
      to.push(end);
    }
    at = end;
  }
  return { flat, from, to };
}

const flat = (text: string): string => matchable(text).flat.trim();

/** Letters a word goes on across: not scripts written without spaces. */
const joined = (a = "", b = ""): boolean =>
  /[\p{L}\p{N}]/u.test(a) &&
  /[\p{L}\p{N}]/u.test(b) &&
  !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(
    a + b,
  );

/** Whether `text` has `words` whole, not as part of a longer word. */
function said(text: string, words: string): boolean {
  const at = wholeAt(text, words);
  return (
    at >= 0 &&
    !joined(text[at - 1], words[0]) &&
    !joined(words.at(-1), text[at + words.length])
  );
}

/**
 * Where `words` stand whole in `text` (both matchable): not the start of a
 * longer word ("tea" in "teaching"); else where they stand at all; -1 for
 * nowhere.
 */
function wholeAt(text: string, words: string): number {
  if (!words) return -1;
  const first = text.indexOf(words);
  for (let at = first; at >= 0; at = text.indexOf(words, at + 1))
    if (
      !joined(text[at - 1], words[0]) &&
      !joined(words.at(-1), text[at + words.length])
    )
      return at;
  return first;
}

/** The body of one `##` section, or "". */
function sectionOf(raw: string, title: string): string {
  return (
    raw.match(
      new RegExp(
        `^## ${title}[ \\t]*\\r?\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`,
        "im",
      ),
    )?.[1] ?? ""
  );
}

/**
 * The view edited the way a night changes what someone knows (memory.md §7.5):
 * the rest stays word for word. `replace` is spliced exactly where its words
 * stand, across line breaks and whatever their case or punctuation. When it
 * isn't in the view, `missing` says where it is instead (an open thread, a
 * note) and the view keeps it; without `with`, the line is kept and `missing`
 * asks for it. `add` joins as its own paragraph unless the view says it
 * already.
 */
export function withViewEdit(
  raw: string,
  edit: ViewEdit,
): {
  readonly raw: string;
  readonly missing?: "thread" | "note" | "line" | "with";
} {
  let lead = leadOf(raw);
  let missing: "thread" | "note" | "line" | "with" | undefined;
  if (edit.replace?.trim()) {
    const target = flat(edit.replace);
    const view = matchable(lead);
    const at = wholeAt(view.flat, target);
    if (at < 0) {
      const where = (body: string): boolean =>
        Boolean(target) && flat(body).includes(target.slice(0, 60));
      missing = where(sectionOf(raw, "Open threads"))
        ? "thread"
        : where(sectionOf(raw, "Notes"))
          ? "note"
          : "line";
    } else if (edit.with === undefined) missing = "with";
    else {
      const start = view.from[at];
      let end = view.to[at + target.length - 1];
      const now = edit.with.trim();
      // The line's own closing punctuation goes with it when what replaces it
      // closes a sentence too, or when it is let go.
      if (!now || /[.!?…。！？]["')\]」』）]*$/u.test(now))
        end += /^[.!?…,;:。！？，；：]*["')\]」』）]*/u.exec(
          lead.slice(end),
        )![0].length;
      if (now) lead = `${lead.slice(0, start)}${now}${lead.slice(end)}`;
      else {
        let before = lead.slice(0, start).replace(/[ \t]+$/, "");
        const after = lead.slice(end).replace(/^[ \t]+/, "");
        // A list item let go whole takes its marker with it.
        const marker = /(?:^|\n)[ \t]*(?:[-*+]|\d+[.)])$/.exec(before);
        if (marker && (!after || after.startsWith("\n")))
          before = before.slice(0, marker.index);
        const joint =
          before && after && !before.endsWith("\n") && !after.startsWith("\n")
            ? " "
            : "";
        lead = `${before}${joint}${after}`
          .replace(/[ \t]+\n/g, "\n")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
      }
    }
  }
  const added = edit.add?.trim();
  if (added && !said(flat(lead), flat(added)))
    lead = lead ? `${lead}\n\n${added}` : added;
  return {
    raw: lead === leadOf(raw) ? raw : withLead(raw, lead),
    ...(missing ? { missing } : {}),
  };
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
 * again is not doubled, and past `cap` the oldest goes. A night rewrites the
 * list whole (`reflect`'s `openThreads`), closing what is settled.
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

/** Keeps the newest notes, and always what they have always known. */
export function withNoteCap(raw: string, cap: number): string {
  const heading = raw.match(/^## Notes[ \t]*\r?\n+/m);
  if (heading?.index === undefined) return raw;
  const start = heading.index + heading[0].length;
  const next = raw.slice(start).search(/^## /m);
  const end = next < 0 ? raw.length : start + next;
  // A note is its `- date (…):` line and the indented lines wrapped under it.
  const notes: string[][] = [];
  for (const line of raw.slice(start, end).split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (/^\s/.test(line) && notes.length) notes[notes.length - 1].push(line);
    else notes.push([line]);
  }
  if (notes.length <= cap) return raw;
  const newest = [...notes].sort((a, b) =>
    b[0].slice(2, 12).localeCompare(a[0].slice(2, 12)),
  );
  const kept = newest.filter(
    (note, at) => at < cap || note[0].includes(" (always known, "),
  );
  return `${raw.slice(0, start)}${kept.map((note) => note.join("\n")).join("\n")}\n${next < 0 ? "" : "\n"}${raw.slice(end)}`;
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
