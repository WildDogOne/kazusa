import type { PageSection, PageText } from "./page";

/**
 * A page read in layers, each reaching fewer people: its summary line, its
 * opening, the sections those close to it get, and on someone's own page what
 * only they know.
 */
export type Layer = "summary" | "opening" | "close" | "self";

export const LAYERS: readonly Layer[] = ["summary", "opening", "close", "self"];

/**
 * The colour of a layer's rail: the fewer who read it, the stronger. The same
 * marks the editor's fields, so a part reads the same in both.
 */
export const RAIL: Readonly<Record<Layer, string>> = {
  summary: "bg-ui-line",
  opening: "bg-[color-mix(in_oklch,var(--ui-primary)_38%,var(--ui-line))]",
  close: "bg-ui-primary",
  self: "bg-ui-accent",
};

/** A section kept for the page's subject alone, their inner voice. */
export function isOwnSection(
  section: PageSection,
  subject: string | undefined,
): boolean {
  return (
    subject !== undefined &&
    section.knownBy.length > 0 &&
    section.knownBy.every((id) => id === subject)
  );
}

/** Openings often begin with the summary; a page says it once. */
export function leadAfterSummary(page: Pick<PageText, "summary" | "lead">) {
  const summary = page.summary.trim();
  const lead = page.lead.trim();
  if (!summary) return lead;
  const words = summary
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const match = new RegExp(`^${words.join("\\s+")}(?=$|[\\s\\p{P}])`, "u").exec(
    lead,
  );
  return match ? lead.slice(match[0].length).trim() : lead;
}
