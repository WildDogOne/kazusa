import { describe, expect, it } from "vitest";
import type { StateStore } from "../state.ts";
import {
  claimedSend,
  unsaidSpeech,
  endedOnTypedCall,
  keepNote,
  noteOf,
  notesOf,
  notesWithin,
  type ActivityNotes,
} from "./notes.ts";

function memoryStore(): StateStore<ActivityNotes> {
  const values = new Map<string, ActivityNotes>();
  return {
    lookup: async (key) => values.get(key),
    register: async (key, value) => {
      values.set(key, value);
    },
    entries: async () =>
      [...values].map(([key, value]) => ({ key, value, createdAt: 0 })),
  };
}

describe("turn notes", () => {
  it("is the run's last text, without NO_REPLY", () => {
    expect(
      noteOf([
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "Let me answer." },
            { type: "toolCall" },
          ],
        },
        {
          role: "assistant",
          content: [
            { type: "text", text: " Haruka owes me a soda now.\nNO_REPLY" },
          ],
        },
      ]),
    ).toBe("Haruka owes me a soda now.");
    expect(
      noteOf([{ role: "assistant", content: "NO_REPLY" }]),
    ).toBeUndefined();
    expect(
      noteOf([{ role: "assistant", content: '"NO_REPLY"' }]),
    ).toBeUndefined();
    expect(noteOf([{ role: "user", content: "hi" }])).toBeUndefined();
    expect(
      noteOf([{ role: "assistant", content: "x".repeat(900) }]),
    ).toHaveLength(400);
  });

  it("is no note when it is speech written out instead of said", () => {
    const ended = (text: string) => [{ role: "assistant", content: text }];
    for (const text of [
      '[face=annoyed] *sighs* "Fine, I\'ll do it."',
      "`speak` [face=cheerful] There you are!!",
      'call:speak{messages:[<|"|>Hello<|"|>]}',
      'speak({"messages": ["Hi!"]})',
      'start_task({"type": "eating", "duration": 30})',
      'delay_task({"minutesLeft": 10})',
      '{"delay_task": {"minutesLeft": 10}}',
      "<turn|>",
      "[sticker=happy]",
    ]) {
      expect(noteOf(ended(text))).toBeUndefined();
      // A task typed out is no speech to hand back; only logged.
      const task = /\b(?:start_task|delay_task)\b/.test(text);
      expect(unsaidSpeech(ended(text)) !== undefined).toBe(!task);
      expect(endedOnTypedCall(ended(text))).toBe(true);
    }
    for (const text of [
      "Told Haruka I'd speak to the president (tomorrow).",
      "Sensei said the speech went well.",
    ]) {
      expect(noteOf(ended(text))).toBe(text);
      expect(unsaidSpeech(ended(text))).toBeUndefined();
      expect(endedOnTypedCall(ended(text))).toBe(false);
    }
  });

  it("is unsaid speech even when NO_REPLY follows it", () => {
    const ended = (text: string) => [{ role: "assistant", content: text }];
    expect(
      unsaidSpeech(
        ended(
          "[face=happy] Waaah! A star stamp! ☆ Thank you, Sensei! ♪ NO_REPLY",
        ),
      ),
    ).toBe("[face=happy] Waaah! A star stamp! ☆ Thank you, Sensei! ♪");
    expect(unsaidSpeech(ended("[face=sleepy] *yawn* Finally..."))).toBe(
      "[face=sleepy] *yawn* Finally...",
    );
    expect(unsaidSpeech(ended("NO_REPLY"))).toBeUndefined();
    expect(
      unsaidSpeech(ended("Haruka owes me a soda.\nNO_REPLY")),
    ).toBeUndefined();
  });

  it("is no unsaid speech when it repeats what the run said", () => {
    const run = (said: string, closing: string, before: unknown[] = []) => [
      ...before,
      { role: "user", content: "Nonomi-san?" },
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "c1",
            name: "speak",
            arguments: { text: said, to: ["nonomi-izayoi"] },
          },
        ],
      },
      { role: "toolResult", content: "said" },
      { role: "assistant", content: closing },
    ];
    const line =
      "[face=cheerful] *flips a digital file over with a flourish* Well, Nonomi-san! Shall we make some progress on these memos? ♩";
    // Live: Arona's closing text echoed her speak, and was said twice.
    expect(unsaidSpeech(run(line, `${line} NO_REPLY`))).toBeUndefined();
    expect(
      unsaidSpeech(
        run(
          line,
          'speak{text:<|"|>' +
            line +
            '<|"|>,to:[<|"|>nonomi-izayoi<|"|>]} NO_REPLY',
        ),
      ),
    ).toBeUndefined();
    // Something new written out is still handed back.
    const other =
      "[face=happy] *waves* See you at lunch, Sensei! Don't skip it this time!";
    expect(unsaidSpeech(run(line, other))).toBe(other);
    // Only this run's speech counts: what an earlier run said doesn't.
    expect(
      unsaidSpeech([
        {
          role: "assistant",
          content: [
            { type: "toolCall", name: "speak", arguments: { text: other } },
          ],
        },
        { role: "user", content: "Arona?" },
        { role: "assistant", content: other },
      ]),
    ).toBe(other);
  });

  it("keeps the current activity's notes, a retried run replacing its own", async () => {
    const store = memoryStore();
    await keepNote(store, "alice", "t1", { runId: "r1", at: 1, text: "one" });
    await keepNote(store, "alice", "t1", { runId: "r2", at: 2, text: "two" });
    await keepNote(store, "alice", "t1", {
      runId: "r2",
      at: 3,
      text: "two again",
    });
    expect((await notesOf(store, "alice", "t1")).map((n) => n.text)).toEqual([
      "one",
      "two again",
    ]);
    // A new activity starts its own; the old notes went with its log row.
    await keepNote(store, "alice", "t2", { runId: "r3", at: 4, text: "three" });
    expect(await notesOf(store, "alice", "t1")).toEqual([]);
    expect((await notesOf(store, "alice", "t2")).map((n) => n.text)).toEqual([
      "three",
    ]);
  });

  it("shows the first note and the newest that fit", () => {
    const notes = ["a", "b", "c", "d", "e"].map((text) => ({ text }));
    expect(notesWithin(notes, 3, () => 1).map((n) => n.text)).toEqual([
      "a",
      "d",
      "e",
    ]);
    expect(notesWithin(notes, 10, () => 1)).toEqual(notes);
    expect(notesWithin(notes, 0, () => 1)).toEqual([]);
  });
});

