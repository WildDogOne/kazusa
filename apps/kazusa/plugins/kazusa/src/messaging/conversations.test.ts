import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  withoutSpeakerTag,
  bareTags,
  heardAs,
  lines,
  readAs,
  sendMessageSchema,
  speakSchema,
  stickerBubbles,
  tidyBubbles,
  spokenWords,
  written,
} from "./conversations.ts";

describe("stickerBubbles", () => {
  it("gives a sticker at a line's start or end a bubble of its own", () => {
    expect(stickerBubbles("Thanks!! [sticker=happy]")).toEqual([
      "Thanks!!",
      "[sticker=happy]",
    ]);
    expect(stickerBubbles("[sticker=smug] Fufu.")).toEqual([
      "[sticker=smug]",
      "Fufu.",
    ]);
    expect(stickerBubbles("[sticker=a] both [sticker=b]")).toEqual([
      "[sticker=a]",
      "both",
      "[sticker=b]",
    ]);
  });

  it("leaves a sticker inside the words, or on its own, as typed", () => {
    expect(stickerBubbles("I [sticker=happy] mean it")).toEqual([
      "I [sticker=happy] mean it",
    ]);
    expect(stickerBubbles("[sticker=happy]")).toEqual(["[sticker=happy]"]);
  });
});

describe("bareTags", () => {
  const moods = ["laughing", "smug"];
  it("takes a bare mood as the face it means, in speech and text", () => {
    expect(bareTags("[laughing]", { moods, aloud: true })).toBe(
      "[face=laughing]",
    );
    expect(
      bareTags("Got it! 8K glory! [Laughing]", { moods, aloud: false }),
    ).toBe("Got it! 8K glory! [face=laughing]");
    expect(bareTags("[smug] Look at him go", { moods, aloud: true })).toBe(
      "[face=smug] Look at him go",
    );
  });

  it("takes a bare sticker alone in a text as that sticker", () => {
    expect(
      bareTags(" [laughing] ", {
        moods,
        stickers: ["laughing"],
        aloud: false,
      }),
    ).toBe("[sticker=laughing]");
    // Said aloud, a sticker can't be shown: the face.
    expect(
      bareTags("[laughing]", { moods, stickers: ["laughing"], aloud: true }),
    ).toBe("[face=laughing]");
  });

  it("leaves any other bracket as typed", () => {
    for (const line of [
      "[face=smug] Hi",
      "[sticker=smug]",
      "[picture: a cat]",
      "[giggles] Hi",
      "[you] said it",
    ])
      expect(bareTags(line, { moods, aloud: true })).toBe(line);
  });

  it("makes a stray tag nobody's words once tidied", () => {
    expect(
      tidyBubbles(
        ["[laughing]", "Let them try! [smug]"].map((line) =>
          bareTags(line, { moods, aloud: true }),
        ),
        true,
      ),
    ).toEqual(["[face=laughing] Let them try!"]);
  });
});

