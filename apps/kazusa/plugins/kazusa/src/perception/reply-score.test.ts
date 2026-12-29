import { describe, expect, it } from "vitest";
import {
  REPLY_RUBRIC,
  patience,
  weighReply,
  type Habit,
  type ReplyCounts,
} from "./reply-score.ts";

const { weights, again } = REPLY_RUBRIC.omit({
  questions: true,
  group: true,
}).parse({});

const weigh = (
  scores: Record<string, string>,
  counts: Partial<ReplyCounts> = {},
  habit: Habit = "ORDINARY",
) =>
  weighReply(
    { need: "TALK", pull: "FRIEND", free: "YES", spark: "NO", ...scores },
    {
      habit,
      weights,
      counts: {
        texts: 1,
        live: 0,
        ago: null,
        minutesLeft: 40,
        asleep: false,
        player: false,
        outsider: false,
        ...counts,
      },
    },
  );

describe("Weighing a private text", () => {
  it("answers a friend now, and at the end of a lesson", () => {
    expect(weigh({})).toEqual({ when: "now", minutes: 1.5 });
    expect(weigh({}, { ago: 3 })).toEqual({ when: "now", minutes: 0.25 });
    expect(weigh({ free: "NO" })).toEqual({ when: "break" });
  });

  it("leaves banter that finds them busy in a chat already going", () => {
    const going = { ago: 5 };
    expect(weigh({ free: "NO" }, going)).toEqual({ when: "rest" });
    expect(weigh({ need: "ASK", free: "NO" }, going)).not.toEqual({
      when: "rest",
    });
    expect(weigh({ free: "NO" }, { ...going, player: true })).not.toEqual({
      when: "rest",
    });
    expect(weigh({ free: "NO", pull: "COMPELS" }, going)).not.toEqual({
      when: "rest",
    });
    // The first line after a quiet spell waits for their break.
    for (const ago of [null, 31])
      expect(weigh({ free: "NO" }, { ago })).toEqual({ when: "break" });
    expect(weigh({ free: "PEEK", pull: "SOME" }, going)).toEqual({
      when: "rest",
    });
  });

  it("lets a joking chat run out, sooner for most than for someone who floods", () => {
    expect(weigh({}, { texts: 3 })).toEqual({ when: "rest" });
    expect(weigh({}, { texts: 12 }, "FLOODS")).toMatchObject({ when: "now" });
    expect(weigh({}, { texts: 24 }, "FLOODS")).toEqual({ when: "rest" });
  });

  it("never drops someone who can't go on without them", () => {
    for (const pull of ["NONE", "SOME", "FRIEND", "COMPELS"])
      for (const free of ["NO", "PEEK", "YES"])
        for (const texts of [1, 200])
          for (const asleep of [false, true])
            expect(
              weigh({ need: "STUCK", pull, free }, { texts, live: 9, asleep }),
            ).not.toEqual({ when: "rest" });
  });

  it("treats a person as a friend, however long they talk", () => {
    const player = { player: true, texts: 200, live: 5 };
    expect(weigh({ pull: "NONE" })).toEqual({ when: "rest" });
    expect(weigh({ pull: "NONE" }, player)).toMatchObject({ when: "now" });
    // Busy or asleep, they hear back once it is over, never not at all.
    expect(weigh({ pull: "NONE", free: "NO" }, player)).toEqual({
      when: "break",
    });
    expect(weigh({ free: "NO" }, { ...player, asleep: true })).toEqual({
      when: "break",
    });
    expect(weigh({ need: "NOTHING" }, player)).toEqual({ when: "rest" });
  });

  it("wakes nobody, and answers no goodbye", () => {
    expect(weigh({ need: "ASK" }, { asleep: true })).toEqual({ when: "break" });
    expect(weigh({ need: "NOTHING", pull: "COMPELS" })).toEqual({
      when: "rest",
    });
  });

  it("comes back in 15 minutes to a real need a free person put off", () => {
    expect(weigh({ need: "ASK", pull: "NONE" }, { minutesLeft: 480 })).toEqual({
      when: "later",
      minutes: 15,
    });
  });

  it("gives no verdict without every score", () => {
    expect(weigh({ need: "MAYBE" })).toBeUndefined();
  });
});

