import { describe, expect, it } from "vitest";
import {
  answerIn,
  blocksOf,
  cameFrom,
  type Line,
  newIn,
  numbersIn,
  sameName,
  type Span,
  strengthOf,
  takenPartIn,
  UnreadableAnswer,
  wasNamed,
} from "./stories.ts";

const MINUTE = 60_000;
const START = Date.UTC(2026, 0, 5, 8);

const line = (more: Partial<Line> = {}): Line => ({
  sequence: 1,
  chatId: "huddle:a",
  at: START,
  own: false,
  sender: "tobi",
  senderName: "Tobi Lund",
  text: "Tobi Lund: Hey.",
  medium: "in person",
  crowd: false,
  place: "The Roof",
  placeId: "roof",
  company: [{ id: "tobi", name: "Tobi Lund" }],
  ...more,
});

describe("blocks", () => {
  it("are one place or one talk, with who was in it", () => {
    const [block, ...rest] = blocksOf([
      line(),
      line({ own: true, sender: "mara", text: "ME: Hi.", sequence: 4 }),
      line({
        sender: "guest:1",
        senderName: "Ann",
        text: "Ann (visitor): Yo.",
      }),
    ]);
    expect(rest).toEqual([]);
    expect(block).toMatchObject({
      own: 1,
      placeId: "roof",
      cast: [
        { id: "tobi", name: "Tobi Lund" },
        { id: "guest:1", name: "Ann" },
      ],
    });
    expect(block.text).toBe(
      "Jan 5 08:00, in person, The Roof, with Tobi Lund\nTobi Lund: Hey.\nME: Hi.\nAnn (visitor): Yo.",
    );
    expect(
      blocksOf([line({ placeId: "way:x", place: "way:x" })])[0].text,
    ).toContain("in person, on the way, with");
  });

  it("end where a chat pauses, and where a talk grows long", () => {
    const text = {
      medium: "text",
      place: undefined,
      placeId: undefined,
    } as const;
    const said = (at: number) => line({ ...text, at: START + at * MINUTE });
    expect(blocksOf([said(0), said(9), said(20)])).toHaveLength(2);
    expect(blocksOf([said(0)])[0].text).toContain("texts, with Tobi Lund");
    expect(
      blocksOf([
        line({ text: "a".repeat(900) }),
        line({ text: "b".repeat(900) }),
      ]),
    ).toHaveLength(2);
  });

  it("leave out a crowd they said nothing in", () => {
    const crowd = line({ medium: "text", crowd: true, company: [] });
    expect(blocksOf([crowd])).toEqual([]);
    expect(blocksOf([crowd, { ...crowd, own: true }])[0].text).toContain(
      "the big group chat\n",
    );
  });

  it("count only who spoke in a big company", () => {
    const company = Array.from({ length: 9 }, (_, i) => ({
      id: `p${i}`,
      name: `P${i}`,
    }));
    expect(blocksOf([line({ company })])[0].cast).toEqual([
      { id: "tobi", name: "Tobi Lund" },
    ]);
  });
});

it("tells the texts they took part in from those they only read", () => {
  const text = { medium: "text", place: undefined } as const;
  const lines = [
    line({ text: "Someone fell." }),
    line({ ...text, chatId: "a", text: "Lunch?" }),
    line({ ...text, chatId: "b", text: "Boat?" }),
    line({ ...text, chatId: "b", text: "ME: Now!", own: true }),
    line({ ...text, chatId: "b", at: START + 60 * MINUTE, text: "Later." }),
  ];
  expect(takenPartIn(lines).map((one) => one.text)).toEqual([
    "Someone fell.",
    "Boat?",
    "ME: Now!",
  ]);
});

it("reads numbers however they are given, and no more than there are", () => {
  expect(numbersIn("3-5, 9", 9)).toEqual([3, 4, 5, 9]);
  expect(numbersIn("blocks 2 and 1 - 3, 0", 9)).toEqual([1, 2, 3]);
  expect(numbersIn("7–99", 8)).toEqual([7, 8]);
  expect(numbersIn("none", 8)).toEqual([]);
});

