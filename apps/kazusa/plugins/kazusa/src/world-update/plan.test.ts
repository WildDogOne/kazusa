import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyUpdate, openReport, readReport } from "./apply.ts";
import { areaOf, planUpdate } from "./plan.ts";
import { blobId, folderTree } from "./tree.ts";
import { convertPage } from "../characters/fold.ts";

let root: string;
const put = (dir: string, file: string, text: string) => {
  const full = path.join(dir, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text);
};
const get = (dir: string, file: string) =>
  readFileSync(path.join(dir, file), "utf8");
const place = (id: string, extra = "") =>
  `---\nplace_id: ${id}\nname: ${id}\nsummary: A place.${extra}\n---\n\n# ${id}\n`;

/** A world's `package.json`. */
const pkg = (fields: object, kazusa: object = {}) =>
  JSON.stringify({
    name: "demo",
    ...fields,
    kazusa: { systemAgent: "amy", ...kazusa },
  });

/** A template at version 1, a live world copied from it, and version 2. */
function setup() {
  const v1 = path.join(root, "v1");
  const live = path.join(root, "world");
  const v2 = path.join(root, "worlds", "demo");
  for (const dir of [v1, live]) {
    put(dir, "package.json", pkg({ version: "1.0.0" }));
    put(dir, "shared/wiki/entities/places/hub.md", place("hub"));
    put(
      dir,
      "shared/wiki/entities/places/old_market.md",
      place("old_market", "\nparent: hub"),
    );
    put(
      dir,
      "shared/wiki/entities/places/gone.md",
      place("gone", "\nparent: hub"),
    );
    put(
      dir,
      "workspaces/amy/MEMORY.md",
      "# Amy\n\n## Long-Term Goals\n\n- Win.\n",
    );
    put(
      dir,
      "workspaces/amy/wiki/entities/places/old_market.md",
      "---\nplace_id: old_market\nname: old_market\nlearned: always known\n---\n\nI shop here.\n",
    );
    put(
      dir,
      "workspaces/amy/wiki/entities/places/gone.md",
      "---\nplace_id: gone\nname: gone\n---\n\nFiller.\n",
    );
  }
  put(live, "package.json", pkg({ version: "1.0.0" }));
  // Play: a note on a card, a layout, a new page, a sleep section.
  put(
    live,
    "workspaces/amy/wiki/entities/places/old_market.md",
    "---\nplace_id: old_market\nname: old_market\nlearned: always known\nseen: 2026-11-01\n---\n\nI shop here.\n",
  );
  put(
    live,
    "shared/wiki/entities/places/hub.md",
    place("hub", "\nmap: { x: 0.5, y: 0.5 }"),
  );
  put(
    live,
    "workspaces/amy/wiki/entities/characters/bea.md",
    "---\nname: Bea\n---\n\nA friend.\n",
  );
  put(
    live,
    "workspaces/amy/MEMORY.md",
    "# Amy\n\n## Long-Term Goals\n\n- Win.\n\n## Lately\n\nBusy.\n",
  );
  // Version 2: a rename, a removal, a rewrite and a new section.
  put(
    v2,
    "package.json",
    pkg({ version: "2.0.0" }, { renames: { old_market: "market" } }),
  );
  put(
    v2,
    "shared/wiki/entities/places/hub.md",
    place("hub").replace("A place.", "The centre."),
  );
  put(
    v2,
    "shared/wiki/entities/places/market.md",
    place("market", "\nparent: hub"),
  );
  put(
    v2,
    "workspaces/amy/MEMORY.md",
    "# Amy\n\n## Long-Term Goals\n\n- Win.\n\n## My usual week\n\n- Shopping.\n",
  );
  put(
    v2,
    "workspaces/amy/wiki/entities/places/market.md",
    "---\nplace_id: market\nname: market\nlearned: always known\n---\n\nI shop here, still.\n",
  );
  return { live, v1, v2 };
}

