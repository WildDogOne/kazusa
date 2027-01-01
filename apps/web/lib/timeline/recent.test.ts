import type { JournalEvent } from "@kazusa/client";
import { createTranslator } from "use-intl";
import { expect, it } from "vitest";
import { andList } from "@/lib/format";
import { formatSimTime } from "@/lib/time/sim";
import en from "@/messages/en.json";
import {
  RECENT_KINDS,
  recentEventText,
  type RecentMessageKey,
  type RecentTextOptions,
} from "./recent";

const tTimeline = createTranslator({
  locale: "en",
  messages: en,
  namespace: "timeline",
});

const options: RecentTextOptions = {
  t: (key: RecentMessageKey, values?: Record<string, string | number>) =>
    tTimeline(key, values),
  formatTime: formatSimTime,
  formatList: (items) => andList(items, "en"),
};

const names = {
  characterName: (id: string) => id,
  placeName: (id: string) => id,
};
const base = { id: "1", seq: 1, simTime: 0, actors: ["Alice"] };

it("includes attention decisions without filling Recent with sent messages or dreams", () => {
  expect(RECENT_KINDS).toContain("attention.decided");
  expect(RECENT_KINDS).not.toContain("message.sent");
  expect(RECENT_KINDS).not.toContain("memory.consolidated");
});

it("counts every message in ignored bursts", () => {
  const event: JournalEvent = {
    ...base,
    kind: "attention.decided",
    payload: {
      outcome: "ignored",
      lines: [
        {
          sender: "Bob",
          chatId: "direct:one",
          messageId: "1",
          excerpt: "Hello",
          count: 3,
        },
        {
          sender: "Eve",
          chatId: "direct:two",
          messageId: "2",
          excerpt: "Anyone there?",
        },
      ],
    },
  };
  expect(recentEventText(event, names, options)).toEqual({
    title: "Ignored 4 messages",
    detail: "Bob: “Hello”\nEve: “Anyone there?”",
  });
});

it("distinguishes deferring a message from ignoring it", () => {
  const event: JournalEvent = {
    ...base,
    kind: "attention.decided",
    payload: {
      outcome: "deferred",
      lines: [
        {
          sender: "Bob",
          chatId: "direct:one",
          messageId: "1",
          excerpt: "Lunch?",
        },
      ],
      activity: {
        type: "studying",
        description: "Finishing class",
        endAt: Date.UTC(2026, 10, 28, 12),
      },
    },
  };
  expect(recentEventText(event, names, options)).toEqual({
    title: "Deferred a message",
    detail: "Bob: “Lunch?”\nUntil 12:00 · Finishing class",
  });
});

it("does not label stopping a conversation as ignoring a message", () => {
  expect(
    recentEventText(
      {
        ...base,
        kind: "attention.decided",
        payload: { lines: [], tunedOut: "huddle:one" },
      },
      names,
      options,
    ).title,
  ).toBe("Stopped following a conversation");
});

it("describes crossing paths between named places", () => {
  expect(
    recentEventText(
      {
        ...base,
        kind: "location.noticed",
        payload: {
          subjects: ["Bob"],
          placeId: "Cafe",
          between: "Library",
          moment: "meet",
          word: "spotted",
          probability: 1,
          roll: 0,
          source: "test",
        },
      },
      names,
      options,
    ),
  ).toEqual({ title: "Passed Bob", detail: "Between Cafe and Library" });
});
