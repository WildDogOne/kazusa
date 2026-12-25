import { describe, expect, it } from "vitest";
import { categoryOf } from "./category.ts";
import { TASK_CATEGORIES } from "./types.ts";

describe("categoryOf", () => {
  it("reads the category a near miss means", () => {
    expect(categoryOf("socializing", TASK_CATEGORIES)).toBe("socializing");
    expect(categoryOf("social", TASK_CATEGORIES)).toBe("socializing");
    expect(categoryOf("Eat", TASK_CATEGORIES)).toBe("eating");
    expect(categoryOf("fun", TASK_CATEGORIES)).toBe("having fun");
    expect(categoryOf("study", TASK_CATEGORIES)).toBe("studying");
    expect(categoryOf("travel", TASK_CATEGORIES)).toBe("traveling");
  });

  it("takes the catch-all for a word that names none", () => {
    expect(categoryOf("relaxing", TASK_CATEGORIES)).toBe("miscellaneous");
    expect(categoryOf(undefined, TASK_CATEGORIES)).toBe("miscellaneous");
    expect(categoryOf("nap", ["sleeping", "other"])).toBe("other");
  });
});
