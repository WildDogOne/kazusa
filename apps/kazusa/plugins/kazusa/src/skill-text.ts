import path from "node:path";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import {
  kazusaSkillsDir,
  pluginSkillLoader,
  readSkillFile,
  type SkillLoader,
  type SkillResolutionContext,
} from "./context-engine/skill-loader.ts";

/**
 * Wording a character reads, kept in skills rather than code, so a world, a
 * character or a translation can change it. A reference names one `## section`
 * of a skill, `kazusa-results#aloud-not-here`; code says only which, and fills
 * its `{placeholders}` with data: a name, a time, what someone wrote. Never
 * with another section: whoever rewords a section would have to know to keep
 * the place for it, and nothing says when it is gone (a world that reworded
 * `voice-anchor` lost voice messages, 2026-12-26). Sections that belong
 * together are put one after another by code.
 *
 * Each section resolves on its own across the three places a Kazusa skill can
 * be (`createSkillLoader`), so an override (a character's
 * `<workspace>/skills/kazusa-results/SKILL.md`, or a world's `shared/skills`)
 * holds only the sections it changes. Synchronous, for tool factories; files
 * are read once until a skill changes (`clearSkillCaches`).
 */
export interface SkillText {
  (
    ref: string,
    values?: Readonly<Record<string, string | number>>,
    context?: SkillResolutionContext,
  ): string;
  /** `undefined` where no skill has the section. */
  readonly maybe: (
    ref: string,
    values?: Readonly<Record<string, string | number>>,
    context?: SkillResolutionContext,
  ) => string | undefined;
  /**
   * A whole skill's body, frontmatter left out: guidance read as it is, like
   * `task-lifecycle`. The first place that has the skill wins.
   */
  readonly body: (skill: string, context?: SkillResolutionContext) => string;
}

const SECTION = /^## +(.+?) *$/;

