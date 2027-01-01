import { describe, expect, it } from "vitest";
import {
  castGroups,
  generalChanges,
  groupRef,
  namedGroups,
  splitStart,
  startingCast,
} from "./general-settings";

const SAVED = {
  displayName: "Kivotos",
  description: "",
  systemAgent: "arona",
  language: null,
  defaultUserCharacter: "sensei",
  defaultGroups: ["club"],
  defaultCharacters: ["hoshino"],
  defaultStartDate: "2031",
  pictures: {},
};
const CAST = [
  { id: "airi", groups: ["club", "trinity"] },
  { id: "kazusa", groups: ["club"] },
  { id: "hoshino", groups: ["abydos"] },
  { id: "sensei" },
];

describe("generalChanges", () => {
  it("sends only what changed, nobody as null", () => {
    expect(
      generalChanges(SAVED, { ...SAVED, systemAgent: null, description: "x" }),
    ).toEqual({ systemAgent: null, description: "x" });
    expect(generalChanges(SAVED, SAVED)).toEqual({});
    expect(generalChanges(SAVED, { ...SAVED, defaultGroups: [] })).toEqual({
      defaultGroups: [],
    });
    expect(generalChanges(SAVED, { ...SAVED, defaultStartDate: null })).toEqual(
      { defaultStartDate: null },
    );
  });
});

describe("starting groups", () => {
  it("offers only groups two or more of the cast are in", () => {
    expect([...castGroups(CAST)]).toEqual([["club", ["airi", "kazusa"]]]);
  });

  it("reads a group a template names as its page id", () => {
    const groups = castGroups(CAST);
    const nameOf = (ref: string) => (ref === "club" ? "Sweets Club" : ref);
    expect(groupRef("Sweets Club", groups, nameOf)).toBe("club");
    expect(groupRef("club", groups, nameOf)).toBe("club");
    expect(groupRef("Gone Club", groups, nameOf)).toBe("Gone Club");
  });

  it("keeps a group under the name a template gives it", () => {
    const groups = namedGroups(castGroups(CAST), ["Sweets Club"], (ref) =>
      ref === "club" ? "Sweets Club" : ref,
    );
    expect(groups.get("Sweets Club")).toEqual(["airi", "kazusa"]);
    expect(
      splitStart(new Set(["airi", "kazusa"]), groups, {
        defaultGroups: ["Sweets Club"],
        defaultCharacters: [],
      }),
    ).toEqual({ defaultGroups: ["Sweets Club"], defaultCharacters: [] });
  });

  it("starts the groups' members and the others, once each", () => {
    expect([
      ...startingCast(
        { defaultGroups: ["club"], defaultCharacters: ["hoshino", "airi"] },
        castGroups(CAST),
      ),
    ]).toEqual(["airi", "kazusa", "hoshino"]);
  });
});

describe("splitStart", () => {
  const groups = castGroups(CAST);

  it("keeps a group that is still whole, and names the rest", () => {
    expect(
      splitStart(new Set(["airi", "kazusa", "sensei"]), groups, SAVED),
    ).toEqual({ defaultGroups: ["club"], defaultCharacters: ["sensei"] });
  });

  it("names the members left when a group is broken up", () => {
    expect(splitStart(new Set(["airi", "hoshino"]), groups, SAVED)).toEqual({
      defaultGroups: [],
      defaultCharacters: ["hoshino", "airi"],
    });
  });

  it("changes nothing when the same people are picked", () => {
    const before = { defaultGroups: ["club"], defaultCharacters: ["hoshino"] };
    expect(splitStart(startingCast(before, groups), groups, before)).toEqual(
      before,
    );
  });
});
