import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { MergePolicy, PartConflict } from "./merge.ts";
import type { Plan } from "./plan.ts";
import { dropStart } from "../world/starts.ts";
import { blobId, type Tree } from "./tree.ts";

/**
 * Writing a planned update into the world, and the report the system agent
 * resolves from until it's finished. The report is opened before any file
 * changes, so an update cut short is still known (`register.ts`).
 */

/** Runtime state, beside the memory index: the update being resolved. */
const STATE_DIR = path.join(".state", "kazusa", "world-update");
const REPORT = path.join(STATE_DIR, "report.json");

export interface Report {
  /** The commit the world stood on before, and the release it takes. */
  readonly from: string;
  readonly to: string;
  readonly version: string;
  readonly layout: MergePolicy["layout"];
  readonly counts: Readonly<Record<string, number>>;
  readonly conflicts: readonly {
    path: string;
    parts: readonly PartConflict[];
    /** The file's id as `apply` left it, to tell whether it's been resolved. */
    written: string;
  }[];
  readonly orphaned: readonly { path: string; reason: string }[];
  readonly keptDeleted: readonly string[];
  readonly newCharacters: readonly string[];
  readonly removedCharacters: readonly string[];
  readonly renames: Readonly<Record<string, string>>;
}

function write(file: string, data: string | Buffer): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}

/**
 * The report the system agent resolves from, written before any file changes:
 * an update is open from then until `finishUpdate`, so one cut short is still
 * known (`play` isn't on `to` yet).
 */
export function openReport(
  live: string,
  plan: Plan,
  layout: MergePolicy["layout"],
  release: Pick<Report, "from" | "to" | "version">,
): Report {
  const counts: Record<string, number> = {};
  for (const { outcome } of plan.changes)
    counts[outcome] = (counts[outcome] ?? 0) + 1;
  const report: Report = {
    ...release,
    layout,
    counts,
    conflicts: plan.changes
      .filter(({ outcome }) => outcome === "conflict")
      .map(({ path: file, conflicts, text }) => ({
        path: file,
        parts: conflicts ?? [],
        written: blobId(
          text === undefined
            ? readFileSync(path.join(live, file))
            : Buffer.from(text),
        ),
      })),
    orphaned: plan.changes
      .filter(({ outcome }) => outcome === "orphaned")
      .map(({ path: file, reason }) => ({ path: file, reason: reason ?? "" })),
    keptDeleted: plan.changes
      .filter(({ outcome }) => outcome === "kept-deleted")
      .map(({ path: file }) => file),
    newCharacters: plan.newCharacters,
    removedCharacters: plan.removedCharacters,
    renames: plan.renames,
  };
  mkdirSync(path.join(live, STATE_DIR), { recursive: true });
  writeFileSync(
    path.join(live, REPORT),
    `${JSON.stringify(report, null, 1)}\n`,
  );
  return report;
}

/**
 * Writes the plan into the world's files: every new file first, then what goes,
 * so a run cut short has lost nothing, and running the plan again finishes it.
 * `base` is the version the world stood on.
 */
export function applyUpdate(
  live: string,
  template: Tree,
  plan: Plan,
  base: Tree,
): void {
  const kept = new Set(
    plan.changes
      .filter(({ outcome }) => outcome !== "removed" && outcome !== "forgotten")
      .map(({ path: file }) => file),
  );
  // An orphan the creator renamed moves to its new name as it is.
  for (const change of plan.changes)
    if (
      change.from &&
      kept.has(change.path) &&
      !change.copyFromTemplate &&
      change.text === undefined
    ) {
      mkdirSync(path.dirname(path.join(live, change.path)), {
        recursive: true,
      });
      renameSync(path.join(live, change.from), path.join(live, change.path));
    }
  template.copy(
    plan.changes
      .filter(({ copyFromTemplate }) => copyFromTemplate)
      .map(({ path: file }) => file),
    live,
  );
  for (const change of plan.changes)
    if (!change.copyFromTemplate && change.text !== undefined)
      write(path.join(live, change.path), change.text);
  const emptied = new Set<string>();
  for (const change of plan.changes) {
    if (change.from && !kept.has(change.from)) {
      rmSync(path.join(live, change.from), { force: true });
      emptied.add(path.dirname(change.from));
    }
    if (!kept.has(change.path)) {
      rmSync(path.join(live, change.path), { force: true });
      emptied.add(path.dirname(change.path));
    }
  }
  // A folder the update emptied goes: an empty older one would still say
  // which layout a wiki is in.
  for (const dir of [...emptied].sort((a, b) => b.length - a.length))
    for (let at = dir; at && at !== "."; at = path.dirname(at)) {
      const full = path.join(live, at);
      if (!existsSync(full) || readdirSync(full).length) break;
      rmdirSync(full);
    }
  dropOldStarts(live, base, template);
}

/** The update being resolved, if one is. */
export function readReport(live: string): Report | undefined {
  const file = path.join(live, REPORT);
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, "utf8")) as Report;
}

/** Closes the update: nothing is left to resolve. */
export function finishUpdate(live: string): Report {
  const report = readReport(live);
  if (!report) throw new Error("No update to finish.");
  rmSync(path.join(live, REPORT), { force: true });
  return report;
}

/**
 * Drops the copy of how someone started where the new version gives them other
 * memories, for a world its creator publishes from more than one machine.
 */
function dropOldStarts(live: string, base: Tree, template: Tree): void {
  const memoriesIn = ({ ids }: Tree) => {
    const memories = new Map<string, string>();
    for (const [file, blob] of ids) {
      const id = /^workspaces\/([^/]+)\/(?:wiki\/|MEMORY\.md$)/.exec(file)?.[1];
      if (id) memories.set(id, `${memories.get(id) ?? ""}${file} ${blob}\n`);
    }
    return memories;
  };
  const before = memoriesIn(base);
  for (const [id, memories] of memoriesIn(template))
    if (memories !== before.get(id))
      dropStart(path.join(live, "workspaces", id));
}
