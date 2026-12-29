import { expect, it } from "vitest";
import { personPickOption } from "./character-picker";

it("finds a person by short name as well as id and aliases", () => {
  const person = {
    id: "captain",
    kind: "agent" as const,
    name: "Robert Smith",
    aliases: ["Skipper"],
  };
  const option = personPickOption({ ...person, shortName: "Bob" });
  expect(option.label).toBe("Robert Smith");
  expect(option.keywords).toEqual(
    expect.arrayContaining(["captain", "Skipper", "Bob"]),
  );
  expect(personPickOption(person).keywords).toEqual(["captain", "Skipper"]);
});
