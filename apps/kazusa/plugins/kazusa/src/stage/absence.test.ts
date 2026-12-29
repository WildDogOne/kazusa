import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AWAY_MS, createAbsence } from "./absence.ts";

beforeEach(() => {
  vi.useFakeTimers();
  delete (globalThis as Record<symbol, unknown>)[
    Symbol.for("kazusa.stage.absence")
  ];
});
afterEach(() => vi.useRealTimers());

it("gives someone up once every page of theirs has been closed a while", () => {
  const left = vi.fn();
  const absence = createAbsence(left);
  const phone = absence.here("user:ichika");
  const laptop = absence.here("user:ichika");
  phone();
  phone();
  vi.advanceTimersByTime(2 * AWAY_MS);
  expect(left).not.toHaveBeenCalled();

  // Back before it is up: counted from the next time they go.
  laptop();
  vi.advanceTimersByTime(AWAY_MS - 1);
  const again = absence.here("user:ichika");
  vi.advanceTimersByTime(AWAY_MS);
  expect(left).not.toHaveBeenCalled();
  again();
  vi.advanceTimersByTime(AWAY_MS);
  expect(left.mock.calls).toEqual([["user:ichika"]]);

  // Ending their play can wait its turn: a visit meanwhile starts over.
  expect(absence.isGone("user:ichika")).toBe(true);
  const visit = absence.here("user:ichika");
  expect(absence.isGone("user:ichika")).toBe(false);
  visit();
  expect(absence.isGone("user:ichika")).toBe(false);
});

it("counts for someone who was playing when the Gateway started", () => {
  const left = vi.fn();
  const absence = createAbsence(left);
  absence.expect("user:ichika");
  absence.expect("user:yuuka");
  absence.here("user:yuuka");
  // Another copy of the plugin counts the same people, once.
  createAbsence(left).expect("user:ichika");
  vi.advanceTimersByTime(AWAY_MS);
  expect(left.mock.calls).toEqual([["user:ichika"]]);
});