/** A line that starts a block of its own: never joined to the one above. */
const BLOCK = /^\s*(?:[-*+] |\d+[.)] |#|>|\||<|```|~~~)/;
/** A fence line: its marker run, then the rest of the line. */
const FENCE_MARK = /^ {0,3}(`{3,}|~{3,})(.*)$/;
/** A line indented as code. */
const INDENTED = /^(?: {4}|\t)/;
/** A line that is only a placeholder, filled with lines of its own. */
const SLOT = /^\s*\{\w+\}\s*$/;

/**
 * Text as Markdown reads it: a line break inside a paragraph (or a wrapped list
 * item) is a space, so how a formatter wraps a skill never changes what a
 * character reads. Blank lines, list items, headings, quotes, tables, code and
 * a line that is only a `{placeholder}` stay as written, and so does a line
 * ending in a hard break (two spaces or `\\`).
 */
export function unwrapLines(text: string): string {
  const out: string[] = [];
  /** The open fence (CommonMark: its marker and length), if any. */
  let fence: { readonly char: string; readonly length: number } | undefined;
  /** Whether the last line kept is code, never joined to. */
  let literal = false;
  for (const line of text.split("\n")) {
    const marker = FENCE_MARK.exec(line);
    if (fence) {
      const closes =
        marker?.[1][0] === fence.char &&
        marker[1].length >= fence.length &&
        !marker[2].trim();
      if (closes) fence = undefined;
      out.push(line);
      literal = true;
      continue;
    }
    if (marker) {
      fence = { char: marker[1][0], length: marker[1].length };
      out.push(line);
      literal = true;
      continue;
    }
    const above = out.at(-1);
    // Indented code: four spaces or a tab, after a blank line or more code.
    if (
      INDENTED.test(line) &&
      (above === undefined || above.trim() === "" || literal)
    ) {
      out.push(line);
      literal = true;
      continue;
    }
    const joins =
      !literal &&
      above !== undefined &&
      above.trim() !== "" &&
      line.trim() !== "" &&
      !BLOCK.test(line) &&
      !SLOT.test(line) &&
      !SLOT.test(above) &&
      !/^\s*(?:#|\|)/.test(above) &&
      !/(?: {2}|\\)$/.test(above);
    if (joins) out[out.length - 1] = `${above.trimEnd()} ${line.trimStart()}`;
    else out.push(line);
    literal = literal && line.trim() === "";
  }
  return out.join("\n");
}

/** `## name` sections of a skill body, each trimmed and unwrapped. */
export function skillSections(body: string): Map<string, string> {
  const sections = new Map<string, string>();
  let name: string | undefined;
  let lines: string[] = [];
  const close = (): void => {
    if (name !== undefined)
      sections.set(name, unwrapLines(lines.join("\n").trim()));
  };
  for (const line of body.split(/\r?\n/)) {
    const heading = SECTION.exec(line);
    if (heading) {
      close();
      name = heading[1];
      lines = [];
    } else lines.push(line);
  }
  close();
  return sections;
}

/** A skill file's `## name` sections, worked out once per read. */
function sectionsAt(file: string): ReadonlyMap<string, string> | null {
  const read = readSkillFile(file);
  if (!read) return null;
  return (read.sections ??= skillSections(read.document.body));
}

export function createSkillText(
  loader: Pick<SkillLoader, "getCandidateRoots">,
): SkillText {
  const maybe: SkillText["maybe"] = (ref, values = {}, context) => {
    const [skill, section] = ref.split("#");
    if (!skill || !section)
      throw new Error(`Skill text needs "skill#section": ${ref}`);
    for (const root of loader.getCandidateRoots(context)) {
      const text = sectionsAt(path.join(root, skill, "SKILL.md"))?.get(section);
      if (text === undefined) continue;
      return text
        .replace(/\{(\w+)\}/g, (whole, key: string) =>
          key in values ? String(values[key]) : whole,
        )
        .trim();
    }
    return undefined;
  };
  return Object.assign(
    (
      ref: string,
      values?: Readonly<Record<string, string | number>>,
      context?: SkillResolutionContext,
    ): string => {
      const text = maybe(ref, values, context);
      if (text === undefined)
        throw new Error(`No skill has the section ${ref}`);
      return text;
    },
    {
      maybe,
      body: (skill: string, context?: SkillResolutionContext): string => {
        for (const root of loader.getCandidateRoots(context)) {
          const read = readSkillFile(path.join(root, skill, "SKILL.md"));
          if (read) return unwrapLines(read.document.body.trim());
        }
        throw new Error(`No skill named ${skill}`);
      },
    },
  );
}

/** For this Gateway: the character's own, the world's, then Kazusa's. */
export function pluginSkillText(api: OpenClawPluginApi): SkillText {
  return createSkillText(pluginSkillLoader(api));
}

let bundled: SkillText | undefined;
/** Kazusa's own skills alone, for code running without a Gateway. */
export function bundledSkillText(): SkillText {
  return (bundled ??= createSkillText({
    getCandidateRoots: () => [kazusaSkillsDir()],
  }));
}

type Schema = Record<string, unknown>;

/**
 * Keywords that only police input, which every tool parses itself: the model
 * pays for them on every call and learns nothing from them.
 */
const VALIDATION_ONLY = ["$schema", "pattern", "minLength", "maxLength"];

/**
 * A tool as `kazusa-tools` words it: its description from `## <name>`, and each
 * field's from `## <name>.<field>` (nested fields `<name>.<field>.<field>`),
 * where a skill has one. What code put in a field's description becomes
 * `{data}`, and what goes with a field for now follows its words (`after`, by
 * field). Validation-only keywords are left out of what the model reads.
 */
export function describeTool<T extends { name: string; parameters?: unknown }>(
  text: SkillText,
  tool: T,
  values: Readonly<Record<string, string | number>> = {},
  context?: SkillResolutionContext,
  after: Readonly<Record<string, string>> = {},
): T & { description: string } {
  const describe = (schema: unknown, at: string): unknown => {
    if (!schema || typeof schema !== "object" || Array.isArray(schema))
      return schema;
    const node = schema as Schema;
    const next: Schema = Object.fromEntries(
      Object.entries(node).filter(([key]) => !VALIDATION_ONLY.includes(key)),
    );
    if (node.properties && typeof node.properties === "object")
      next.properties = Object.fromEntries(
        Object.entries(node.properties as Schema).map(([key, field]) => {
          const ref = `${at}.${key}`;
          const described = describe(field, ref) as Schema;
          const own = text.maybe(
            `kazusa-tools#${ref}`,
            {
              ...values,
              data:
                typeof described.description === "string"
                  ? described.description
                  : "",
            },
            context,
          );
          const more = after[ref.slice(tool.name.length + 1)];
          if (own !== undefined)
            return [
              key,
              { ...described, description: more ? `${own} ${more}` : own },
            ];
          const { description: _unworded, ...bare } = described;
          return [key, bare];
        }),
      );
    if (node.items) next.items = describe(node.items, at);
    for (const union of ["anyOf", "oneOf"] as const)
      if (Array.isArray(node[union]))
        next[union] = (node[union] as unknown[]).map((part) =>
          describe(part, at),
        );
    return next;
  };
  return {
    ...tool,
    description: text(`kazusa-tools#${tool.name}`, values, context),
    ...(tool.parameters === undefined
      ? {}
      : { parameters: describe(tool.parameters, tool.name) }),
  };
}
