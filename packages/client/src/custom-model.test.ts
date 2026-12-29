import { expect, it } from "vitest";
import { customModel } from "./custom-model.ts";

it.each([
  ["my-org/qwen3-32b-awq", "qwen3-32b-awq", "chat"],
  ["bge-m3", "bge-m3", "memory"],
  ["text-embedding-nomic-v1.5", "text-embedding-nomic-v1.5", "memory"],
  ["typesafe/jev-1.14.0", "jev-1.14.0", "decision"],
  ["kev:0.8b", "kev:0.8b", "decision"],
  ["nvidia/nemotron-3.5-decision", "nemotron-3.5-decision", "decision"],
  ["pplx-decider-flash", "pplx-decider-flash", "decision"],
  ["d3.1-nano", "d3.1-nano", "decision"],
  ["tev1", "tev1", "decision"],
  ["nvidia/nemotron-3-nano", "nemotron-3-nano", "chat"],
  ["models/", "models/", "chat"],
])("sorts %s", (id, name, use) => {
  expect(customModel(id)).toEqual({ id, name, use });
});

it("believes a server that says what a model does", () => {
  expect(customModel("mystery", "embedding").use).toBe("memory");
  expect(customModel("mystery", "decision").use).toBe("decision");
  expect(customModel("decision-embed", "embedding").use).toBe("memory");
  expect(customModel("jev-1.14.0", "text").use).toBe("decision");
});