/** Plans the update from `v1` (the base) to `v2`, both folders. */
const planOf = (live: string, v2: string, v1 = path.join(root, "v1")) =>
  planUpdate(live, folderTree(v2), folderTree(v1), { layout: "keep" });
const apply = (
  live: string,
  v2: string,
  planned: ReturnType<typeof planOf>,
) => {
  openReport(live, planned, "keep", {
    from: "v1",
    to: "v2",
    version: "2.0.0",
  });
  applyUpdate(live, folderTree(v2), planned, folderTree(path.join(root, "v1")));
};

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "world-update-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("world update", () => {
  it("merges a new template version and keeps what play wrote", () => {
    const { live, v2 } = setup();
    const plan = planOf(live, v2);
    expect(plan.pendingRenames).toEqual({ old_market: "market" });
    expect(plan.areas[0]).toMatchObject({
      area: "shared/wiki/entities/places",
    });
    expect(
      plan.areas.find(({ area }) => area === "workspaces/*/MEMORY.md"),
    ).toEqual({
      area: "workspaces/*/MEMORY.md",
      counts: { merged: 1 },
      characters: 1,
    });
    apply(live, v2, plan);

    const hub = get(live, "shared/wiki/entities/places/hub.md");
    expect(hub).toContain("The centre.");
    expect(hub).toContain("map: { x: 0.5, y: 0.5 }");
    expect(
      existsSync(path.join(live, "shared/wiki/entities/places/gone.md")),
    ).toBe(false);
    expect(
      existsSync(path.join(live, "shared/wiki/entities/places/old_market.md")),
    ).toBe(false);

    const card = get(live, "workspaces/amy/wiki/entities/places/market.md");
    expect(card).toContain("place_id: market");
    expect(card).toContain("seen: 2026-11-01");
    expect(card).toContain("I shop here, still.");
    expect(
      existsSync(
        path.join(live, "workspaces/amy/wiki/entities/places/gone.md"),
      ),
    ).toBe(false);
    expect(
      existsSync(
        path.join(live, "workspaces/amy/wiki/entities/characters/bea.md"),
      ),
    ).toBe(true);

    const memory = get(live, "workspaces/amy/MEMORY.md");
    expect(memory).toContain("## Lately");
    expect(memory).toContain("## My usual week");
    expect(JSON.parse(get(live, "package.json"))).toMatchObject({
      version: "2.0.0",
      kazusa: { renames: { old_market: "market" } },
    });
    expect(readReport(live)?.conflicts).toEqual([]);
  });

  it.each(["../../../../../outside", "../../../../../../openclaw", ".."])(
    "won't rename a page to %s",
    (to) => {
      const { live, v2 } = setup();
      put(
        v2,
        "package.json",
        pkg({ version: "2.0.0" }, { renames: { old_market: to } }),
      );
      const { changes } = planOf(live, v2);
      expect(changes.filter(({ path: file }) => file.includes(".."))).toEqual(
        [],
      );
    },
  );

  it("with the new version as the base, nothing is left to do", () => {
    const { live, v2 } = setup();
    apply(live, v2, planOf(live, v2));
    expect(planOf(live, v2, v2).changes).toEqual([]);
  });

  it("reports a page both sides rewrote and keeps the live text", () => {
    const { live, v2 } = setup();
    put(
      live,
      "shared/wiki/entities/places/hub.md",
      place("hub").replace("# hub", "# hub\n\nThe user's own words."),
    );
    put(
      v2,
      "shared/wiki/entities/places/hub.md",
      place("hub").replace("# hub", "# hub\n\nThe creator's words."),
    );
    const plan = planOf(live, v2);
    const hub = plan.changes.find(({ path: file }) => file.endsWith("hub.md"));
    expect(hub?.outcome).toBe("conflict");
    expect(hub?.conflicts?.map(({ part }) => part)).toContain("lead");
    // The report remembers the file as `apply` left it, so a resolution shows.
    apply(live, v2, plan);
    const file = path.join(live, "shared/wiki/entities/places/hub.md");
    const [conflict] = readReport(live)!.conflicts;
    expect(conflict?.written).toBe(blobId(readFileSync(file)));
  });

  it("renames only places, never a concept that shared the id", () => {
    const { live, v2 } = setup();
    for (const dir of [live, v2])
      put(
        dir,
        "shared/wiki/concepts/old_market.md",
        "---\ntitle: Old Market\n---\n\n# Old Market\n",
      );
    const plan = planOf(live, v2);
    apply(live, v2, plan);
    expect(
      existsSync(path.join(live, "shared/wiki/concepts/old_market.md")),
    ).toBe(true);
    expect(existsSync(path.join(live, "shared/wiki/concepts/market.md"))).toBe(
      false,
    );
  });

  it("keeps a card in the character's own words when its place is gone", () => {
    const { live, v2 } = setup();
    put(
      live,
      "workspaces/amy/wiki/entities/places/gone.md",
      "---\nplace_id: gone\nname: gone\n---\n\nWhere I met Bea.\n",
    );
    put(
      live,
      "workspaces/amy/wiki/entities/places/hub_stub.md",
      "---\nplace_id: hub_stub\nname: hub_stub\nseen: 2026-11-01\n---\n",
    );
    const plan = planOf(live, v2);
    const outcome = (file: string) =>
      plan.changes.find(({ path: p }) => p.endsWith(file))?.outcome;
    expect(outcome("amy/wiki/entities/places/gone.md")).toBe("orphaned");
    expect(outcome("places/hub_stub.md")).toBe("forgotten");
    apply(live, v2, plan);
    expect(get(live, "workspaces/amy/wiki/entities/places/gone.md")).toContain(
      "Where I met Bea.",
    );
    expect(readReport(live)?.orphaned[0]?.reason).toBe(
      "its place no longer exists",
    );
  });
});

