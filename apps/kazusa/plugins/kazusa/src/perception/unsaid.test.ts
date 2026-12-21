import { describe, expect, it } from "vitest";
import { noteUnsaid, settledUnsaid, takeUnsaid } from "./unsaid.ts";

describe("unsaid speech", () => {
  it("hands back what a run wrote out, once", () => {
    expect(noteUnsaid("u1", "[face=happy] Hi!")).toBe(true);
    expect(takeUnsaid("u1")).toBe("[face=happy] Hi!");
    expect(takeUnsaid("u1")).toBeUndefined();
  });

  it("gives a slip one second chance, not a loop", () => {
    expect(noteUnsaid("u2", "one")).toBe(true);
    expect(takeUnsaid("u2")).toBe("one");
    // The second chance slipped too: let go.
    expect(noteUnsaid("u2", "two")).toBe(false);
    expect(takeUnsaid("u2")).toBeUndefined();
    // The next slip is a fresh one.
    expect(noteUnsaid("u2", "three")).toBe(true);
    expect(takeUnsaid("u2")).toBe("three");
  });

  it("starts over once a turn ends on nothing unsaid", () => {
    expect(noteUnsaid("u3", "one")).toBe(true);
    expect(takeUnsaid("u3")).toBe("one");
    settledUnsaid("u3");
    expect(noteUnsaid("u3", "two")).toBe(true);
  });

  it("hands nothing back when the host's retry of a run said it after all", () => {
    expect(noteUnsaid("u5", "slipped")).toBe(true);
    settledUnsaid("u5");
    expect(takeUnsaid("u5")).toBeUndefined();
  });

  it("keeps the last attempt of a run the host retried", () => {
    expect(noteUnsaid("u4", "first try")).toBe(true);
    expect(noteUnsaid("u4", "second try")).toBe(true);
    expect(takeUnsaid("u4")).toBe("second try");
  });
});
