import { Socket } from "node:net";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import {
  MODEL_OFF,
  NightModelsResponseSchema,
  type ModelOption,
} from "@kazusa/client";
import {
  createModelSelection,
  type ModelSelection,
} from "../models/selection.ts";
import { registerNightModelsHttp } from "./night-http.ts";

type Handler = (req: unknown, res: unknown) => Promise<boolean>;

const chat = (ref: string, available = true): ModelOption =>
  ({
    ref,
    provider: ref.split("/")[0],
    id: ref.split("/").slice(1).join("/"),
    name: ref.split("/").at(-1)!,
    available,
  }) as ModelOption;

function setup(fallback?: string) {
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
  registerNightModelsHttp(api, {
    selection,
    chatModels: async () => [
      chat("openrouter/night-pool"),
      chat("openrouter/local-pool"),
      chat("anthropic/claude-x", false),
    ],
    ...(fallback ? { fallback } : {}),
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

describe("night model routes", () => {
  const get = async (routes: Record<string, Handler>) =>
    NightModelsResponseSchema.parse(
      (await call(routes["/kazusa/models/night"], "GET")).body,
    );

  it("offers the chat models, and runs none until one is picked", async () => {
    const { routes } = setup();
    const state = await get(routes);
    expect(state.current).toBeUndefined();
    expect(state.options.map(({ ref, available }) => [ref, available])).toEqual(
      [
        ["openrouter/night-pool", true],
        ["openrouter/local-pool", true],
        ["anthropic/claude-x", false],
      ],
    );
  });

  it("keeps a pick in Kazusa's selection, refusing one without a key", async () => {
    const { routes, selection } = setup();
    const select = (ref: string) =>
      call(routes["/kazusa/models/night/select"], "POST", { ref });
    expect((await select("openrouter/night-pool")).status).toBe(200);
    expect((await selection.read()).night).toBe("openrouter/night-pool");
    expect((await get(routes)).current).toBe("openrouter/night-pool");
    expect((await select("anthropic/claude-x")).status).toBe(409);
    expect((await select("nowhere/model")).status).toBe(404);
    expect((await selection.read()).night).toBe("openrouter/night-pool");
  });

  it("runs the configured model while none is picked, and none when turned off", async () => {
    const { routes } = setup("openrouter/local-pool");
    expect(await get(routes)).toMatchObject({
      current: "openrouter/local-pool",
      fallback: "openrouter/local-pool",
    });
    await call(routes["/kazusa/models/night/select"], "POST", {
      ref: MODEL_OFF,
    });
    const off = await get(routes);
    expect(off.current).toBeUndefined();
    expect(off.fallback).toBe("openrouter/local-pool");
  });
});