describe("renamed places", () => {
  it("gives a card only play has the renamed place's id and its world name", () => {
    const { live, v2 } = setup();
    put(
      v2,
      "shared/wiki/entities/places/market.md",
      place("market", "\nparent: hub").replace(
        "name: market",
        "name: The Market",
      ),
    );
    put(
      live,
      "workspaces/bea/wiki/entities/places/old_market.md",
      "---\nplace_id: old_market\nname: Old Market\n---\n\nWhere I met Amy.\n",
    );
    const change = planOf(live, v2).changes.find(
      ({ path: file }) =>
        file === "workspaces/bea/wiki/entities/places/market.md",
    );
    expect(change).toMatchObject({
      outcome: "updated",
      from: "workspaces/bea/wiki/entities/places/old_market.md",
    });
    expect(change?.text).toContain("place_id: market\nname: The Market\n");
    expect(change?.text).toContain("Where I met Amy.");
  });
});

describe("pages that follow a rename", () => {
  it("rewrites the old id in pages nothing else changes", () => {
    const { live, v2 } = setup();
    const stall = (parent: string) => place("stall", `\nparent: ${parent}`);
    put(
      path.join(root, "v1"),
      "shared/wiki/entities/places/stall.md",
      stall("old_market"),
    );
    put(live, "shared/wiki/entities/places/stall.md", stall("old_market"));
    put(v2, "shared/wiki/entities/places/stall.md", stall("market"));
    put(live, "workspaces/amy/memory/notes.md", "Met Bo at [[old_market]].\n");
    const plan = planOf(live, v2);
    apply(live, v2, plan);
    expect(get(live, "shared/wiki/entities/places/stall.md")).toContain(
      "parent: market",
    );
    expect(get(live, "workspaces/amy/memory/notes.md")).toContain("[[market]]");
  });
});

