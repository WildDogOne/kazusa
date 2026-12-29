import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRelease } from "./publish.ts";
import { NIGHTS_KEPT, recoverStarts } from "./starts.ts";

const BEN = "wiki/characters/ben.md";
const CY = "wiki/characters/cy.md";
const page = (view: string) => `---\nname: Ben\n---\n\n# Ben\n\n${view}\n`;

let world: string;
const at = (file: string) => path.join(world, "workspaces/ana", file);
const put = (file: string, content: string) => {
  mkdirSync(path.dirname(at(file)), { recursive: true });
  writeFileSync(at(file), content);
};
const start = (file: string) => readFileSync(at(`.start/${file}`), "utf8");
const database = (file: string, table: string) => {
  const full = path.join(world, ".state", file);
  mkdirSync(path.dirname(full), { recursive: true });
  const db = new DatabaseSync(full);
  db.exec(`CREATE TABLE IF NOT EXISTS ${table}`);
  return db;
};
/**
 * Keeps Ana's nights, latest first, by what each page was before it. After, it
 * was as it is now.
 */
const keep = (...nights: Record<string, string | null>[]) => {
  const db = database(
    "state/openclaw.sqlite",
    "plugin_state_entries (plugin_id TEXT, namespace TEXT, entry_key TEXT, value_json TEXT)",
  );
  db.prepare(
    "INSERT INTO plugin_state_entries VALUES ('kazusa', '@retained.memory', 'ana', ?)",
  ).run(
    JSON.stringify({
      runs: nights.map((preimages) => ({
        preimages,
        postimages: Object.fromEntries(
          Object.keys(preimages)
            .filter((file) => existsSync(at(file)))
            .map((file) => [file, readFileSync(at(file), "utf8")]),
        ),
      })),
    }),
  );
  db.close();
};
const say = (...messages: object[]) => {
  const db = database(
    "agents/ana/agent/openclaw-agent.sqlite",
    "transcript_events (event_json TEXT, event_zstd BLOB)",
  );
  for (const message of messages)
    db.prepare("INSERT INTO transcript_events VALUES (?, NULL)").run(
      JSON.stringify({ message }),
    );
  db.close();
};
const call = (runId: string | undefined, id: string) => ({
  role: "assistant",
  content: [{ type: "toolCall", id, name: "reflect" }],
  __openclaw: { runId },
});
const answer = (runId: string | undefined, toolCallId: string) => ({
  role: "toolResult",
  toolCallId,
  toolName: "reflect",
  isError: false,
  __openclaw: { runId },
});
/** Two `reflect` that ran in each of these turns. */
const wentOver = (...turns: (string | undefined)[]) =>
  say(
    ...turns.flatMap((turn) =>
      ["a", "b"].flatMap((id) => [call(turn, id), answer(turn, id)]),
    ),
  );

beforeEach(() => {
  world = mkdtempSync(path.join(tmpdir(), "kazusa-starts-"));
  put("MEMORY.md", "# Ana\n\n## Lately\n\nA secret.\n");
  put(BEN, page("A secret she keeps, and another."));
  put(CY, page("Met by night."));
  put("wiki/concepts/bakery.md", page("Where she works."));
  put("wiki/days/2026-10-20.md", "A secret.\n");
});
afterEach(() => rmSync(world, { recursive: true, force: true }));

