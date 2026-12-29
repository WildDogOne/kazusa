import { CUSTOM_PROVIDER_IDS } from "@kazusa/client";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  baseUrls,
  customKey,
  customModels,
  customProviders,
  listedModels,
  lookUp,
} from "./custom.ts";
import { authProfileKeys } from "./keys.ts";

describe("baseUrls", () => {
  it.each([
    ["127.0.0.1:8000", ["http://127.0.0.1:8000/v1", "http://127.0.0.1:8000"]],
    ["rig:8000/v1/", ["http://rig:8000/v1"]],
    ["[::1]:8000/v1", ["http://[::1]:8000/v1"]],
    ["rig.local:8000/v1", ["http://rig.local:8000/v1"]],
    ["192.168.1.20:8000/v1", ["http://192.168.1.20:8000/v1"]],
    ["100.101.102.103:8000/v1", ["http://100.101.102.103:8000/v1"]],
    ["[fd00::1]:8000/v1", ["http://[fd00::1]:8000/v1"]],
    ["203.0.113.5:8000/v1", ["https://203.0.113.5:8000/v1"]],
    ["172.32.0.1:8000/v1", ["https://172.32.0.1:8000/v1"]],
    ["[2001:db8::1]:8000/v1", ["https://[2001:db8::1]:8000/v1"]],
    ["http://203.0.113.5:8000/v1", ["http://203.0.113.5:8000/v1"]],
    ["api.example.com/v1", ["https://api.example.com/v1"]],
    ["http://api.example.com/v1", ["http://api.example.com/v1"]],
    [
      "https://api.example.com/v1/chat/completions",
      ["https://api.example.com/v1"],
    ],
    [
      "https://example.com/api",
      ["https://example.com/api", "https://example.com/api/v1"],
    ],
    [
      "https://example.com/v1beta/openai",
      [
        "https://example.com/v1beta/openai",
        "https://example.com/v1beta/openai/v1",
      ],
    ],
  ])("reads %s", (typed, expected) => {
    expect(baseUrls(typed)).toEqual(expected);
  });
});

describe("listedModels", () => {
  it("believes a server that says which of its models decide", () => {
    const uses = listedModels({
      data: [
        { id: "mine-a", architecture: { output_modalities: ["decisions"] } },
        { id: "mine-b", type: "decision" },
        { id: "mine-c", architecture: { output_modalities: ["text"] } },
        // `llama-server` says "text" of any file without decision metadata.
        { id: "kev-old", architecture: { output_modalities: ["text"] } },
      ],
    })?.map(({ id, use }) => [id, use]);
    expect(uses).toEqual([
      ["kev-old", "decision"],
      ["mine-a", "decision"],
      ["mine-b", "decision"],
      ["mine-c", "chat"],
    ]);
  });

  it("reads what the common servers say of a model", () => {
    expect(
      listedModels({
        data: [
          { id: "my-org/qwen3-32b", max_model_len: 40960 },
          { id: "llama.gguf", meta: { n_ctx_train: 131072 } },
          { id: "bge-m3" },
          { id: "vec", type: "embedding" },
          { id: "kev-4b" },
          {
            id: "vl",
            name: "Vision",
            context_length: 8192,
            architecture: { input_modalities: ["text", "image"] },
          },
          { id: "has space" },
          { nothing: true },
        ],
      }),
    ).toEqual([
      { id: "bge-m3", name: "bge-m3", use: "memory" },
      { id: "kev-4b", name: "kev-4b", use: "decision" },
      {
        id: "llama.gguf",
        name: "llama.gguf",
        use: "chat",
        contextWindow: 131072,
      },
      {
        id: "my-org/qwen3-32b",
        name: "qwen3-32b",
        use: "chat",
        contextWindow: 40960,
      },
      { id: "vec", name: "vec", use: "memory" },
      {
        id: "vl",
        name: "Vision",
        use: "chat",
        contextWindow: 8192,
        pictures: true,
      },
    ]);
    expect(listedModels({ error: "no" })).toBeUndefined();
  });
});