describe("a deleted character", () => {
  it("stays deleted, whatever a release changes about them", () => {
    const { live, v2 } = setup();
    const page = "shared/wiki/characters/amy.md";
    put(path.join(root, "v1"), page, "---\nname: Amy\n---\n");
    rmSync(path.join(live, "workspaces/amy"), { recursive: true });
    put(v2, "workspaces/amy/skills/new/SKILL.md", "# New\n");
    put(v2, page, "---\nname: Amy\n---\n\nNew.\n");
    const plan = planOf(live, v2);
    apply(live, v2, plan);
    expect(plan.newCharacters).not.toContain("amy");
    expect(existsSync(path.join(live, page))).toBe(false);
    expect(existsSync(path.join(live, "workspaces/amy"))).toBe(false);
  });
});

describe("pending renames", () => {
  it("lists only the renames this world hasn't taken yet", () => {
    const { live, v2 } = setup();
    apply(live, v2, planOf(live, v2));
    const again = planOf(live, v2, v2);
    expect(again.renames).toEqual({ old_market: "market" });
    expect(again.pendingRenames).toEqual({});
  });
});

describe("arranged places", () => {
  it("asks about a position both the user and the creator moved, and follows the creator's elsewhere", () => {
    const v1 = path.join(root, "v1");
    const live = path.join(root, "world");
    const v2 = path.join(root, "worlds", "demo");
    const at = (x: number) => `\nmap: { x: ${x}, y: ${x} }`;
    for (const dir of [v1, live])
      put(dir, "package.json", pkg({ version: "1.0.0" }));
    put(v1, "shared/wiki/entities/places/hub.md", place("hub", at(0.5)));
    put(v1, "shared/wiki/entities/places/park.md", place("park", at(0.3)));
    put(live, "package.json", pkg({ version: "1.0.0" }));
    put(live, "shared/wiki/entities/places/park.md", place("park", at(0.3)));
    put(live, "shared/wiki/entities/places/hub.md", place("hub", at(0.1)));
    put(v2, "package.json", pkg({ version: "2.0.0" }));
    put(v2, "shared/wiki/entities/places/hub.md", place("hub", at(0.9)));
    put(v2, "shared/wiki/entities/places/park.md", place("park", at(0.7)));
    const plan = planOf(live, v2);
    expect(plan.arranged).toBe(1);
    expect(plan.arrangedMoved).toBe(1);
    apply(live, v2, plan);
    expect(get(live, "shared/wiki/entities/places/hub.md")).toContain("x: 0.1");
    expect(get(live, "shared/wiki/entities/places/park.md")).toContain(
      "x: 0.7",
    );
  });
});

describe("areaOf", () => {
  it("names a file's kind, with a character's id as a star", () => {
    expect(areaOf("shared/backdrops/gym/day.webp")).toEqual({
      area: "shared/backdrops",
    });
    expect(areaOf("workspaces/ami/portraits/happy.webp")).toEqual({
      area: "workspaces/*/portraits",
      character: "ami",
    });
    expect(areaOf("shared/wiki/entities/places/gym.md").area).toBe(
      "shared/wiki/entities/places",
    );
    expect(areaOf("workspaces/ami/wiki/days/2026-11-02.md").area).toBe(
      "workspaces/*/wiki/days",
    );
    expect(areaOf("workspaces/ami/SOUL.md").area).toBe("workspaces/*/SOUL.md");
    expect(areaOf("package.json").area).toBe("package.json");
  });
});

