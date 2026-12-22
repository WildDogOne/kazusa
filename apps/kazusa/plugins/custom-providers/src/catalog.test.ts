import { expect, it } from "vitest";
import { catalogOf } from "./catalog.ts";

it("gives OpenClaw the chat models alone, with room to reply", () => {
  const catalog = catalogOf(
    {
      metadata: {
        kazusa: JSON.stringify({
          address: "http://rig:8000/v1",
          models: [
            { id: "small", name: "Small", use: "chat", contextWindow: 4096 },
            {
              id: "big",
              name: "Big",
              use: "chat",
              pictures: true,
              reasoning: true,
            },
            { id: "bge-m3", name: "bge-m3", use: "memory" },
          ],
        }),
      },
    },
    "sk",
  );
  expect(catalog).toMatchObject({
    baseUrl: "http://rig:8000/v1",
    apiKey: "sk",
    models: [
      { id: "small", contextWindow: 4096, maxTokens: 2048, input: ["text"] },
      { id: "big", maxTokens: 8192, reasoning: true, input: ["text", "image"] },
    ],
  });
  expect(catalog?.models).toHaveLength(2);
  expect(catalog?.models?.[1]).not.toHaveProperty("contextWindow");
  expect(catalogOf({ type: "api_key", key: "sk" }, "sk")).toBeUndefined();
});
