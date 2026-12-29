import { Socket } from "node:net";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { registerModelsHttp, type ModelsDeps } from "./http.ts";
import { MODELS_CONFIG } from "./config.ts";
import { createModelSelection, type ModelSelection } from "./selection.ts";
import { createStartingModel } from "./starting.ts";
import {
  ModelsResponseSchema,
  ModelSelectResponseSchema,
  ThinkingSelectResponseSchema,
} from "@kazusa/client";

type Handler = (req: unknown, res: unknown) => Promise<boolean>;

const LIST = {
  models: [
    {
      id: "glm-5.3-flash",
      name: "GLM-5.3-Flash",
      provider: "zai",
      alias: "GLM",
      available: true,
      contextWindow: 1_048_576,
      reasoning: true,
      thinkingLevels: [
        { id: "off", label: "off" },
        { id: "low", label: "on" },
        { id: "ultra", label: "ultra" },
      ],
      thinkingDefault: "off",
      tags: ["default", "configured"],
    },
    {
      id: "glm-5.3",
      name: "GLM-5.3",
      provider: "zai",
      available: true,
      supportsTools: true,
    },
    {
      id: "anthropic/claude-opus",
      name: "Claude Opus",
      provider: "openrouter",
      available: false,
      unavailableReason: "auth-failed",
    },
    {
      id: "claude-opus",
      name: "Claude Opus (Claude CLI)",
      provider: "claude-cli",
      available: false,
      unavailableReason: "missing-auth",
    },
    {
      id: "hermes-3",
      name: "Hermes 3",
      provider: "venice",
      available: true,
      supportsTools: false,
    },
  ],
  providerOutcomes: [{ provider: "zai", status: "ready" }],
};

function memoryStore() {
  const rows = new Map<string, ModelSelection>();
  return {
    lookup: async (key: string) => rows.get(key),
    register: async (key: string, value: ModelSelection) => {
      rows.set(key, value);
    },
    entries: async () =>
      [...rows].map(([key, value]) => ({ key, value, createdAt: 0 })),
  };
}

function setup(
  config: Record<string, unknown>,
  starting: readonly string[] = ["GLM 5.3 Flash"],
) {
  const routes: Record<string, Handler> = {};
  const api = {
    config: {},
    registerHttpRoute: vi.fn((opts) => {
      routes[opts.path] = opts.handler;
    }),
  } as unknown as OpenClawPluginApi;
  const store = memoryStore();
  const selection = createModelSelection(store);
  const deps = {
    list: vi.fn(async (_params: Parameters<ModelsDeps["list"]>[0]) => LIST),
    readConfig: () => config,
    selection,
    starting: createStartingModel(
      store,
      MODELS_CONFIG.parse({ chat: starting }),
    ),
    consoleStarting: createStartingModel(
      store,
      MODELS_CONFIG.parse({ console: ["GLM 5.3"] }),
      "console",
    ),
  } satisfies ModelsDeps;
  registerModelsHttp(api, deps);
  return { routes, deps, selection };
}

async function call(
  handler: Handler | undefined,
  method: string,
  url: string,
  body?: unknown,
) {
  const req = Object.assign(
    Readable.from(
      body === undefined ? [] : [Buffer.from(JSON.stringify(body))],
    ),
    { method, url, headers: {}, socket: new Socket() },
  );
  let status = 0;
  let json = "";
  const res = {
    headersSent: false,
    setHeader: vi.fn(),
    writeHead: (s: number) => {
      status = s;
    },
    end: (data?: string) => {
      json = data ?? "";
    },
  };
  await handler?.(req, res);
  return { status, body: JSON.parse(json || "{}") };
}

const CONFIG = {
  agents: {
    entries: { kazusa: {}, airi: {} },
    defaults: {
      model: { primary: "zai/glm-5.3-flash" },
      models: { "zai/glm-5.3-flash": { alias: "GLM" } },
    },
  },
};

