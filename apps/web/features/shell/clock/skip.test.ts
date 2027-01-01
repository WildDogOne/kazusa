import type { CharacterStatus, CharacterSummary } from "@kazusa/client";
import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import { HOUR, MINUTE } from "@/lib/time/sim";
import en from "@/messages/en.json";
import {
  formatSkipDuration,
  formatSpeedCaution,
  formatSpeedLine,
  isLargeSkip,
  landingOf,
  minutesTo,
  nextEvent,
  wakersBetween,
} from "./skip";

const t = createTranslator({
  locale: "en",
  messages: en,
  namespace: "shell.clock",
});

const NOON = Date.UTC(2026, 10, 20, 12, 0);

const person = (id: string): CharacterSummary =>
  ({ id, name: id.toUpperCase(), kind: "agent" }) as CharacterSummary;

const busy = (
  endAt: number,
  extra: Partial<CharacterStatus> = {},
): CharacterStatus => ({
  brain: "idle",
  composingIn: [],
  queued: 0,
  onstage: true,
  task: {
    id: "t",
    type: "work",
    description: "Paperwork",
    startedAt: NOON - HOUR,
    endAt,
  },
  ...extra,
});

describe("skipping ahead", () => {
  const cast = ["hina", "aru", "iori", "mika"].map(person);
  const statuses = new Map<string, CharacterStatus>([
    ["hina", busy(NOON + 30 * MINUTE)],
    ["aru", busy(NOON + 2 * HOUR)],
    // Played by someone: their plans are the player's, nobody wakes.
    ["iori", busy(NOON + 10 * MINUTE, { playedBy: "user:me" })],
    // Offstage: not simulated at all.
    ["mika", busy(NOON + 5 * MINUTE, { onstage: false })],
  ]);

  it("wakes only onstage characters thinking for themselves, soonest first", () => {
    expect(
      wakersBetween(cast, statuses, NOON, NOON + 3 * HOUR).map((w) => w.id),
    ).toEqual(["hina", "aru"]);
    expect(wakersBetween(cast, statuses, NOON, NOON + 20 * MINUTE)).toEqual([]);
  });

  it("never waits for an activity with no end", () => {
    const { endAt: _, ...task } = busy(0).task!;
    const endless = new Map([["hina", { ...busy(0), task }]]);
    expect(wakersBetween(cast, endless, NOON, NOON + 3 * HOUR)).toEqual([]);
    expect(nextEvent(cast, endless, NOON)).toBeUndefined();
  });

  it("lands just after the next plan ends", () => {
    const next = nextEvent(cast, statuses, NOON);
    expect(next?.id).toBe("hina");
    expect(landingOf({ by: "next" }, NOON, next)).toBe(NOON + 31 * MINUTE);
    expect(landingOf({ by: "next" }, NOON, undefined)).toBeUndefined();
  });

  it("lands at a time of day, tomorrow once it's past", () => {
    expect(landingOf({ by: "time", time: "18:30" }, NOON, undefined)).toBe(
      NOON + 6.5 * HOUR,
    );
    expect(landingOf({ by: "time", time: "09:00" }, NOON, undefined)).toBe(
      NOON + 21 * HOUR,
    );
    expect(landingOf({ by: "time", time: "12:00" }, NOON, undefined)).toBe(
      NOON + 24 * HOUR,
    );
    // Before 1970, sim time is negative.
    const longAgo = Date.parse("1200-05-20T12:00Z");
    expect(landingOf({ by: "time", time: "18:30" }, longAgo, undefined)).toBe(
      longAgo + 6.5 * HOUR,
    );
  });

  it("counts whole minutes and says them short", () => {
    expect(minutesTo(NOON + 90_500, NOON)).toBe(2);
    expect(formatSkipDuration(45, t)).toBe("45 min");
    expect(formatSkipDuration(60, t)).toBe("1 hour");
    expect(formatSkipDuration(150, t)).toBe("2 h 30 min");
  });

  it("asks first when it's long or wakes many", () => {
    expect(isLargeSkip(60, 2)).toBe(false);
    expect(isLargeSkip(180, 0)).toBe(true);
    expect(isLargeSkip(15, 5)).toBe(true);
  });
});

describe("speeds in plain words", () => {
  it("says how long an hour takes", () => {
    expect(formatSpeedLine(0, t)).toMatch(/stands still/);
    expect(formatSpeedLine(1, t)).toMatch(/an hour here takes an hour/);
    expect(formatSpeedLine(10, t)).toBe("An hour here takes 6 minutes.");
    expect(formatSpeedLine(60, t)).toBe("An hour here takes 1 minute.");
  });

  it("warns that thinking takes their time at high speeds", () => {
    expect(formatSpeedCaution(5, t)).toBeNull();
    expect(formatSpeedCaution(60, t)).toMatch(/30 minutes of their day/);
  });
});
