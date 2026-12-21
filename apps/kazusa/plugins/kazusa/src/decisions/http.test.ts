import { Socket } from "node:net";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { MODELS_CONFIG } from "../models/config.ts";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { DecisionModelsResponseSchema, type ModelOption } from "@kazusa/client";
import {
  createModelSelection,
  type ModelSelection,
} from "../models/selection.ts";
import { registerDecisionModelsHttp } from "./http.ts";

type Handler = (req: unknown, res: unknown) => Promise<boolean>;

const chat = (ref: string, available = true): ModelOption =>
  ({
    ref,
    provider: ref.split("/")[0],
    id: ref.split("/").slice(1).join("/"),
    name: ref.split("/").at(-1)!,
    available,
  }) as ModelOption;

function setup(
  keys: readonly string[],
  chatModels?: () => Promise<readonly ModelOption[]>,
) {
  const routes: Record<string, Handler> = {};
  const rows = new Map<string, ModelSelection>();
  const api = {
    config: { gateway: { auth: { token: "test-service-token" } } },
    registerHttpRoute: (opts: { path: string; handler: Handler }) => {
      routes[opts.path] = opts.handler;
    },
  } as unknown as OpenClawPluginApi;
  const selection = createModelSelection({
    lookup: async (key: string) => rows.get(key),
    register: async (key: string, value: ModelSelection) => {
      rows.set(key, value);
    },
    entries: async () => [],
  });
  registerDecisionModelsHttp(api, {
    selection,
    keyConfigured: (provider) => keys.includes(provider),
    config: MODELS_CONFIG.parse({}),
    ...(chatModels ? { chatModels } : {}),
  });
  return { routes, selection };
}

async function call(
  handler: Handler | undefined,
  method: string,
  body?: unknown,
) {
  const req = Object.assign(
    Readable.from(
      body === undefined ? [] : [Buffer.from(JSON.stringify(body))],
    ),
    {
      method,
      url: "/",
      headers: { authorization: "Bearer test-service-token" },
      socket: new Socket(),
    },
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
  return { status, body: JSON.parse(json || "{}") as unknown };
}

describe("decision model routes", () => {
  it("offers Jev under each provider, OpenRouter first by default", async () => {
    const { routes } = setup(["openrouter"]);
    const { body } = await call(routes["/kazusa/models/decision"], "GET");
    const state = DecisionModelsResponseSchema.parse(body);
    expect(state.current).toBe("openrouter/jev-latest");
    expect(state.options.map(({ ref, available }) => [ref, available])).toEqual(
      [
        ["openrouter/jev-latest", true],
        ["typesafe/jev-latest", false],
        ["openrp/typesafe/jev-1.14.0", false],
      ],
    );
  });

  it("decides through OpenRP with only an OpenRP key", async () => {
    const { routes } = setup(["openrp"]);
    const { body } = await call(routes["/kazusa/models/decision"], "GET");
    expect(DecisionModelsResponseSchema.parse(body).current).toBe(
      "openrp/typesafe/jev-1.14.0",
    );
  });

  it("keeps the pick in Kazusa's selection, refusing one without a key", async () => {
    const select = (keys: readonly string[]) => {
      const world = setup(keys);
      return {
        ...world,
        pick: (ref: string) =>
          call(world.routes["/kazusa/models/decision/select"], "POST", { ref }),
      };
    };
    const without = select(["openrouter"]);
    expect((await without.pick("typesafe/jev-latest")).status).toBe(409);
    expect((await without.pick("typesafe/kev-latest")).status).toBe(404);

    const both = select(["openrouter", "typesafe"]);
    const { body } = await both.pick("typesafe/jev-latest");
    expect(DecisionModelsResponseSchema.parse(body).current).toBe(
      "typesafe/jev-latest",
    );
    expect((await both.selection.read()).decision).toBe("typesafe/jev-latest");

    const none = DecisionModelsResponseSchema.parse(
      (await both.pick("off")).body,
    );
    expect(none.current).toBeUndefined();
    expect((await both.selection.read()).decision).toBe("off");
  });

  it("offers the catalog's chat models as LLM judges after Jev", async () => {
    const { routes } = setup(["openrouter"], async () => [
      chat("openrouter/local-pool"),
      chat("openrp/gemma", false),
    ]);
    const { body } = await call(routes["/kazusa/models/decision"], "GET");
    const state = DecisionModelsResponseSchema.parse(body);
    expect(state.options.slice(3)).toEqual([
      {
        ref: "llm:openrouter/local-pool",
        provider: "openrouter",
        name: "local-pool (LLM)",
        available: true,
      },
      {
        ref: "llm:openrp/gemma",
        provider: "openrp",
        name: "gemma (LLM)",
        available: false,
      },
    ]);
  });

  it("picks a chat model as judge, refusing an unknown or keyless one", async () => {
    const world = setup(["openrouter"], async () => [
      chat("openrouter/local-pool"),
      chat("openrp/gemma", false),
    ]);
    const pick = (ref: string) =>
      call(world.routes["/kazusa/models/decision/select"], "POST", { ref });
    expect((await pick("llm:openrouter/nope")).status).toBe(404);
    expect((await pick("llm:openrp/gemma")).status).toBe(409);
    const { status, body } = await pick("llm:openrouter/local-pool");
    expect(status).toBe(200);
    expect(DecisionModelsResponseSchema.parse(body).current).toBe(
      "llm:openrouter/local-pool",
    );
    expect((await world.selection.read()).decision).toBe(
      "llm:openrouter/local-pool",
    );
  });

  it("still offers Jev when the catalog can't be read", async () => {
    const { routes } = setup(["openrouter"], async () => {
      throw new Error("gateway down");
    });
    const { body } = await call(routes["/kazusa/models/decision"], "GET");
    expect(DecisionModelsResponseSchema.parse(body).options).toHaveLength(3);
  });
});