describe("a release in the two-folder layout", () => {
  /** V1 in the older layout with a character card; v2 in the new one. */
  function older() {
    const v1 = path.join(root, "v1");
    const live = path.join(root, "world");
    const v2 = path.join(root, "worlds", "demo");
    const bea = "---\nname: Bea\nclub: choir\n---\n\n# Bea\n\nSings.\n";
    for (const dir of [v1, live]) {
      put(dir, "package.json", pkg({ version: "1.0.0" }));
      put(dir, "shared/wiki/entities/places/hub.md", place("hub"));
      put(dir, "shared/wiki/entities/characters/bea.md", bea);
      put(
        dir,
        "shared/wiki/concepts/choir.md",
        "---\nname: Choir\nrenown: known\n---\n\n# Choir\n\nSongs.\n",
      );
      put(
        dir,
        "workspaces/amy/wiki/entities/characters/bea.md",
        "---\nname: Bea\n---\n\nMy friend.\n",
      );
    }
    put(v1, "workspaces/bea/IDENTITY.md", "# Bea\n\n## Looks\n\nTall.\n");
    put(v1, "workspaces/bea/SOUL.md", "Shy.\n");
    // Live: Kazusa folded the cards at start-up, and play wrote a note.
    for (const [file, text] of [
      ["shared/wiki/entities/characters/bea.md", bea],
      [
        "shared/wiki/concepts/choir.md",
        "---\nname: Choir\nrenown: known\n---\n\n# Choir\n\nSongs.\n",
      ],
    ] as const) {
      const relative = file.slice("shared/wiki/".length);
      const kind = relative.startsWith("entities/characters")
        ? "person"
        : "concept";
      put(
        live,
        file,
        convertPage(
          text,
          kind,
          path.basename(file, ".md"),
          kind === "person"
            ? {
                identity: get(v1, "workspaces/bea/IDENTITY.md"),
                soul: get(v1, "workspaces/bea/SOUL.md"),
              }
            : undefined,
        ),
      );
    }
    put(
      live,
      "workspaces/amy/wiki/entities/characters/bea.md",
      "---\nname: Bea\n---\n\nMy friend.\n\n## Notes\n\n- 2026-11-01 (seen it, sure): She sang.\n",
    );
    put(v2, "package.json", pkg({ version: "2.0.0" }));
    put(v2, "shared/wiki/concepts/hub.md", place("hub"));
    put(
      v2,
      "shared/wiki/characters/bea.md",
      "---\nname: Bea\nin:\n  choir: close\n---\n\n# Bea\n\nA singer of the [[choir]].\n",
    );
    put(
      v2,
      "shared/wiki/concepts/choir.md",
      "---\nname: Choir\ngroup: true\nknown:\n  everyone: heard of\n---\n\n# Choir\n\nSongs.\n",
    );
    put(
      v2,
      "workspaces/amy/wiki/characters/bea.md",
      "---\nname: Bea\n---\n\nMy friend.\n",
    );
    return { live, v2 };
  }

  it("folds a world's cards into its pages itself, keeping play's change to one", () => {
    const { live, v2 } = older();
    // Never folded: the cards are still there, and play added to the soul.
    put(
      live,
      "shared/wiki/entities/characters/bea.md",
      get(path.join(root, "v1"), "shared/wiki/entities/characters/bea.md"),
    );
    put(
      live,
      "shared/wiki/concepts/choir.md",
      get(path.join(root, "v1"), "shared/wiki/concepts/choir.md"),
    );
    put(
      live,
      "workspaces/bea/IDENTITY.md",
      get(path.join(root, "v1"), "workspaces/bea/IDENTITY.md"),
    );
    put(live, "workspaces/bea/SOUL.md", "Shy.\n\n## Lately\n\nBraver.\n");
    const plan = planOf(live, v2);
    expect(
      plan.changes.filter(
        ({ outcome }) => outcome === "conflict" || outcome === "orphaned",
      ),
    ).toEqual([]);
    apply(live, v2, plan);
    const page = get(live, "shared/wiki/characters/bea.md");
    expect(page).toContain("in:\n  choir: close");
    expect(page).toContain("Braver.");
    expect(existsSync(path.join(live, "workspaces/bea/SOUL.md"))).toBe(false);
    expect(existsSync(path.join(live, "workspaces/bea/IDENTITY.md"))).toBe(
      false,
    );
  });

  it("moves every page to its new folder, takes the release's, and keeps what play wrote", () => {
    const { live, v2 } = older();
    const plan = planOf(live, v2);
    expect(
      plan.changes.filter(({ outcome }) => outcome === "conflict"),
    ).toEqual([]);
    apply(live, v2, plan);
    expect(get(live, "shared/wiki/characters/bea.md")).toContain(
      "in:\n  choir: close",
    );
    expect(get(live, "shared/wiki/concepts/choir.md")).toContain("group: true");
    expect(get(live, "shared/wiki/concepts/hub.md")).toContain("place_id: hub");
    expect(get(live, "workspaces/amy/wiki/characters/bea.md")).toContain(
      "She sang.",
    );
    for (const gone of ["shared/wiki/entities", "workspaces/amy/wiki/entities"])
      expect(existsSync(path.join(live, gone))).toBe(false);
  });
});

