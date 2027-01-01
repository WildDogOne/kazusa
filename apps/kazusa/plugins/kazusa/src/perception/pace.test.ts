import { expect, it } from "vitest";
import { slowedUntil } from "./pace.ts";

const HOUR = 3_600_000;

it("lets a slowed character sleep on, also to the first moment of 1970", () => {
  // Before 1970, sim time is negative, and 0 is a time like any other.
  for (const wakesAt of [0, Date.parse("1200-05-20T07:00Z")]) {
    const next = slowedUntil(
      { playerAt: wakesAt - 40 * HOUR, turnAt: wakesAt - 8 * HOUR },
      { slowAfterHours: 6, slowTurnMinutes: 90, minActivityMinutes: 10 },
      { type: "sleeping", endAt: new Date(wakesAt).toISOString() },
      wakesAt - 7 * HOUR,
    );
    expect(next).toBe(wakesAt);
  }
});
