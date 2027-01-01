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
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findGit, repoGit, text, type Git, withConfig } from "./git.ts";
import {
  authoredPage,
  commitRelease,
  readRelease,
  releaseManifest,
  signedIn,
  storeRelease,
  withEarlier,
} from "./publish.ts";
import type { ReleaseLimits } from "./release-files.ts";
import { wentOverADay } from "./saves.ts";

/** Called with each file as it's read. */
let onRead: ((file: unknown) => void) | undefined;
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const readFileSync = (...args: Parameters<typeof fs.readFileSync>) => {
    onRead?.(args[0]);
    return fs.readFileSync(...args);
  };
  return { ...fs, readFileSync };
});

let world: string;
let git: Git;
const put = (file: string, content: string) => {
  const full = path.join(world, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
};
/** Keeps a night of `id`'s as the Gateway does. */
const keepNight = (id: string) => {
  const file = path.join(world, ".state/state/openclaw.sqlite");
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE IF NOT EXISTS plugin_state_entries (plugin_id TEXT, namespace TEXT, entry_key TEXT, value_json TEXT)",
  );
  db.prepare(
    "INSERT INTO plugin_state_entries VALUES ('kazusa', '@retained.memory', ?, '{\"runs\":[]}')",
  ).run(id);
  db.close();
};
/** `id`'s own transcript, as OpenClaw keeps it. */
const transcript = (id: string, event: string, packed = false) => {
  const file = path.join(
    world,
    `.state/agents/${id}/agent/openclaw-agent.sqlite`,
  );
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE IF NOT EXISTS transcript_events (event_json TEXT, event_zstd BLOB)",
  );
  db.prepare("INSERT INTO transcript_events VALUES (?, ?)").run(
    packed ? null : event,
    packed ? zstdCompressSync(event) : null,
  );
  db.close();
};
const paths = () => readRelease(world).files.map((file) => file.path);

const VIEW = `---
summary: The best baker in town.
learned: always known
seen: 2026-10-24
---

# Ben

He taught me to bake.

## Notes

- 2026-10-24 (told by user:player, sure): The player told me
  a secret, over two lines.
- 2026-10-01 (always known, sure): He opens at
  six.
- 2026-10-20 (seen it, sure): He burned the bread.
`;

beforeEach(() => {
  world = mkdtempSync(path.join(tmpdir(), "kazusa-publish-"));
  execFileSync("git", ["init", "--quiet"], { cwd: world });
  git = repoGit(findGit("/nowhere")!, world);
  git(["config", "user.name", "Kazusa"]);
  git(["config", "user.email", "kazusa@localhost"]);
  put(
    "package.json",
    JSON.stringify({
      name: "new-world",
      displayName: "Harbor",
      author: "Me <me@example.com>",
      kazusa: {
        systemAgent: "arona",
        cover: "./shared/cover.webp",
        avatar: "shared/art/avatar.webp",
        config: {
          user: { id: "user:me", name: "Me" },
          world: { title: "Harbor", visitorNote: { text: "My own server" } },
          memory: { embedding: { baseUrl: "https://example.com/v1" } },
        },
        plugins: { load: { paths: ["./shared/code"] } },
      },
    }),
  );
  put("shared/wiki/characters/ana.md", "# Ana\n");
  put("shared/wiki/characters/ben.md", "# Ben\n");
  put("workspaces/ana/avatar.webp", "picture");
  put("workspaces/ana/MEMORY.md", "# Ana\n\n## Long-Term Goals\n\n- Bake.\n");
  put("workspaces/ana/wiki/characters/ben.md", VIEW);
});

afterEach(() => rmSync(world, { recursive: true, force: true }));

