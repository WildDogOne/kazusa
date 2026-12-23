import { describe, expect, it } from "vitest";
import { ledgerRenderer } from "./context-engine.ts";
import { formatAgo, formatClock, formatDayFrom } from "./format.ts";

const NOW = Date.parse("2026-11-21T14:00:00.000Z");
const MIN = 60_000;

describe("times as a chat app shows them", () => {
  it("says how long ago, then the day", () => {
    expect(formatAgo(NOW - 30_000, NOW)).toBe("just now");
    expect(formatAgo(NOW - 12 * MIN, NOW)).toBe("12 min ago");
    expect(formatAgo(NOW - 3 * 60 * MIN, NOW)).toBe("3 h ago");
    expect(formatAgo(NOW - 20 * 60 * MIN, NOW)).toBe("yesterday");
    expect(formatAgo(NOW - 3 * 24 * 60 * MIN, NOW)).toBe("Wed 2026-11-18");
  });

  it("counts a day from today's", () => {
    expect(formatDayFrom("2026-11-21", NOW)).toBe("today");
    expect(formatDayFrom("2026-11-22", NOW)).toBe("tomorrow");
    expect(formatDayFrom("2026-11-20", NOW)).toBe("yesterday");
    expect(formatDayFrom("2026-11-25", NOW)).toBe("in 4 days");
    expect(formatDayFrom("2026-11-18", NOW)).toBe("3 days ago");
  });

  it("gives a clock time, with the day only when it isn't today", () => {
    expect(formatClock(NOW + 30 * MIN, NOW)).toBe("14:30");
    expect(formatClock(NOW + 11 * 60 * MIN, NOW)).toBe("Sun 2026-11-22 01:00");
  });

  it("times a chat's first line and lines after 15 quiet minutes only", () => {
    const render = ledgerRenderer(
      (section) =>
        ({
          "records-day": "# {date}",
          "records-chat": "### {chat}",
          record: "[{who} {time}] {text}",
          "record-same-minute": "[{who}] {text}",
          "record-seen": "[{time}] {text}",
          "record-you": "{id} (you)",
          "record-unknown": "unknown",
        })[section] ?? "",
    );
    const line = (text: string, at: number) => ({
      sessionKey: "agent:alice:chat:direct:bob",
      timestamp: at,
      text,
      sender: "bob",
    });
    expect(
      render([
        line("Hi", NOW),
        line("You there?", NOW + 4 * MIN),
        line("Back now", NOW + 30 * MIN),
      ]).split("\n"),
    ).toEqual([
      "### chat:direct:bob",
      "# Sat 2026-11-21",
      "[bob 14:00] Hi",
      "[bob] You there?",
      "[bob 14:30] Back now",
    ]);
  });
});
