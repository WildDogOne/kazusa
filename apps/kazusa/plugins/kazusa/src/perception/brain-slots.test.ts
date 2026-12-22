import { describe, expect, it, vi } from "vitest";
import { BrainSlots } from "./brain-slots.ts";

describe("BrainSlots", () => {
  it("grants waiters in the order they asked, as the limit allows", () => {
    const slots = new BrainSlots();
    const granted: string[] = [];
    const ask = (id: string) =>
      slots.acquire(id, slots.limit(1), () => granted.push(id));
    expect(ask("bob")).toBe(true);
    expect(ask("alice")).toBe(false);
    expect(ask("carol")).toBe(false);
    // Asking again keeps their place.
    expect(ask("alice")).toBe(false);

    slots.choose(2, 1);
    expect(granted).toEqual(["alice"]);
    slots.release("bob", slots.limit(1));
    expect(granted).toEqual(["alice", "carol"]);
  });

  it("puts whoever has a head start ahead, but only by that much", () => {
    let now = 0;
    const slots = new BrainSlots(() => now);
    const granted: string[] = [];
    const ask = (id: string, headStart = 0) =>
      slots.acquire(id, 1, () => granted.push(id), headStart);
    ask("thinking");
    ask("early");
    now = 50;
    ask("late");
    now = 90;
    ask("group", 60);
    now = 120;
    ask("alone", 100);
    // Already in line when a player writes: they move up, never back.
    ask("late", 110);
    ask("late");

    for (const id of ["thinking", "early", "late", "alone", "group"])
      slots.release(id, 1);
    // "early" asked more than 100 before "alone" did, so keeps its place.
    expect(granted).toEqual(["early", "late", "alone", "group"]);
  });

  it("lets turns already thinking finish when the limit drops", () => {
    const slots = new BrainSlots();
    const onGrant = vi.fn();
    slots.choose(3, 16);
    for (const id of ["a", "b", "c"])
      expect(slots.acquire(id, slots.limit(16), onGrant)).toBe(true);
    slots.choose(1, 16);
    expect(slots.acquire("d", slots.limit(16), onGrant)).toBe(false);

    slots.release("a", slots.limit(16));
    slots.release("b", slots.limit(16));
    expect(onGrant).not.toHaveBeenCalled();
    slots.release("c", slots.limit(16));
    expect(onGrant).toHaveBeenCalledOnce();
  });

  it("follows the config again when the world's choice is cleared", () => {
    const slots = new BrainSlots();
    slots.choose(4, 16);
    expect(slots.limit(16)).toBe(4);
    slots.choose(undefined, 16);
    expect(slots.limit(16)).toBe(16);
  });
});