describe("authoredPage", () => {
  it("keeps what they always knew and drops what play added", () => {
    const page = authoredPage(VIEW)!;
    expect(page).toContain("He taught me to bake.");
    expect(page).toContain("He opens at\n  six.");
    expect(page).not.toMatch(/secret|two lines|burned|seen:/);
  });

  it("drops a page playing made, and plans made in play", () => {
    expect(authoredPage("---\nlearned: been there\n---\n\n# Cafe\n")).toBe(
      undefined,
    );
    expect(
      authoredPage(
        "# Ana\n\n## Plans recorded for 2026-10-25\n\n- Meet the player.\n\n## Long-Term Goals\n\n- Bake.\n",
      ),
    ).toBe("# Ana\n\n## Long-Term Goals\n\n- Bake.\n");
  });

  it("leaves out which chats a page comes from", () => {
    expect(
      authoredPage('---\nname: Ben\nsaid: ["direct:ben#3-9"]\n---\n\n# Ben\n'),
    ).toBe("---\nname: Ben\n---\n\n# Ben\n");
    // As the page's form writes it, and by hand.
    for (const said of [
      "said:\n  - direct:ben#3-9\n  - group:dock#4-5",
      "said:\n- direct:ben#3-9",
      'said: [\n  "direct:ben#3-9",\n\n  ]',
    ])
      expect(
        authoredPage(`---\n${said}\nname: Ben\n---\n\n# Ben\n\n- Bakes.\n`),
      ).toBe("---\nname: Ben\n---\n\n# Ben\n\n- Bakes.\n");
  });

  it("leaves no empty Notes heading behind", () => {
    expect(
      authoredPage("# Ben\n\n## Notes\n\n- 2026-10-20 (seen it, sure): Hi.\n"),
    ).toBe("# Ben\n");
  });
});

const RELEASE = {
  package: "harbor",
  version: "1.0.0",
  repository: "https://example.com/harbor.git",
  files: [{ path: "shared/cover.webp" }],
};

