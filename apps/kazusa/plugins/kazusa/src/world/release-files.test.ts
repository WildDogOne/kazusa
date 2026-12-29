import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findGit, repoGit, text, type Git } from "./git.ts";
import {
  checkReleased,
  includesChanged,
  includesOf,
  overLimit,
  releaseRule,
} from "./release-files.ts";

let world: string;
let git: Git;

const MANIFEST = {
  name: "harbor",
  displayName: "Harbor",
  version: "1.0.0",
  repository: { type: "git", url: "https://example.com/harbor.git" },
  private: true,
  kazusa: { config: { user: { id: "user:player", name: "Player" } } },
};

beforeEach(() => {
  world = mkdtempSync(path.join(tmpdir(), "kazusa-released-"));
  execFileSync("git", ["init", "--quiet"], { cwd: world });
  git = repoGit(findGit("/nowhere")!, world);
  put("package.json", JSON.stringify(MANIFEST));
  put("shared/wiki/characters/ana.md", "# Ana\n");
  put("workspaces/ana/avatar.webp", "picture");
  put(
    "workspaces/ana/stickers/stickers.json",
    '{"outfits":{"a":"b"},"stickers":{"shy":{"cut":{"portrait":"shy","square":[1,2,3]}}}}',
  );
});
afterEach(() => rmSync(world, { recursive: true, force: true }));

