import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryIndex } from "./index.ts";
import { parsePage } from "./page.ts";
import { recollect, type ChatReader } from "./recollect.ts";
import {
  entityParts,
  isReached,
  RECALL_ENTRY_WORDS,
  recallEntry,
  renderOnYourMind,
  renderRoster,
} from "./render.ts";
import {
  brainRequest,
  linkedPages,
  mentionsIn,
  pageNames,
  retrieve,
  searchText,
  sendersOf,
  searchConcerns,
  spokenByChat,
  spokenText,
} from "./retrieve.ts";

const NOW = Date.parse("2026-10-25T12:00:00Z");
let root: string;
let index: MemoryIndex;

const write = (relative: string, content: string): void => {
  const filename = path.join(root, relative);
  mkdirSync(path.dirname(filename), { recursive: true });
  writeFileSync(filename, content);
};
const ids = (stimulus: string, seeds: string[] = [], agentId = "kazusa") =>
  retrieve(index, { agentId, stimulus, seeds, now: NOW }).map(({ id }) => id);

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "kazusa-memory-"));
  write(
    "world/concepts/trinity.md",
    "---\ngroup: true\nknown: { everyone: heard of }\naliases: [Trinity General School]\n---\n# Trinity\n\nThe school of tea.\n",
  );
  write(
    "world/concepts/kivotos.md",
    "---\nknown: { everyone: knows }\n---\n# Kivotos\n\nA city.\n",
  );
  write(
    "world/concepts/gehenna.md",
    "---\ngroup: true\nknown: { everyone: heard of }\n---\n# Gehenna\n\nRowdy school.\n",
  );
  write(
    "world/concepts/sweets.md",
    "---\ngroup: true\nknown: { everyone: heard of, trinity: knows }\naliases: [Sweets Club]\n---\n# Sweets Club\n\nDesserts.\n",
  );
  write(
    "agents/natsu/wiki/concepts/sweets.md",
    "---\nname: Sweets Club\n---\n# Sweets Club\n\n## Secret stash\n\nThe hidden macaron tin.\n",
  );
  write(
    "world/concepts/prefects.md",
    "---\nsummary: Gehenna's feared discipline body.\ngroup: true\nknown: { everyone: heard of }\n---\n# Prefect Team\n\nArmbands and patrols everywhere.\n\n## Inner workings\n\nBudget fights over ledgers.\n",
  );
  write(
    "world/concepts/gehenna_cellar.md",
    "---\nplace_id: gehenna_cellar\nknown: { gehenna: knows }\n---\n# Gehenna Cellar\n\nA damp cellar below the hall.\n",
  );
  write(
    "world/characters/kazusa.md",
    "---\nname: Kazusa Kyouyama\nin: { Sweets Club: close, Trinity General School: knows }\n---\n# Kazusa\n\nAloof.\n",
  );
  write(
    "world/characters/natsu.md",
    "---\nname: Natsu Yutori\nin: { Sweets Club: close, Trinity General School: knows }\n---\n# Natsu\n\nMilk cartons.\n",
  );
  write(
    "world/characters/mine.md",
    "---\nname: Mine Aomori\nin: [Trinity General School]\n---\n# Mine\n\nA Sister.\n",
  );
  write(
    "agents/kazusa/wiki/characters/natsu.md",
    "---\nname: Natsu Yutori\nrelation: close friend\n---\nPhilosophical troublemaker.\n\n## What they think of me\n\nEnjoys needling me. (think so)\n\n## Open threads\n\n- Stop her saying Cath Palug.\n\n## Notes\n\n- 2026-10-24 (told by natsu, suspect): Angel 24 might drop strawberry milk.\n- 2026-10-01 (seen it, sure): Old note.\n- 2026-09-01 (seen it, sure): Older note.\n",
  );
  write(
    "agents/kazusa/wiki/concepts/past_and_present.md",
    "---\nname: Past and present\n---\nI used to be Cath Palug. I never want that back.\n",
  );
  index = new MemoryIndex({
    worldDir: path.join(root, "world"),
    workspaceDir: (agentId) => path.join(root, "agents", agentId),
    worldRefreshMs: 0,
  });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("retrieve", () => {
  it("keeps plans and activity searchable alongside a distracting stimulus", () => {
    const request = {
      agentId: "kazusa",
      stimulus: "You see Mine here.",
      background: "Homework in the library",
      plans: ["Meet Natsu for crepes"],
      now: NOW,
    };
    expect(searchText(request)).toContain("Homework in the library");
    expect(searchText(request)).toContain("Meet Natsu");
    const found = retrieve(index, request).map(({ id }) => id);
    expect(found).toContain("mine");
    expect(found).toContain("natsu");
  });

  it("renders linked procedures fully and ranks shared associations first", () => {
    for (const [id, links] of [
      ["office", "[[duty]] [[other]]"],
      ["assignment", "[[duty]]"],
      ["duty", "Join the office group before starting work."],
      ["other", "Other information."],
    ]) {
      write(
        `world/concepts/${id}.md`,
        `---\nknown: { everyone: knows }\n---\n# ${id}\n\n${links}\n`,
      );
    }
    const entities = retrieve(index, {
      agentId: "kazusa",
      stimulus: "hello",
      seeds: ["office", "assignment"],
      now: NOW,
    });
    const duty = entities.findIndex(({ id }) => id === "duty");
    expect(duty).toBeLessThan(entities.findIndex(({ id }) => id === "other"));
    expect(
      renderOnYourMind(entities, {
        maxTokens: 8000,
        estimate: (text) => Math.ceil(text.length / 4),
        nameOf: () => undefined,
      }).text,
    ).toContain("Join the office group before starting work.");
  });

  it("renders world sections only at close knowledge and includes all personal notes", () => {
    for (const [id, level] of [
      ["close_page", "close"],
      ["known_page", "knows"],
      ["heard_page", "heard of"],
    ]) {
      write(
        `world/concepts/${id}.md`,
        `---\nknown: { everyone: ${level} }\nsummary: Public summary.\n---\n# ${id}\n\nPublic opening.\n\n## Detail\n\nDetailed procedure.\n\n## Secret\n\nKnown by: someone_else\n\nHidden thoughts.\n`,
      );
    }
    write(
      "agents/kazusa/wiki/concepts/close_page.md",
      "# My view\n\nMy own impression.\n\n## Experience\n\nMy personal experience.\n",
    );
    const render = (id: string): string =>
      renderOnYourMind(
        retrieve(index, {
          agentId: "kazusa",
          stimulus: "",
          seeds: [id],
          now: NOW,
        }),
        {
          maxTokens: 8000,
          estimate: (text) => Math.ceil(text.length / 4),
          nameOf: () => undefined,
        },
      ).text;
    expect(render("close_page")).toContain("Detailed procedure.");
    expect(render("close_page")).toContain("My personal experience.");
    expect(render("close_page")).not.toContain("Hidden thoughts.");
    expect(render("known_page")).toContain("Public opening.");
    expect(render("known_page")).not.toContain("Detailed procedure.");
    expect(render("heard_page")).not.toContain("Public opening.");
  });
  it("recognizes a name, and by first name alone", () => {
    expect(ids("have you seen Natsu?")[0]).toBe("natsu");
  });

  it("seeds lead, even when the text names nobody", () => {
    expect(ids("hi", ["natsu"])[0]).toBe("natsu");
  });

  it("strips the player prefix from ids", () => {
    write(
      "agents/kazusa/wiki/characters/sensei.md",
      "---\npeer_id: user:sensei\nname: Sensei\n---\nGuides us.\n",
    );
    expect(ids("hi", ["user:sensei"])[0]).toBe("sensei");
  });

  it("finds a personal page by what it says, not only its name", () => {
    expect(ids("who is Cath Palug?")).toContain("past_and_present");
  });

  it("never brings up what they couldn't know", () => {
    expect(ids("what's in the Gehenna Cellar?")).not.toContain(
      "gehenna_cellar",
    );
    expect(ids("damp cellar below")).not.toContain("gehenna_cellar");
  });

  it("does not read insider text, or another's wiki, for outsiders", () => {
    expect(ids("budget fights over ledgers")).not.toContain("prefects");
    expect(ids("hidden macaron tin")).not.toContain("sweets");
    expect(ids("hidden macaron tin", [], "natsu")).toContain("sweets");
  });

  it("never brings up their own card or another character's wiki", () => {
    expect(ids("Kazusa Kyouyama")).not.toContain("kazusa");
    expect(ids("Philosophical troublemaker", [], "natsu")).not.toContain(
      "past_and_present",
    );
  });

  it("brings to mind what a page links to, where they can see it", () => {
    write(
      "world/concepts/seminar.md",
      "---\ngroup: true\nknown: { everyone: heard of }\nsummary: The council of [[kivotos]].\n---\n# Seminar\n\nAt odds with [[trinity]].\n",
    );
    // Heard of it: its summary's link, not its opening's.
    expect(ids("the Seminar met today")).toContain("kivotos");
    expect(ids("the Seminar met today")).not.toContain("trinity");
  });

  it("recalls a world short name through a personal page unless that page has its own", () => {
    const file = "characters/robert-smith.md";
    const card = (short = "") => `---\nname: Robert Smith\n${short}\n---\n`;
    write(`world/${file}`, card("short_name: Bob"));
    write(`agents/ann/wiki/${file}`, card());
    write(`agents/joe/wiki/${file}`, card("short_name: Bobby"));
    const mentioned = (agentId: string, stimulus: string) =>
      retrieve(index, { agentId, stimulus, now: NOW })
        .find(({ id }) => id === "robert-smith")
        ?.signals.includes("mention") ?? false;
    expect(mentioned("ann", "We invited Bob.")).toBe(true);
    expect(mentioned("ann", "The boats bob up and down.")).toBe(false);
    expect(mentioned("joe", "We invited Bobby.")).toBe(true);
    expect(mentioned("joe", "We invited Bob.")).toBe(false);
  });

  it("does not expand a hyphenated name part into a write target", () => {
    const watson = parsePage("# Mary-Jane Watson", "characters/watson.md");
    expect(mentionsIn("Mary Jane", [watson], "write")).toEqual([]);
    expect(mentionsIn("Mary-Jane Watson", [watson], "write")).toEqual([
      "watson",
    ]);
  });

  it("recalls a person by a capitalized short name outside their full name", () => {
    const bob = parsePage(
      "---\nname: Robert Smith\nshort_name: Bob\n---\n",
      "characters/robert-smith.md",
    );
    expect(pageNames(bob)).toContain("Bob");
    for (const [shortName, hit, miss] of [
      ["Bob", "We invited Bob.", "The boats bob up and down."],
      ["Big Bob", "We invited Big Bob.", "We invited big bob."],
      ["The Captain", "The Captain arrived.", "We met the captain."],
      ["Mine", "We invited Mine.", "That one is mine. Mine is blue."],
      ["Ai", "Hey Ai, are you coming?", "Hey ai"],
      ["HQ", "At HQ", "At Hq"],
      ["Друг", "Привет, Друг!", "друг подруга Подруга"],
      ["小明", "我看見小明了", "小華"],
    ] as const) {
      const page = { ...bob, shortName };
      expect(mentionsIn(hit, [page])).toEqual([bob.id]);
      expect(mentionsIn(miss, [page])).toEqual([]);
    }
    expect(mentionsIn("Say Hi", [{ ...bob, shortName: "Hi" }])).toEqual([]);
  });

  it("does not take a common word for a name", () => {
    expect(ids("that one is mine.")).not.toContain("mine");
    expect(ids("Mine is the blue one.")).not.toContain("mine");
    expect(ids("I saw Mine at the chapel.")).toContain("mine");
  });

  it("searches what was said, not the delivery's envelope", () => {
    const delivered =
      "[Fri 2026-10-30 16:00]\n- [Kivotos `kivotos` Fri 2026-10-30 16:00] (chat:direct:kivotos): hello";
    expect(spokenText(delivered).trim()).toBe("hello");
  });

  it("splits what was said by chat, newest line first, envelopes gone", () => {
    const delivered = [
      "[Tue 2026-11-03 20:33]",
      "- [Noa Ushio `noa-ushio` Tue 2026-11-03 20:17] (chat:direct:noa-ushio): Three numbers for the wall.",
      "- [Koyuki `koyuki-kurosaki` Tue 2026-11-03 20:14] (chat:direct:koyuki-kurosaki): The gyroscope quote came in.",
      "- [Noa Ushio `noa-ushio` Tue 2026-11-03 20:24] (chat:direct:noa-ushio): Both lines closed.",
      "Activity check-in: your activity was planned to end at 20:33.",
    ].join("\n");
    expect(spokenByChat(delivered)).toEqual([
      "Both lines closed.\nThree numbers for the wall.",
      "The gyroscope quote came in.",
    ]);
    expect(spokenByChat("Activity check-in: nothing said.")).toEqual([]);
    // As a saved chat chunk is embedded: who said each line.
    expect(spokenByChat(delivered, { named: true })).toEqual([
      "Noa Ushio: Both lines closed.\nNoa Ushio: Three numbers for the wall.",
      "Koyuki: The gyroscope quote came in.",
    ]);
    // Words to search and the text to embed, concern by concern.
    expect(
      searchConcerns({
        agentId: "yuuka",
        stimulus: delivered,
        background: "Balancing the ledger",
        now: 0,
      }),
    ).toEqual([
      {
        text: "Both lines closed.\nThree numbers for the wall.",
        named:
          "Noa Ushio: Both lines closed.\nNoa Ushio: Three numbers for the wall.",
      },
      {
        text: "The gyroscope quote came in.",
        named: "Koyuki: The gyroscope quote came in.",
      },
      { text: "Balancing the ledger", named: "Balancing the ledger" },
    ]);
  });

  it("searches each chat on its own, so a long one leaves a short one its words", () => {
    write(
      "world/concepts/workshop.md",
      "---\nknown: { everyone: knows }\n---\n# Engineering Workshop\n\nThe gyroscope quote is pending.\n",
    );
    const long = Array.from({ length: 30 }, (_, i) => `filler${i}`).join(" ");
    const delivered = [
      "[Tue 2026-11-03 20:33]",
      `- [Noa Ushio \`noa-ushio\` Tue 2026-11-03 20:17] (chat:direct:noa-ushio): ${long}`,
      "- [Koyuki `koyuki-kurosaki` Tue 2026-11-03 20:14] (chat:direct:koyuki-kurosaki): The gyroscope quote came in.",
    ].join("\n");
    expect(ids(delivered)).toContain("workshop");
  });

  it("never follows a symlink out of a wiki", () => {
    write("outside/secret.md", "# Secret\n\nThe zeppelin hangar.\n");
    mkdirSync(path.join(root, "agents/natsu/wiki"), { recursive: true });
    symlinkSync(
      path.join(root, "outside"),
      path.join(root, "agents/natsu/wiki/linked"),
    );
    symlinkSync(
      path.join(root, "outside/secret.md"),
      path.join(root, "agents/natsu/wiki/secret.md"),
    );
    expect(ids("zeppelin hangar", [], "natsu")).toEqual([]);
  });

  it("sees an edit on the next retrieval, with no restart", () => {
    expect(ids("ramen shop")).toEqual(
      expect.not.arrayContaining(["past_and_present"]),
    );
    write(
      "agents/kazusa/wiki/concepts/past_and_present.md",
      "---\nname: Past and present\n---\nThe ramen shop was my hideout.\n",
    );
    utimesSync(
      path.join(root, "agents/kazusa/wiki/concepts/past_and_present.md"),
      new Date(NOW),
      new Date(NOW),
    );
    expect(ids("ramen shop")).toContain("past_and_present");
  });
});