describe("tidyBubbles", () => {
  it("unwraps quoted bubbles and moves a lone face onto the next", () => {
    expect(
      tidyBubbles(["[face=calm]", "*bursts in*", "F-Fuuka-senpai!!"], true),
    ).toEqual(["[face=calm] *bursts in*", "F-Fuuka-senpai!!"]);
    expect(
      tidyBubbles(['"Good morning, Sensei."', 'He said "hi" to me'], false),
    ).toEqual(["Good morning, Sensei.", 'He said "hi" to me']);
    expect(tidyBubbles(["Thanks!! [sticker=happy]"], false)).toEqual([
      "Thanks!!",
      "[sticker=happy]",
    ]);
  });

  it("moves a lone voice onto the next line of a text, and starts one at a voice written inside it", () => {
    expect(
      tidyBubbles(["[voice=giggling]", "You had to be there."], false),
    ).toEqual(["[voice=giggling] You had to be there."]);
    expect(tidyBubbles(["wait [voice=singing] La la la~"], false)).toEqual([
      "wait",
      "[voice=singing] La la la~",
    ]);
    // Said face to face there is nothing to send.
    expect(tidyBubbles(["[voice=giggling]", "Hi."], true)).toEqual(["Hi."]);
    // With a face too: a text keeps the voice, a line said aloud the face.
    const both = ["[voice=sleepy] [face=calm] Night.", "[face=shy] [voice] Hi"];
    expect(tidyBubbles(both, false)).toEqual([
      "[voice=sleepy] Night.",
      "[voice] Hi",
    ]);
    expect(tidyBubbles(both, true)).toEqual([
      "[face=calm] Night.",
      "[face=shy] Hi",
    ]);
  });

  it("starts a line at a face written inside one", () => {
    expect(
      tidyBubbles(["Haha... [face=thinking] *peels one eye open*"], true),
    ).toEqual(["Haha...", "[face=thinking] *peels one eye open*"]);
    expect(tidyBubbles(["Morning!! [face=shy]", "Hi."], true)).toEqual([
      "Morning!!",
      "[face=shy] Hi.",
    ]);
    expect(tidyBubbles(["Fine. [face=annoyed] Whatever."], false)).toEqual([
      "Fine.",
      "[face=annoyed] Whatever.",
    ]);
  });

  it("puts a face on words in brackets", () => {
    expect(
      tidyBubbles(["[face=calm]", "[Knock knock] Anyone there?"], true),
    ).toEqual(["[face=calm] [Knock knock] Anyone there?"]);
  });

  it("leaves a face out of a text", () => {
    expect(tidyBubbles(["[face=calm]", "On my way."], false)).toEqual([
      "On my way.",
    ]);
  });
});

describe("lines", () => {
  it("reads <br> as a line break and drops the model's control tokens", () => {
    expect(
      lines(
        "*gives a lazy wave* <br> Checking the perimeter, huh? uhee... <br>",
      ),
    ).toEqual(["*gives a lazy wave*", "Checking the perimeter, huh? uhee..."]);
    expect(lines("It's a strategic investment! ✧<|\"|>")).toEqual([
      "It's a strategic investment! ✧",
    ]);
    expect(lines("a <b>bold</b> 3 < 4 > 2")).toEqual([
      "a <b>bold</b> 3 < 4 > 2",
    ]);
  });

  it("is a bubble per line with words in it", () => {
    expect(lines("wait really??\n\n running late\r\n  \n")).toEqual([
      "wait really??",
      " running late",
    ]);
    expect(lines("")).toEqual([]);
  });

  it("leaves out the word that ends a turn, wherever they wrote it", () => {
    // Live: speak ended "Get some sleep, Aris. \n\nNO_REPLY" (2026-12-22).
    expect(lines("*leans back*\n\nGet some sleep, Aris. \n\nNO_REPLY")).toEqual(
      ["*leans back*", "Get some sleep, Aris. "],
    );
    expect(lines("Night! `NO_REPLY`")).toEqual(["Night!"]);
    expect(lines('"NO_REPLY"')).toEqual([]);
    // Every line checked, not every other one.
    expect(lines("NO_REPLY\nNO_REPLY\nNO_REPLY\nok")).toEqual(["ok"]);
  });

  it("reads a stand-alone pipe as a line break", () => {
    // Live, Gemma 4 with thinking on (2026-12-24, SCHALE Office).
    expect(
      lines(
        "*gives a sleepy, airy chuckle* | Heh, careful, Arona-chan. If you start acting like an old lady, who's gonna keep Sensei in line? |",
      ),
    ).toEqual([
      "*gives a sleepy, airy chuckle*",
      "Heh, careful, Arona-chan. If you start acting like an old lady, who's gonna keep Sensei in line?",
    ]);
    expect(
      lines(
        "*I cross my arms* 💢 | Honestly, Sensei! ✨ | ♩ | If you keep up this kind of talk, even I might start feeling my age! 💢 | ✧",
      ),
    ).toEqual([
      "*I cross my arms* 💢",
      "Honestly, Sensei! ✨",
      "♩",
      "If you keep up this kind of talk, even I might start feeling my age! 💢",
      "✧",
    ]);
    expect(lines("| hey |\nsecond | NO_REPLY")).toEqual(["hey", "second"]);
    expect(lines("|")).toEqual([]);
  });

  it("keeps a pipe that is part of the words", () => {
    expect(lines("a|b or c||d")).toEqual(["a|b or c||d"]);
    expect(lines("  indented, no pipe")).toEqual(["  indented, no pipe"]);
  });
});

