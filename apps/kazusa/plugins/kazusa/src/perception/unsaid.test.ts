import { describe, expect, it } from "vitest";
import {
  forgetClaimed,
  noteClaimed,
  takeClaimed,
  forgetUnsaid,
  noteUnsaid,
  settledUnsaid,
  takeUnsaid,
} from "./unsaid.ts";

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

  it("lets the second chance go on every attempt the host makes of it", () => {
    expect(noteUnsaid("u6", "one")).toBe(true);
    expect(takeUnsaid("u6")).toBe("one");
    expect(noteUnsaid("u6", "attempt 1")).toBe(false);
    expect(noteUnsaid("u6", "attempt 2")).toBe(false);
    settledUnsaid("u6");
    expect(noteUnsaid("u6", "attempt 3")).toBe(false);
    expect(takeUnsaid("u6")).toBeUndefined();
    expect(noteUnsaid("u6", "next run")).toBe(true);
  });

  it("starts over once the second chance ends on nothing unsaid", () => {
    expect(noteUnsaid("u3", "one")).toBe(true);
    expect(takeUnsaid("u3")).toBe("one");
    settledUnsaid("u3");
    expect(takeUnsaid("u3")).toBeUndefined();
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

  it("leaves the next slip its chance when the hand-back is forgotten", () => {
    expect(noteUnsaid("u7", "one")).toBe(true);
    expect(takeUnsaid("u7")).toBe("one");
    forgetUnsaid("u7");
    expect(noteUnsaid("u7", "two")).toBe(true);
  });
});

describe("claimed sends", () => {
  it("hands back once, apart from speech never said", () => {
    expect(noteUnsaid("c1", "unsaid")).toBe(true);
    expect(noteClaimed("c1", "There! Sent!")).toBe(true);
    expect(takeClaimed("c1")).toBe("There! Sent!");
    expect(takeUnsaid("c1")).toBe("unsaid");
    // The second chance claimed it again: let go, not a loop.
    expect(noteClaimed("c1", "Sent!")).toBe(false);
    expect(takeClaimed("c1")).toBeUndefined();
    forgetClaimed("c1");
    expect(noteClaimed("c1", "Sent!")).toBe(true);
    forgetClaimed("c1");
    forgetUnsaid("c1");
  });
});