describe("readRelease", () => {
  it("leaves the starter's page of its player behind until somebody writes on it", () => {
    const page = "shared/wiki/characters/player.md";
    const starters =
      "---\nname: Player\nhome: console_room\n---\n\n# Player\n\nThe person this world is being built for.\n";
    put(page, starters);
    // Nor does a workspace go out without its page.
    put("workspaces/player/MEMORY.md", "# Player\n");
    expect(paths().filter((file) => file.includes("player"))).toEqual([]);
    expect(readRelease(world)).toMatchObject({
      characters: ["ana"],
      skipped: [],
    });
    put(page, `${starters}\nThey run the harbor.\n`);
    expect(paths()).toContain(page);
  });

  it("takes only a world's own files", () => {
    put(".state/kazusa/messages.sqlite", "chats");
    put("openclaw.json", "{}");
    put("shared/stats.json", "{}");
    put("shared/cover.webp", "picture");
    put("shared/code/index.ts", "code");
    // It may have written this one in play.
    put("shared/code/plan.json", "{}");
    put("shared/code/openclaw.plugin.json", "{}");
    put("shared/skills/bake/SKILL.md", "# Bake\n");
    put("workspaces/ana/skills/knead/knead.py", "code");
    put("shared/music/calm.mp3", "sound");
    put("shared/wiki/notes.txt", "notes");
    put("shared/wiki/concepts/a:b.md", "# A name Windows can't have\n");
    put("workspaces/ana/stickers/wave.gif", "picture");
    put("workspaces/ana/voice/me at home.wav", "sound");
    put("workspaces/ana/SOUL.md", "old");
    put("workspaces/gone/avatar.webp", "left the cast");
    put("outside.md", "private");
    put("workspaces/ana/wiki/INDEX.md", "# Index\n");
    put("elsewhere/diary.md", "private");
    symlinkSync(
      path.join(world, "elsewhere"),
      path.join(world, "shared/backdrops"),
    );
    symlinkSync(
      path.join(world, "outside.md"),
      path.join(world, "shared/wiki/link.md"),
    );
    expect(paths()).toEqual([
      "shared/code/index.ts",
      "shared/code/openclaw.plugin.json",
      "shared/cover.webp",
      "shared/skills/bake/SKILL.md",
      "shared/wiki/characters/ana.md",
      "shared/wiki/characters/ben.md",
      "workspaces/ana/MEMORY.md",
      "workspaces/ana/avatar.webp",
      "workspaces/ana/skills/knead/knead.py",
      "workspaces/ana/wiki/characters/ben.md",
    ]);
    expect(readRelease(world).skipped.toSorted()).toEqual([
      "shared/code/plan.json",
      "shared/music/calm.mp3",
      "shared/wiki/concepts/a:b.md",
      "shared/wiki/notes.txt",
      "workspaces/ana/stickers/wave.gif",
      "workspaces/ana/voice/me at home.wav",
    ]);
  });

  it("takes what else its last version had, and nothing playing added beside it", () => {
    for (const file of [
      "shared/code/index.ts",
      "shared/code/ovens.json",
      "shared/memory-vectors.sqlite",
      "shared/music/calm.mp3",
      "shared/gone.txt",
      "workspaces/ana/SOUL.md",
      "workspaces/ana/wiki/INDEX.md",
      "workspaces/gone/SOUL.md",
    ])
      put(file, "1");
    git(["add", "--all"]);
    git(["commit", "--quiet", "-m", "1"]);
    const released = text(git, ["rev-parse", "HEAD"]);
    rmSync(path.join(world, "shared/gone.txt"));
    put("shared/code/ovens.json", "2");
    put("shared/code/oven.ts", "2");
    put("shared/code/plan.json", "2");
    put("shared/music/loud.mp3", "2");
    put("workspaces/ana/memory/2026-12-01.md", "What they lived through");
    // Even once its creator has made a commit of the game by hand.
    git(["add", "--all"]);
    git(["commit", "--quiet", "-m", "By hand"]);
    git(["branch", "--force", "play"]);
    const { files, skipped } = readRelease(world, { git, released });
    expect(
      storeRelease(git, world, { files })
        .filter((file) => !/\/wiki\/|MEMORY|avatar/.test(file.path))
        .map((file) => [file.path, text(git, ["cat-file", "-p", file.blob])]),
    ).toEqual([
      ["shared/code/index.ts", "1"],
      ["shared/code/oven.ts", "2"],
      ["shared/code/ovens.json", "2"],
      ["shared/memory-vectors.sqlite", "1"],
      ["shared/music/calm.mp3", "1"],
      ["workspaces/ana/SOUL.md", "1"],
    ]);
    expect(files.map((file) => file.path)).not.toContain(
      "workspaces/ana/wiki/INDEX.md",
    );
    expect(skipped.toSorted()).toEqual([
      "shared/code/plan.json",
      "shared/music/loud.mp3",
      "workspaces/ana/memory/2026-12-01.md",
    ]);
  });

  it("takes what its creator names in files, but for what never goes", () => {
    put("shared/code/rules.json", "1");
    put("shared/music/calm.mp3", "1");
    put("shared/plan.json", "1");
    put("shared/stats.json", "1");
    put("workspaces/ana/wiki/days/2026-12-01.md", "# Today");
    put(
      "package.json",
      JSON.stringify({
        files: [
          "./shared/code/rules.json",
          "shared/music/",
          "shared/stats.json",
          "shared/gone.json",
          "workspaces/ana/wiki",
          "../elsewhere",
          "openclaw.json",
        ],
      }),
    );
    const { files, skipped } = readRelease(world);
    const paths = files.map((file) => file.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        "shared/code/rules.json",
        "shared/music/calm.mp3",
      ]),
    );
    expect(paths.filter((file) => /stats|days|openclaw/.test(file))).toEqual(
      [],
    );
    expect(skipped).toEqual(["shared/plan.json"]);
  });

  it.each([
    `sk-${"a".repeat(32)}`,
    `sk_live_${"a".repeat(24)}`,
    `xai-${"a".repeat(40)}`,
    `gsk_${"a".repeat(40)}`,
    `hf_${"a".repeat(34)}`,
    `AKIA${"A".repeat(16)}`,
    `M${"a".repeat(25)}.${"b".repeat(6)}.${"c".repeat(38)}`,
    "-----BEGIN RSA PRIVATE KEY-----",
  ])("refuses a world with %s in its code or a skill", (key) => {
    put("shared/code/index.ts", `const key = "${key}";`);
    expect(() => readRelease(world)).toThrow(/index\.ts holds what looks like/);
    put("shared/code/index.ts", "code");
    put("shared/skills/bake/bake.py", key);
    expect(() => readRelease(world)).toThrow(/bake\.py holds what looks like/);
  });

  it("takes a plugin that is one file", () => {
    put(
      "package.json",
      JSON.stringify({
        kazusa: { plugins: { load: { paths: ["shared/diary.ts"] } } },
      }),
    );
    put("shared/diary.ts", "code");
    expect(paths()).toContain("shared/diary.ts");
  });

  it("won't send code other than what was looked at", () => {
    put("shared/code/index.ts", "code");
    const release = readRelease(world);
    put("shared/code/index.ts", "a key");
    expect(() => storeRelease(git, world, release)).toThrow(
      "shared/code/index.ts changed meanwhile",
    );
  });

  it("takes only what's known of a settings file", () => {
    const voice = "workspaces/ana/voice/voice.json";
    put(
      voice,
      JSON.stringify({
        style: "soft",
        token: "mine",
        voices: {
          openai: { id: "alloy", source: "preset", extra: 1 },
          elevenlabs: { id: "x", source: "recording" },
        },
      }),
    );
    put("workspaces/ana/stickers/stickers.json", "not json");
    const { files, skipped } = readRelease(world);
    const sent = files.find((file) => file.path === voice)!;
    expect(JSON.parse(String(sent.content))).toEqual({
      style: "soft",
      voices: { openai: { id: "alloy", source: "preset" } },
    });
    expect(skipped).toEqual(["workspaces/ana/stickers/stickers.json"]);
  });

  it("leaves out and names a file bigger than the registry takes", () => {
    put("shared/wiki/characters/ben.md", `# Ben\n${"a".repeat(100)}\n`);
    put("shared/skills/bake/SKILL.md", "a".repeat(3000));
    const skipped = (limits: ReleaseLimits) =>
      readRelease(world, { limits }).skipped;
    expect(skipped({})).toEqual([]);
    expect(skipped({ page: { each: 100 } })).toEqual([
      "shared/wiki/characters/ben.md",
    ]);
    expect(skipped({ all: { each: 2000 } })).toEqual([
      "shared/skills/bake/SKILL.md",
    ]);
  });

  it("leaves out a page with more front matter than a registry reads", () => {
    const pages = [
      "shared/wiki/characters/ben.md",
      "workspaces/ana/wiki/characters/ben.md",
    ];
    const write = (length: number) => {
      for (const page of pages)
        put(page, `---\nsummary: ${"a".repeat(length)}\n---\n# Ben\n`);
    };
    write(4000);
    expect(readRelease(world).skipped).toEqual([]);
    write(5000);
    expect(readRelease(world).skipped).toEqual(pages);
    // Nor does anything of someone whose own page can't go.
    put(
      "shared/wiki/characters/ana.md",
      `---\nsummary: ${"a".repeat(5000)}\n---\n# Ana\n`,
    );
    expect(readRelease(world).characters).toEqual([]);
    expect(paths()).toEqual([]);
  });

  describe("of someone who has slept", () => {
    const START = "workspaces/ana/.start";
    const known = [
      ["workspaces/ana/MEMORY.md", "# Ana\n\n## Long-Term Goals\n\n- Bake.\n"],
      ["workspaces/ana/wiki/characters/ben.md", authoredPage(VIEW)],
    ];
    const sent = () =>
      readRelease(world)
        .files.filter(({ path }) => /^workspaces\/ana\/(?!avatar)/.test(path))
        .map(({ path, content }) => [path, content]);
    /** As a first night leaves her folder, a secret in all it can write in. */
    const night = () => {
      put(`${START}/MEMORY.md`, "# Ana\n\n## Long-Term Goals\n\n- Bake.\n");
      put(`${START}/wiki/characters/ben.md`, VIEW);
      // Met before it, by day.
      put(
        `${START}/wiki/characters/cy.md`,
        "---\nlearned: seen it\n---\n# Cy\n\nA secret.\n",
      );
      const secret = "\nA secret.\n";
      put(
        "workspaces/ana/MEMORY.md",
        `# Ana\n\n## Lately\n${secret}\n## Long-Term Goals\n\n- A secret.\n`,
      );
      put(
        "workspaces/ana/wiki/characters/ben.md",
        `${VIEW}${secret}\n## What they think of me\n${secret}\n## Open threads\n\n- A secret.\n`,
      );
      for (const page of [
        "characters/cy",
        "concepts/cafe",
        "entities/places/x",
      ])
        put(`workspaces/ana/wiki/${page}.md`, `# X\n${secret}`);
      put("workspaces/ana/wiki/days/2026-10-24.md", `# A day\n${secret}`);
    };

    it("sends what they knew before their first night, and no more", () => {
      const before = sent();
      expect(before).toEqual(known);
      night();
      keepNight("ana");
      expect(sent()).toEqual(before);
      expect(readRelease(world)).toMatchObject({ lived: [], withheld: [] });
    });

    it("sends the same when that night begins while they are read", () => {
      onRead = (file) => {
        if (!String(file).endsWith("workspaces/ana/MEMORY.md")) return;
        onRead = undefined;
        night();
      };
      expect(sent()).toEqual(known);
      expect(readRelease(world).lived).toEqual([]);
    });

    it("names what's wrong in it by where it is", () => {
      put(`${START}/MEMORY.md`, `sk-${"a".repeat(32)}`);
      expect(() => readRelease(world)).toThrow(`${START}/MEMORY.md holds`);
    });

    it("won't follow it out of the world", () => {
      night();
      rmSync(path.join(world, START), { recursive: true });
      const outside = mkdtempSync(path.join(tmpdir(), "kazusa-outside-"));
      writeFileSync(path.join(outside, "MEMORY.md"), "A secret");
      symlinkSync(outside, path.join(world, START));
      expect(sent()).toEqual([]);
      rmSync(outside, { recursive: true });
    });
  });

  it("leaves out the own pages of someone who has slept", () => {
    put("workspaces/ana/wiki/days/2026-10-24.md", "# A day with the player\n");
    expect(readRelease(world).lived).toEqual(["ana"]);
    expect(paths().filter((file) => file.startsWith("workspaces/"))).toEqual([
      "workspaces/ana/avatar.webp",
    ]);
  });

  it("leaves them out by the night kept in the store, whatever is on disk", () => {
    // Up to 0.11.2 only a day written down made `wiki/days`.
    put("workspaces/ana/MEMORY.md", "# Ana\n\n## Lately\n\nA secret.\n");
    put("workspaces/ana/wiki/characters/ben.md", `${VIEW}\nA secret.\n`);
    keepNight("ana");
    const { files, lived } = readRelease(world);
    expect(lived).toEqual(["ana"]);
    expect(files.map(({ content }) => String(content)).join()).not.toContain(
      "secret",
    );
  });

  it.each([
    ["plain", false],
    ["packed", true],
  ])(
    "leaves out who had a night cut short, by a %s transcript",
    (_, packed) => {
      put("workspaces/ana/MEMORY.md", "# Ana\n\n## Lately\n\nA secret.\n");
      const say = (message: object) =>
        transcript(
          "ana",
          JSON.stringify({
            message: { ...message, __openclaw: { runId: "1" } },
          }),
          packed,
        );
      const call = (id: string, name: string) =>
        say({ role: "assistant", content: [{ type: "toolCall", id, name }] });
      const answer = (toolCallId: string, toolName: string, isError = false) =>
        say({ role: "toolResult", toolCallId, toolName, isError });
      // Refused by day, and another tool's result.
      call("a", "reflect");
      answer("a", "reflect", true);
      call("b", "start_task");
      answer("b", "start_task");
      expect(readRelease(world).lived).toEqual([]);
      expect(paths()).toContain("workspaces/ana/MEMORY.md");
      call("c", "reflect");
      answer("c", "reflect");
      expect(readRelease(world).lived).toEqual(["ana"]);
      expect(paths()).not.toContain("workspaces/ana/MEMORY.md");
    },
  );

  it("takes what they know now when their creator chose that", () => {
    put("workspaces/ana/wiki/days/2027-01-02.md", "A secret day.\n");
    put("workspaces/ana/.start/MEMORY.md", "# Ana\n\nBefore.\n");
    put("workspaces/ana/MEMORY.md", "# Ana\n\nAfter.\n");
    put(
      "workspaces/ana/wiki/characters/dee.md",
      "---\nname: Dee\nlearned: 2027-01-02\n---\n\nMet by playing.\n",
    );
    const memory = (release: ReturnType<typeof readRelease>) =>
      release.files.find(({ path }) => path === "workspaces/ana/MEMORY.md")
        ?.content;
    expect(memory(readRelease(world))).toContain("Before.");
    const release = readRelease(world, { current: true });
    expect(memory(release)).toContain("After.");
    expect(release).toMatchObject({ slept: ["ana"], lived: [], withheld: [] });
    // A diary, and a page playing made, never go.
    expect(release.files.filter(({ path }) => /days|dee/.test(path))).toEqual(
      [],
    );
  });

  it("never sends a story, or the page it made of who was in it", () => {
    put("workspaces/ana/wiki/stories/2027-01-02-a-bet.md", "A secret bet.\n");
    put(
      "workspaces/ana/wiki/characters/discord-1.md",
      '---\nname: "Visitor"\nlearned: "seen it"\npeer_id: "guest:discord-1"\n---\n\n# Visitor\n',
    );
    for (const current of [false, true])
      expect(
        readRelease(world, { current }).files.filter(({ path }) =>
          /stories|discord/.test(path),
        ),
      ).toEqual([]);
  });

  it("leaves out whoever's transcript can't be read", () => {
    put(".state/agents/ana/agent/openclaw-agent.sqlite", "broken".repeat(1000));
    expect(readRelease(world).lived).toEqual(["ana"]);
  });

  it("sends nobody while it can't tell who slept", () => {
    put(".state/state/openclaw.sqlite", "broken".repeat(1000));
    expect(() => readRelease(world)).toThrow(/not a database/);
    const folder = path.join(world, ".state");
    chmodSync(folder, 0o000);
    try {
      expect(() => readRelease(world)).toThrow("EACCES");
      expect(wentOverADay(world, "ana")).toBe(true);
    } finally {
      chmodSync(folder, 0o755);
    }
  });

  it("refuses a world with a key in it", () => {
    put("shared/wiki/concepts/notes.md", `sk-${"a".repeat(32)}`);
    expect(() => readRelease(world)).toThrow(/notes\.md holds what looks like/);
  });
});

