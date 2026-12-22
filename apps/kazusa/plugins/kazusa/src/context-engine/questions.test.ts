import { describe, expect, it } from "vitest";
import { openQuestions, QUESTION_WINDOW } from "./questions.ts";

const huddle = "agent:momoi:huddle:office";
const line = (sender: string, text: string, timestamp: number) => ({
  sessionKey: huddle,
  sender,
  senderName: sender === "sensei" ? "Sensei" : sender,
  timestamp,
  text,
});

describe("openQuestions", () => {
  const base = {
    self: "momoi",
    people: new Set(["sensei"]),
    chats: new Set([huddle]),
  };

  it("keeps the person's newest questions, not the characters' or actions", () => {
    const lines = [
      line("sensei", "what paperwork is left?", 0),
      line("arona", "Did a legendary item drop?", 1_000),
      line("sensei", "*looks around?*", 2_000),
      line("sensei", "you here to help or to keep arona from work?", 3_000),
      line("sensei", "dungeon raid?", 4_000),
      line("sensei", "fine then.", 5_000),
    ];
    expect(
      openQuestions({ ...base, lines, now: 6_000 }).map((q) => q.text),
    ).toEqual([
      "you here to help or to keep arona from work?",
      "dungeon raid?",
    ]);
  });

  it("lets a question go once old, once they have spoken after it, and elsewhere", () => {
    const asked = line("sensei", "you here to help?", 0);
    expect(
      openQuestions({ ...base, lines: [asked], now: QUESTION_WINDOW }),
    ).toEqual([]);
    // Others talking after it leave it open; a line of their own closes it.
    const banter = line("arona", "A boss fight?!", 1_000);
    expect(
      openQuestions({ ...base, lines: [asked, banter], now: 10_000 }),
    ).toHaveLength(1);
    expect(
      openQuestions({
        ...base,
        lines: [asked, banter, line("momoi", "It's a deal!", 2_000)],
        now: 10_000,
      }),
    ).toEqual([]);
    expect(
      openQuestions({ ...base, chats: new Set(), lines: [asked], now: 1_000 }),
    ).toEqual([]);
  });
});