describe("claimedSend", () => {
  const turn = (...calls: { name: string; text?: string }[]) => [
    { role: "user", content: "earlier" },
    {
      role: "assistant",
      content: [
        { type: "toolCall", name: "send_message", arguments: { text: "old" } },
      ],
    },
    { role: "user", content: "Yep the abydos grils should be in the loop" },
    {
      role: "assistant",
      content: calls.map(({ name, text }) => ({
        type: "toolCall",
        name,
        arguments: text === undefined ? {} : { text },
      })),
    },
  ];

  it("catches word said or acted out as sent, live and otherwise", () => {
    for (const text of [
      "[face=cheerful] Understood! Leaving it to me! ✧\n\n*I press the icon, sending the data burst toward Abydos*\n\nThere! Sent! ♩",
      "The Abydos Foreclosure Task Force! I sent the transmission to the whole group so the girls can get ready. ♩",
      "Okay, I'll send the official confirmation to the Task Force right now.",
      "Don't worry, I've already let them know!",
      "*texts Hoshino under the table*",
      "...Done. The bypass is active. Sending the direct DM to the Abydos Principal now.",
      "[face=neutral] Report. The message has been dispatched. We will have to wait for a confirmation receipt.",
      "Report. Yes. The transmission was successfully routed to the Task Force's primary receiving terminal. ♩",
    ])
      expect(claimedSend(turn({ name: "speak", text }))).toBe(text);
  });

  it("leaves talk that sends nothing, and a run that did send", () => {
    for (const text of [
      "Sensei sent me to fetch the files.",
      "Did you send it yet?",
      "Morning! The mail is already piling up.",
      "*waves at Kei*",
      "The drones were sent out at dawn, Sensei.",
      "Is there a direct line to the Principal?",
    ])
      expect(claimedSend(turn({ name: "speak", text }))).toBeUndefined();
    expect(
      claimedSend(
        turn(
          { name: "speak", text: "I'll text Hoshino now." },
          { name: "send_message", text: "Fuel's on the way!" },
        ),
      ),
    ).toBeUndefined();
    // A send before the latest prompt doesn't count for this one.
    expect(
      claimedSend(turn({ name: "speak", text: "There! Sent!" })),
    ).toBeDefined();
  });
});
