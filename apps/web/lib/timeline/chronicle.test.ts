import type { JournalEvent } from "@kazusa/client";
import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import {
  buildChronicle,
  DEFAULT_TIMELINE_KINDS,
  effectiveTimelineKinds,
  HIGHLIGHT_KINDS,
  KIND_KEY,
  kindsForPreset,
  matchesEventQuery,
  presetOfKinds,
  timelineKindsParam,
  type EventNameLookup,
} from "./chronicle";
import { HOUR, MINUTE } from "@/lib/time/sim";

const DAY_0 = Date.UTC(2026, 10, 24, 0, 0);
const DAY_1 = Date.UTC(2026, 10, 25, 0, 0);

const events: JournalEvent[] = [
  {
    id: "7",
    seq: 7,
    simTime: DAY_1 + 19 * HOUR + 15 * MINUTE, // Evening
    kind: "location.noticed",
    actors: ["airi"],
    payload: {
      subjects: ["natsu"],
      placeId: "cafe",
      moment: "arrive",
      word: "spotted",
      probability: 0.8,
      roll: 0.25,
      source: "test",
    },
  },
  {
    id: "6",
    seq: 6,
    simTime: DAY_1 + 14 * HOUR, // Afternoon
    kind: "task.started",
    actors: ["airi"],
    payload: {
      taskId: "t1",
      type: "eating",
      description: "Having parfaits",
      duration: 45,
      endAt: DAY_1 + 14 * HOUR + 45 * MINUTE,
      where: "cafe",
      monologue: "Sugar fixes everything.",
    },
  },
  {
    id: "5",
    seq: 5,
    simTime: DAY_1 + 10 * HOUR, // Morning
    kind: "task.started",
    actors: ["airi"],
    payload: {
      taskId: "t3",
      type: "studying",
      description: "Reviewing math",
      duration: 30,
      endAt: DAY_1 + 10 * HOUR + 30 * MINUTE,
      where: "library",
    },
  },
  {
    id: "4",
    seq: 4,
    simTime: DAY_1 + 9 * HOUR, // Morning
    kind: "task.started",
    actors: ["natsu"],
    payload: {
      taskId: "t2",
      type: "studying",
      description: "Reading philosophy",
      duration: 60,
      endAt: DAY_1 + 10 * HOUR,
      where: "library",
    },
  },
  {
    id: "3",
    seq: 3,
    simTime: DAY_0 + 23 * HOUR, // Night (23:00)
    kind: "memory.consolidated",
    actors: ["airi"],
    payload: {
      runId: "r1",
      from: DAY_0,
      to: DAY_0 + 23 * HOUR,
      pages: ["natsu", "cafe"],
      newPages: ["cafe"],
      notes: 2,
      dream: "A giant strawberry cake on the rooftop.",
    },
  },
  {
    id: "2",
    seq: 2,
    simTime: DAY_0 + 10 * HOUR, // Morning
    kind: "clock.changed",
    actors: [],
    payload: { speed: 10 },
  },
];

const tTimeline = createTranslator({
  locale: "en",
  messages: en,
  namespace: "timeline",
});

const names: EventNameLookup = {
  characterName: (id) =>
    ({ airi: "Airi Kurimura", natsu: "Natsu Yutori" })[id] ?? id,
  placeName: (id) =>
    ({ cafe: "Sweet Cafe", library: "Central Library" })[id] ?? id,
  chatTitle: (id) => id,
  kindLabel: (kind) => tTimeline(`kinds.${KIND_KEY[kind]}`),
  clockTerms: [tTimeline("search.clock"), tTimeline("search.speed")],
};

describe("chronicle helpers", () => {
  it("keeps a row the same row as new messages join it", () => {
    const message = (seq: number, chatId: string): JournalEvent => ({
      id: String(seq),
      seq,
      simTime: DAY_1 + 9 * HOUR + seq * MINUTE,
      kind: "message.sent",
      actors: ["natsu", "airi"],
      chatId,
      payload: {
        messageId: `m${seq}`,
        sequence: seq,
        senderId: "natsu",
        preview: "Hi",
      },
    });
    const older = [message(2, "huddle:a"), message(1, "huddle:a")];
    const keyOf = (
      events: readonly JournalEvent[],
      following?: ReadonlySet<string>,
    ) => buildChronicle(events, following).at(-1)?.key;
    // Heard, from another chat; and a burst, in the same one.
    const airi = new Set(["airi"]);
    expect(keyOf([message(3, "huddle:b"), ...older], airi)).toBe(
      keyOf(older, airi),
    );
    expect(keyOf([message(3, "huddle:a"), ...older])).toBe(keyOf(older));
  });

  it("groups by day and phase and collapses consecutive quiet task bursts", () => {
    const rows = buildChronicle(events);
    expect(
      rows.map((r) =>
        r.type === "day"
          ? `day:${r.count}`
          : r.type === "phase"
            ? `phase:${r.phase}`
            : r.type === "burst"
              ? `burst:${r.label}:${r.events.length}`
              : r.type === "heard"
                ? `heard:${r.events.length}`
                : `event:${r.event.seq}`,
      ),
    ).toEqual([
      "day:4",
      "phase:Evening",
      "event:7",
      "phase:Afternoon",
      "event:6",
      "phase:Morning",
      "burst:studying:2",
      "day:2",
      "phase:Night",
      "event:3",
      "phase:Morning",
      "event:2",
    ]);
  });

  it("matches search queries against resolved names, monologues, dreams, and places", () => {
    expect(matchesEventQuery(events[0], "spotted", names)).toBe(true);
    expect(matchesEventQuery(events[0], "sweet cafe", names)).toBe(true);
    expect(matchesEventQuery(events[1], "sugar", names)).toBe(true);
    expect(matchesEventQuery(events[4], "strawberry", names)).toBe(true);
    expect(matchesEventQuery(events[3], "natsu", names)).toBe(true);
    expect(matchesEventQuery(events[3], "parfaits", names)).toBe(false);
  });

  it("maps presets and defaults cleanly for tl.kinds", () => {
    expect(effectiveTimelineKinds([])).toEqual(DEFAULT_TIMELINE_KINDS);
    expect(DEFAULT_TIMELINE_KINDS).toEqual(
      expect.arrayContaining(["message.spoken", "message.texted"]),
    );
    expect(DEFAULT_TIMELINE_KINDS).toContain("attention.decided");
    expect(DEFAULT_TIMELINE_KINDS).not.toContain("clock.changed");
    expect(DEFAULT_TIMELINE_KINDS).not.toContain("location.noticed");
    expect(DEFAULT_TIMELINE_KINDS).not.toContain("task.stopped");
    expect(kindsForPreset("highlights")).toEqual([
      "task.started",
      "task.delayed",
      "memory.consolidated",
    ]);
    expect(timelineKindsParam(DEFAULT_TIMELINE_KINDS)).toBeNull();
    expect(presetOfKinds(HIGHLIGHT_KINDS)).toBe("highlights");
    expect(presetOfKinds(DEFAULT_TIMELINE_KINDS)).toBe("activity");
    expect(presetOfKinds(kindsForPreset("everything"))).toBe("everything");
    expect(presetOfKinds(["message.spoken"])).toBe("spoken");
    expect(presetOfKinds(["message.texted"])).toBe("texted");
    expect(presetOfKinds(["message.spoken", "message.texted"])).toBeNull();
    expect(presetOfKinds(["task.started"])).toBeNull();
  });
});
