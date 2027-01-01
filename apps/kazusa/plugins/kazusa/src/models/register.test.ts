import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { resetStateCaches } from "../state.ts";
import { ensureInOwnCatalog } from "./own-catalog.ts";
import { modelsReady, onceModelsReady, resetModelsReady } from "./ready.ts";
import { registerModels } from "./register.ts";
import type { ModelSelection } from "./selection.ts";

vi.mock("./own-catalog.ts", () => ({
  ensureInOwnCatalog: vi.fn(async () => undefined),
}));

// Fake timers leave Node's own promise timers alone.
vi.mock("node:timers/promises", () => {
  const setTimeout = (ms: number) =>
    new Promise<void>((resolve) => {
      globalThis.setTimeout(resolve, ms);
    });
  return { default: { setTimeout }, setTimeout };
});

type Hook = (event: unknown, ctx: { sessionKey?: string }) => Promise<unknown>;

function setup(
  selected: ModelSelection,
  agents: Record<string, ModelSelection> = {},
  config: Record<string, unknown> = {},
  call: (method: string, params: unknown) => Promise<unknown> = vi.fn(),
  isKeyConfigured: (provider: string) => boolean = () => true,
) {
  const hooks: Record<string, Hook> = {};
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const api = {
    config: {},
    logger,
    registerHttpRoute: vi.fn(),
    on: vi.fn((name: string, hook: Hook) => {
      hooks[name] = hook;
    }),
    runtime: {
      config: { current: () => config },
      modelAuth: {
        isProviderApiKeyConfigured: vi.fn(
          ({ provider }: { provider: string }) => isKeyConfigured(provider),
        ),
      },
      agent: {
        resolveAgentIdentity: vi.fn((_cfg, agentId) => ({ name: agentId })),
        resolveAgentWorkspaceDir: vi.fn(() => ""),
      },
      state: {
        openKeyedStore: () => ({
          lookup: async (key: string) =>
            key === "world" ? selected : agents[key],
          register: vi.fn(async (key: string, value: ModelSelection) => {
            agents[key] = value;
          }),
          entries: async () => [
            { key: "world", value: selected },
            ...Object.entries(agents).map(([key, value]) => ({ key, value })),
          ],
        }),
      },
    },
  } as unknown as OpenClawPluginApi;
  const models = registerModels(api, { call });
  return Object.assign(hooks.before_model_resolve, { hooks, logger, models });
}

