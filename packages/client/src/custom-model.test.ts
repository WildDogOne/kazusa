import { expect, it } from "vitest";
import { customModel } from "./custom-model.ts";

it.each([
  ["my-org/qwen3-32b-awq", "qwen3-32b-awq", "chat"],
  ["bge-m3", "bge-m3", "memory"],
  ["text-embedding-nomic-v1.5", "text-embedding-nomic-v1.5", "memory"],
  ["typesafe/jev-1.14.0", "jev-1.14.0", "decision"],
  ["models/", "models/", "chat"],
])("sorts %s", (id, name, use) => {
  expect(customModel(id)).toEqual({ id, name, use });
});

it("believes a server that says a model embeds", () => {
  expect(customModel("mystery", "embedding").use).toBe("memory");
});
