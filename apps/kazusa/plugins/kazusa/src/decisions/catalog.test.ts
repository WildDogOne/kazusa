import type { OpenClawConfig } from "openclaw/plugin-sdk/core";
import { describe, expect, it, vi } from "vitest";
import {
  configuredRoot,
  decidesAt,
  decisionModels,
  endpointOf,
  isElsewhere,
} from "./catalog.ts";

const answering = (body: unknown) =>
  vi.fn<typeof fetch>(async () => Response.json(body));

// Rows as each provider lists them (or its docs show), 2026-12-25.
describe("each provider's list", () => {
  it.each([
    [
      "openrouter",
      {
        data: [
          {
            id: "google/gemini-decision-2",
            name: "Google: Gemini Decision 2",
            architecture: { output_modalities: ["decisions"] },
            endpoints: ["/api/v1/decisions"],
          },
          {
            id: "respan/span-01-lite:free",
            name: "Respan: Span-01 Lite (free)",
            architecture: { output_modalities: ["decisions"] },
          },
          {
            id: "langchain/raven-1:free",
            name: "LangChain: raven-1 (free)",
            architecture: { output_modalities: ["decisions"] },
          },
          {
            id: "cloudflare/clairic",
            architecture: { output_modalities: ["decisions"] },
            endpoints: ["/api/alpha/extractions"],
          },
          { id: "z-ai/glm-5.4", architecture: { output_modalities: ["text"] } },
        ],
      },
      [["google/gemini-decision-2", "Google: Gemini Decision 2"]],
    ],
    [
      "google",
      {
        models: [
          {
            name: "models/gemini-decision-1",
            displayName: "Gemini Decision 1",
            supportedGenerationMethods: ["createDecision"],
          },
          {
            name: "models/gemini-3.8-flash",
            supportedGenerationMethods: ["generateContent", "countTokens"],
          },
        ],
      },
      [["gemini-decision-1", "Gemini Decision 1"]],
    ],
    [
      "venice",
      {
        data: [
          {
            id: "clef-api",
            type: "decision",
            model_spec: { name: "Clef (System One)" },
          },
        ],
      },
      [["clef-api", "Clef (System One)"]],
    ],
    [
      "nvidia",
      {
        data: [
          {
            id: "nvidia/nemotron-3.5-decision-8b",
            supported_endpoints: ["/v1/decisions", "/v1/systemone"],
          },
          { id: "bigcode/starcoder2-15b" },
        ],
      },
      [["nvidia/nemotron-3.5-decision-8b", "nemotron-3.5-decision-8b"]],
    ],
    [
      "deepinfra",
      [
        { model_name: "Cloudflare/clef", type: "decision", deprecated: null },
        {
          model_name: "nace-ai/drex-max-v2",
          type: "decision",
          deprecated: 4_102_444_800,
        },
        {
          model_name: "nace-ai/drex-max",
          type: "decision",
          deprecated: 1797661934,
        },
        { model_name: "zai-org/GLM-5.4", type: "text-generation" },
      ],
      [
        ["Cloudflare/clef", "clef"],
        ["nace-ai/drex-max-v2", "drex-max-v2"],
      ],
    ],
    [
      "ollama-cloud",
      {
        models: [
          { name: "clef:27b", capabilities: ["decision", "vision"] },
          { name: "nemotron-3.5-super", capabilities: ["completion"] },
        ],
      },
      [["clef:27b", "clef:27b"]],
    ],
    [
      "typesafe",
      { models: [{ name: "jev-latest", release_date: "2026-09-15" }] },
      [["jev-latest", "jev-latest"]],
    ],
    [
      "huggingface",
      [{ id: "Cloudflare/clef-2" }, { id: "fastino/GLiDE-0.4B" }],
      [["Cloudflare/clef-2", "clef-2"]],
    ],
  ])("%s says which decide", async (provider, body, expected) => {
    const models = await decisionModels(
      provider,
      undefined,
      "key",
      answering(body),
    );
    expect(models.map(({ id, name }) => [id, name])).toEqual(expected);
  });

  it.each([
    [
      "ollama",
      {
        models: [
          { name: "qwen3:8b", capabilities: ["completion", "tools"] },
          { name: "kev:0.8b-q8_0", capabilities: ["decision"] },
          { name: "old:latest" },
        ],
      },
      "/api/tags",
      "kev:0.8b-q8_0",
    ],
    [
      "lmstudio",
      {
        models: [
          { type: "decision", key: "kev-4b", display_name: "Kev 4B" },
          { type: "llm", key: "gemma", capabilities: { vision: true } },
        ],
      },
      "/api/v1/models",
      "kev-4b",
    ],
    [
      "litellm",
      {
        data: [
          { model_name: "jev", model_info: { mode: "evaluation" } },
          { model_name: "gpt", model_info: { mode: "chat" } },
        ],
      },
      "/model/info",
      "jev",
    ],
  ])("%s says so where the player runs it", async (id, body, path, model) => {
    const request = answering(body);
    const models = await decisionModels(id, "http://rig:1", "local", request);
    expect(models.map((each) => each.id)).toEqual([model]);
    expect(request.mock.calls[0]?.[0]).toBe(`http://rig:1${path}`);
    // What it has changes as they look: asked again each time.
    await decisionModels(id, "http://rig:1", "local", request);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("isn't needed where the docs name the models", async () => {
    const request = answering({});
    const models = await decisionModels("openai", undefined, "sk", request);
    expect(models).toEqual([{ id: "gpt-6-luna", name: "GPT-6 Luna" }]);
    expect(request).not.toHaveBeenCalled();
  });

  it("is kept a while, but only for the key it was read with", async () => {
    const request = answering({ data: [{ id: "jev", type: "decision" }] });
    for (const key of ["one", "one", "two"])
      await decisionModels("venice", undefined, key, request);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("gives Google its key in Google's header", async () => {
    const request = answering({ models: [] });
    await decisionModels("google", undefined, "g-key", request);
    expect(request.mock.calls[0]?.[1]?.headers).toEqual({
      "x-goog-api-key": "g-key",
    });
  });

  it.each([
    [
      "isn't reachable",
      async () => {
        throw new TypeError("fetch failed");
      },
    ],
    ["refuses", async () => new Response("no", { status: 403 })],
    ["answers something else", async () => Response.json({ ok: true })],
  ])("is empty when it %s, and asked for again", async (how, request) => {
    expect(await decisionModels("venice", undefined, how, request)).toEqual([]);
    const now = answering({ data: [{ id: "jev", type: "decision" }] });
    expect(await decisionModels("venice", undefined, how, now)).toHaveLength(1);
  });
});

describe("where a provider decides", () => {
  it("is where the player said, for a server of theirs", () => {
    const at = (baseUrl?: string) =>
      configuredRoot(
        (baseUrl
          ? { models: { providers: { ollama: { baseUrl } } } }
          : {}) as OpenClawConfig,
        "ollama",
      );
    expect(at()).toBe("http://127.0.0.1:11434");
    expect(at("http://10.0.0.5:11434/v1/")).toBe("http://10.0.0.5:11434");
    expect(endpointOf("ollama", at())).toEqual({
      url: "http://127.0.0.1:11434/v1/systemone",
      own: "http://127.0.0.1:11434",
    });
  });

  it("is nowhere when the config sends its key to a proxy", () => {
    const at = (baseUrl: string) =>
      isElsewhere(
        { models: { providers: { google: { baseUrl, models: [] } } } },
        "google",
      );
    expect(at("https://proxy.corp/v1beta")).toBe(true);
    expect(at("https://generativelanguage.googleapis.com/v1beta")).toBe(false);
    expect(isElsewhere({}, "google")).toBe(false);
  });

  it("is System One, but Google's, OpenAI's and OpenRouter's own", () => {
    expect(endpointOf("nvidia", undefined)).toEqual({
      url: "https://integrate.api.nvidia.com/v1/systemone",
    });
    expect(endpointOf("openai", undefined)).toEqual({
      url: "https://api.openai.com/v1/decisions",
      format: "openai",
    });
    expect(endpointOf("openrouter", undefined)).toEqual({
      url: "https://openrouter.ai/api/v1/decisions",
    });
    expect(endpointOf("anthropic", undefined)).toBeUndefined();
  });

  it("proves a server of the player's, never a key to one online", async () => {
    const request = answering({ data: [{ id: "jev", type: "decision" }] });
    vi.stubGlobal("fetch", request);
    expect(await decidesAt("lmstudio", "http://rig:1", "local")).toBe(true);
    expect(await decidesAt("nvidia", undefined, "wrong")).toBe(false);
    expect(await decidesAt("openai", undefined, "wrong")).toBe(false);
    vi.unstubAllGlobals();
  });
});