describe("releaseManifest", () => {
  it("takes who and what the world is, and nothing of this install", () => {
    expect(JSON.parse(releaseManifest(world, RELEASE))).toEqual({
      name: "harbor",
      displayName: "Harbor",
      version: "1.0.0",
      description: "",
      repository: { type: "git", url: RELEASE.repository },
      private: true,
      kazusa: {
        systemAgent: "arona",
        cover: "./shared/cover.webp",
        plugins: { load: { paths: ["./shared/code"] } },
        config: {
          user: { id: "user:me", name: "Me" },
          world: { title: "Harbor" },
        },
      },
    });
  });

  it("says which Kazusa made it, whatever the last version said", () => {
    put(
      "package.json",
      JSON.stringify({ name: "a", kazusa: { madeWith: "0.11.0" } }),
    );
    const madeWith = (release: object) =>
      JSON.parse(releaseManifest(world, { ...RELEASE, ...release })).kazusa
        .madeWith;
    expect(madeWith({ madeWith: "0.12.0" })).toBe("0.12.0");
    expect(madeWith({ madeWith: null })).toBeUndefined();
  });

  it("leaves the starter's words for an empty world behind", () => {
    const { kazusa } = JSON.parse(releaseManifest(world, RELEASE, world));
    expect(kazusa.config).toEqual({ user: { id: "user:me", name: "Me" } });
  });

  it("names its player when it doesn't, and never sets Kazusa itself", () => {
    put(
      "package.json",
      JSON.stringify({
        name: "a",
        kazusa: {
          movedTo: "https://example.com/a",
          plugins: {
            load: { paths: [" shared/bake/ "] },
            entries: {
              kazusa: { config: {} },
              " kazusa": { config: {} },
              Kazusa: { config: {} },
              bake: {},
            },
          },
          config: { user: { id: "user:先生", name: "先生" } },
        },
      }),
    );
    expect(JSON.parse(releaseManifest(world, RELEASE)).kazusa).toEqual({
      plugins: {
        load: { paths: ["./shared/bake/"] },
        entries: { bake: {} },
      },
      config: { user: { id: "user:player", name: "先生" } },
    });
  });

  it("says what can't be in one", () => {
    const kazusa = { plugins: { load: { paths: ["./plugins/bake"] } } };
    put("package.json", JSON.stringify({ name: "a", kazusa }));
    expect(() => releaseManifest(world, RELEASE)).toThrow(
      "package.json has something a published world can't: kazusa.plugins.load.paths.0.",
    );
  });

  it("refuses a key by its setting's name, but not where to read it", () => {
    const say = (apiKey: string) =>
      put(
        "package.json",
        JSON.stringify({
          name: "a",
          kazusa: { plugins: { entries: { bake: { config: { apiKey } } } } },
        }),
      );
    say("0123456789abcdef");
    expect(() => releaseManifest(world, RELEASE)).toThrow("holds what looks");
    say("${BAKE_API_KEY}");
    expect(releaseManifest(world, RELEASE)).toContain("BAKE_API_KEY");
  });

  it("refuses one with a key in it", () => {
    put(
      "package.json",
      JSON.stringify({ name: "a", description: `sk-${"a".repeat(32)}` }),
    );
    expect(() => releaseManifest(world, RELEASE)).toThrow(
      /package\.json holds/,
    );
  });
});