describe("an answer", () => {
  const count = { stories: 2, pages: 3, blocks: 9 };
  const race = `STORY: new
BLOCKS: 1-3, 12
TITLE: "The Great Race on the Pier"
SHORT: I raced Tobi and lost my hat.
TOLD: I only wanted my hat back.

# It was over in a minute.
LEARNED: Never bet a hat with Tobi.`;
  const tobi = `PAGE: P2
NAME: Tobi Lund (known)
BLOCKS: 1
NOW: rival, and he owes me a hat by Sunday.
THINKS: That I am slow.`;
  const cola = `PAGE: new
NAME: *cola*
BLOCKS: 2
IS: A sweet black drink.
ONES:
- cherry cola: red, from the machine
- it was good
NOW: my favourite. I want more.`;

  it("is read in its parts, however they are laid out", () => {
    const whole = answerIn(
      `${race}\n===\n${tobi}\n===\n${cola}\n===\nLATELY: Restless.`,
      count,
    );
    expect(whole).toEqual({
      stories: [
        {
          blocks: [0, 1, 2],
          title: "The Race on the Pier",
          what: "I raced Tobi and lost my hat.",
          told: "I only wanted my hat back.\n\nIt was over in a minute.",
          learned: "Never bet a hat with Tobi.",
        },
      ],
      pages: [
        {
          page: 1,
          name: "Tobi Lund",
          blocks: [0],
          is: "",
          each: [],
          now: "rival, and he owes me a hat by Sunday.",
          thinks: "That I am slow.",
        },
        {
          name: "cola",
          blocks: [1],
          is: "A sweet black drink.",
          each: [["cherry cola", "red, from the machine"]],
          now: "my favourite. I want more.",
          thinks: "",
        },
      ],
      lately: "Restless.",
    });
    // Pages before or under a story, no dividers, marks around the names.
    for (const other of [
      `${tobi}\n${cola}\n\n${race}\nLATELY: Restless.`,
      `${race}\n\n${tobi}\n\n${cola}\n\nLATELY: Restless.`,
      `\`\`\`\n${race}\n---\n${tobi}\n---\n${cola}\n\`\`\`\nLATELY: Restless.`.replace(
        /^([A-Z]+): /gm,
        "**$1:** ",
      ),
    ])
      expect({
        ...answerIn(other, count),
        pages: answerIn(other, count).pages.toSorted((a) =>
          a.name === "cola" ? 1 : -1,
        ),
      }).toEqual(whole);
  });

  it("goes on with one they were shown, and leaves out what can't be used", () => {
    const { stories } = answerIn(
      [
        "STORY: K2\nBLOCKS: 4\nSHORT: It went on.\nTOLD: Then I fell.\nLEARNED: nothing",
        "STORY: K9\nBLOCKS: 4\nTITLE: when I fell\nTOLD: I fell.",
        "STORY: new\nBLOCKS: none\nTITLE: a dream\nTOLD: I flew.",
        "STORY: new\nBLOCKS: 5\nTITLE: nothing\nTOLD:",
        "LATELY: none",
      ].join("\n\n"),
      count,
    );
    expect(stories).toEqual([
      {
        kept: 1,
        blocks: [3],
        title: "",
        what: "It went on.",
        told: "Then I fell.",
      },
      { blocks: [3], title: "when I fell", what: "I fell.", told: "I fell." },
    ]);
  });

  it("is as good in another language", () => {
    const answer = answerIn(
      "STORY: new\nBLOCKS: 1\nTITLE: 灯り\nTOLD: 灯りを取り返した。\nLEARNED: 賭けはしない。\n\nPAGE: P1\nNAME: 杏\nBLOCKS: 1\nIS: —\nNOW: 元気です。\nTHINKS: (none)\n\nLATELY: Хорошо.",
      count,
    );
    expect(answer.lately).toBe("Хорошо.");
    expect(answer.stories[0].learned).toBe("賭けはしない。");
    expect(answer.pages[0]).toMatchObject({
      is: "",
      now: "元気です。",
      thinks: "",
    });
  });

  it("may hold no story, but not nothing", () => {
    expect(answerIn("LATELY: none\n===", count).stories).toEqual([]);
    expect(() => answerIn("I can't help with that.", count)).toThrow(
      UnreadableAnswer,
    );
  });

  it("is no use when it was cut off, whatever came before", () => {
    const page = "PAGE: P1\nNAME: Tobi Lund\nBLOCKS: 2\nIS: a racer. A member";
    const story = "STORY: new\nBLOCKS: 1\nTITLE: the race\nTOLD: We ran.";
    for (const cut of [page, `${story}\n===\n${page}`, story])
      expect(() => answerIn(cut, count)).toThrow(UnreadableAnswer);
  });

  it("gives the states that changed, or none that can't be read", () => {
    const read = (text: string) => answerIn(`LATELY: Fine.\n${text}`, count);
    expect(read('STATES: {"own": {"nerve":\n"+1"}}').states).toEqual({
      own: { nerve: "+1" },
    });
    expect(read("STATES: none")).not.toHaveProperty("states");
    expect(read("STATES: {oops}")).not.toHaveProperty("states");
  });
});

it("leaves out what a telling copies from the page", () => {
  const before = "I ran all the way down to the pier with my hat in my hand.";
  expect(newIn(`${before}\n\nThen I fell in.`, before)).toBe("Then I fell in.");
  expect(newIn(before, before)).toBe("");
});

it("knows one thing by its names, and what never came up", () => {
  expect(sameName("The Glowing Puddings")).toBe(sameName("glowing pudding"));
  expect(sameName("bus")).toBe("bus");
  expect(wasNamed("Glowing Puddings", "a glowing pudding!")).toBe(true);
  expect(wasNamed("glowing gravy", "a glowing pudding!")).toBe(false);
  expect(wasNamed("gum", "old gum")).toBe(true);
});

it("adds up plain answers about a story", () => {
  const none = { body: 0, stake: 0, hurt: 0, rare: 0, known: 0, tell: 0 };
  expect(strengthOf(none, 0)).toBe(0);
  expect(strengthOf({ ...none, stake: 4, tell: 4 }, 3)).toBe(36);
  expect(
    strengthOf({ body: 4, stake: 4, hurt: 4, rare: 4, known: 4, tell: 4 }, 99),
  ).toBe(100);
});

it("takes a story for what came of the one that ended there just before", () => {
  const span = (from: number, to: number, more: Partial<Span> = {}): Span => ({
    chatId: "huddle:a",
    medium: "in person",
    at: START + from * MINUTE,
    until: START + to * MINUTE,
    ...more,
  });
  const story = [span(60, 70)];
  expect(cameFrom(story, [[span(0, 45)], [span(50, 58)]])).toBe(1);
  expect(cameFrom(story, [[span(0, 30)]])).toBeUndefined();
  expect(
    cameFrom(story, [[span(50, 58, { chatId: "huddle:b" })]]),
  ).toBeUndefined();
  const text = { medium: "text", chatId: "group:a" } as const;
  expect(
    cameFrom([span(60, 70, text)], [[span(50, 58, text)]]),
  ).toBeUndefined();
});
