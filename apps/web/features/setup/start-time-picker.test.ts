import { describe, expect, it } from "vitest";
import { startNow } from "./start-time-picker";

describe("startNow", () => {
  const now = new Date(2028, 1, 29, 9, 5);

  it("is the player's own date and time", () => {
    expect(startNow(undefined, now)).toBe("2028-02-29T09:05");
  });

  it("takes the creator's date, never the time", () => {
    expect(startNow("2031-04-08", now)).toBe("2031-04-08T09:05");
  });

  it("takes the creator's year alone, on a day it has", () => {
    expect(startNow("2032", now)).toBe("2032-02-29T09:05");
    expect(startNow("2031", now)).toBe("2031-02-28T09:05");
    expect(startNow("1200", now)).toBe("1200-02-29T09:05");
    expect(startNow("0096", now)).toBe("0096-02-29T09:05");
    expect(startNow("0097", now)).toBe("0097-02-28T09:05");
  });
});