describe("Waiting for an answer", () => {
  const wait = (
    left: string,
    look = 0,
    habit: Habit = "ORDINARY",
    pull = "FRIEND",
  ) => patience({ left, pull, free: "YES" }, { habit, again }, look);

  it("grows with each look, and ends", () => {
    expect([0, 1, 2].map((look) => wait("ASK", look))).toEqual([
      30,
      60,
      undefined,
    ]);
    expect([0, 1, 2].map((look) => wait("TALK", look, "FLOODS"))).toEqual([
      3,
      6,
      undefined,
    ]);
  });

  it("depends on what was left open, and with whom", () => {
    expect(wait("STUCK")).toBe(3);
    expect(wait("TALK")).toBe(180);
    expect(wait("TALK", 1)).toBeUndefined();
    expect(wait("NOTHING")).toBeUndefined();
    expect(wait("ASK", 0, "SLOW")).toBe(60);
    expect(wait("ASK", 0, "ORDINARY", "COMPELS")).toBe(18);
  });
});

describe("Weighing a group text", () => {
  const line = (
    scores: Record<string, string>,
    {
      named = false,
      mine = 0,
      ...counts
    }: Partial<ReplyCounts> & { named?: boolean; mine?: number } = {},
  ) => weigh({ duty: "NO", ...scores }, { ...counts, group: { named, mine } });

  describe("named by a visitor", () => {
    // A stranger to them, in a room with hundreds of lines an hour.
    const asked = (
      scores: Record<string, string> = {},
      counts: Parameters<typeof line>[1] = {},
    ) =>
      line(
        { pull: "NONE", ...scores },
        { named: true, outsider: true, texts: 300, live: 5, ...counts },
      );

    it("answers as a friend would, however busy the room is", () => {
      expect(asked()).toMatchObject({ when: "now" });
      expect(asked({ need: "ASK" })).toMatchObject({ when: "now" });
      expect(asked({ need: "NOTHING" })).toEqual({ when: "rest" });
      expect(line({ pull: "NONE" }, { named: true, texts: 300 })).toEqual({
        when: "rest",
      });
    });

    it("tires of their banter by their own lines, not of a real question", () => {
      expect(asked({}, { mine: 6 })).toMatchObject({ when: "now" });
      expect(asked({}, { mine: 7 })).toEqual({ when: "rest" });
      expect(asked({ need: "ASK" }, { mine: 9 })).toMatchObject({
        when: "now",
      });
    });

    it("keeps a real question for a break when their hands are busy", () => {
      expect(asked({ need: "ASK", free: "NO" })).toEqual({ when: "break" });
      expect(asked({ free: "NO" })).toEqual({ when: "rest" });
      expect(asked({ need: "ASK" }, { asleep: true })).toEqual({
        when: "break",
      });
      expect(asked({}, { asleep: true })).toEqual({ when: "rest" });
    });

    it("counts for nothing more in a line that doesn't name them", () => {
      for (const need of ["TALK", "ASK", "STUCK"])
        expect(asked({ need }, { named: false })).toEqual(
          line({ need, pull: "NONE" }, { texts: 300, live: 5 }),
        );
    });
  });

  it("lets most lines pass, and more of them in a busy group", () => {
    // A friend's remark in a quiet group, and in one with some talk.
    expect(line({})).toMatchObject({ when: "now" });
    expect(line({}, { texts: 4 })).toEqual({ when: "rest" });
    expect(line({ pull: "SOME" })).toEqual({ when: "rest" });
    expect(line({ spark: "STRONG" })).toMatchObject({ when: "now" });
    expect(line({ spark: "STRONG" }, { texts: 30 })).toEqual({ when: "rest" });
    expect(line({ need: "ASK" })).toMatchObject({ when: "now" });
    expect(line({ need: "ASK" }, { texts: 30, mine: 2 })).toEqual({
      when: "rest",
    });
  });

  it("leaves what doesn't name someone busy, but for someone stuck, and keeps a real question that does", () => {
    for (const need of ["TALK", "ASK"])
      expect(line({ need, pull: "COMPELS", free: "NO" })).toEqual({
        when: "rest",
      });
    expect(line({ need: "STUCK", free: "NO" })).toMatchObject({ when: "now" });
    expect(line({ need: "ASK", free: "NO" })).toEqual({ when: "rest" });
    expect(line({ need: "ASK", free: "NO" }, { named: true })).toEqual({
      when: "break",
    });
    expect(line({ free: "NO" }, { named: true })).toEqual({ when: "rest" });
    expect(line({ need: "STUCK", free: "NO" }, { named: true })).toMatchObject({
      when: "now",
    });
  });

  it("answers whoever asks at the desk they hold, and a person who names them", () => {
    const duty = { duty: "YES", free: "NO" };
    expect(line({ ...duty, pull: "NONE" }, { named: true })).toMatchObject({
      when: "now",
    });
    expect(line({ ...duty, need: "ASK" })).toMatchObject({ when: "now" });
    expect(line(duty)).toEqual({ when: "rest" });
    expect(
      line({ pull: "NONE" }, { named: true, player: true, texts: 80 }),
    ).toMatchObject({ when: "now" });
  });
});