describe("an update between two releases in the two-folder layout", () => {
  it("leaves every page's fields as they are, play's places and groups included", () => {
    const v1 = path.join(root, "v1");
    const live = path.join(root, "world");
    const v2 = path.join(root, "worlds", "demo");
    const hub =
      "---\nplace_id: hub\nname: Hub\nsummary: A place.\nknown:\n  choir: knows\nmap: { x: 0.5, y: 0.5 }\n---\n\n# Hub\n";
    const choir =
      "---\nname: Choir\ngroup: true\nknown:\n  everyone: heard of\n---\n\n# Choir\n";
    const bea =
      "---\nname: Bea\nhome: hub\nin:\n  choir: close\n---\n\n# Bea\n";
    for (const dir of [v1, live, v2]) {
      put(
        dir,
        "package.json",
        pkg({ version: dir === v2 ? "2.0.0" : "1.0.0" }),
      );
      put(dir, "shared/wiki/concepts/hub.md", hub);
      put(dir, "shared/wiki/concepts/choir.md", choir);
      put(dir, "shared/wiki/characters/bea.md", bea);
    }
    // Play made a place that is also a group.
    const den =
      "---\nplace_id: den\nname: Den\nsummary: A den.\nparent: hub\ngroup: true\n---\n\n# Den\n";
    put(live, "shared/wiki/concepts/den.md", den);
    put(
      v2,
      "shared/wiki/concepts/choir.md",
      choir.replace("# Choir", "# Choir\n\nSongs."),
    );
    const plan = planOf(live, v2);
    expect(
      plan.changes.filter(({ outcome }) => outcome === "conflict"),
    ).toEqual([]);
    apply(live, v2, plan);
    expect(get(live, "shared/wiki/concepts/den.md")).toBe(den);
    expect(get(live, "shared/wiki/concepts/hub.md")).toBe(hub);
    expect(get(live, "shared/wiki/characters/bea.md")).toBe(bea);
    expect(get(live, "shared/wiki/concepts/choir.md")).toContain("Songs.");
  });
});

