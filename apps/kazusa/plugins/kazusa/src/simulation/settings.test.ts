import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { Readable } from "node:stream";
import { SimulationSettingsResponseSchema } from "@kazusa/client";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  registerSimulation,
  resetSimulation,
  simulationNow,
} from "./settings.ts";

type Handler = (req: unknown, res: unknown) => Promise<boolean>;

const BUILT_IN = {
  slowAfterHours: 6,
  slowTurnMinutes: 90,
  minActivityMinutes: 10,
};

function setup(
  pluginConfig: Record<string, unknown> = {},
  store = new Map<string, unknown>(),
) {
  const routes: Record<string, Handler> = {};
  let start = async (): Promise<void> => {};
  const api = {
    config: { gateway: { auth: { token: "test-service-token" } } },
    pluginConfig,
    logger: { warn: vi.fn() },
    on: (_name: string, handler: () => Promise<void>) => {
      start = handler;
    },
    registerHttpRoute: (route: { path: string; handler: Handler }) => {
      routes[route.path] = route.handler;
    },
    runtime: {
      state: {
        openKeyedStore: () => ({
          lookup: async (key: string) => store.get(key),
          register: async (key: string, value: unknown) => {
            store.set(key, value);
          },
        }),
      },
    },
  } as unknown as OpenClawPluginApi;
  registerSimulation(api);
  const call = async (route: string, body?: unknown) => {
    const req = Readable.from(
      body === undefined ? [] : [Buffer.from(JSON.stringify(body))],
    ) as unknown as IncomingMessage;
    Object.assign(req, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: "Bearer test-service-token" },
      url: route,
      socket: new Socket(),
    });
    const res = new ServerResponse(req);
    let text = "";
    res.write = ((chunk: string) => ((text += chunk), true)) as never;
    res.end = ((chunk?: string) => {
      if (chunk) text += chunk;
      return res;
    }) as never;
    await routes[route](req, res);
    return { status: res.statusCode, body: JSON.parse(text) as unknown };
  };
  return { api, call, store, start: () => start() };
}

describe("simulation settings", () => {
  afterEach(resetSimulation);

  it("starts from the plugin config", async () => {
    const { api, call } = setup({
      simulation: { slowAfterHours: "never" },
      taskman: { minDuration: 20 },
    });
    const settings = {
      ...BUILT_IN,
      slowAfterHours: "never",
      minActivityMinutes: 20,
    };
    expect(simulationNow(api)).toEqual(settings);
    const { body } = await call("/kazusa/simulation/settings");
    expect(SimulationSettingsResponseSchema.parse(body)).toEqual({
      inherited: settings,
      overrides: {},
      effective: settings,
    });
  });

  it("applies a save at once, and again after a restart", async () => {
    const { api, call, store } = setup();
    const { body } = await call("/kazusa/simulation/settings/save", {
      overrides: { slowTurnMinutes: 45 },
    });
    expect(SimulationSettingsResponseSchema.parse(body).effective).toEqual({
      ...BUILT_IN,
      slowTurnMinutes: 45,
    });
    expect(simulationNow(api).slowTurnMinutes).toBe(45);

    resetSimulation();
    const again = setup({}, store);
    expect(simulationNow(again.api).slowTurnMinutes).toBe(90);
    await again.start();
    expect(simulationNow(again.api).slowTurnMinutes).toBe(45);
  });

  it("refuses what is out of range", async () => {
    const { call, store } = setup();
    const { status } = await call("/kazusa/simulation/settings/save", {
      overrides: { slowTurnMinutes: 1 },
    });
    expect(status).toBe(400);
    expect(store.size).toBe(0);
  });
});
