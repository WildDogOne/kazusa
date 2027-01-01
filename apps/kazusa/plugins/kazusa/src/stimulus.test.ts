import { expect, it } from "vitest";
import { STIMULUS } from "./stimulus.ts";

it("takes a moment before 1970, where sim time is negative", () => {
  const stimulus = {
    id: "1",
    sessionKey: "agent:alice:chat:direct:bob",
    sender: "bob",
    text: "Good morrow.",
    timestamp: Date.parse("1200-05-20T12:00Z"),
  };
  expect(STIMULUS.parse(stimulus)).toEqual(stimulus);
});
