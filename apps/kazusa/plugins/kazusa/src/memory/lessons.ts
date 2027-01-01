import { type Linkable, linkTo } from "./story-page.ts";
import { sectionOf, withSection } from "./writes.ts";

/**
 * What a character learned (memory.md §7.8): a line for each lesson on the page
 * of whom or what it is about, or in `MEMORY.md` for themselves, newest first,
 * with the stories that taught it.
 */

/** The section that holds them. */
export const LEARNED = "What I learned";
/** Lessons one page keeps, as all of them are shown: the oldest give way. */
const KEPT = 6;

export interface Lesson {
  /** Sim date. */
  readonly date: string;
  readonly text: string;
}

const LINE = /^- (\d{4}-\d{2}-\d{2}): (.+?)(?: \(from \[\[.*\]\]\))?$/;
const lessonOf = (line: string): Lesson | undefined => {
  const [, date, text] = LINE.exec(line.trim()) ?? [];
  return text ? { date, text } : undefined;
};

/** The lessons in a section's text. */
export const lessonsIn = (body: string): Lesson[] =>
  body.split("\n").flatMap((line) => lessonOf(line) ?? []);

/** Adds a lesson, unless the page has it. */
export function withLesson(
  raw: string,
  { date, text }: Lesson,
  from: readonly Required<Pick<Linkable, "id"> & { readonly name: string }>[],
): string {
  const lines = sectionOf(raw, LEARNED).split("\n");
  if (lines.some((line) => lessonOf(line)?.text === text)) return raw;
  const links = from.map(({ id, name }) => linkTo(id, name)).join(", ");
  const line = `- ${date}: ${text}${links ? ` (from ${links})` : ""}`;
  // Whatever else is written there by hand stays as it is.
  const first = lines.findIndex(lessonOf);
  let kept = 1;
  const left = lines.filter((line) => !lessonOf(line) || (kept += 1) <= KEPT);
  left.splice(first < 0 ? left.length : first, 0, line);
  return withSection(raw, LEARNED, left.join("\n").trim());
}