describe("signedIn", () => {
  it("sends it where the registry says, whatever its owner's git rewrites", () => {
    const repository = "https://example.com/me/harbor";
    git(["config", "url.git@example.com:.insteadOf", "https://example.com/"]);
    git([
      "config",
      "url.ssh://example.com/.pushInsteadOf",
      "https://example.com/",
    ]);
    git(["remote", "add", "origin", repository]);
    const urls = (bin: Parameters<typeof repoGit>[0]) =>
      ["--all", "--push"].map((which) =>
        text(repoGit(bin, world), ["remote", "get-url", which, "origin"]),
      );
    git(["config", "http.https://example.com/.followRedirects", "true"]);
    const own = findGit("/nowhere")!;
    expect(urls(own)).not.toContain(repository);
    const bin = signedIn(own, { repository, key: "k" });
    expect(urls(bin)).toEqual([repository, repository]);
    expect(
      text(repoGit(bin, world), [
        "config",
        "--get-urlmatch",
        "http.followRedirects",
        repository,
      ]),
    ).toBe("false");
  });

  it("gives git the key for that repository alone", () => {
    const repository = "https://example.com/me/harbor.git";
    const bin = signedIn(findGit("/nowhere")!, { repository, key: "k" });
    const header = (url: string) =>
      text(repoGit(bin, world), [
        "config",
        "--get-urlmatch",
        "http.extraHeader",
        url,
      ]);
    expect(header(repository)).toBe(
      `Authorization: Basic ${Buffer.from("x-access-token:k").toString("base64")}`,
    );
    expect(() => header("https://example.com/me/other.git")).toThrow();
    expect(() => header("https://example.org/me/harbor.git")).toThrow();
    // Told more, it still has it.
    const more = withConfig(bin, { "http.lowSpeedTime": "60" });
    const settings = text(repoGit(more, world), ["config", "--list"]);
    expect(settings).toContain(`http.${repository}.extraheader=Authorization:`);
    expect(settings).toContain("credential.helper=\n");
    expect(settings).toContain("http.lowspeedtime=60");
  });
});