describe("speakSchema", () => {
  it("takes an empty `to` as none", () => {
    expect(speakSchema.parse({ text: "hi", to: [] }).to).toEqual([]);
  });

  it("takes IDs as the prompt shows them, in backticks or quotes", () => {
    expect(
      speakSchema.parse({ text: "hi", to: ["`aru-rikuhachima`", '"bob"'] }).to,
    ).toEqual(["aru-rikuhachima", "bob"]);
    expect(speakSchema.safeParse({ text: "hi", to: ["Aru"] }).success).toBe(
      false,
    );
  });

  it("refuses nothing written", () => {
    expect(speakSchema.safeParse({ text: "\n  \n" }).success).toBe(false);
  });
});

describe("sendMessageSchema", () => {
  it("takes a chat address as the prompt shows it", () => {
    expect(
      sendMessageSchema.parse({
        sessionKey: "`chat:direct:asuna-ichinose`",
        text: "hi",
      }).sessionKey,
    ).toBe("chat:direct:asuna-ichinose");
  });

  it("offers one string and an address, both required", () => {
    const schema = z.toJSONSchema(sendMessageSchema) as {
      properties: Record<string, { type?: string }>;
      required: string[];
    };
    expect(schema.properties.text?.type).toBe("string");
    expect(schema.properties.sessionKey?.type).toBe("string");
    expect(schema.required).toEqual(["sessionKey", "text"]);
  });
});

describe("spokenWords", () => {
  it("leaves stage directions out of what a voice message says", () => {
    expect(spokenWords("*fast footsteps on the floor* I'm at the door!!")).toBe(
      "I'm at the door!!",
    );
    expect(spokenWords("I'm literally... *gasp*... sprinting")).toBe(
      "I'm literally... sprinting",
    );
    expect(spokenWords("wait *pants* i'm here")).toBe("wait i'm here");
    expect(spokenWords("Okay. *Waves* See you")).toBe("Okay. See you");
    expect(spokenWords("*sighs*")).toBe("");
    expect(spokenWords("so *hums* yeah *giggling* no")).toBe("so yeah no");
    expect(spokenWords("wait *breathy voice* hi")).toBe("wait hi");
    expect(spokenWords("*ため息* 会いたい")).toBe("会いたい");
  });

  it("leaves emoji out, and nothing else", () => {
    expect(spokenWords("Go go Hanae-chan!! 🌸🚀")).toBe("Go go Hanae-chan!!");
    expect(spokenWords("💖 so 👩🏽‍💻 busy ❤️, bye 🇯🇵 👍🏿!")).toBe("so busy, bye!");
    expect(spokenWords("room 1️⃣ 🕵️‍♀️")).toBe("room 1");
    const kept = "がんばって、先輩♪ 漢字も☆ カ\u3099 ♡ ★";
    expect(spokenWords(kept)).toBe(kept);
    expect(spokenWords("🌸🚀 ✨")).toBe("");
    expect(spokenWords("*waves* 👋")).toBe("");
    // A row too long to try in every way.
    expect(spokenWords(`${"👍🏻".repeat(900)}hello 👍🏻!`)).toBe("hello!");
  });

  it("keeps a stressed word without its asterisks", () => {
    expect(spokenWords("I *really* mean it")).toBe("I really mean it");
    expect(spokenWords("**so** tired")).toBe("so tired");
    expect(spokenWords("I am *human* too, and *humble*")).toBe(
      "I am human too, and humble",
    );
    expect(spokenWords("*本当に* 会いたい")).toBe("本当に 会いたい");
  });
});

