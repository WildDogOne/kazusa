import { describe, expect, it, vi } from "vitest";
import {
  checkPrompt,
  createSpeechCheck,
  readFlags,
  type SpeechCheckDeps,
} from "./speech-check.ts";

const AT = Date.parse("2026-12-24T15:50:00Z");
const before = [
  {
    sender: "sensei",
    senderName: "Sensei",
    timestamp: AT,
    text: "Dont tease her too much arona",
  },
  {
    sender: "arona",
    senderName: "ARONA",
    timestamp: AT + 10_000,
    text: "Keep being this serious and your circuits get grumpy! ✨",
  },
];
const speaker = { id: "plana", name: "Plana" };

describe("speech check", () => {
  it("shows the conversation before, then the new lines", () => {
    expect(
      checkPrompt({ speaker, before, said: ["...Sensei. I am not grumpy."] }),
    ).toBe(
      [
        "CONVERSATION BEFORE (oldest first):",
        "[15:50] Sensei (sensei): Dont tease her too much arona",
        "[15:50] ARONA (arona): Keep being this serious and your circuits get grumpy! ✨",
        "",
        "NEW LINES BY Plana (plana):",
        "- ...Sensei. I am not grumpy.",
      ].join("\n"),
    );
  });

  it("names who is present, quiet ones too, before the conversation", () => {
    expect(
      checkPrompt({
        speaker,
        present: [
          { id: "arona", name: "ARONA" },
          { id: "user:sensei", name: "Sensei" },
        ],
        before: [],
        said: ["Query."],
      })
        .split("\n")
        .slice(0, 3),
    ).toEqual([
      "PRESENT besides Plana: ARONA (arona), Sensei (user:sensei)",
      "",
      "CONVERSATION BEFORE (oldest first):",
    ]);
  });

  it("reads the flags out of an answer, and nothing out of prose", () => {
    expect(
      readFlags(
        'Sure: {"wrong_person": {"flag": true, "why": "Arona said grumpy, not Sensei."}, "misread": {"flag": false, "why": ""}, "redone": {"flag": false, "why": ""}}',
      ),
    ).toEqual([
      { check: "wrong_person", why: "Arona said grumpy, not Sensei." },
    ]);
    expect(
      readFlags(
        '{"wrong_person": {"flag": false, "why": ""}, "misread": {"flag": false, "why": ""}, "redone": {"flag": false, "why": ""}}',
      ),
    ).toEqual([]);
    expect(readFlags("Looks fine to me.")).toBeUndefined();
  });

  const deps = (text: string, model: string | null = "local/gemma") => {
    const info = vi.fn();
    const warn = vi.fn();
    const complete = vi.fn<SpeechCheckDeps["complete"]>(async () => ({
      text,
      model: "gemma",
    }));
    return {
      info,
      warn,
      complete,
      check: createSpeechCheck({
        complete,
        model: async () => model ?? undefined,
        info,
        warn,
      }),
    };
  };

  it("logs a flag with why and what was said", async () => {
    const h = deps(
      '{"wrong_person": {"flag": true, "why": "Arona said grumpy."}, "misread": {"flag": false, "why": ""}, "redone": {"flag": false, "why": ""}}',
    );
    await h.check({
      speaker,
      chat: "chat:huddle:x",
      before,
      said: ["...Sensei. I am not grumpy."],
    });
    expect(h.complete).toHaveBeenCalledWith(
      expect.objectContaining({ model: "local/gemma", temperature: 0 }),
    );
    expect(h.info).toHaveBeenCalledWith(
      'Speech check plana in chat:huddle:x: FLAG wrong_person why="Arona said grumpy." said="...Sensei. I am not grumpy."',
    );
  });

  it("logs ok, and checks nothing without a chat model", async () => {
    const ok = deps(
      '{"wrong_person": {"flag": false, "why": ""}, "misread": {"flag": false, "why": ""}, "redone": {"flag": false, "why": ""}}',
    );
    await ok.check({ speaker, chat: "chat:huddle:x", before, said: ["Hm."] });
    expect(ok.info).toHaveBeenCalledWith(
      "Speech check plana in chat:huddle:x: ok",
    );
    const jev = deps("", null);
    await jev.check({ speaker, chat: "chat:huddle:x", before, said: ["Hm."] });
    expect(jev.complete).not.toHaveBeenCalled();
  });

  it("never throws: a failed check is a warning", async () => {
    const h = deps("");
    h.complete.mockRejectedValueOnce(new Error("timeout"));
    await h.check({ speaker, chat: "chat:huddle:x", before, said: ["Hm."] });
    expect(h.warn).toHaveBeenCalledWith("Speech check plana: timeout");
  });
});