describe("typo tolerant search", () => {
  it("finds a name typed together, apart or misspelled, exact matches first", () => {
    index.world();
    index.personal("kazusa");
    const pages = (text: string) =>
      index.search("kazusa", text).map((hit) => hit.pageId);
    for (const typed of ["cathpalug", "Cath Palug", "Cath Paulg"])
      expect(pages(typed)).toContain("past_and_present");
    // The word as typed is still searched: an exact match beats a typo one.
    const spelled = index.spell("have you seen cathpalug?");
    expect(spelled.words.map((word) => word.word)).toEqual([
      "seen",
      "cathpalug",
    ]);
    expect(spelled.words[1].alternatives).toContainEqual({
      match: '"cath palug"',
      typos: 1,
    });
  });

  it("counts a word matched through another spelling as that word", () => {
    index.world();
    index.personal("kazusa");
    const words = index.wordsMatched("kazusa", "cathpalug is back", [
      "past_and_present",
    ]);
    expect(words.get("past_and_present")).toBe(2);
  });

  it("knows a word from the moment a page has it, and forgets it when gone", () => {
    const meant = () =>
      index.spell("zephyrina").words[0].alternatives.map(({ match }) => match);
    index.world();
    expect(meant()).not.toContain('"zephyrine"');
    write(
      "world/concepts/zephyrine.md",
      "---\nsummary: A wind.\nknown: { everyone: knows }\n---\n# Zephyrine\n\nThe zephyrine blows in spring.\n",
    );
    index.world();
    expect(meant()).toContain('"zephyrine"');
    write(
      "world/concepts/zephyrine.md",
      "---\nsummary: A wind.\nknown: { everyone: knows }\n---\n# Spring Wind\n\nIt blows in spring.\n",
    );
    index.world();
    expect(meant()).not.toContain('"zephyrine"');
  });
});