describe("lookUp", () => {
  const server = (answers: Record<string, () => Response>) =>
    vi.fn(async (url: string | URL | Request) => {
      const answer = answers[url as string];
      return answer ? answer() : new Response("no", { status: 404 });
    });

  it("finds the list with or without /v1, sending the key", async () => {
    const request = server({
      "https://example.com/api/v1/models": () =>
        Response.json({ data: [{ id: "a" }] }),
    });
    expect(await lookUp("https://example.com/api", "sk", request)).toEqual({
      address: "https://example.com/api/v1",
      models: [{ id: "a", name: "a", use: "chat" }],
    });
    expect(request).toHaveBeenCalledWith(
      "https://example.com/api/models",
      expect.objectContaining({ headers: { Authorization: "Bearer sk" } }),
    );
  });

  it("takes a server without a list, but not one that refuses or is away", async () => {
    expect(await lookUp("rig:1", undefined, server({}))).toEqual({
      address: "http://rig:1/v1",
      models: [],
    });
    const refuses = server({
      "http://rig:1/v1/models": () => new Response("", { status: 401 }),
    });
    expect(await lookUp("rig:1", undefined, refuses)).toEqual({
      problem: "The server asks for an API key.",
    });
    expect(await lookUp("rig:1", "sk", refuses)).toEqual({
      problem: "The server rejected this key.",
    });
    const away = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await lookUp("rig:1", undefined, away)).toEqual({
      problem: "Couldn't reach rig:1/v1. Is the server running?",
    });
    expect(await lookUp("http://", undefined, away)).toMatchObject({
      problem: expect.stringContaining("isn't an address"),
    });
  });
});

describe("customProviders", () => {
  // A real key store, and not the one other test files use at the same time.
  beforeAll(() => {
    vi.stubEnv(
      "OPENCLAW_STATE_DIR",
      mkdtempSync(path.join(tmpdir(), "kazusa-keys-")),
    );
  });
  afterAll(() => vi.unstubAllEnvs());

  it("keeps a provider on its key's profile and forgets it with the key", async () => {
    const provider = {
      id: "custom-2",
      label: "My rig",
      address: "http://127.0.0.1:8000/v1",
      models: [
        { id: "qwen3", name: "Qwen3", use: "chat" as const },
        { id: "bge-m3", name: "bge-m3", use: "memory" as const },
      ],
    };
    await customProviders.save(provider, "sk");
    expect(customProviders.list()).toEqual([provider]);
    expect(authProfileKeys.read("custom-2")).toBe("sk");
    expect(customModels("memory")).toEqual([
      {
        ...provider.models[1],
        provider: "custom-2",
        address: provider.address,
      },
    ]);
    expect(customKey("custom-2", provider.address)).toBe("sk");

    // Moved while a request to the old address was under way.
    const moved = { ...provider, address: "https://example.com/v1" };
    await customProviders.save(moved, "sk-new");
    expect(customKey("custom-2", provider.address)).toBeUndefined();
    expect(customKey("custom-2", moved.address)).toBe("sk-new");

    await authProfileKeys.remove("custom-2", {});
    expect(customKey("custom-2", moved.address)).toBeUndefined();
    expect(customProviders.list()).toEqual([]);
  });
});

it("uses the ids the plugin that serves them declares", () => {
  const manifest = JSON.parse(
    readFileSync(
      new URL(
        "../../../custom-providers/openclaw.plugin.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as {
    providers: string[];
    modelCatalog: { discovery: Record<string, string> };
  };
  expect(manifest.providers).toEqual(CUSTOM_PROVIDER_IDS);
  expect(Object.keys(manifest.modelCatalog.discovery)).toEqual(
    CUSTOM_PROVIDER_IDS,
  );
});
