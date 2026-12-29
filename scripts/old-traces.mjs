/**
 * OpenClaw keeps a debug trace of every run in each character's database, and
 * clears old ones only when it writes a new one. A world whose traces were
 * turned off (`OPENCLAW_TRAJECTORY=0`, as the Docker image sets) would keep all
 * it had, on a small disk and in every save. This removes them while the
 * Gateway is stopped, and gives the space back.
 *
 * It empties one table of a database whose layout it knows, and touches nothing
 * else: those databases hold the characters' transcripts. One it can't have to
 * itself, can't read, doesn't know or finds damaged stays as it is.
 */
import { statfsSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { stateDatabases } from "../apps/kazusa/plugins/kazusa/src/world/saves.ts";

/** The layout of a character's database this knows (its `user_version`). */
export const AGENT_SCHEMA = 25;
const AGENT_DATABASE =
  /^\.state\/agents\/([^/]+)\/agent\/openclaw-agent\.sqlite$/;

/**
 * Traces removed at a time. Each batch is one transaction, folded into the
 * database before the next, so a kill loses at most a batch's work and SQLite's
 * log stays small (5 MB, measured).
 */
const BATCH_BYTES = 4 * 1024 * 1024;
/** Less free disk than this and it doesn't start another batch. */
const NEEDED_BYTES = 4 * BATCH_BYTES;
/**
 * How long a start may spend on it; the next start carries on. Kazusa Cloud
 * gives a start 30 minutes, and the page waits 5 for a save or load.
 */
const LIMIT_MS = 2 * 60_000;

/** Whether traces are off, in the words OpenClaw reads as "no". */
export const tracesOff = (env) =>
  ["0", "false", "no", "off"].includes(
    (env.OPENCLAW_TRAJECTORY ?? "").trim().toLowerCase(),
  );

const freeBytes = (dir) => {
  const { bavail, bsize } = statfsSync(dir);
  return bavail * bsize;
};
const pragma = (db, name) =>
  Object.values(db.prepare(`PRAGMA ${name}`).get())[0];
const megabytes = (bytes) => `${Math.round(bytes / 1e6)} MB`;

/** One batch, newest rows first: they tend to be at the end of the file. */
function removeBatch(db) {
  const rows = db
    .prepare(
      "SELECT rowid AS id, octet_length(event_json) AS bytes FROM trajectory_runtime_events ORDER BY rowid DESC",
    )
    .iterate();
  let from;
  let bytes = 0;
  for (const row of rows) {
    from = row.id;
    bytes += row.bytes;
    if (bytes >= BATCH_BYTES) break;
  }
  const pages = Math.ceil((2 * BATCH_BYTES) / pragma(db, "page_size"));
  db.exec("BEGIN IMMEDIATE");
  try {
    if (from !== undefined)
      db.prepare("DELETE FROM trajectory_runtime_events WHERE rowid >= ?").run(
        from,
      );
    db.exec(`PRAGMA incremental_vacuum(${pages})`);
    db.exec("COMMIT");
  } catch (error) {
    // A full disk has already rolled it back.
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
}

const hasTraces = (db) =>
  db.prepare("SELECT 1 FROM trajectory_runtime_events LIMIT 1").get() !==
  undefined;

/**
 * Removes the traces a world already has, when they are explicitly off. Only
 * with the Gateway stopped. Waits for the event loop between batches, so a stop
 * is heard, and ends early when `stopped()` says so. Never throws: a world
 * starts with its old traces rather than not at all. Returns what to report.
 */
export async function clearOldTraces(
  world,
  {
    env = process.env,
    stopped = () => false,
    limitMs = LIMIT_MS,
    free = freeBytes,
    afterBatch = () => undefined,
  } = {},
) {
  if (!tracesOff(env)) return [];
  const lines = [];
  const deadline = performance.now() + limitMs;
  let freed = 0;
  let cleared = 0;
  let pause;
  for (const relative of stateDatabases(world)) {
    const character = AGENT_DATABASE.exec(relative)?.[1];
    if (!character) continue;
    if (stopped()) break;
    const file = path.join(world, relative);
    let db;
    let before = 0;
    try {
      before = statSync(file).size;
      db = new DatabaseSync(file, { timeout: 0 });
      // Refused while anything else has the database open.
      db.exec("PRAGMA locking_mode = EXCLUSIVE");
      if (pragma(db, "user_version") !== AGENT_SCHEMA || !hasTraces(db))
        continue;
      if (performance.now() >= deadline) {
        pause = "The rest go at the next start.";
        break;
      }
      const check = pragma(db, "quick_check(1)");
      if (check !== "ok") throw new Error(`it is damaged (${check})`);
      while (hasTraces(db) || pragma(db, "freelist_count") > 0) {
        if (stopped()) break;
        if (free(path.dirname(file)) < NEEDED_BYTES) {
          if (hasTraces(db))
            pause = `The disk has less than ${megabytes(NEEDED_BYTES)} free, too little to remove more.`;
          break;
        }
        const left = pragma(db, "freelist_count");
        const more = hasTraces(db);
        removeBatch(db);
        afterBatch(character);
        // A database that can't shrink keeps its free pages for new rows.
        if (!more && pragma(db, "freelist_count") >= left) break;
        // Asked after a batch: a slow check never leaves a start with none done.
        if (performance.now() >= deadline) {
          if (hasTraces(db)) pause = "The rest go at the next start.";
          break;
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
      cleared++;
    } catch (error) {
      lines.push(
        `Left ${character}'s old debug traces: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      try {
        db?.close();
        if (before) freed += Math.max(0, before - statSync(file).size);
      } catch {
        // Its log is folded in at the next open.
      }
    }
    if (pause) break;
  }
  if (cleared && freed)
    lines.push(`Removed old debug traces, freeing ${megabytes(freed)}.`);
  if (pause) lines.push(`Old debug traces are left. ${pause}`);
  return lines;
}