describe("brainRequest", () => {
  const prompt =
    "Incoming chats:\n- [Natsu Yutori `natsu` Fri 2026-10-30 16:00] (chat:direct:natsu): hi\n- [Sensei `user:sensei` Fri 2026-10-30 16:01] (chat:direct:user:sensei): hello";

  it("pins who is speaking, then who is here", () => {
    expect(sendersOf(prompt)).toEqual(["natsu", "user:sensei"]);
    expect(
      brainRequest({ agentId: "kazusa", prompt, here: ["library"], now: NOW })
        .seeds,
    ).toEqual(["natsu", "user:sensei", "library"]);
  });

  it("does not let those owed a reply crowd out who is speaking", () => {
    write(
      "agents/kazusa/wiki/characters/mine.md",
      "---\nname: Mine Aomori\n---\nA Sister.\n",
    );
    const entities = retrieve(
      index,
      brainRequest({
        agentId: "kazusa",
        prompt:
          "Incoming chats:\n- [Natsu `natsu` Fri] (chat:direct:natsu): hi",
        awaiting: ["mine"],
        now: NOW,
      }),
    );
    expect(entities[0].id).toBe("natsu");
    expect(entities.find(({ id }) => id === "mine")?.signals).toEqual([
      "salience",
    ]);
  });
});