describe("recoverStarts", () => {
  const FIRST = {
    "MEMORY.md": "# Ana\n",
    [BEN]: page("Her brother."),
    [CY]: null,
    "wiki/days/2026-10-20.md": null,
  };

  it("puts back every page as it was before the first night", () => {
    keep({ [BEN]: page("A secret."), [CY]: page("A secret.") }, FIRST);
    wentOver("one", "two");
    expect(recoverStarts(world)).toEqual(["ana"]);
    expect(start("MEMORY.md")).toBe("# Ana\n");
    expect(start(BEN)).toBe(page("Her brother."));
    expect(start("wiki/concepts/bakery.md")).toBe(page("Where she works."));
    expect(readdirSync(at(".start/wiki")).sort()).toEqual([
      "characters",
      "concepts",
    ]);
    expect(readdirSync(at(".start/wiki/characters"))).toEqual(["ben.md"]);
    expect(readFileSync(at(BEN), "utf8")).toContain("A secret");
  });

  it("knows the pages of a night on Windows", () => {
    keep(FIRST);
    wentOver("one");
    const db = database("state/openclaw.sqlite", "unused (id)");
    db.prepare(
      "UPDATE plugin_state_entries SET value_json = replace(value_json, 'wiki/characters/', ?)",
    ).run("wiki\\\\characters\\\\");
    db.close();
    expect(recoverStarts(world)).toEqual(["ana"]);
    expect(start(BEN)).toBe(page("Her brother."));
    expect(readdirSync(at(".start/wiki/characters"))).toEqual(["ben.md"]);
  });

  it("takes a result that quotes OpenClaw's mark for one that came", () => {
    keep(FIRST);
    say(call("one", "a"), {
      ...answer("one", "a"),
      content: "Kept, about openclawSyntheticMissingToolResult.",
    });
    expect(recoverStarts(world)).toEqual(["ana"]);
  });

  it("is what gets published", () => {
    const cast = path.join(world, "shared/wiki/characters/ana.md");
    mkdirSync(path.dirname(cast), { recursive: true });
    writeFileSync(cast, page("A baker."));
    writeFileSync(path.join(world, "package.json"), "{}");
    keep(FIRST);
    wentOver("one");
    recoverStarts(world);
    const { files, lived } = readRelease(world);
    expect(lived).toEqual([]);
    expect(files.map((file) => file.path)).toContain(`workspaces/ana/${BEN}`);
    expect(files.map(({ content }) => String(content)).join()).not.toContain(
      "secret",
    );
  });

  it("leaves a page deleted since deleted", () => {
    keep(FIRST);
    wentOver("one");
    rmSync(at(BEN));
    rmSync(at(CY));
    expect(recoverStarts(world)).toEqual(["ana"]);
    expect(readdirSync(at(".start/wiki/characters"))).toEqual([]);
    expect(start("MEMORY.md")).toBe("# Ana\n");
  });

  it("leaves one it has", () => {
    put(".start/MEMORY.md", "# Kept\n");
    keep(FIRST);
    wentOver("one");
    expect(recoverStarts(world)).toEqual([]);
    expect(start("MEMORY.md")).toBe("# Kept\n");
  });

  it.each<[string, () => void]>([
    ["nobody slept", () => {}],
    [
      "older nights may be gone",
      () => {
        const nights = Array.from({ length: NIGHTS_KEPT }, () => FIRST);
        keep(...nights);
        wentOver(...nights.map((_, at) => `${at}`));
      },
    ],
    [
      "a night was cut short",
      () => {
        keep(FIRST);
        wentOver("cut short", "one");
      },
    ],
    [
      "a night has no turn",
      () => {
        keep(FIRST, FIRST);
        wentOver("one");
      },
    ],
    [
      "Kazusa was killed before a call's result",
      () => {
        keep(FIRST);
        wentOver("one");
        say(call("two", "a"));
      },
    ],
    [
      "OpenClaw made up the result",
      () => {
        keep(FIRST);
        wentOver("one");
        say(call("two", "a"), {
          ...answer("two", "a"),
          isError: true,
          details: { openclawSyntheticMissingToolResult: true },
        });
      },
    ],
    [
      "a renamed page's old name is taken again",
      () => {
        keep(FIRST);
        wentOver("one");
        renameSync(at(BEN), at("wiki/characters/benjamin.md"));
        put(BEN, page("Somebody else."));
      },
    ],
    [
      "a turn isn't named",
      () => {
        keep(FIRST);
        wentOver(undefined);
      },
    ],
    [
      "the transcript can't be read",
      () => {
        keep(FIRST);
        const file = path.join(
          world,
          ".state/agents/ana/agent/openclaw-agent.sqlite",
        );
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, "broken".repeat(1000));
      },
    ],
    [
      "a page has another name since",
      () => {
        keep(FIRST);
        wentOver("one");
        renameSync(at(BEN), at("wiki/characters/benjamin.md"));
      },
    ],
    [
      "a page with only a few words has another name since",
      () => {
        put(BEN, page("He lied to me."));
        keep(FIRST);
        wentOver("one");
        renameSync(at(BEN), at("wiki/characters/benjamin.md"));
      },
    ],
    [
      "a night changed a file it shouldn't know",
      () => {
        keep({ ...FIRST, "../ben/MEMORY.md": "" });
        wentOver("one");
        mkdirSync(at("../ben"), { recursive: true });
        writeFileSync(at("../ben/MEMORY.md"), "");
      },
    ],
  ])("keeps none when %s", (_, happen) => {
    happen();
    expect(recoverStarts(world)).toEqual([]);
    expect(existsSync(at(".start"))).toBe(false);
  });
});