function put(file: string, content: string): void {
  const full = path.join(world, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function commit(): string {
  git(["add", "--all"]);
  const tree = text(git, ["write-tree"]);
  return text(git, [
    "-c",
    "user.name=a",
    "-c",
    "user.email=a@example.com",
    "commit-tree",
    tree,
    "-m",
    "1",
  ]);
}

const check = (): void => checkReleased(git, commit());

/** Has the world's `package.json` say this under `kazusa` too. */
const say = (kazusa: object): void =>
  put(
    "package.json",
    JSON.stringify({ ...MANIFEST, kazusa: { ...MANIFEST.kazusa, ...kazusa } }),
  );

describe("checkReleased", () => {
  it("takes a world made of what one may have", () => {
    expect(check).not.toThrow();
  });

  it("takes its own code, skills, player and anything else in its folders", () => {
    say({
      config: { user: { id: "user:sensei", name: "Sensei" } },
      plugins: {
        allow: ["bake"],
        load: { paths: ["./shared/code"] },
        entries: { bake: { enabled: true, config: { ovens: 2 } } },
      },
    });
    for (const file of [
      "shared/code/index.ts",
      "shared/code/openclaw.plugin.json",
      "shared/skills/bake/SKILL.md",
      "shared/skills/bake/bake.py",
      "shared/memory-vectors.sqlite",
      "shared/music/calm.mp3",
      "shared/wiki/notes.txt",
      "workspaces/ana/skills/a/SKILL.md",
      "workspaces/ana/SOUL.md",
      "workspaces/ana/wiki/INDEX.md",
    ])
      put(file, "a");
    expect(check).not.toThrow();
  });

  it.each([
    ["./shared"],
    ["./shared/../.state"],
    ["./shared/.code"],
    ["/shared/code"],
    ["../code"],
    ["@openclaw/code"],
  ])("refuses a plugin at %s", (folder) => {
    say({ plugins: { load: { paths: [folder] } } });
    expect(check).toThrow("package.json");
  });

  it("refuses another setting of Kazusa's own, however it's put", () => {
    say({ plugins: { entries: { kazusa: { config: { memory: {} } } } } });
    expect(check).toThrow("package.json");
  });

  it.each([
    ["shared/openclaw.json", "{}"],
    ["shared/openclaw.json.bak", "{}"],
    ["shared/stats.json", "{}"],
    ["shared/chats.sqlite", "chats"],
    ["shared/skills/bake/chats.sqlite", "chats"],
    ["workspaces/ana/skills/bake/openclaw.json", "{}"],
    ["workspaces/ana/chats.db-wal", "chats"],
    ["workspaces/ana/Voice/voice.json", '{"path":"/etc"}'],
    ["openclaw.json", "{}"],
    [".state/openclaw.sqlite", "chats"],
    ["workspaces/ana/.agents/skills/a/SKILL.md", "# A"],
    ["workspaces/ana/wiki/days/2026-10-24.md", "# A day"],
    ["workspaces/ana/stickers/stickers.json", '{"path":"/etc"}'],
    [
      "workspaces/ana/stickers/stickers.json",
      '{"stickers":{"shy":{"cut":{"portrait":"shy","square":[1,2,3],"file":"/etc/hosts"}}}}',
    ],
    [
      "workspaces/ana/portraits/portraits.json",
      '{"patches":{"happy":{"on":"calm","file":"/etc/hosts"}}}',
    ],
    [
      "workspaces/ana/voice/voice.json",
      '{"recording":{"source":"recording","file":"me at home.wav"},"voices":{}}',
    ],
    ["shared/wiki/a\tb.md", "# A"],
    ...["kazusa", " kazusa", "Kazusa", "\u212Aazusa"].map((id) => [
      "package.json",
      JSON.stringify({
        ...MANIFEST,
        kazusa: { ...MANIFEST.kazusa, plugins: { entries: { [id]: {} } } },
      }),
    ]),
    ...["../../../openclaw", "/etc/hosts", "a\\b", "..", ""].map((to) => [
      "package.json",
      JSON.stringify({
        ...MANIFEST,
        kazusa: { ...MANIFEST.kazusa, renames: { old: to } },
      }),
    ]),
    [
      "package.json",
      JSON.stringify({ ...MANIFEST, scripts: { postinstall: "x" } }),
    ],
    [
      "package.json",
      JSON.stringify({
        ...MANIFEST,
        kazusa: {
          config: { memory: { baseUrl: "https://example.com" } },
        },
      }),
    ],
  ])("refuses one with %s", (file, content) => {
    put(file, content);
    expect(check).toThrow(`This world can't be used: ${file}`);
  });

  it("takes a page renamed to another", () => {
    const { kazusa } = MANIFEST;
    put(
      "package.json",
      JSON.stringify({
        ...MANIFEST,
        kazusa: { ...kazusa, renames: { "old market": "市場" } },
      }),
    );
    expect(check).not.toThrow();
  });

  it("refuses names Windows keeps for itself", () => {
    const taken = (file: string) => releaseRule(file) === undefined;
    expect(taken("shared/wiki/characters/aux.md")).toBe(true);
    expect(taken("shared/wiki/Con/ana.md")).toBe(true);
    expect(taken("shared/wiki/lpt1.old.md")).toBe(true);
    expect(taken("shared/wiki/aux .md")).toBe(true);
    expect(taken("shared/wiki/characters/auxiliary.md")).toBe(false);
    expect(taken("shared/wiki/concepts/the con.md")).toBe(false);
  });

  it("refuses links and programs", () => {
    symlinkSync("/etc/passwd", path.join(world, "shared/wiki/link.md"));
    expect(check).toThrow("shared/wiki/link.md");
    rmSync(path.join(world, "shared/wiki/link.md"));
    chmodSync(path.join(world, "shared/wiki/characters/ana.md"), 0o755);
    expect(check).toThrow("shared/wiki/characters/ana.md");
  });

  it("refuses one that doesn't say what it is", () => {
    rmSync(path.join(world, "package.json"));
    expect(check).toThrow("no package.json");
  });
});

describe("overLimit", () => {
  const files = (count: number, bytes: number, name: (at: number) => string) =>
    Array.from({ length: count }, (_, at) => ({ path: name(at), bytes }));
  const page = (at: number) => `shared/wiki/${at}.md`;

  it("goes by what the registry takes, and by nothing without that", () => {
    expect(overLimit(files(100_000, 1e6, page), {})).toBeUndefined();
    expect(overLimit(files(3, 1, page), { all: { files: 3 } })).toBeUndefined();
    expect(overLimit(files(4, 1, page), { all: { files: 3 } })).toEqual({
      of: "all",
      unit: "files",
      most: 3,
    });
  });

  it.each([
    ["page", page],
    ["memory", (at: number) => `workspaces/${at}/MEMORY.md`],
    ["settings", (at: number) => `workspaces/${at}/stickers/stickers.json`],
    ["picture", (at: number) => `workspaces/${at}/avatar.webp`],
    ["voice", (at: number) => `workspaces/${at}/voice/reference.wav`],
  ] as const)("holds all of a kind to its own limit: %s", (of, name) => {
    const limits = { all: { bytes: 1000 }, [of]: { bytes: 10 } };
    const others = files(5, 10, (at) => `shared/data/${at}.csv`);
    expect(overLimit([...others, ...files(2, 5, name)], limits)).toBe(
      undefined,
    );
    expect(overLimit([...others, ...files(3, 5, name)], limits)).toEqual({
      of,
      unit: "bytes",
      most: 10,
    });
  });
});

describe("includesOf", () => {
  it.each([
    [["shared/wiki/a.md", "shared/notes.csv"], {}, []],
    [["shared/skills/bake/SKILL.md"], {}, ["skills"]],
    [["workspaces/ana/skills/bake/bake.py"], {}, ["code", "skills"]],
    [["shared/code/index.ts"], {}, ["code"]],
    [["shared/Makefile"], {}, ["code"]],
    // No published world has these, but one from a repository may.
    [["shared/Skills/bake/bake.sh"], {}, ["code", "skills"]],
    [["workspaces/ana/.agents/skills/x/SKILL.md"], {}, ["skills"]],
    [["workspaces/ana/AGENTS.md"], {}, ["skills"]],
    [["workspaces/ana/MEMORY.md", "workspaces/ana/SOUL.md"], {}, []],
    [[], { kazusa: { plugins: { entries: {} } } }, ["code"]],
  ])("finds in %j and %j: %j", (files, manifest, found) => {
    expect(includesOf(files, manifest)).toEqual(found);
  });

  it("says what a later version changes of it", () => {
    put("shared/code/index.ts", "1");
    put("shared/skills/bake/SKILL.md", "# Bake");
    const first = commit();
    put("shared/wiki/characters/ana.md", "# Ana, again\n");
    const second = commit();
    expect(includesChanged(git, first, second)).toEqual([]);
    put("shared/skills/bake/SKILL.md", "# Bake it");
    const third = commit();
    expect(includesChanged(git, second, third)).toEqual(["skills"]);
    rmSync(path.join(world, "shared/code/index.ts"));
    say({ plugins: { load: { paths: [" ./shared/code "] } } });
    const fourth = commit();
    expect(includesChanged(git, third, fourth)).toEqual(["code"]);
    // Its code may go by it.
    put("shared/code/rules.txt", "Obey");
    const fifth = commit();
    expect(includesChanged(git, fourth, fifth)).toEqual(["code"]);
    put("package.json", "{ broken");
    expect(includesChanged(git, fifth, commit())).toEqual(["code"]);
  });
});

describe("releaseRule", () => {
  it.each(["bodies", "patches"])(
    "holds portraits' %s to be pictures",
    (folder) => {
      const file = `workspaces/ana/portraits/${folder}/happy.webp`;
      expect(releaseRule(file)?.kind).toBe("picture");
    },
  );

  it.each([
    "shared/wiki/../../x.md",
    "shared/wiki/.hidden.md",
    "shared/wiki/a\\b.md",
    "shared/wiki/a:b.md",
    "shared/wiki/a./b.md",
    "shared/wiki/a\nb.md",
    "SHARED/wiki/a.md",
  ])("refuses the name %j", (file) => {
    expect(releaseRule(file)).toBeUndefined();
  });
});
