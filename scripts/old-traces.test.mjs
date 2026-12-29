import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGENT_SCHEMA, clearOldTraces, tracesOff } from "./old-traces.mjs";

const OFF = { OPENCLAW_TRAJECTORY: "0" };
const MB = 1024 * 1024;
const openclaw = fileURLToPath(
  new URL("../node_modules/openclaw/dist/", import.meta.url),
);
/** What the installed OpenClaw's own build says; its file names are hashed. */
async function fromOpenClaw(pattern, wanted) {
  for (const file of globSync(pattern, { cwd: openclaw })) {
    const module = await import(
      /* @vite-ignore */ pathToFileURL(path.join(openclaw, file)).href
    );
    const found = Object.values(module).find(wanted);
    if (found !== undefined) return found;
  }
  throw new Error(`OpenClaw has no ${pattern} any more.`);
}
const schema = await fromOpenClaw(
  "openclaw-agent-schema-*.mjs",
  (value) => typeof value === "string" && value.includes("CREATE TABLE"),
);

let world;
beforeEach(() => {
  world = mkdtempSync(path.join(tmpdir(), "kazusa-old-traces-"));
});
afterEach(() => rmSync(world, { recursive: true, force: true }));

const fileOf = (id) =>
  path.join(world, `.state/agents/${id}/agent/openclaw-agent.sqlite`);
const open = (id, options = {}) => new DatabaseSync(fileOf(id), options);

/** A character's database in OpenClaw's own layout, with a transcript. */
function character(id, { traces = 0, traceBytes = 24_000 } = {}) {
  mkdirSync(path.dirname(fileOf(id)), { recursive: true });
  const db = open(id);
  db.exec(
    `PRAGMA auto_vacuum = INCREMENTAL; PRAGMA journal_mode = WAL;\n${schema}\nPRAGMA user_version = ${AGENT_SCHEMA};`,
  );
  // Rows without the session they belong to: only these tables matter here.
  db.exec("PRAGMA foreign_keys = OFF; BEGIN");
  const line = db.prepare(
    "INSERT INTO transcript_events (session_id, seq, event_json, created_at) VALUES ('s', ?, ?, ?)",
  );
  const trace = db.prepare(
    "INSERT INTO trajectory_runtime_events VALUES ('s', ?, ?, ?, ?)",
  );
  const kept = db.prepare(
    "INSERT INTO cache_entries (scope, key, value_json, updated_at) VALUES ('c', ?, ?, 1)",
  );
  // In turn, so what stays is spread through the file and has to move.
  for (let row = 0; row < Math.max(traces, 40); row++) {
    if (row < traces)
      trace.run(row, `run-${row >> 3}`, `"${"t".repeat(traceBytes)}"`, row);
    if (row % 4) continue;
    line.run(row, JSON.stringify({ text: `said ${row} `.repeat(400) }), row);
    kept.run(`k${row}`, `kept ${row} `.repeat(400));
  }
  db.exec("COMMIT");
  db.close();
}

const count = (id) => {
  const db = open(id, { readOnly: true });
  try {
    return db
      .prepare("SELECT count(*) AS n FROM trajectory_runtime_events")
      .get().n;
  } finally {
    db.close();
  }
};

/** Every table but the traces, row for row with its rowid, and the layout. */
function everythingElse(id) {
  const db = open(id, { readOnly: true });
  try {
    const layout = db
      .prepare(
        "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY name",
      )
      .all();
    const tables = layout
      .filter(
        ({ type, name }) =>
          type === "table" && name !== "trajectory_runtime_events",
      )
      .map(({ name, sql }) => {
        const id = / WITHOUT ROWID/i.test(sql) ? "" : "rowid AS _id, ";
        const rows = db.prepare(`SELECT ${id}* FROM "${name}"`).all();
        return [
          name,
          rows.length,
          createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
        ];
      });
    return {
      layout,
      tables,
      version: db.prepare("PRAGMA user_version").get(),
      sound: db.prepare("PRAGMA integrity_check").get(),
    };
  } finally {
    db.close();
  }
}

it("knows the layout of the OpenClaw that is installed", async () => {
  expect(
    await fromOpenClaw(
      "openclaw-agent-db-contract-*.mjs",
      (value) => typeof value === "number",
    ),
  ).toBe(AGENT_SCHEMA);
});

describe("tracesOff", () => {
  it("is off only when OpenClaw would read it as off", () => {
    for (const value of ["0", "false", " No ", "OFF"])
      expect(tracesOff({ OPENCLAW_TRAJECTORY: value })).toBe(true);
    for (const value of [undefined, "", "1", "true", "on", "maybe"])
      expect(tracesOff({ OPENCLAW_TRAJECTORY: value })).toBe(false);
  });
});