describe("registerModelsHttp", () => {
  it("serves the models the world has keys for, with the current one", async () => {
    const { routes, deps } = setup(CONFIG);
    const { status, body } = await call(
      routes["/kazusa/models"],
      "GET",
      "/kazusa/models?refresh=1",
    );
    expect(status).toBe(200);
    expect(deps.list).toHaveBeenCalledWith(
      expect.objectContaining({ refresh: true }),
    );
    expect(body.current).toBe("zai/glm-5.3-flash");
    expect(body.configured).toBe("zai/glm-5.3-flash");
    expect(body.thinking).toBeUndefined();
    expect(body.providers).toEqual([{ provider: "zai", status: "ready" }]);
    expect(body.models).toEqual([
      expect.objectContaining({
        ref: "zai/glm-5.3-flash",
        alias: "GLM",
        available: true,
        thinkingLevels: [
          { id: "off", label: "off" },
          { id: "low", label: "on" },
        ],
        thinkingDefault: "off",
      }),
      expect.objectContaining({ ref: "zai/glm-5.3" }),
      // A key that was added but rejected still shows; no key at all doesn't.
      expect.objectContaining({
        ref: "openrouter/anthropic/claude-opus",
        available: false,
        unavailableReason: "auth-failed",
      }),
    ]);
  });

  it("gives the console its own default, whatever the world picks", async () => {
    const config = {
      agents: {
        ...CONFIG.agents,
        entries: { ...CONFIG.agents.entries, console: {} },
        defaults: {
          ...CONFIG.agents.defaults,
          systemAgent: { agentId: "console" },
        },
      },
    };
    const { routes } = setup(config);
    // A world catalog read works out both defaults.
    await call(routes["/kazusa/models"], "GET", "/kazusa/models");
    await call(routes["/kazusa/model"], "POST", "/", {
      ref: "zai/glm-5.3-flash",
    });

    const read = async (agentId: string) =>
      (await call(routes["/kazusa/models"], "GET", `/?agentId=${agentId}`))
        .body;
    expect(await read("console")).toMatchObject({
      current: "zai/glm-5.3",
      configured: "zai/glm-5.3",
    });
    // A character still follows the world's pick.
    expect((await read("airi")).current).toBe("zai/glm-5.3-flash");

    await call(routes["/kazusa/model"], "POST", "/", {
      ref: "zai/glm-5.3-flash",
      agentId: "console",
    });
    expect((await read("console")).current).toBe("zai/glm-5.3-flash");
    const reset = await call(routes["/kazusa/model"], "POST", "/", {
      ref: null,
      agentId: "console",
    });
    expect(reset.body.current).toBe("zai/glm-5.3");
  });

  it("picks the model every character runs on without touching config", async () => {
    const { routes, selection } = setup(CONFIG);
    const { status, body } = await call(
      routes["/kazusa/model"],
      "POST",
      "/kazusa/model",
      { ref: "zai/glm-5.3" },
    );
    expect(status).toBe(200);
    expect(body).toEqual({ current: "zai/glm-5.3" });
    expect(await selection.read()).toEqual({ model: "zai/glm-5.3" });
    const after = await call(routes["/kazusa/models"], "GET", "/kazusa/models");
    expect(after.body.current).toBe("zai/glm-5.3");
    expect(after.body.configured).toBe("zai/glm-5.3-flash");
  });

  it("refuses models outside the catalog or without credentials", async () => {
    const { routes, selection } = setup(CONFIG);
    const unknown = await call(routes["/kazusa/model"], "POST", "/", {
      ref: "zai/nope",
    });
    expect(unknown.status).toBe(404);
    const locked = await call(routes["/kazusa/model"], "POST", "/", {
      ref: "openrouter/anthropic/claude-opus",
    });
    expect(locked.status).toBe(409);
    expect(locked.body.error).toContain("auth-failed");
    const keyless = await call(routes["/kazusa/model"], "POST", "/", {
      ref: "claude-cli/claude-opus",
    });
    expect(keyless.status).toBe(404);
    expect(await selection.read()).toEqual({});
  });

  it("leaves out models that can't call tools, for every scope", async () => {
    const { routes, selection } = setup(CONFIG);
    for (const url of ["/", "/?agentId=airi"]) {
      const { body } = await call(routes["/kazusa/models"], "GET", url);
      const refs = ModelsResponseSchema.parse(body).models.map(
        (model) => model.ref,
      );
      expect(refs).toContain("zai/glm-5.3");
      expect(refs).not.toContain("venice/hermes-3");
    }
    const picked = await call(routes["/kazusa/model"], "POST", "/", {
      ref: "venice/hermes-3",
    });
    expect(picked.status).toBe(404);
    expect(await selection.read()).toEqual({});
  });

  it("keeps the reasoning level beside the model, and clears it", async () => {
    const { routes, selection } = setup(CONFIG);
    await selection.update({ model: "zai/glm-5.3-flash" });
    const set = await call(routes["/kazusa/thinking"], "POST", "/", {
      level: "off",
    });
    expect(set.body).toEqual({ thinking: "off" });
    expect(await selection.read()).toEqual({
      model: "zai/glm-5.3-flash",
      thinking: "off",
    });
    const cleared = await call(routes["/kazusa/thinking"], "POST", "/", {
      level: null,
    });
    expect(cleared.body).toEqual({});
    expect(await selection.read()).toEqual({ model: "zai/glm-5.3-flash" });
    const unsupported = await call(routes["/kazusa/thinking"], "POST", "/", {
      level: "max",
    });
    expect(unsupported.status).toBe(409);
    expect(await selection.read()).toEqual({ model: "zai/glm-5.3-flash" });
  });

  it("keeps per-agent choices isolated and returns explicit and inherited values", async () => {
    const { routes, deps, selection } = setup(CONFIG);
    await selection.update({ model: "zai/glm-5.3-flash", thinking: "low" });
    const picked = await call(routes["/kazusa/model"], "POST", "/", {
      agentId: "airi",
      ref: "zai/glm-5.3",
    });
    expect(ModelSelectResponseSchema.parse(picked.body)).toEqual({
      agentId: "airi",
      current: "zai/glm-5.3",
    });
    expect(deps.list).toHaveBeenCalledWith({
      agentId: "airi",
      refresh: false,
    });
    const response = await call(
      routes["/kazusa/models"],
      "GET",
      "/?agentId=airi&refresh=1",
    );
    const body = ModelsResponseSchema.parse(response.body);
    expect(body).toMatchObject({
      agentId: "airi",
      current: "zai/glm-5.3",
      thinking: "low",
      overrides: { model: "zai/glm-5.3" },
    });
    expect(deps.list).toHaveBeenCalledWith({
      agentId: "airi",
      refresh: true,
    });
    expect(await selection.read("kazusa")).toEqual({
      model: "zai/glm-5.3-flash",
      thinking: "low",
    });
    const world = await call(routes["/kazusa/models"], "GET", "/");
    expect(world.body.current).toBe("zai/glm-5.3-flash");
    expect(world.body.agentId).toBeUndefined();
  });

  it("offers a character what only the world's catalog has yet", async () => {
    const { routes, deps, selection } = setup(CONFIG);
    const added = { ...LIST.models[1], id: "glm-6", name: "GLM 6" };
    deps.list.mockImplementation(async ({ agentId }: { agentId?: string }) =>
      agentId
        ? LIST
        : {
            ...LIST,
            // The world has a login for `claude-cli` that this character lacks.
            models: [
              ...LIST.models.map((model) =>
                model.provider === "claude-cli"
                  ? {
                      ...LIST.models[1],
                      id: model.id,
                      provider: model.provider,
                    }
                  : model,
              ),
              added,
            ],
          },
    );
    const { body } = await call(
      routes["/kazusa/models"],
      "GET",
      "/?agentId=airi",
    );
    const refs = ModelsResponseSchema.parse(body).models.map(({ ref }) => ref);
    expect(refs.filter((ref) => ref === "zai/glm-6")).toHaveLength(1);
    expect(new Set(refs).size).toBe(refs.length);
    expect(refs).not.toContain("claude-cli/claude-opus");
    const picked = await call(routes["/kazusa/model"], "POST", "/", {
      agentId: "airi",
      ref: "zai/glm-6",
    });
    expect(picked.status).toBe(200);
    expect(await selection.overrides("airi")).toEqual({ model: "zai/glm-6" });
  });

  it("validates thinking against the agent's effective model and catalog", async () => {
    const { routes, deps, selection } = setup(CONFIG);
    // The same model can have different availability for another agent.
    deps.list.mockImplementation(async ({ agentId }: { agentId?: string }) => ({
      ...LIST,
      models: LIST.models.map((model) => ({
        ...model,
        available: agentId !== "airi",
      })),
    }));
    const locked = await call(routes["/kazusa/model"], "POST", "/", {
      agentId: "airi",
      ref: "zai/glm-5.3-flash",
    });
    expect(locked.status).toBe(409);
    expect(await selection.overrides("airi")).toEqual({});

    deps.list.mockImplementation(async () => LIST);
    await selection.update({ model: "zai/glm-5.3" });
    await selection.update({ model: "zai/glm-5.3-flash" }, "airi");
    const set = await call(routes["/kazusa/thinking"], "POST", "/", {
      agentId: "airi",
      level: "low",
    });
    expect(set.status).toBe(200);
    expect(ThinkingSelectResponseSchema.parse(set.body)).toEqual({
      agentId: "airi",
      thinking: "low",
    });
    const unsupported = await call(routes["/kazusa/thinking"], "POST", "/", {
      agentId: "kazusa",
      level: "low",
    });
    expect(unsupported.status).toBe(409);
    expect(await selection.read("kazusa")).toEqual({ model: "zai/glm-5.3" });
  });

  it("clears each override independently, returning the inherited choice", async () => {
    const { routes, selection } = setup(CONFIG);
    await selection.update({ model: "zai/glm-5.3-flash", thinking: "low" });
    await selection.update({ model: "zai/glm-5.3", thinking: "off" }, "airi");
    const model = await call(routes["/kazusa/model"], "POST", "/", {
      agentId: "airi",
      ref: null,
    });
    expect(model.body).toEqual({
      agentId: "airi",
      current: "zai/glm-5.3-flash",
    });
    expect(await selection.overrides("airi")).toEqual({ thinking: "off" });
    const thinking = await call(routes["/kazusa/thinking"], "POST", "/", {
      agentId: "airi",
      level: null,
    });
    expect(thinking.body).toEqual({ agentId: "airi", thinking: "low" });
    expect(await selection.overrides("airi")).toEqual({});
    const world = await call(routes["/kazusa/model"], "POST", "/", {
      ref: null,
    });
    expect(world.body).toEqual({ current: "zai/glm-5.3-flash" });
    expect(await selection.read()).toEqual({ thinking: "low" });
  });

  it("reports native per-agent primaries before any plugin choice", async () => {
    const { routes } = setup({
      ...CONFIG,
      agents: {
        ...CONFIG.agents,
        entries: {
          kazusa: {},
          airi: { model: { primary: "zai/glm-5.3" } },
        },
      },
    });
    const result = await call(
      routes["/kazusa/models"],
      "GET",
      "/?agentId=airi",
    );
    expect(result.body).toMatchObject({
      agentId: "airi",
      current: "zai/glm-5.3",
      configured: "zai/glm-5.3",
      overrides: {},
    });
  });

  it("runs an unpicked world on the first starting model a key serves", async () => {
    const { routes, deps } = setup(CONFIG, ["Claude Opus", "GLM 5.3"]);
    const world = await call(routes["/kazusa/models"], "GET", "/");
    // Opus's key was rejected, so the next one runs, ahead of the primary.
    expect(world.body).toMatchObject({
      current: "zai/glm-5.3",
      configured: "zai/glm-5.3",
    });
    expect(await deps.starting.current()).toBe("zai/glm-5.3");
    const agent = await call(routes["/kazusa/models"], "GET", "/?agentId=airi");
    expect(agent.body.current).toBe("zai/glm-5.3");
    const reset = await call(routes["/kazusa/model"], "POST", "/", {
      ref: null,
    });
    expect(reset.body).toEqual({ current: "zai/glm-5.3" });
  });

  it("falls back to the primary when no starting model is served", async () => {
    const { routes, deps } = setup(CONFIG, ["Kimi K3"]);
    const world = await call(routes["/kazusa/models"], "GET", "/");
    expect(world.body.configured).toBe("zai/glm-5.3-flash");
    expect(await deps.starting.current()).toBeUndefined();
  });

  it("rejects unknown agents on every route before reading a catalog or writing", async () => {
    const { routes, deps, selection } = setup(CONFIG);
    const responses = [
      await call(routes["/kazusa/models"], "GET", "/?agentId=missing"),
      await call(routes["/kazusa/model"], "POST", "/", {
        agentId: "missing",
        ref: null,
      }),
      await call(routes["/kazusa/thinking"], "POST", "/", {
        agentId: "missing",
        level: null,
      }),
    ];
    expect(responses.map(({ status }) => status)).toEqual([404, 404, 404]);
    expect(deps.list).not.toHaveBeenCalled();
    expect(await selection.read()).toEqual({});
    expect(await selection.overrides("missing")).toEqual({});
  });

  it("falls back to the world catalog listing when agent-scoped listing fails", async () => {
    const { routes, deps, selection } = setup(CONFIG);
    await selection.update(
      { model: "openrouter/anthropic/claude-opus" },
      "airi",
    );
    deps.list.mockImplementation(async ({ agentId }: { agentId?: string }) => {
      if (agentId === "airi") throw new Error("Agent catalog not published");
      return LIST;
    });
    const { status, body } = await call(
      routes["/kazusa/models"],
      "GET",
      "/?agentId=airi",
    );
    expect(status).toBe(200);
    expect(body.agentId).toBe("airi");
    expect(body.overrides).toEqual({
      model: "openrouter/anthropic/claude-opus",
    });
    expect(body.models.length).toBeGreaterThan(0);
  });
});