describe("commitRelease", () => {
  it("starts a history that holds the release and nothing of the game", () => {
    git(["add", "--all"]);
    git(["commit", "--quiet", "-m", "A game"]);
    const before = text(git, ["status", "--porcelain"]);
    const manifest = releaseManifest(world, RELEASE);
    const release = storeRelease(git, world, readRelease(world));
    // Play goes on while its creator confirms: none of that goes out.
    put("shared/wiki/characters/ana.md", "# Ana\n\nA later secret.\n");
    // Git takes these over `user.email`, here or in the owner's own settings.
    for (const role of ["author", "committer"]) {
      git(["config", `${role}.name`, "My Name"]);
      git(["config", `${role}.email`, "me@example.com"]);
    }
    const first = commitRelease(
      git,
      world,
      release,
      manifest,
      "1.0.0",
      undefined,
    );
    expect(text(git, ["rev-list", "--count", first])).toBe("1");
    // Nor who its creator is, or where they live.
    expect(
      text(git, ["show", "--no-patch", "--format=%an %ae %cn %ce", first]),
    ).toBe("Kazusa kazusa@localhost Kazusa kazusa@localhost");
    expect(
      text(git, ["show", "--no-patch", "--format=%ai %ci", first]),
    ).toMatch(/^\S+ \S+ \+0000 \S+ \S+ \+0000$/);
    expect(
      text(git, ["ls-tree", "-r", "--name-only", first]).split("\n"),
    ).toEqual(["package.json", ...release.map((file) => file.path)]);
    expect(
      text(git, ["show", `${first}:workspaces/ana/wiki/characters/ben.md`]),
    ).not.toContain("secret");
    expect(text(git, ["show", `${first}:shared/wiki/characters/ana.md`])).toBe(
      "# Ana",
    );
    put("shared/wiki/characters/ana.md", "# Ana\n");
    const second = commitRelease(git, world, release, manifest, "1.0.1", first);
    expect(text(git, ["rev-parse", `${second}^`])).toBe(first);
    expect(text(git, ["status", "--porcelain"])).toBe(before);
  });

  it("sends what play wrote in as an earlier version had it", () => {
    const manifest = releaseManifest(world, RELEASE);
    git(["add", "--all"]);
    git(["commit", "--quiet", "-m", "The starter"]);
    const starter = text(git, ["rev-parse", "HEAD"]);
    put("workspaces/ana/wiki/days/2026-10-24.md", "# A day with the player\n");
    put("workspaces/ana/wiki/characters/ben.md", "# Ben\n\nA secret.\n");
    const release = storeRelease(
      git,
      world,
      withEarlier(git, readRelease(world), starter),
    );
    const commit = commitRelease(
      git,
      world,
      release,
      manifest,
      "1.0.0",
      undefined,
    );
    const show = (file: string) => text(git, ["show", `${commit}:${file}`]);
    expect(show("workspaces/ana/wiki/characters/ben.md")).not.toContain(
      "A secret",
    );
    expect(text(git, ["ls-tree", "-r", "--name-only", commit])).not.toContain(
      "days/",
    );
    // Without an earlier version, it doesn't go.
    expect(paths()).not.toContain("workspaces/ana/wiki/characters/ben.md");
  });

  it("leaves out a key an earlier version had", () => {
    put("workspaces/ana/wiki/characters/ben.md", `sk-${"a".repeat(32)}`);
    git(["add", "--all"]);
    git(["commit", "--quiet", "-m", "The starter"]);
    put("workspaces/ana/wiki/days/2026-10-24.md", "# A day with the player\n");
    const { files, skipped } = withEarlier(git, readRelease(world), "HEAD");
    const key = "workspaces/ana/wiki/characters/ben.md";
    expect(files.map((file) => file.path)).not.toContain(key);
    expect(skipped).toContain(key);
  });

  it("names what an earlier version had that's too big by now", () => {
    const page = "workspaces/ana/wiki/characters/ben.md";
    put(page, `# Ben\n\n${"a".repeat(200)}`);
    git(["add", "--all"]);
    git(["commit", "--quiet", "-m", "The starter"]);
    put("workspaces/ana/wiki/days/2026-10-24.md", "# A day with the player\n");
    const { files, skipped } = withEarlier(
      git,
      readRelease(world),
      "HEAD",
      undefined,
      { memory: { each: 100 } },
    );
    expect(files.map((file) => file.path)).not.toContain(page);
    expect(skipped).toContain(page);
  });

  it("won't send a picture other than the one looked at", () => {
    const [file] = readRelease(world).files.filter(({ path }) =>
      path.endsWith(".webp"),
    );
    const files = [{ ...file, seen: "a".repeat(40) }];
    expect(() => storeRelease(git, world, { files })).toThrow("changed");
  });

  it("keeps everyone in the cast, whatever of theirs goes", () => {
    put(
      "shared/wiki/characters/ben.md",
      "---\nname: Ben Ito\n---\n\nA sailor.",
    );
    put("workspaces/ben/MEMORY.md", "# Ben\n\nA secret");
    put("workspaces/ben/wiki/days/2026-10-24.md", "A secret");
    git(["commit", "--quiet", "--allow-empty", "--message", "Starter"]);
    const { files } = withEarlier(git, readRelease(world), "HEAD");
    expect(
      files.filter((file) => file.path.startsWith("workspaces/ben/")),
    ).toMatchObject([
      { path: "workspaces/ben/MEMORY.md", content: "# Ben Ito\n" },
    ]);
  });

  it.each([
    ["", ["ben"]],
    ["# Ben\n", ["ben"]],
    ["# Ben\n\nA sailor.\n", []],
  ])(
    "tells from an earlier %j who starts with no memories",
    (memory, blank) => {
      put("shared/wiki/characters/ben.md", "# Ben\n");
      put("workspaces/ben/MEMORY.md", memory);
      git(["add", "--force", "workspaces/ben"]);
      git(["commit", "--quiet", "--message", "1.0.0"]);
      put("workspaces/ben/wiki/days/2026-10-24.md", "A secret");
      expect(withEarlier(git, readRelease(world), "HEAD").blank).toEqual(blank);
    },
  );
});
