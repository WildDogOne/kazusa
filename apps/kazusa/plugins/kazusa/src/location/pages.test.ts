import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readFrontmatter } from "../markdown/frontmatter.ts";
import { PLACE_FRONTMATTER } from "./map.ts";
import {
  removePlacePages,
  renameCards,
  renamedText,
  renamePlacePages,
  unlinkPage,
  withoutLinks,
  withoutPlace,
} from "./pages.ts";

const CORRIDOR = `---
place_id: corridor
name: Corridor
parent: annex
summary: "Long and echoing."
connections:
  - to: club
    ways:
      - { by: walk, minutes: 2 }
    note: past the lockers
  - to: library
    ways:
      - { by: walk, minutes: 3 }
---

The [[club|club room]] door is at the end; [[club]] smells of vanilla.
`;

describe("place pages", () => {
  it("renames a place's id, references and links, and nothing else", () => {
    const text = renamedText(`${CORRIDOR}\nThe clubhouse is not the club.\n`, {
      club: "sweets_club",
    });
    const { data } = readFrontmatter(text, PLACE_FRONTMATTER);
    expect(data.connections.map(({ to }) => to)).toEqual([
      "sweets_club",
      "library",
    ]);
    expect(text).toContain("[[sweets_club|club room]]");
    expect(text).toContain("[[sweets_club]] smells");
    expect(text).toContain("The clubhouse is not the club.");
    expect(
      renamedText("---\nplace_id: club\nid: entity.place.club\n---\n", {
        club: "sweets_club",
      }),
    ).toBe("---\nplace_id: sweets_club\nid: entity.place.sweets_club\n---\n");
    expect(
      renamedText("connections: [{ to: club, ways: [] }]\n", { club: "x" }),
    ).toContain("{ to: x, ways");
  });

  it("drops a removed place's connection, item and all", () => {
    const text = withoutPlace(CORRIDOR, { id: "club" });
    const { data } = readFrontmatter(text, PLACE_FRONTMATTER);
    expect(data.connections).toEqual([
      { to: "library", ways: [{ by: "walk", minutes: 3 }] },
    ]);
    expect(text).not.toContain("past the lockers");
  });

  it("turns links to a page that's gone into the words they showed", () => {
    const club = {
      id: "club",
      name: "Club Room",
      names: ["Club Room", "The Den"],
    };
    expect(withoutLinks(CORRIDOR, club)).toContain(
      "The club room door is at the end; Club Room smells",
    );
    expect(
      withoutLinks("[[the den]], [[Club Room|there]], [[hall]]", club),
    ).toBe("Club Room, there, [[hall]]");
    // Who knows a page, or who is in a group, no longer names it.
    expect(
      withoutLinks(
        "---\nname: Amy\nin:\n  club: close\nknown:\n  club: knows\n  hall: knows\n---\n",
        club,
      ),
    ).toBe("---\nname: Amy\nknown:\n  hall: knows\n---\n");
    expect(
      withoutLinks("---\nknown: { hall: close, club: knows }\n---\n", club),
    ).toBe("---\nknown:\n  hall: close\n---\n");
    // However it is written.
    for (const [before, after] of [
      ["known: [club, hall]", "known:\n  - hall"],
      ['known: ["\\u0063lub", hall]', "known:\n  - hall"],
      ['in: { "\\u0063lub": member, hall: guest }', "in:\n  hall: guest"],
      ["in: Club Room, hall", "in: hall"],
      ["in: club", undefined],
      ["known: { club: know well }", undefined],
      ["known:\n  - club\n  - hall", "known:\n  - hall"],
      ["known:\n- club", undefined],
      ["in:\n  'club': close member", undefined],
      ["in:\n  clubhouse: close", "in:\n  clubhouse: close"],
      ["known: [clubhouse, hall]", "known: [clubhouse, hall]"],
      ['in: "hall, club"', "in: hall"],
      ['in: "club, hall"', "in: hall"],
      ["in: club # theirs", undefined],
      ["in:\n  club: close\n\n  hall: knows", "in:\n  hall: knows"],
      ["in:\n  club: close\n# school\n  hall: knows", "in:\n  hall: knows"],
      ["in: {\n  club: close, hall: knows }", "in:\n  hall: knows"],
      ["in: [club, hall", "in: [club, hall"],
    ])
      expect(withoutLinks(`---\n${before}\nname: Amy\n---\n`, club)).toBe(
        `---\n${after === undefined ? "" : `${after}\n`}name: Amy\n---\n`,
      );
    // The last field emptied goes too: `known:` alone spoils the whole page.
    const last = withoutLinks(
      "---\nname: Amy\nknown:\n  club: knows\n---\n",
      club,
    );
    expect(last).toBe("---\nname: Amy\n---\n");
    expect(withoutLinks("---\nin: club\n---\n# Amy\n", club)).toBe("# Amy\n");
    // `everyone` is never a page, and what doesn't name it isn't touched.
    const other = "---\nin:\nknown:\n  everyone: knows\n---\n";
    expect(
      withoutLinks(other, {
        id: "crowd",
        name: "Everyone",
        names: ["everyone"],
      }),
    ).toBe(other);
    // A name that would break the quotes around a summary is left out of it.
    expect(
      withoutLinks('---\nsummary: "By [[club]]."\n---\n[[club]]', {
        id: "club",
        name: 'The "Club"',
        names: [],
      }),
    ).toBe('---\nsummary: "By club."\n---\nThe "Club"');
    expect(
      withoutLinks("---\nsummary: By [[club]].\n---\n[[club]]", {
        id: "club",
        name: "Club\nRoom",
        names: [],
      }),
    ).toBe("---\nsummary: By club.\n---\nClub\nRoom");
  });

  it("leaves an empty list, not null, when the last connection goes", () => {
    const text = withoutPlace(
      `---\nplace_id: a\nname: A\nsummary: "A."\nconnections:\n  - { to: b, ways: [{ by: walk, minutes: 1 }] }\n---\n`,
      { id: "b" },
    );
    expect(readFrontmatter(text, PLACE_FRONTMATTER).data.connections).toEqual(
      [],
    );
    expect(text).toContain("connections: []");
  });

  it("moves what was in it, and homes there, up to its area", () => {
    const removed = { id: "annex", parent: "school" };
    expect(withoutPlace(CORRIDOR, removed)).toContain("parent: school");
    expect(withoutPlace("---\nhome: annex\n---\n", removed)).toBe(
      "---\nhome: school\n---\n",
    );
    // A top-level place: what was in it is at top level, a home stays named.
    const top = { id: "annex" };
    expect(withoutPlace(CORRIDOR, top)).not.toContain("parent:");
    expect(withoutPlace("---\nhome: annex\n---\n", top)).toBe(
      "---\nhome: annex\n---\n",
    );
  });
});