describe("vectors", () => {
  it("finds what shares no word, only among what they could know", () => {
    index.world();
    index.personal("kazusa");
    const vectorFor = (text: string): number[] =>
      /cellar/.test(text) ? [1, 0] : /Cath Palug/.test(text) ? [0, 1] : [0, 0];
    index.addVectors(
      index
        .unembedded(["world", "agent:kazusa"], 1_000)
        .map((text) => [text, vectorFor(text)] as const),
    );
    expect(index.unembedded(["world", "agent:kazusa"], 1_000)).toEqual([]);
    const near = (values: number[]) =>
      retrieve(index, {
        agentId: "kazusa",
        stimulus: "xyzzy",
        queryVector: Float32Array.from(values),
        now: NOW,
      }).map(({ id }) => id);
    expect(near([0, 1])).toContain("past_and_present");
    expect(near([1, 0])).not.toContain("gehenna_cellar");
  });
});

describe("pages followed to their chats", () => {
  /** Every passage a vector of its own, from its position in this list. */
  const passages: string[] = [];
  const embedAll = (): void => {
    index.world();
    index.personal("kazusa");
    index.personal("natsu");
    const texts = index.unembedded(
      ["world", "agent:kazusa", "agent:natsu"],
      1_000,
    );
    passages.push(...texts);
    index.addVectors(texts.map((text, i) => [text, [i + 1, 1]] as const));
  };
  // The index keeps vectors at unit length: a passage is found by its own.
  const textsOf = (vectors: readonly Float32Array[] = []): string[] =>
    vectors.map(
      (vector) =>
        passages.find((text) => index.vectorOf(text) === vector) ?? "",
    );
  const link = (text: string, agentId = "kazusa", skip?: Set<string>) =>
    linkedPages(index, { agentId, now: NOW }, text, skip);

  it("names only pages they can see, never their own or a day", () => {
    write(
      "agents/kazusa/wiki/days/2026-10-24.md",
      "---\nname: Saturday the 24th\n---\nA long day.\n",
    );
    const ids = link(
      "Kazusa Kyouyama saw Natsu at the Gehenna Cellar with the Prefect Team on Saturday the 24th",
    ).map((page) => page.id);
    expect(ids).toEqual(expect.arrayContaining(["natsu", "prefects"]));
    expect(ids).not.toContain("gehenna_cellar");
    expect(ids).not.toContain("kazusa");
    expect(ids).not.toContain("2026-10-24");
    // Who is in front of them is a seed already.
    expect(
      link("Natsu and the Prefect Team", "kazusa", new Set(["natsu"])).map(
        (page) => page.id,
      ),
    ).toEqual(["prefects"]);
  });

  it("carries only the passages their depth lets them read", () => {
    embedAll();
    const prefects = link("the Prefect Team").find(
      (page) => page.id === "prefects",
    );
    // Heard of: the lead, not the inner workings.
    expect(textsOf(prefects?.vectors).join(" ")).toContain("discipline");
    expect(textsOf(prefects?.vectors).join(" ")).not.toContain("ledgers");
    // Their own page of a thing, never another character's; and what a page
    // is, not its sections, which are moments of their own.
    const sweets = link("the Sweets Club").find((page) => page.id === "sweets");
    expect(textsOf(sweets?.vectors).join(" ")).not.toContain("macaron");
    const hers = link("the Sweets Club", "natsu").find(
      (page) => page.id === "sweets",
    );
    expect(textsOf(hers?.vectors).join(" ")).toContain("Sweets Club");
    expect(textsOf(hers?.vectors).join(" ")).not.toContain("macaron");
  });

  it("reads a name in a chunk as the wiki does", () => {
    const [natsu] = link("Natsu Yutori");
    expect(natsu.names).toEqual(
      expect.arrayContaining(["Natsu Yutori", "Natsu"]),
    );
    expect(natsu.mentions?.("I saw Natsu at lunch")).toBe(true);
    expect(natsu.mentions?.("natsu is a season")).toBe(false);
  });
});