describe("renames after the move to two folders", () => {
  it("follows a renamed place or merged concept in concepts/", () => {
    const v1 = path.join(root, "nv1");
    const live = path.join(root, "nworld");
    const v2 = path.join(root, "worlds", "ndemo");
    const character = "---\nname: Amy\n---\n\n# Amy\n\nShops.\n";
    for (const dir of [v1, live]) {
      put(dir, "package.json", pkg({ version: "1.0.0" }));
      put(dir, "shared/wiki/characters/amy.md", character);
      put(dir, "shared/wiki/concepts/hub.md", place("hub"));
      put(
        dir,
        "shared/wiki/concepts/old_market.md",
        place("old_market", "\nparent: hub"),
      );
      put(
        dir,
        "workspaces/amy/wiki/concepts/old_market.md",
        "---\nname: old_market\n---\n\nI shop here.\n",
      );
    }
    // Play moved the market on the map and wrote in Amy's page on it.
    put(
      live,
      "shared/wiki/concepts/old_market.md",
      place("old_market", "\nparent: hub\nmap: { x: 0.2, y: 0.7 }"),
    );
    put(
      live,
      "workspaces/amy/wiki/concepts/old_market.md",
      "---\nname: old_market\n---\n\nI shop here. Bo sells pears.\n",
    );
    put(
      v2,
      "package.json",
      pkg({ version: "2.0.0" }, { renames: { old_market: "market" } }),
    );
    put(v2, "shared/wiki/characters/amy.md", character);
    put(v2, "shared/wiki/concepts/hub.md", place("hub"));
    put(v2, "shared/wiki/concepts/market.md", place("market", "\nparent: hub"));
    put(
      v2,
      "workspaces/amy/wiki/concepts/market.md",
      "---\nname: market\n---\n\nI shop here.\n",
    );
    const plan = planOf(live, v2, v1);
    expect(plan.pendingRenames).toEqual({ old_market: "market" });
    apply(live, v2, plan);
    expect(
      existsSync(path.join(live, "shared/wiki/concepts/old_market.md")),
    ).toBe(false);
    expect(get(live, "shared/wiki/concepts/market.md")).toContain("x: 0.2");
    expect(get(live, "workspaces/amy/wiki/concepts/market.md")).toContain(
      "Bo sells pears.",
    );
  });
});

describe("a creator's own files", () => {
  const VOICE = "workspaces/amy/voice/voice.json";
  const STICKERS = "workspaces/amy/stickers/stickers.json";
  const cloned = { source: "clone", id: "mine" };
  const recording = { source: "recording" };
  const taped = { ...recording, from: "tape.wav" };
  const voice = (style: string, voices = {}, said: object | null = recording) =>
    `${JSON.stringify({ style, ...(said && { recording: said }), voices }, null, 2)}\n`;

  /** The version published, what it was made from here, and a newer one. */
  function creator(newer: Record<string, string>) {
    const [v1, live, v2] = ["cv1", "cworld", "cv2"].map((dir) =>
      path.join(root, dir),
    );
    for (const dir of [v1, live, v2])
      put(dir, "package.json", pkg({ version: "1.0.0" }));
    for (const dir of [v1, v2]) {
      put(dir, VOICE, voice("soft"));
      put(dir, STICKERS, '{\n  "stickers": {}\n}\n');
    }
    put(live, VOICE, voice("soft", { elevenlabs: cloned }, taped));
    put(live, STICKERS, '{"stickers": {}}');
    for (const [file, text] of Object.entries(newer))
      if (text) put(v2, file, text);
      else rmSync(path.join(v2, file));
    return { live, v2, plan: planOf(live, v2, v1) };
  }

  it("aren't changed for having more than was published", () => {
    expect(creator({}).plan.changes).toEqual([]);
  });

  it("take a newer version's settings and keep what never went out", () => {
    const { live, v2, plan } = creator({
      [VOICE]: voice("loud"),
      [STICKERS]: "",
    });
    expect(
      plan.changes.map(({ path: file, outcome }) => [file, outcome]),
    ).toEqual([
      [STICKERS, "removed"],
      [VOICE, "updated"],
    ]);
    apply(live, v2, plan);
    expect(get(live, VOICE)).toBe(voice("loud", { elevenlabs: cloned }, taped));
  });

  it("ask before one of those would be lost", () => {
    const preset = { elevenlabs: { source: "preset", id: "theirs" } };
    expect(
      creator({ [VOICE]: voice("soft", preset) }).plan.changes,
    ).toMatchObject([{ path: VOICE, outcome: "conflict" }]);
    expect(
      creator({ [VOICE]: voice("soft", {}, null) }).plan.changes,
    ).toMatchObject([{ path: VOICE, outcome: "conflict" }]);
    expect(creator({ [VOICE]: "" }).plan.changes).toMatchObject([
      { path: VOICE, outcome: "orphaned" },
    ]);
  });
});