describe("place page files", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true });
  });
  const wiki = (pages: Record<string, string>) => {
    const dir = mkdtempSync(path.join(tmpdir(), "kazusa-pages-"));
    roots.push(dir);
    for (const [file, text] of Object.entries(pages)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    return dir;
  };
  const page = (id: string, extra = "") =>
    `---\nplace_id: ${id}\nname: ${id}\nsummary: "${id}."\n${extra}---\n`;

  it("removes only the page asked for when two say the same id", () => {
    const dir = wiki({
      "entities/places/club.md": page("club"),
      "entities/places/club_copy.md": page("club"),
      "entities/places/hall.md": page("hall", "parent: club\n"),
    });
    const removed = removePlacePages({
      wikiDir: dir,
      workspaces: [],
      id: "club",
      file: path.join(dir, "entities/places/club_copy.md"),
      cwd: dir,
    });
    expect(removed.changed).toEqual([]);
    expect(existsSync(path.join(dir, "entities/places/club.md"))).toBe(true);
    expect(
      readFileSync(path.join(dir, "entities/places/hall.md"), "utf8"),
    ).toContain("parent: club");
  });

  it("puts the page back when another can't be mended, to try again", () => {
    const dir = wiki({
      "entities/places/club.md": page("club"),
      "characters/amy.md": "---\nname: Amy\n---\n\nAt the [[club]].\n",
    });
    const remove = () =>
      removePlacePages({ wikiDir: dir, workspaces: [], id: "club", cwd: dir });
    chmodSync(path.join(dir, "characters"), 0o555);
    try {
      expect(remove).toThrow("EACCES");
    } finally {
      chmodSync(path.join(dir, "characters"), 0o755);
    }
    expect(
      readFileSync(path.join(dir, "entities/places/club.md"), "utf8"),
    ).toBe(page("club"));
    expect(remove().changed).toEqual(["characters/amy.md"]);
  });

  it("leaves the map as it was when a link can't be taken out", () => {
    const annex = page("annex", "parent: club\n");
    const dir = wiki({
      "world/concepts/school.md": page("school"),
      "world/concepts/club.md": page("club", "parent: school\n"),
      "world/concepts/annex.md": annex,
      "amy/wiki/notes.md": "At the [[club]].\n",
    });
    chmodSync(path.join(dir, "amy/wiki"), 0o555);
    try {
      expect(() =>
        removePlacePages({
          wikiDir: path.join(dir, "world"),
          workspaces: [path.join(dir, "amy")],
          id: "club",
          cwd: dir,
        }),
      ).toThrow("EACCES");
    } finally {
      chmodSync(path.join(dir, "amy/wiki"), 0o755);
    }
    expect(
      readFileSync(path.join(dir, "world/concepts/annex.md"), "utf8"),
    ).toBe(annex);
  });

  it("goes by names said in an escape, and by a page called Everyone", () => {
    const dir = wiki({
      "set.md": '---\nname: Set\naliases: ["\\u0052adio"]\n---\n',
      "notes.md":
        "---\nknown: everyone\n---\n\nThe [[Radio]], and [[Everyone]].\n",
    });
    unlinkPage({
      world: dir,
      wikis: [dir],
      page: { id: "crowd", name: "Everyone", aliases: ["Radio"] },
      cwd: dir,
    });
    expect(readFileSync(path.join(dir, "notes.md"), "utf8")).toBe(
      "---\nknown: everyone\n---\n\nThe [[Radio]], and Everyone.\n",
    );
  });

  it("changes no page when one of them can't be written", () => {
    const link = "Met [[rana]].\n";
    const dir = wiki({ "a/hall.md": link, "b/hall.md": link });
    chmodSync(path.join(dir, "b"), 0o555);
    try {
      expect(() =>
        unlinkPage({
          world: path.join(dir, "a"),
          wikis: [path.join(dir, "a"), path.join(dir, "b")],
          page: { id: "rana", name: "Rana", aliases: [] },
          cwd: dir,
        }),
      ).toThrow("EACCES");
    } finally {
      chmodSync(path.join(dir, "b"), 0o755);
    }
    expect(readFileSync(path.join(dir, "a/hall.md"), "utf8")).toBe(link);
  });

  it("unlinks a page in every wiki but one that keeps its own on it", () => {
    const link = "Met [[rana|Rana]] here.\n";
    const dir = wiki({
      "world/concepts/hall.md": link,
      "amy/concepts/hall.md": link,
      "amy/characters/rana.md": "An old friend.\n",
      "bea/concepts/hall.md": link,
    });
    const read = (file: string) => readFileSync(path.join(dir, file), "utf8");
    expect(
      unlinkPage({
        world: path.join(dir, "world"),
        wikis: ["world", "amy", "bea"].map((name) => path.join(dir, name)),
        page: { id: "rana", name: "Rana Furuhata", aliases: [] },
        cwd: dir,
      }).map((edit) => edit.path),
    ).toEqual(["world/concepts/hall.md", "bea/concepts/hall.md"]);
    expect(read("world/concepts/hall.md")).toBe("Met Rana here.\n");
    expect(read("bea/concepts/hall.md")).toBe("Met Rana here.\n");
    expect(read("amy/concepts/hall.md")).toBe(link);
  });

  it("keeps links by a name another page goes by", () => {
    const links =
      "---\nname: Hall\nknown:\n  trinity: knows\n---\n[[trinity]] [[Radio]] [[Radio Hill]] [[trinity_radio|on air]]\n";
    const dir = wiki({
      "world/concepts/trinity.md": "---\nname: Trinity School\n---\n",
      "world/concepts/hall.md": links,
      "amy/concepts/hall.md": links,
      // Its title is its only name.
      "world/concepts/desert.md": "# Radio Hill\n",
      "amy/concepts/set.md": "---\nname: Set\naliases: [Radio]\n---\n",
    });
    const read = (file: string) => readFileSync(path.join(dir, file), "utf8");
    unlinkPage({
      world: path.join(dir, "world"),
      wikis: [path.join(dir, "world"), path.join(dir, "amy")],
      page: {
        id: "trinity_radio",
        name: "Trinity Radio",
        aliases: ["Trinity", "Radio", "Radio Hill", ""],
      },
      cwd: dir,
    });
    expect(read("world/concepts/hall.md")).toBe(
      links
        .replace("[[Radio]]", "Trinity Radio")
        .replace("[[trinity_radio|on air]]", "on air"),
    );
    // Amy has her own page on another radio.
    expect(read("amy/concepts/hall.md")).toBe(
      links.replace("[[trinity_radio|on air]]", "on air"),
    );
  });

  it("won't rename onto an id another page has", () => {
    const dir = wiki({
      "entities/places/club.md": page("club"),
      "concepts/sweets.md": "---\nname: Sweets\n---\n",
    });
    expect(() =>
      renamePlacePages({
        wikiDir: dir,
        workspaces: [],
        from: "club",
        to: "sweets",
        cwd: dir,
      }),
    ).toThrow("already a page called sweets");
    expect(() =>
      renamePlacePages({
        wikiDir: dir,
        workspaces: [],
        from: "club",
        to: "Not An Id",
        cwd: dir,
      }),
    ).toThrow("can't be a place id");
    expect(existsSync(path.join(dir, "entities/places/club.md"))).toBe(true);
  });
});