describe("one recall", () => {
  const nameOf = (id: string) => index.world().pages.get(id)?.name;
  const focusOn = (stimulus: string, seeds: string[] = [], now = NOW): string =>
    renderOnYourMind(
      retrieve(index, { agentId: "kazusa", stimulus, seeds, now }),
      {
        maxTokens: 8000,
        estimate: (text) => Math.ceil(text.length / 4),
        nameOf,
        focus: { now },
      },
    ).text;

  it("shows who is in front of them with what is still open, not every note or their long view", () => {
    const text = focusOn("hello", ["natsu"]);
    expect(text).toContain("Stop her saying Cath Palug.");
    // What they think the other makes of them, written each night for this.
    expect(text).toContain("Enjoys needling me.");
    expect(text).not.toContain("Old note.");
    expect(text).not.toContain("Philosophical troublemaker.");
  });

  it("recalls an entry whole when named, else its opening and how much is left", () => {
    write(
      "agents/kazusa/wiki/concepts/ledger.md",
      `---\nname: Night ledger\n---\n${"The ledger keeps the night's counts. ".repeat(40)}\n`,
    );
    const [entity] = retrieve(index, {
      agentId: "kazusa",
      stimulus: "the night ledger counts",
      now: NOW,
    }).filter((found) => found.id === "ledger");
    const more = (words: number) => `(+${words} more)`;
    expect(recallEntry(entity, nameOf, "the night ledger", more)).not.toContain(
      "more)",
    );
    const capped = recallEntry(entity, nameOf, "counts at night", more);
    expect(capped).toMatch(/\(\+\d+ more\)/u);
    expect(capped.split(/\s+/u).length).toBeLessThan(RECALL_ENTRY_WORDS + 20);
  });

  it("shows at most the newest few notes a cue reached", () => {
    write(
      "agents/kazusa/wiki/concepts/claw.md",
      `---\nname: Claw machine\n---\nThe arcade's claw machine.\n\n## Notes\n\n${[
        1, 2, 3, 4, 5,
      ]
        .map(
          (day) =>
            `- 2026-10-0${day} (seen it, sure): Lost at the claw machine, round ${day}.`,
        )
        .join("\n")}\n`,
    );
    const text = focusOn("the claw machine rounds I lost");
    expect(text).toContain("round 5");
    expect(text).toContain("round 3");
    expect(text).not.toContain("round 2");
  });

  it("shows of anything else only the notes and threads the cues reached", () => {
    const reached = focusOn("will Angel 24 drop the strawberry milk?");
    expect(reached).toContain("might drop strawberry milk");
    expect(reached).not.toContain("Old note.");
    // Noted today but not asked about: `recall` finds it, if they wonder.
    const today = focusOn("hello", [], Date.parse("2026-10-24T20:00:00Z"));
    expect(today).not.toContain("might drop strawberry milk");
    // A page with nothing to show but its name isn't shown at all.
    expect(today).not.toContain("Kivotos");
  });

  it("shows yesterday's page whole, an older day as its line, and no more days", () => {
    const day = (date: string, summary: string, gist: string) =>
      write(
        `agents/kazusa/wiki/days/${date}.md`,
        `---\nname: ${date}\nsummary: ${summary}\n---\n${gist}\n\n## Dream\n\nThe claw machine picked me up on ${date}.\n`,
      );
    day(
      "2026-10-24",
      "Arcade day.",
      "We lost every round of the claw machine at the arcade and laughed anyway.",
    );
    day(
      "2026-10-21",
      "Arcade again.",
      "Back at the arcade claw machine, still no luck with the claw.",
    );
    day(
      "2026-10-19",
      "First arcade trip.",
      "First time at the arcade; the claw machine ate my coins.",
    );
    const text = focusOn("the claw machine at the arcade");
    expect(text).toContain("lost every round of the claw machine");
    expect(text).toContain("picked me up on 2026-10-24");
    // One older day, as its line: no dream, no gist.
    expect(text.match(/2026-10-(?:21|19) `/gu)).toHaveLength(1);
    expect(text).not.toMatch(/picked me up on 2026-10-(?:21|19)/u);
    expect(text).not.toContain("still no luck");
  });

  it("sends a note the cues reached to find the conversation it came from", () => {
    const asked: Array<Parameters<ChatReader>[1]> = [];
    const chats: ChatReader = (_agentId, query) => {
      asked.push(query);
      return [];
    };
    recollect(
      index,
      chats,
      {
        agentId: "kazusa",
        stimulus: "will Angel 24 drop the strawberry milk?",
        now: NOW,
      },
      undefined,
      { episodes: {} },
    );
    const sources = (asked[0]?.pages ?? []).filter((page) => page.source);
    expect(sources).toEqual([
      expect.objectContaining({
        words: expect.stringContaining("strawberry milk"),
        source: {
          from: Date.parse("2026-10-24T00:00:00Z"),
          to: Date.parse("2026-10-25T00:00:00Z"),
          speakers: ["natsu", "user:natsu"],
        },
      }),
    ]);
    // An unreached note searches nothing.
    expect(JSON.stringify(sources)).not.toContain("Old note");
  });

  it("finds what a visitor told by the id they come by, and stories without notes", () => {
    write(
      "agents/kazusa/wiki/characters/discord-1.md",
      '---\nname: saltyfan\npeer_id: "guest:discord-1"\n---\nBets on everything.\n\n## Notes\n\n- 2026-10-20 (told by saltyfan, sure): The pier lantern was stolen.\n',
    );
    write(
      "agents/kazusa/wiki/stories/2026-10-20-lantern.md",
      '---\nname: The pier lantern\ndate: "2026-10-20"\nsaid: ["direct:x#3-9"]\n---\nI won the pier lantern back.\n',
    );
    const pagesWith = (noteSources: boolean) => {
      let pages: Parameters<ChatReader>[1]["pages"];
      recollect(
        index,
        (_agentId, query) => {
          pages = query.pages;
          return [];
        },
        {
          agentId: "kazusa",
          stimulus: "who stole the pier lantern?",
          now: NOW,
        },
        undefined,
        { episodes: {}, storySources: true, noteSources },
      );
      return {
        speakers: pages?.flatMap(({ source }) => source?.speakers ?? []),
        said: pages?.flatMap(({ said }) => said ?? []),
      };
    };
    const said = [{ chatId: "direct:x", from: 3, to: 9 }];
    expect(pagesWith(true)).toEqual({
      speakers: ["saltyfan", "user:saltyfan", "guest:discord-1"],
      said,
    });
    expect(pagesWith(false)).toEqual({ speakers: [], said });
  });

  it("keeps to its limit, the story they name in it, and to none", () => {
    write(
      "agents/kazusa/wiki/stories/2026-10-20-lantern.md",
      '---\nname: The pier lantern\ndate: "2026-10-20"\n---\nI won it back.\n',
    );
    const found = (maxEntities: number) =>
      recollect(
        index,
        undefined,
        {
          agentId: "kazusa",
          stimulus: "Trinity, Kivotos, Gehenna and the pier lantern?",
          now: NOW,
        },
        undefined,
        { episodes: {}, storySources: true, maxEntities },
      ).entities.map(({ id }) => id);
    expect(found(1)).toEqual(["2026-10-20-lantern"]);
    expect(found(0)).toEqual([]);
  });

  it("counts a reached own page or linked section as reached", () => {
    const reachedOf = (stimulus: string, id: string): string[] => {
      const entity = retrieve(index, {
        agentId: "kazusa",
        stimulus,
        now: NOW,
      }).find((found) => found.id === id);
      return entity
        ? entityParts(entity, nameOf)
            .filter((part) => isReached(part, entity, nameOf))
            .map((part) => part.text)
        : [];
    };
    // Their own page with no world page: its name-and-summary passage is
    // their view.
    write(
      "agents/kazusa/wiki/concepts/rooftop.md",
      "---\nname: Rooftop Garden\nsummary: Where I eat alone.\n---\nTomatoes in buckets, and a bench nobody else knows about.\n",
    );
    expect(reachedOf("the Rooftop Garden", "rooftop").join(" ")).toContain(
      "Tomatoes in buckets",
    );
    // A section whose reached bullet links a page reads as rendered.
    write(
      "agents/kazusa/wiki/concepts/bell_tower.md",
      "---\nname: Bell Tower\n---\nOld and loud.\n\n## Rules\n\nOnly [[natsu]] may ring the bell after the evening service ends.\n",
    );
    expect(
      reachedOf(
        "who may ring the bell after the evening service",
        "bell_tower",
      ).join(" "),
    ).toContain("Only Natsu Yutori may ring the bell");
  });

  it("keeps a page's vectors searching the chats when the stimulus has none", () => {
    const asked: Array<Parameters<ChatReader>[1]> = [];
    recollect(
      index,
      (_agentId, query) => {
        asked.push(query);
        return [];
      },
      { agentId: "kazusa", stimulus: "the Prefect Team", now: NOW },
      { model: "test/one", plain: [undefined] },
      { episodes: {} },
    );
    expect(asked[0]?.vectors).toEqual({
      model: "test/one",
      byText: [undefined],
    });
  });

  it("brings up the pages a recalled conversation names, if they can see them", () => {
    const found = retrieve(index, {
      agentId: "kazusa",
      stimulus: "xyzzy",
      now: NOW,
      recalled: ["We met the Prefect Team by the Gehenna Cellar."],
    });
    expect(found.find((entity) => entity.id === "prefects")?.signals).toContain(
      "episode",
    );
    expect(found.map((entity) => entity.id)).not.toContain("gehenna_cellar");
  });

  it("shows a page a recalled conversation names only as far as a cue reached it", () => {
    const found = retrieve(index, {
      agentId: "kazusa",
      stimulus: "xyzzy",
      now: NOW,
      recalled: ["We met the Prefect Team by the Gehenna Cellar."],
    });
    const prefects = found.find((entity) => entity.id === "prefects");
    expect(prefects?.signals).toEqual(["episode"]);
    // Nothing of it reached: it doesn't come to mind at all.
    const text = renderOnYourMind([prefects!], {
      maxTokens: 8000,
      estimate: (t) => Math.ceil(t.length / 4),
      nameOf,
      focus: { now: NOW },
    }).text;
    expect(text).toBe("");
  });

  it("says how much more of a page they know when it shows only part, and how to recall it", () => {
    write(
      "world/concepts/desk_duty.md",
      "---\nsummary: Students take turns at the desk.\nknown: { everyone: knows }\n---\n# Desk Duty\n\nWhoever is on the rota joins the front chat when their turn begins and leaves it when it ends, saying goodbye to whoever is still there, and hands over to the next person.\n",
    );
    write(
      "world/concepts/tea_corner.md",
      "---\nsummary: A kettle by the window.\nknown: { everyone: knows }\n---\n# Tea Corner\n\nA kettle by the window.\n",
    );
    const found = retrieve(index, {
      agentId: "kazusa",
      stimulus: "my Desk Duty starts soon, tea at the Tea Corner first",
      now: NOW,
    });
    const options = {
      maxTokens: 8000,
      estimate: (t: string) => Math.ceil(t.length / 4),
      nameOf,
      focus: { now: NOW },
      more: (
        entity: { readonly world?: { readonly name: string } },
        words: number,
      ) => `(+${words} more: recall "${entity.world?.name}")`,
    };
    const duty = found.find((entity) => entity.id === "desk_duty")!;
    const shown = renderOnYourMind([duty], options).text;
    expect(shown).toMatch(
      /^Desk Duty `desk_duty`: Students take turns at the desk\. \(\+\d+ more: recall "Desk Duty"\)$/,
    );
    expect(shown).not.toContain("joins the front chat");
    // Nothing held back worth a marker: none.
    const tea = found.find((entity) => entity.id === "tea_corner")!;
    expect(renderOnYourMind([tea], options).text).not.toContain("more:");
  });

  it("shows a passage the keywords reached when the turn has no vectors", () => {
    write(
      "world/concepts/tea_corner.md",
      "---\nsummary: A kettle by the window.\nknown: { everyone: knows }\n---\n# Tea Corner\n\nThe old kettle whistles twice before the water is ready, and nobody may unplug it.\n",
    );
    index.world();
    const found = retrieve(index, {
      agentId: "kazusa",
      stimulus: "why does the old kettle whistle twice",
      now: NOW,
    });
    const tea = found.find((entity) => entity.id === "tea_corner")!;
    expect(
      renderOnYourMind([tea], {
        maxTokens: 8000,
        estimate: (t) => Math.ceil(t.length / 4),
        nameOf,
        focus: { now: NOW },
      }).text,
    ).toContain("nobody may unplug it");
  });

  it("shows someone known only from their own page by who they are to them", () => {
    write(
      "agents/kazusa/wiki/characters/mika.md",
      "---\nname: Mika Misono\nsummary: Loud, sweet, a lot.\n---\nShe talks over everyone and I let her, most days, because she means well.\n\n## Notes\n\n- 2026-10-20 (seen it, sure): Brought cake.\n",
    );
    index.personal("kazusa");
    const found = retrieve(index, {
      agentId: "kazusa",
      stimulus: "Mika Misono waves at me",
      now: NOW,
    });
    const mika = found.find(
      (entity) => entity.personal?.name === "Mika Misono",
    )!;
    const text = renderOnYourMind([mika], {
      maxTokens: 8000,
      estimate: (t) => Math.ceil(t.length / 4),
      nameOf,
      focus: { now: NOW },
    }).text;
    expect(text).toContain("Loud, sweet, a lot.");
    expect(text).not.toContain("talks over everyone");
    // The view and the note held back count whole, though the summary shows in
    // the view's place.
    const marked = renderOnYourMind([mika], {
      maxTokens: 8000,
      estimate: (t) => Math.ceil(t.length / 4),
      nameOf,
      focus: { now: NOW },
      more: (_entity, words) => `(+${words})`,
    }).text;
    expect(marked).toContain("(+21)");
  });

  it("shows the passage the moment is most about, as it was cut, three a turn at most", () => {
    write(
      "world/concepts/desk_duty.md",
      "---\nsummary: Students take turns at the desk.\nknown: { everyone: close }\n---\n# Desk Duty\n\n## Rules\n\nWhoever is on duty joins the [[tea_corner|desk chat]] when the shift starts.\n\nThe desk lamp was bought in spring and flickers on rainy days.\n",
    );
    write(
      "world/concepts/tea_corner.md",
      "---\nsummary: A kettle by the window.\nknown: { everyone: knows }\n---\n# Tea Corner\n\nA kettle by the window.\n",
    );
    index.world();
    index.personal("kazusa");
    index.addVectors(
      index
        .unembedded(["world", "agent:kazusa"], 1_000)
        .map((text) => [text, /joins/.test(text) ? [1, 0.2] : [0, 1]] as const),
    );
    const found = retrieve(index, {
      agentId: "kazusa",
      stimulus: "my Desk Duty starts soon, the desk lamp flickers",
      queryVector: Float32Array.from([1, 0]),
      now: NOW,
    });
    const duty = found.find((entity) => entity.id === "desk_duty")!;
    // Scored on one scale, best first; the opening isn't a passage of its own.
    expect(duty.passages?.[0]).toMatchObject({
      text: "Rules: Whoever is on duty joins the [[tea_corner|desk chat]] when the shift starts.",
    });
    expect(duty.passages![0].score).toBeGreaterThan(0.9);
    const options = {
      maxTokens: 8000,
      estimate: (t: string) => Math.ceil(t.length / 4),
      nameOf,
      focus: { now: NOW },
    };
    const shown = renderOnYourMind([duty], options).text;
    expect(shown).toContain(
      "\n  Rules: Whoever is on duty joins the desk chat when the shift starts.",
    );
    // Below the floor: not shown.
    expect(shown).not.toContain("flickers");
    // Three a turn, to the entries ranked highest.
    const many = [1, 2, 3, 4].map((n) => ({ ...duty, id: `duty_${n}` }));
    const text = renderOnYourMind(many, options).text;
    expect(text.split("joins the desk chat").length - 1).toBe(3);
  });

  it("reaches what a named thing's own text brings to mind, raising nothing", () => {
    write(
      "world/concepts/corner_dairy.md",
      "---\nknown: { everyone: knows }\n---\n# Corner Dairy\n\nSells strawberry milk to Angel 24 by the crate.\n",
    );
    const found = retrieve(index, {
      agentId: "kazusa",
      stimulus: "meet me at the Corner Dairy",
      now: NOW,
    });
    const natsu = found.find((entity) => entity.id === "natsu");
    expect(natsu?.reached).toEqual(
      expect.arrayContaining([expect.stringContaining("strawberry milk")]),
    );
    expect(natsu?.signals).not.toContain("graph");
    expect(
      retrieve(index, {
        agentId: "kazusa",
        stimulus: "meet me at the Corner Dairy",
        now: NOW,
        associations: false,
      }).find((entity) => entity.id === "natsu")?.reached,
    ).toBeUndefined();
  });
});

describe("render", () => {
  const options = {
    maxTokens: 800,
    estimate: (text: string) => Math.ceil(text.length / 4),
    nameOf: (id: string) => index.world().pages.get(id)?.name,
  };
  const entities = (stimulus: string, seeds: string[] = []) =>
    retrieve(index, { agentId: "kazusa", stimulus, seeds, now: NOW });

  it("matches and renders shared open threads at intimate depth only", () => {
    write(
      "world/concepts/cafe.md",
      "---\nknown: { everyone: knows, sweets: close }\n---\n# Corner Café\n\nA small coffee shop.\n\n## Open threads\n\n- Find who left the blue umbrella behind the counter.\n",
    );
    const stimulus = "Did anyone claim the blue umbrella behind the counter?";

    expect(ids(stimulus, [], "mine")).not.toContain("cafe");
    const familiar = retrieve(index, {
      agentId: "mine",
      stimulus: "Corner Café",
      now: NOW,
    });
    const familiarText = renderOnYourMind(familiar, options).text;
    expect(familiarText).toContain("A small coffee shop.");
    expect(familiarText).not.toContain("blue umbrella");
    expect(renderOnYourMind(entities(stimulus), options).text).toContain(
      "Find who left the blue umbrella behind the counter.",
    );
  });

  it("shows view, guess, threads and the newest notes", () => {
    const { text } = renderOnYourMind(entities("", ["natsu"]), options);
    expect(text).toContain(
      "Natsu Yutori `natsu` (close friend): Milk cartons. In: Sweets Club, Trinity. Your view: Philosophical troublemaker. You guess they think: Enjoys needling me. (think so) Unfinished: Stop her saying Cath Palug.",
    );
    expect(text).toContain(
      "  - Oct 24, Natsu Yutori told you: Angel 24 might drop strawberry milk. (suspect)",
    );
    expect(text).toContain("Old note");
    expect(text).toContain("Older note");
  });

  it("gives only a line for what they've merely heard of", () => {
    const { text } = renderOnYourMind(entities("the Prefect Team"), options);
    expect(text).toContain(
      "Prefect Team `prefects`: Gehenna's feared discipline body. (you've only heard of it)",
    );
    expect(text).not.toContain("Armbands");
  });

  it("says what they know someone only through", () => {
    const { text } = renderOnYourMind(
      entities("I saw Mine at the chapel."),
      options,
    );
    expect(text).toContain("Mine Aomori `mine`: A Sister. (through Trinity)");
  });

  it("says which groups someone is in, of those they know who is in", () => {
    write(
      "world/characters/iroha.md",
      "---\nname: Iroha\nin: { gehenna: knows, prefects: heard of }\nknown: { everyone: heard of }\n---\n# Iroha\n\nSleepy.\n",
    );
    expect(renderOnYourMind(entities("", ["mine"]), options).text).toContain(
      "A Sister. (through Trinity) In: Trinity.",
    );
    // Gehenna and its prefects she has only heard of.
    expect(
      renderOnYourMind(entities("", ["iroha"]), options).text.split("\n")[0],
    ).not.toContain("In:");
  });

  it("reads a link as the name of what it links to", () => {
    write(
      "world/characters/mine.md",
      "---\nname: Mine Aomori\nin: [Trinity General School]\n---\n# Mine\n\nA Sister of [[trinity]], fond of [[sweets|the Sweets Club]].\n",
    );
    expect(renderOnYourMind(entities("", ["mine"]), options).text).toContain(
      "A Sister of Trinity, fond of the Sweets Club.",
    );
  });

  it("drops whole entities over budget into Also", () => {
    const { text } = renderOnYourMind(entities("", ["natsu"]), {
      ...options,
      maxTokens: 12,
    });
    expect(text).not.toContain("Philosophical");
  });

  it("lists the people most in their life, addressed by their chat id, once", () => {
    write(
      "agents/kazusa/wiki/characters/sensei.md",
      "---\npeer_id: user:sensei\nname: Sensei\nrelation: mentor\n---\nGuides us.\n",
    );
    const pages = () => index.personal("kazusa").values();
    const familiar = new Map([
      ["sensei", 2],
      ["natsu", 1],
    ]);
    expect(renderRoster(pages(), 20, options.nameOf, familiar, new Set())).toBe(
      "Sensei `user:sensei` (mentor); Natsu Yutori `natsu` (close friend)",
    );
    // Someone already in front of them, or On your mind, isn't repeated.
    expect(
      renderRoster(
        pages(),
        20,
        options.nameOf,
        familiar,
        new Set(["user:sensei"]),
      ),
    ).toBe("Natsu Yutori `natsu` (close friend)");
  });
});

describe("spokenText and the closing reminder", () => {
  it("does not search for the words of the reminder", () => {
    expect(
      spokenText(
        "[Fri]\n- [Natsu `natsu` Fri] (chat:direct:natsu): hi\n\n(Before replying: whatever a world's skill says.)",
      ).trim(),
    ).toBe("hi");
  });

  it("searches a check-in by the activity and today's plans, not its wording", () => {
    write(
      "world/concepts/studying.md",
      "---\nknown: { everyone: knows }\n---\n# Studying\n\nActivity check-in planned studying activity.\n",
    );
    const request = brainRequest({
      agentId: "kazusa",
      prompt:
        "[Fri]\nActivity check-in: your studying activity was planned to end at 16:00.",
      task: "Homework in the library",
      now: NOW,
    });
    expect(searchText(request)).toBe("Homework in the library");
    const found = retrieve(index, {
      ...request,
      plans: ["[SOFT_GOAL] After class: crepes with Natsu."],
    }).map(({ id }) => id);
    expect(found[0]).toBe("natsu");
    expect(found).not.toContain("studying");
  });
});

describe("keyword floor", () => {
  beforeEach(() => {
    write(
      "world/concepts/bake_sale.md",
      "---\nknown: { everyone: knows }\n---\n# Bake Sale\n\nA new stall for cakes and cookies.\n",
    );
  });

  it("drops a page that shares a single word by chance", () => {
    expect(ids("did you see the new movie?")).not.toContain("bake_sale");
  });

  it("keeps a page that shares a subject", () => {
    expect(ids("any cookies left from the cakes?")).toContain("bake_sale");
  });

  it("keeps their own page on one word: they wrote it", () => {
    expect(ids("would you want it back?")).toContain("past_and_present");
  });
});

describe("familiarity", () => {
  it("raises what they know best among what came up, and adds nothing", () => {
    const found = (familiarity: Map<string, number>) =>
      retrieve(index, {
        agentId: "kazusa",
        stimulus: "I saw Mine in Gehenna.",
        now: NOW,
        familiarity,
      });
    const mine = (familiarity: Map<string, number>) =>
      found(familiarity).find(({ id }) => id === "mine")!;
    expect(mine(new Map([["mine", 1]])).score).toBeGreaterThan(
      mine(new Map()).score,
    );
    expect(mine(new Map([["mine", 1]])).signals).toContain("familiarity");
    expect(found(new Map([["sweets", 9]])).map(({ id }) => id)).not.toContain(
      "sweets",
    );
  });
});
