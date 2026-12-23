import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { Readable } from "node:stream";
import { ContextSettingsResponseSchema } from "@kazusa/client";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { afterEach, describe, expect, it } from "vitest";
import { sharedBrainSlots } from "../perception/brain-slots.ts";
import { registerContextHttp } from "./http.ts";

type Handler = (req: unknown, res: unknown) => Promise<boolean>;

function setup(contextEngine: Record<string, unknown> = {}) {
  const routes: Record<string, Handler> = {};
  const stores = new Map<string, Map<string, unknown>>();
  const config = { agents: { list: [{ id: "alice" }, { id: "bob" }] } };
  registerContextHttp({
    config: { gateway: { auth: { token: "test-service-token" } } },
    pluginConfig: { contextEngine },
    registerHttpRoute: (route: { path: string; handler: Handler }) => {
      routes[route.path] = route.handler;
    },
    runtime: {
      config: { current: () => config },
      state: {
        openKeyedStore: ({ namespace }: { namespace: string }) => {
          const store = stores.get(namespace) ?? new Map<string, unknown>();
          stores.set(namespace, store);
          return {
            lookup: async (key: string) => store.get(key),
            register: async (key: string, value: unknown) => {
              store.set(key, value);
            },
          };
        },
      },
      agent: {
        session: {
          getSessionEntryAsync: async () => ({ contextTokens: 1_048_576 }),
        },
      },
    },
  } as unknown as OpenClawPluginApi);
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
    await routes[route.split("?")[0]](req, res);
    return { status: res.statusCode, body: JSON.parse(text) as unknown };
  };
  return { call, stores };
}

const BUILT_IN = {
  maxContextTokens: 64_000,
  onYourMindTokens: 8000,
  peopleLimit: 20,
  placesLimit: 16,
  maxConcurrentBrains: 16,
  answerPlayersFirst: true,
  withPlayerMinSeconds: 4,
  withPlayerMaxSeconds: 12,
  charactersOnlyMinSeconds: 10,
  charactersOnlyMaxSeconds: 30,
  textingMinSeconds: 15,
  textingMaxSeconds: 45,
  groupDelayPerCharacter: 0.5,
  groupDelayMax: 3,
  fatigueWithPlayerPerReply: 1.2,
  fatigueWithPlayerMax: 2,
};

describe("context settings routes", () => {
  afterEach(() => {
    sharedBrainSlots().choose(undefined, 16);
    sharedBrainSlots().choosePlayersFirst(undefined);
  });

  it("reports the world's settings over the plugin config", async () => {
    const { call } = setup({ maxContextTokens: 32_000 });
    const { body } = await call("/kazusa/context/settings");
    expect(ContextSettingsResponseSchema.parse(body)).toEqual({
      inherited: { ...BUILT_IN, maxContextTokens: 32_000 },
      overrides: {},
      effective: { ...BUILT_IN, maxContextTokens: 32_000 },
    });
  });

  it("layers a character's choices over the world's, and says the model's window", async () => {
    const { call } = setup();
    await call("/kazusa/context/settings/save", {
      overrides: { maxContextTokens: 128_000 },
    });
    await call("/kazusa/context/settings/save", {
      agentId: "alice",
      overrides: { onYourMindTokens: 2_000 },
    });
    const { body } = await call("/kazusa/context/settings?agentId=alice");
    expect(ContextSettingsResponseSchema.parse(body)).toEqual({
      agentId: "alice",
      inherited: { ...BUILT_IN, maxContextTokens: 128_000 },
      overrides: { onYourMindTokens: 2_000 },
      effective: {
        ...BUILT_IN,
        maxContextTokens: 128_000,
        onYourMindTokens: 2_000,
      },
      modelContextTokens: 1_048_576,
    });
    // Another character still follows the world.
    const bob = await call("/kazusa/context/settings?agentId=bob");
    expect(ContextSettingsResponseSchema.parse(bob.body).overrides).toEqual({});
  });

  it("replaces a scope's overrides, so a field left out inherits again", async () => {
    const { call } = setup();
    await call("/kazusa/context/settings/save", {
      overrides: { peopleLimit: 30, placesLimit: 4 },
    });
    const { body } = await call("/kazusa/context/settings/save", {
      overrides: { peopleLimit: 30 },
    });
    expect(ContextSettingsResponseSchema.parse(body).effective).toEqual({
      ...BUILT_IN,
      peopleLimit: 30,
    });
  });

  it("ignores a setting that no longer exists", async () => {
    const { call } = setup();
    const { status, body } = await call("/kazusa/context/settings/save", {
      overrides: { shortTermHours: 72, peopleLimit: 30 },
    });
    expect(status).toBe(200);
    expect(ContextSettingsResponseSchema.parse(body).overrides).toEqual({
      peopleLimit: 30,
    });
  });

  it("applies the world's limit on characters thinking at once right away, and never a character's", async () => {
    const { call } = setup();
    await call("/kazusa/context/settings/save", {
      overrides: { maxConcurrentBrains: 4 },
    });
    expect(sharedBrainSlots().limit(16)).toBe(4);

    const alice = await call("/kazusa/context/settings/save", {
      agentId: "alice",
      overrides: { maxConcurrentBrains: 50, peopleLimit: 5 },
    });
    const parsed = ContextSettingsResponseSchema.parse(alice.body);
    expect(parsed.overrides).toEqual({ peopleLimit: 5 });
    expect(parsed.effective.maxConcurrentBrains).toBe(4);
    expect(sharedBrainSlots().limit(16)).toBe(4);

    await call("/kazusa/context/settings/save", { overrides: {} });
    expect(sharedBrainSlots().limit(16)).toBe(16);
  });

  it("applies the world's choice to answer players first right away, and never a character's", async () => {
    const { call } = setup();
    await call("/kazusa/context/settings/save", {
      overrides: { answerPlayersFirst: false },
    });
    expect(sharedBrainSlots().playersFirst(true)).toBe(false);

    const alice = await call("/kazusa/context/settings/save", {
      agentId: "alice",
      overrides: { answerPlayersFirst: true },
    });
    expect(ContextSettingsResponseSchema.parse(alice.body).overrides).toEqual(
      {},
    );
    expect(sharedBrainSlots().playersFirst(true)).toBe(false);

    await call("/kazusa/context/settings/save", { overrides: {} });
    expect(sharedBrainSlots().playersFirst(true)).toBe(true);
  });

  it("refuses unknown characters and settings out of range", async () => {
    const { call } = setup();
    expect((await call("/kazusa/context/settings?agentId=nobody")).status).toBe(
      404,
    );
    expect(
      (
        await call("/kazusa/context/settings/save", {
          overrides: { maxContextTokens: 1_000 },
        })
      ).status,
    ).toBe(400);
  });
});