describe("written", () => {
  it("takes a bubble wholly inside asterisks as an action, in person", () => {
    expect(written("*sets the bag down*")).toEqual({
      text: "sets the bag down",
      type: "action",
    });
    expect(written("  *waves*\n")).toEqual({ text: "waves", type: "action" });
    // The item is the action, whatever is inside it.
    expect(written('*renames the chat to "*cool*"*')).toEqual({
      text: 'renames the chat to "*cool*"',
      type: "action",
    });
    // By text nothing is done: it is sent as typed.
    expect(written("*sighs*", [], false)).toEqual({ text: "*sighs*" });
  });

  it("takes a face tag opening a bubble as its face, and never says it", () => {
    const moods = ["annoyed", "wide-eyed"];
    expect(written("[face=annoyed] I said no.", moods)).toEqual({
      text: "I said no.",
      face: "annoyed",
    });
    expect(written("[face=wide_eyed] *steps back*", moods)).toEqual({
      text: "steps back",
      type: "action",
      face: "wide-eyed",
    });
    // Someone else's mood: nothing to show, and still not said.
    expect(written("[face=smug] Fine.", moods)).toEqual({ text: "Fine." });
  });

  it("takes a bubble that is only a sticker tag as a sticker", () => {
    expect(written("[sticker=maid-happy]")).toEqual({ sticker: "maid-happy" });
    expect(written("[sticker=maid_happy]")).toEqual({ sticker: "maid-happy" });
  });

  it("keeps anything else as speech, as typed", () => {
    for (const text of [
      "I *really* mean it.",
      "*waves* Hey!",
      "Rule three? *tucks the pouch tighter*",
      "**No.**",
      "*",
      "(annoyed) I said no.",
      "I said [face=annoyed] no.",
      "lol [sticker=laughing]",
      "[face=annoyed]",
      "[type=action] waves",
    ])
      expect(written(text, ["annoyed"])).toEqual({ text });
  });

  it("reads back what characters are shown", () => {
    const action = { text: "sets the bag down", type: "action" } as const;
    expect(written(readAs(action))).toEqual(action);
    expect(readAs({ text: "Hi." })).toBe("Hi.");
    const heard = heardAs({
      ...action,
      face: { name: "calm", seen: "[face=calm]" },
    });
    expect(heard).toBe("[face=calm] *sets the bag down*");
    expect(written(heard, ["calm"])).toEqual({ ...action, face: "calm" });
    const sticker = readAs({
      text: "Alice, laughing",
      type: "sticker",
      sticker: { name: "laughing", v: "abc" },
    });
    expect(sticker).toBe("[sticker=laughing]");
    expect(written(sticker)).toEqual({ sticker: "laughing" });
  });

  it("takes a texted line that opens with how it sounds as a voice message, and reads it back the same", () => {
    const voice = {
      text: "Good night, Sensei.",
      type: "voice",
      voice: { sound: "sleepy" },
    } as const;
    expect(written("[voice=sleepy] Good night, Sensei.", [], false)).toEqual(
      voice,
    );
    expect(readAs(voice)).toBe("[voice=sleepy] Good night, Sensei.");
    expect(heardAs(voice)).toBe(readAs(voice));
    const plain = { text: "Hey.", type: "voice", voice: {} } as const;
    expect(written(readAs(plain), [], false)).toEqual(plain);
    // No longer than a voice takes as its mood.
    expect(written(`[voice=${"so ".repeat(30)}] Hi`, [], false)).toMatchObject({
      voice: { sound: expect.stringMatching(/^.{1,40}$/) },
    });
  });
});

describe("withoutSpeakerTag", () => {
  const speakers = ["sensei", "Sensei", "momoi-saiba", "Momoi Saiba"];
  it("drops a chat member's name or id opening a line", () => {
    expect(
      withoutSpeakerTag("[sensei] The claw loot receipts!", speakers),
    ).toBe("The claw loot receipts!");
    expect(withoutSpeakerTag("[Momoi Saiba] hi", speakers)).toBe("hi");
    expect(withoutSpeakerTag("[you] I left right after", speakers)).toBe(
      "I left right after",
    );
    expect(
      withoutSpeakerTag("[momoi-saiba (you)] Say where Midori is", speakers),
    ).toBe("Say where Midori is");
    expect(withoutSpeakerTag("[sensei 11:32] ok!", speakers)).toBe("ok!");
    expect(
      withoutSpeakerTag(
        "[momoi-saiba (you) Tue 2026-12-29 07:35] ok",
        speakers,
      ),
    ).toBe("ok");
  });
  it("keeps any other bracket, and a tag alone", () => {
    for (const line of [
      "[dont tell mido i said that part]",
      "[taps the screen twice] ok",
      "[face=smug] fine",
      "[sensei]",
      "hey [sensei] there",
      "[midori-saiba] not in this chat",
      "[18:30 sharp] see you",
    ])
      expect(withoutSpeakerTag(line, speakers)).toBe(line);
  });
});