describe("a place called something new", () => {
  it("gives each character's card for it the new name, and nothing else", () => {
    const root = mkdtempSync(path.join(tmpdir(), "kazusa-cards-"));
    try {
      const card = path.join(root, "amy", "wiki", "concepts", "club.md");
      mkdirSync(path.dirname(card), { recursive: true });
      writeFileSync(
        card,
        "---\nplace_id: club\nname: Club Room\n---\n\nname: not this line.\n",
      );
      const changed = renameCards({
        workspaces: [path.join(root, "amy"), path.join(root, "bea")],
        id: "club",
        name: "Sweets Club Room",
        cwd: root,
      });
      expect(changed).toEqual(["amy/wiki/concepts/club.md"]);
      expect(readFileSync(card, "utf8")).toBe(
        '---\nplace_id: club\nname: "Sweets Club Room"\n---\n\nname: not this line.\n',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("renaming a place that is also a group", () => {
  it("carries who is in it and who knows through it", () => {
    const text =
      "---\nname: Amy\nhome: club\nin:\n  club: close\n  trinity: knows\nknown: { club: knows, everyone: heard of }\n---\n\nIn the [[club]].\n";
    expect(renamedText(text, { club: "sweets_club" })).toBe(
      "---\nname: Amy\nhome: sweets_club\nin:\n  sweets_club: close\n  trinity: knows\nknown: { sweets_club: knows, everyone: heard of }\n---\n\nIn the [[sweets_club]].\n",
    );
  });
});

describe("a place saved as no place any more", () => {
  it("keeps its page and links, and mends the map around it", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "kazusa-unplace-"));
    try {
      const write = (file: string, text: string) => {
        mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        writeFileSync(path.join(dir, file), text);
      };
      write(
        "concepts/annex.md",
        "---\nplace_id: annex\nname: Annex\n---\n\n# Annex\n",
      );
      write(
        "concepts/club.md",
        "---\nplace_id: club\nname: Club\nparent: annex\n---\n\n# Club\n",
      );
      write(
        "concepts/hall.md",
        "---\nplace_id: hall\nname: Hall\nconnections:\n  - { to: club, ways: [{ by: walk, minutes: 2 }] }\n---\n\nNext to the [[club]].\n",
      );
      write("characters/amy.md", "---\nname: Amy\nhome: club\n---\n\n# Amy\n");
      const keepAs = "---\nname: Club\ngroup: true\n---\n\n# Club\n";
      removePlacePages({
        wikiDir: dir,
        workspaces: [],
        id: "club",
        file: path.join(dir, "concepts/club.md"),
        keepAs,
        cwd: dir,
      });
      expect(readFileSync(path.join(dir, "concepts/club.md"), "utf8")).toBe(
        keepAs,
      );
      const hall = readFileSync(path.join(dir, "concepts/hall.md"), "utf8");
      expect(hall).toContain("[[club]]");
      expect(hall).not.toContain("to: club");
      expect(
        readFileSync(path.join(dir, "characters/amy.md"), "utf8"),
      ).toContain("home: annex");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