beforeEach(() => {
  resetStateCaches();
  resetModelsReady();
});
describe("registerModels", () => {
  it("runs brain turns on the picked model", async () => {
    const hook = setup({ model: "openrouter/anthropic/claude-opus" });
    expect(
      await hook({ prompt: "" }, { sessionKey: "agent:airi:brain" }),
    ).toEqual({
      providerOverride: "openrouter",
      modelOverride: "anthropic/claude-opus",
    });
  });

  it("starts a turn even when the character's catalog can't be refreshed", async () => {
    vi.mocked(ensureInOwnCatalog).mockRejectedValueOnce(new Error("busy"));
    const { models, logger } = setup({ model: "venice/qwen3" });
    expect(await models.model("airi")).toBe("venice/qwen3");
    expect(ensureInOwnCatalog).toHaveBeenLastCalledWith("airi", "venice/qwen3");
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("busy"));
  });

  it("leaves other sessions, and an unpicked world, to OpenClaw", async () => {
    const picked = setup({ model: "venice/qwen3" });
    expect(
      await picked({ prompt: "" }, { sessionKey: "agent:airi:chat:direct:x" }),
    ).toBeUndefined();
    const unpicked = setup({});
    expect(
      await unpicked({ prompt: "" }, { sessionKey: "agent:airi:brain" }),
    ).toBeUndefined();
  });

  it("runs an unpicked world on its starting model, unless an agent has its own", async () => {
    const hook = setup(
      {},
      { starting: { model: "openrp/zai/glm-5.3-flash" } },
      {
        agents: { entries: { airi: { model: { primary: "venice/qwen3" } } } },
      },
    );
    expect(await hook({}, { sessionKey: "agent:kazusa:brain" })).toEqual({
      providerOverride: "openrp",
      modelOverride: "zai/glm-5.3-flash",
    });
    expect(await hook({}, { sessionKey: "agent:airi:brain" })).toBeUndefined();
  });

  it("runs the console on its own default before the world's pick", async () => {
    const config = {
      agents: { defaults: { systemAgent: { agentId: "console" } } },
    };
    const agents: Record<string, ModelSelection> = {
      starting: { model: "openrp/venice/google-gemma-4-31b-it" },
      "starting-console": { model: "openrp/zai/glm-5.3" },
    };
    const hook = setup(
      { model: "venice/google-gemma-4-31b-it" },
      agents,
      config,
    );
    expect(await hook({}, { sessionKey: "agent:console:brain" })).toEqual({
      providerOverride: "openrp",
      modelOverride: "zai/glm-5.3",
    });
    expect(await hook({}, { sessionKey: "agent:airi:brain" })).toEqual({
      providerOverride: "venice",
      modelOverride: "google-gemma-4-31b-it",
    });
    // Its own pick still wins.
    agents["agent:console"] = { model: "venice/google-gemma-4-31b-it" };
    resetStateCaches();
    expect(await hook({}, { sessionKey: "agent:console:brain" })).toEqual({
      providerOverride: "venice",
      modelOverride: "google-gemma-4-31b-it",
    });
  });

  it("works out the console's default at start, with the world's", async () => {
    const call = vi.fn().mockResolvedValue({
      models: [
        {
          id: "venice/google-gemma-4-31b-it",
          name: "Gemma 4 31B",
          provider: "openrp",
          available: true,
        },
        {
          id: "zai/glm-5.3",
          name: "GLM 5.3",
          provider: "openrp",
          available: true,
        },
      ],
    });
    const config = {
      agents: {
        entries: { console: {}, arona: {} },
        defaults: { systemAgent: { agentId: "console" } },
      },
    };
    const hook = setup({}, {}, config, call);
    await hook.hooks.gateway_start?.({}, {});
    expect(await hook({}, { sessionKey: "agent:console:brain" })).toEqual({
      providerOverride: "openrp",
      modelOverride: "zai/glm-5.3",
    });
    expect(await hook({}, { sessionKey: "agent:arona:brain" })).toEqual({
      providerOverride: "openrp",
      modelOverride: "venice/google-gemma-4-31b-it",
    });
  });

  it("waits for the console's default while a provider is still pending", async () => {
    vi.useFakeTimers();
    const gemma = {
      id: "venice/google-gemma-4-31b-it",
      name: "Gemma 4 31B",
      provider: "openrp",
      available: true,
    };
    const glm = {
      id: "glm-5.3",
      name: "GLM 5.3",
      provider: "zai",
      available: true,
    };
    const call = vi
      .fn()
      .mockResolvedValueOnce({ models: [gemma], pendingProviders: ["zai"] })
      .mockResolvedValue({ models: [gemma, glm] });
    const config = {
      agents: {
        entries: { console: {} },
        defaults: { systemAgent: { agentId: "console" } },
      },
    };
    const hook = setup({}, {}, config, call);
    await hook.hooks.gateway_start?.({}, {});
    const turn = hook({}, { sessionKey: "agent:console:brain" });
    await vi.runAllTimersAsync();
    expect(await turn).toEqual({
      providerOverride: "zai",
      modelOverride: "glm-5.3",
    });
    expect(call).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("doesn't wait for a console default no provider serves", async () => {
    const call = vi.fn().mockResolvedValue({
      models: [
        {
          id: "venice/google-gemma-4-31b-it",
          name: "Gemma 4 31B",
          provider: "openrp",
          available: true,
        },
      ],
    });
    const config = {
      agents: {
        entries: { console: {} },
        defaults: { systemAgent: { agentId: "console" } },
      },
    };
    const hook = setup({}, {}, config, call);
    await hook.hooks.gateway_start?.({}, {});
    // No console default: it follows the world.
    expect(await hook({}, { sessionKey: "agent:console:brain" })).toEqual({
      providerOverride: "openrp",
      modelOverride: "venice/google-gemma-4-31b-it",
    });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("says the world's model: picked, else starting, else OpenClaw's primary", async () => {
    const primary = {
      agents: { defaults: { model: { primary: "venice/qwen3" } } },
    };
    expect(await setup({}, {}, primary).models.worldModel()).toBe(
      "venice/qwen3",
    );
    resetStateCaches();
    expect(
      await setup(
        {},
        { starting: { model: "openrp/zai/glm-5.3-flash" } },
        primary,
      ).models.worldModel(),
    ).toBe("openrp/zai/glm-5.3-flash");
    resetStateCaches();
    expect(
      await setup({ model: "openai/gpt-5.4" }, {}, primary).models.worldModel(),
    ).toBe("openai/gpt-5.4");
  });

  it("works out the starting model at start, waiting out a catalog not ready yet", async () => {
    vi.useFakeTimers();
    const listing = (models: unknown[]) => ({ models });
    const call = vi
      .fn()
      .mockRejectedValueOnce(new Error("Retry the request."))
      .mockResolvedValueOnce(listing([]))
      .mockResolvedValue(
        listing([
          {
            id: "zai/glm-5.3-flash",
            name: "GLM-5.3-Flash",
            provider: "openrp",
            available: true,
          },
        ]),
      );
    const hook = setup({}, {}, { agents: { entries: { arona: {} } } }, call);
    await hook.hooks.gateway_start?.({}, {});
    // A turn arriving meanwhile waits for it.
    const turn = hook({}, { sessionKey: "agent:arona:brain" });
    await vi.runAllTimersAsync();
    expect(await turn).toEqual({
      providerOverride: "openrp",
      modelOverride: "zai/glm-5.3-flash",
    });
    // A failed read is tried again like an empty one.
    expect(call).toHaveBeenCalledTimes(3);
    expect(call).toHaveBeenCalledWith("models.list", {
      agentId: "arona",
      view: "all",
    });
    vi.useRealTimers();
  });

  it("is ready once a picked model's provider has answered", async () => {
    vi.useFakeTimers();
    const served = (provider: string, id: string, name: string) => ({
      id,
      name,
      provider,
      available: true,
    });
    const openrp = [
      served("openrp", "venice/google-gemma-4-31b-it", "Gemma 4 31B"),
      served("openrp", "zai/glm-5.3", "GLM 5.3"),
    ];
    const call = vi
      .fn()
      .mockResolvedValueOnce({ models: openrp, pendingProviders: ["venice"] })
      .mockResolvedValue({
        models: [...openrp, served("venice", "qwen3", "Qwen 3")],
      });
    const hook = setup(
      {},
      { "agent:arona": { model: "venice/qwen3" } },
      { agents: { entries: { arona: {} } } },
      call,
    );
    const run = vi.fn();
    onceModelsReady(run);
    await hook.hooks.gateway_start?.({}, {});
    await vi.advanceTimersByTimeAsync(0);
    expect(call).toHaveBeenCalledTimes(1);
    expect(modelsReady()).toBe(false);
    await vi.runAllTimersAsync();
    expect(call).toHaveBeenCalledTimes(2);
    expect(modelsReady()).toBe(true);
    expect(run).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it("is ready in the end when the catalog can't be read", async () => {
    vi.useFakeTimers();
    const call = vi.fn().mockRejectedValue(new Error("Retry the request."));
    const hook = setup({}, {}, { agents: { entries: { arona: {} } } }, call);
    await hook.hooks.gateway_start?.({}, {});
    await vi.advanceTimersByTimeAsync(10_000);
    expect(modelsReady()).toBe(false);
    await vi.runAllTimersAsync();
    expect(modelsReady()).toBe(true);
    vi.useRealTimers();
  });

  it("is ready after a minute when the catalog doesn't answer, and still takes it later", async () => {
    vi.useFakeTimers();
    let answer: (payload: unknown) => void = () => {};
    const call = vi.fn(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const hook = setup({}, {}, { agents: { entries: { arona: {} } } }, call);
    await hook.hooks.gateway_start?.({}, {});
    // Held by the start's read too.
    const turn = hook({}, { sessionKey: "agent:arona:brain" });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(modelsReady()).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(modelsReady()).toBe(true);
    expect(await turn).toBeUndefined();
    answer({
      models: [
        {
          id: "zai/glm-5.3-flash",
          name: "GLM-5.3-Flash",
          provider: "openrp",
          available: true,
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(await hook({}, { sessionKey: "agent:arona:brain" })).toEqual({
      providerOverride: "openrp",
      modelOverride: "zai/glm-5.3-flash",
    });
    vi.useRealTimers();
  });

  it("resolves the brain's owner independently of other agents", async () => {
    const hook = setup(
      { model: "venice/qwen3" },
      {
        "agent:airi": { model: "openrouter/anthropic/claude-opus" },
      },
    );
    expect(await hook({}, { sessionKey: "agent:airi:brain" })).toEqual({
      providerOverride: "openrouter",
      modelOverride: "anthropic/claude-opus",
    });
    expect(await hook({}, { sessionKey: "agent:kazusa:brain" })).toEqual({
      providerOverride: "venice",
      modelOverride: "qwen3",
    });
  });

  it("falls back to world model and logs warning when character model override has no key", async () => {
    const isKey = (p: string) => p === "openrp";
    const hook = setup(
      { model: "openrp/xiaomi/mimo-v2.6-flash" },
      {
        "agent:arona": { model: "openrouter/z-ai/glm-5.3-flash" },
      },
      {
        agents: { entries: { arona: {} } },
      },
      vi.fn(),
      isKey,
    );
    expect(await hook({}, { sessionKey: "agent:arona:brain" })).toEqual({
      providerOverride: "openrp",
      modelOverride: "xiaomi/mimo-v2.6-flash",
    });
    expect(hook.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'Character "arona" (arona) model override "openrouter/z-ai/glm-5.3-flash" has no configured API key for provider "openrouter". Falling back to world model "openrp/xiaomi/mimo-v2.6-flash".',
      ),
    );
  });

  it("throws hard error when character model has no key and world model is also unreachable", async () => {
    const isKey = () => false;
    const hook = setup(
      { model: "openrp/xiaomi/mimo-v2.6-flash" },
      {
        "agent:arona": { model: "openrouter/z-ai/glm-5.3-flash" },
      },
      {},
      vi.fn(),
      isKey,
    );
    await expect(hook({}, { sessionKey: "agent:arona:brain" })).rejects.toThrow(
      /No API key configured for arona's model/,
    );
    expect(hook.logger.error).toHaveBeenCalledWith(
      expect.stringContaining("is also unreachable"),
    );
  });
});
