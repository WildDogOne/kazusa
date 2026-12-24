import { describe, expect, it } from "vitest";
import { habitsOf } from "./habits.ts";

const chat = "agent:plana:chat:huddle:x";
const lines = (sender: string, texts: string[], sessionKey = chat) =>
  texts.map((text, at) => ({ sessionKey, sender, timestamp: at, text }));

describe("habitsOf", () => {
  it("finds most lines opening with the same word", () => {
    // Live: Plana opened 12 of 14 lines with "Query." (2026-12-24).
    const habits = habitsOf({
      lines: [
        ...lines("plana", [
          "Query. Sensei, was there a reason?",
          "*I adjust my icon's position*",
          "Query. Does this summit include a proposal?",
          "query: is joy measurable?",
          "Correction. That is oscillation.",
          "Query. Is vibes a metric?",
        ]),
        ...lines("arona", ["Query. Me too!"]),
      ],
      self: "plana",
      chats: new Set([chat]),
    });
    expect(habits).toEqual([
      { kind: "opens", word: "Query.", count: 4, of: 5 },
    ]);
  });

  it("finds most lines ending on a symbol, actions too", () => {
    // Live: Arona ended every bubble on ✧, ♩ or ✨ (2026-12-24).
    const habits = habitsOf({
      lines: lines("plana", [
        "*I clap my hands* ✧",
        "See? She's back! ♩",
        "[face=happy] Now, now! ✨",
        "*I poke her icon* ✧",
        "The most important! ♩",
        "Fine, fine! ✧",
      ]),
      self: "plana",
      chats: new Set([chat]),
    });
    expect(habits).toEqual([
      { kind: "ends", symbols: ["✧", "♩", "✨"], count: 6, of: 6 },
    ]);
  });

  it("finds the same sticker sent again and again", () => {
    // Live: Asuna sent her surprised sticker six times in an hour
    // (2026-12-24).
    const habits = habitsOf({
      lines: lines("plana", [
        "EEEHHH?! 😳",
        "[sticker=surprised]",
        "Master!! That's so bold!",
        "[sticker=surprised]",
        "[sticker=smug]",
        "Ehhh?!",
        "[sticker=surprised]",
      ]),
      self: "plana",
      chats: new Set([chat]),
    });
    expect(habits).toEqual([
      { kind: "sticker", name: "surprised", count: 3, of: 7 },
    ]);
  });

  it("finds nothing in varied talk, or in other conversations", () => {
    expect(
      habitsOf({
        lines: [
          ...lines("plana", [
            "Sensei, the report is ready.",
            "I filed it under urgent.",
            "Arona, please stop.",
            "Understood. ✧",
          ]),
          ...lines(
            "plana",
            ["Query. a", "Query. b", "Query. c", "Query. d"],
            "agent:plana:chat:huddle:elsewhere",
          ),
        ],
        self: "plana",
        chats: new Set([chat]),
      }),
    ).toEqual([]);
  });
});