describe("clearOldTraces", () => {
  it("removes the traces, gives the space back and changes nothing else", async () => {
    character("aru", { traces: 800 });
    character("mika", { traces: 300 });
    const before = [everythingElse("aru"), everythingElse("mika")];
    const rows = before[0].tables.map(([name, rows]) => [name, rows]);
    expect(rows).toContainEqual(["transcript_events", 200]);
    const size = statSync(fileOf("aru")).size;
    expect(size).toBeGreaterThan(18 * MB);

    const lines = await clearOldTraces(world, { env: OFF });

    expect(lines).toEqual([expect.stringMatching(/^Removed old .* \d+ MB\.$/)]);
    expect([count("aru"), count("mika")]).toEqual([0, 0]);
    expect(statSync(fileOf("aru")).size).toBeLessThan(3 * MB);
    expect([everythingElse("aru"), everythingElse("mika")]).toEqual(before);
    expect(before[0].sound).toEqual({ integrity_check: "ok" });
    // Nothing left to do: nothing said, nothing written.
    const bytes = readFileSync(fileOf("aru"));
    expect(await clearOldTraces(world, { env: OFF })).toEqual([]);
    expect(readFileSync(fileOf("aru")).equals(bytes)).toBe(true);
  });

  it("leaves traces alone unless they are explicitly off", async () => {
    character("aru", { traces: 5 });
    for (const env of [{}, { OPENCLAW_TRAJECTORY: "1" }])
      expect(await clearOldTraces(world, { env })).toEqual([]);
    expect(count("aru")).toBe(5);
  });

  it("folds each batch in before the next, so SQLite's log stays small", async () => {
    character("aru", { traces: 2000 });
    const logs = [];
    await clearOldTraces(world, {
      env: OFF,
      afterBatch: () => logs.push(statSync(`${fileOf("aru")}-wal`).size),
    });
    expect(logs.length).toBeGreaterThan(8);
    expect(new Set(logs)).toEqual(new Set([0]));
  });

  it("stops at its time limit and carries on at the next start", async () => {
    character("aru", { traces: 1000 });
    const before = everythingElse("aru");
    let batches = 0;
    const lines = await clearOldTraces(world, {
      env: OFF,
      limitMs: 60_000,
      stopped: () => batches >= 2,
      afterBatch: () => batches++,
    });
    expect(batches).toBe(2);
    expect(lines).toHaveLength(1);
    const left = count("aru");
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(1000);

    expect(await clearOldTraces(world, { env: OFF, limitMs: 0 })).toEqual([
      "Old debug traces are left. The rest go at the next start.",
    ]);
    expect(count("aru")).toBe(left);

    // A limit reached while the database is checked still gets one batch done.
    batches = 0;
    const now = vi.spyOn(performance, "now").mockReturnValue(1e6);
    now.mockReturnValueOnce(0).mockReturnValueOnce(0);
    await clearOldTraces(world, { env: OFF, afterBatch: () => batches++ });
    now.mockRestore();
    expect(batches).toBe(1);

    await clearOldTraces(world, { env: OFF });
    expect(count("aru")).toBe(0);
    expect(everythingElse("aru")).toEqual(before);
  });

  it("does nothing on a disk too full for a batch", async () => {
    character("aru", { traces: 200 });
    const bytes = readFileSync(fileOf("aru"));
    expect(await clearOldTraces(world, { env: OFF, free: () => MB })).toEqual([
      expect.stringMatching(/^Old debug traces are left\. The disk has less/),
    ]);
    expect(readFileSync(fileOf("aru")).equals(bytes)).toBe(true);
  });

  it("skips a database it can't use, says so, and does the others", async () => {
    for (const id of ["busy", "damaged", "missing", "newer", "ok"])
      character(id, { traces: 200 });
    const edit = (id, sql) => {
      const db = open(id);
      db.exec(sql);
      db.close();
    };
    edit("missing", "DROP TABLE trajectory_runtime_events");
    edit("newer", `PRAGMA user_version = ${AGENT_SCHEMA + 1}`);
    const damaged = readFileSync(fileOf("damaged"));
    damaged.fill(0xff, 5 * 4096, 60 * 4096);
    writeFileSync(fileOf("damaged"), damaged);
    mkdirSync(path.dirname(fileOf("text")), { recursive: true });
    writeFileSync(fileOf("text"), "not a database".repeat(1000));
    const holder = open("busy");
    holder.prepare("SELECT count(*) FROM transcript_events").get();
    try {
      const lines = await clearOldTraces(world, { env: OFF });
      expect(lines).toEqual([
        expect.stringMatching(/^Left busy's .* locked/),
        expect.stringMatching(/^Left damaged's /),
        expect.stringMatching(/^Left missing's .* no such table/),
        expect.stringMatching(/^Left text's .* not a database/),
        expect.stringMatching(/^Removed old debug traces/),
      ]);
    } finally {
      holder.close();
    }
    expect([count("busy"), count("newer"), count("ok")]).toEqual([200, 200, 0]);
    expect(readFileSync(fileOf("damaged")).equals(damaged)).toBe(true);
  });

  it("survives a kill halfway", async () => {
    character("aru", { traces: 2000 });
    const before = everythingElse("aru");
    const script = `
      import { clearOldTraces } from ${JSON.stringify(new URL("./old-traces.mjs", import.meta.url).href)};
      let batches = 0;
      await clearOldTraces(${JSON.stringify(world)}, {
        env: { OPENCLAW_TRAJECTORY: "0" },
        afterBatch: () => { if (++batches === 3) process.kill(process.pid, "SIGKILL"); },
      });`;
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", script],
      { stdio: "ignore" },
    );
    const [code] = await new Promise((resolve) =>
      child.once("exit", (...result) => resolve(result)),
    );
    expect(code).not.toBe(0);
    const left = count("aru");
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(2000);
    expect(everythingElse("aru")).toEqual(before);
    await clearOldTraces(world, { env: OFF });
    expect(count("aru")).toBe(0);
    expect(everythingElse("aru")).toEqual(before);
  });
});
