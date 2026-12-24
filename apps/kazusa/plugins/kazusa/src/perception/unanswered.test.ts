import { describe, expect, it } from "vitest";
import { remindOnce, unansweredPrompt } from "./unanswered.ts";

const chat = {
  sessionKey: "agent:asuna:chat:direct:sensei",
  peer: "sensei",
  peerName: "Sensei",
  lastId: "m2",
  lines: ["Well now I am 😂", "Also I am sensei"],
};

describe("a direct message left unanswered", () => {
  it("is handed back once per last line", () => {
    expect(remindOnce("asuna", chat)).toBe(true);
    expect(remindOnce("asuna", chat)).toBe(false);
    expect(remindOnce("asuna", { ...chat, lastId: "m3" })).toBe(true);
    expect(remindOnce("kei", chat)).toBe(true);
  });

  it("quotes what they wrote and where to answer", () => {
    expect(unansweredPrompt(chat)).toBe(
      [
        "Sensei wrote to you (chat:direct:sensei) and your last turn left it without an answer:",
        '"Well now I am 😂"\n"Also I am sensei"',
        "Answer them there now, unless you mean to leave it unanswered.",
      ].join("\n"),
    );
  });
});
