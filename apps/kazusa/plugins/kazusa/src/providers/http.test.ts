import { Socket } from "node:net";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type {
  OpenClawConfig,
  OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import {
  CUSTOM_PROVIDER_IDS,
  ProviderSummarySchema,
  ProvidersResponseSchema,
} from "@kazusa/client";
import type { CustomProvider } from "./custom.ts";
import { registerProvidersHttp, type ProvidersDeps } from "./http.ts";

type Handler = (req: unknown, res: unknown) => Promise<boolean>;

function setup(
  initial: Record<string, unknown>,
  env: NodeJS.ProcessEnv = {},
  saved: readonly string[] = [],
) {
  const config = initial as OpenClawConfig;
  const profiles = new Map<string, string>(saved.map((id) => [id, "k"]));
  /** Providers whose server doesn't answer. */
  const down = new Set<string>();
  /**
   * A catalog where the key "bad" is rejected and every other one serves a
   * model.
   */
  const catalog = () => ({
    models: [...profiles]
      .filter(([provider, key]) => key !== "bad" && !down.has(provider))
      .map(([provider]) => ({ id: "m", name: "M", provider })),
    providerOutcomes: [...profiles].map(([provider, key]) => ({
      provider,
      status:
        key === "bad"
          ? "auth-rejected"
          : down.has(provider)
            ? "unavailable"
            : "ready",
    })),
  });
  const routes: Record<string, Handler> = {};
  const api = {
    config: { gateway: { auth: { token: "test-service-token" } } },
    registerHttpRoute: vi.fn((opts: { path: string; handler: Handler }) => {
      routes[opts.path] = opts.handler;
    }),
  } as unknown as OpenClawPluginApi;
  const deps = {
    readConfig: () => config,
    env: () => env,
    keys: {
      has: (provider: string) => profiles.has(provider),
      read: (provider: string) => profiles.get(provider),
      save: vi.fn(async (provider: string, key: string) => {
        profiles.set(provider, key);
      }),
      remove: vi.fn(async (provider: string) => {
        profiles.delete(provider);
      }),
    },
    call: vi.fn(async () => ({ refreshed: true })),
    catalog: vi.fn<() => Promise<unknown>>(async () => catalog()),
    /** Waiting only moves the test clock. */
    wait: vi.fn(async (ms: number) => {
      clock.ms += ms;
    }),
    now: () => clock.ms,
    addresses: {
      read: async (entry) => addresses.get(entry.id),
      write: vi.fn(async (entry, address) => {
        if (address) addresses.set(entry.id, address);
        else addresses.delete(entry.id);
      }),
    },
    checkOwn: vi.fn(async () => undefined as string | undefined),
    decidesOnly: vi.fn(async () => false),
    custom: {
      list: () => [...own.values()].filter(({ id }) => profiles.has(id)),
      save: vi.fn(async (provider: CustomProvider, key: string) => {
        profiles.set(provider.id, key);
        own.set(provider.id, provider);
      }),
    },
    picked: vi.fn(async () => new Set<string>()),
    lookUp: vi.fn<ProvidersDeps["lookUp"]>(async (address) => ({
      address,
      models: [],
    })),
    saved: vi.fn(),
    pause: {
      read: async () => pausing.enabled,
      write: vi.fn(async (enabled: boolean) => {
        pausing.enabled = enabled;
      }),
    },
  } satisfies ProvidersDeps;
  const own = new Map<string, CustomProvider>();
  const pausing = { enabled: true };
  const addresses = new Map<string, string>();
  const clock = { ms: 0 };
  registerProvidersHttp(api, deps);
  return { routes, deps, profiles, down, catalog, clock, addresses };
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

/** A world as `apps/kazusa/base.json` makes it, plus one key set by hand. */
const WORLD = {
  plugins: { allow: ["kazusa", "openrouter", "venice", "zai"] },
  models: {
    providers: {
      zai: { apiKey: { source: "env", provider: "default", id: "ZAI_KEY" } },
    },
  },
};

describe("registerProvidersHttp", () => {
  it("says where each key comes from", async () => {
    const { routes } = setup(WORLD, { VENICE_API_KEY: "v" }, ["openrouter"]);
    const { body } = await call(routes["/kazusa/providers"], "GET");
    const { providers } = ProvidersResponseSchema.parse(body);
    expect(providers.map(({ id, key }) => [id, key])).toEqual([
      ["openrouter", "profile"],
      ["speechcpp", "none"],
      ["typesafe", "none"],
      ["venice", "env"],
      ["zai", "config"],
    ]);
  });

  it("pauses on a provider problem until the owner turns it off", async () => {
    const { routes, deps } = setup(WORLD);
    const list = async () =>
      ProvidersResponseSchema.parse(
        (await call(routes["/kazusa/providers"], "GET")).body,
      ).pauseOnProblem;
    expect(await list()).toBe(true);
    const { body } = await call(routes["/kazusa/providers/pause"], "POST", {
      enabled: false,
    });
    expect(body).toEqual({ pauseOnProblem: false });
    expect(deps.pause.write).toHaveBeenCalledWith(false);
    expect(await list()).toBe(false);
  });

  it("saves and removes a key as an auth profile, never in the config", async () => {
    const { routes, deps, profiles } = setup(WORLD);
    const before = JSON.stringify(WORLD);
    const saved = await call(routes["/kazusa/providers/key"], "POST", {
      provider: "venice",
      key: " vapi_x ",
    });
    expect(ProviderSummarySchema.parse(saved.body).key).toBe("profile");
    expect(profiles.get("venice")).toBe("vapi_x");
    expect(deps.saved).toHaveBeenCalledWith("venice");
    expect(deps.call).toHaveBeenCalledWith("models.authRefresh", {
      operation: "login",
    });
    const removed = await call(routes["/kazusa/providers/remove"], "POST", {
      provider: "venice",
    });
    expect(ProviderSummarySchema.parse(removed.body).key).toBe("none");
    expect(profiles.has("venice")).toBe(false);
    expect(deps.call).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(WORLD)).toBe(before);
  });

  it("saves TypeSafe's key as a profile too", async () => {
    const { routes, profiles } = setup(WORLD);
    const { body } = await call(routes["/kazusa/providers/key"], "POST", {
      provider: "typesafe",
      key: "ts",
    });
    expect(ProviderSummarySchema.parse(body).key).toBe("profile");
    expect(profiles.get("typesafe")).toBe("ts");
  });

  it("connects a server on this computer without a key", async () => {
    const { routes, profiles } = setup({
      plugins: { allow: ["kazusa", "ollama", "venice"] },
    });
    const { body } = await call(routes["/kazusa/providers/key"], "POST", {
      provider: "ollama",
    });
    expect(ProviderSummarySchema.parse(body)).toMatchObject({
      key: "profile",
      local: true,
    });
    expect(profiles.get("ollama")).toBe("local");

    const keyless = await call(routes["/kazusa/providers/key"], "POST", {
      provider: "venice",
      key: " ",
    });
    expect(keyless.status).toBe(400);
    expect(profiles.has("venice")).toBe(false);
  });

  it("takes back a new key the provider rejects, and says why", async () => {
    const { routes, deps, profiles } = setup(WORLD);
    const { status, body } = await call(
      routes["/kazusa/providers/key"],
      "POST",
      {
        provider: "venice",
        key: "bad",
      },
    );
    expect(status).toBe(422);
    expect(body).toEqual({ error: "Venice AI rejected this key." });
    expect(profiles.has("venice")).toBe(false);
    expect(deps.saved).not.toHaveBeenCalled();
  });

  it("doesn't blame a key the Gateway never read", async () => {
    const { routes, deps, profiles } = setup(WORLD, {}, ["openrouter"]);
    deps.call.mockRejectedValueOnce(new Error("gateway timeout after 60000ms"));
    const { status, body } = await call(
      routes["/kazusa/providers/key"],
      "POST",
      { provider: "openrouter", key: "new" },
    );
    expect(status).toBe(422);
    expect(body).toEqual({
      error:
        "Couldn't check OpenRouter's key: Kazusa is too busy to read it right now (gateway timeout after 60000ms). Try again in a minute.",
    });
    // The catalog would still list the old key's models: it isn't asked.
    expect(deps.catalog).not.toHaveBeenCalled();
    expect(profiles.get("openrouter")).toBe("k");
  });

  it("waits for a busy Gateway to ask the provider with the new key", async () => {
    const { routes, deps, profiles, catalog } = setup(WORLD);
    // What a busy Gateway lists right after reading the key (2026-12-05).
    const asking = { models: [], pendingProviders: ["venice"] };
    deps.catalog
      .mockResolvedValueOnce(asking)
      .mockResolvedValueOnce(asking)
      .mockImplementation(async () => catalog());
    const { status } = await call(routes["/kazusa/providers/key"], "POST", {
      provider: "venice",
      key: "new",
    });
    expect(status).toBe(200);
    expect(profiles.get("venice")).toBe("new");
    expect(deps.wait).toHaveBeenCalledTimes(2);
  });

  it("gives up on a provider that is still being asked after a minute", async () => {
    const { routes, deps, profiles } = setup(WORLD);
    deps.catalog.mockResolvedValue({
      models: [],
      pendingProviders: ["venice"],
    });
    const { status, body } = await call(
      routes["/kazusa/providers/key"],
      "POST",
      { provider: "venice", key: "new" },
    );
    expect(status).toBe(422);
    expect(body).toEqual({
      error:
        "Venice AI is taking too long to list its models. Try again in a minute.",
    });
    expect(deps.wait).toHaveBeenCalledTimes(60);
    expect(profiles.has("venice")).toBe(false);
  });

  it("counts slow catalog reads against the minute", async () => {
    const { routes, deps, clock } = setup(WORLD);
    deps.catalog.mockImplementation(async () => {
      clock.ms += 5_000;
      return { models: [], pendingProviders: ["venice"] };
    });
    const { status } = await call(routes["/kazusa/providers/key"], "POST", {
      provider: "venice",
      key: "new",
    });
    expect(status).toBe(422);
    // 5 s reads and 1 s waits: the last read starts at the minute, not 6 min.
    expect(deps.catalog).toHaveBeenCalledTimes(11);
    expect(clock.ms).toBe(65_000);
  });

  it.each([
    [
      "models the old key served",
      {
        models: [
          { id: "m", name: "M", provider: "openrouter", available: true },
        ],
        providerOutcomes: [{ provider: "openrouter", status: "ready" }],
      },
    ],
    [
      "the old key's rejection",
      {
        models: [],
        providerOutcomes: [{ provider: "openrouter", status: "auth-rejected" }],
      },
    ],
  ])(
    "doesn't judge a new key by %s while the provider is still being asked",
    async (_, before) => {
      const { routes, deps, profiles } = setup(WORLD, {}, ["openrouter"]);
      deps.catalog.mockResolvedValue({
        ...before,
        pendingProviders: ["openrouter"],
      });
      const { status, body } = await call(
        routes["/kazusa/providers/key"],
        "POST",
        { provider: "openrouter", key: "new" },
      );
      expect(status).toBe(422);
      expect(body).toEqual({
        error:
          "OpenRouter is taking too long to list its models. Try again in a minute.",
      });
      expect(profiles.get("openrouter")).toBe("k");
    },
  );

  it("puts the old key back when its replacement fails", async () => {
    const { routes, deps, profiles } = setup(WORLD, {}, ["openrouter"]);
    const { status } = await call(routes["/kazusa/providers/key"], "POST", {
      provider: "openrouter",
      key: "bad",
    });
    expect(status).toBe(422);
    expect(profiles.get("openrouter")).toBe("k");
    // The Gateway is made to read the old key again.
    expect(deps.call).toHaveBeenLastCalledWith("models.authRefresh", {
      operation: "login",
    });
  });

  it("puts the old key back when the check itself fails", async () => {
    const { routes, deps, profiles } = setup(WORLD, {}, ["openrouter"]);
    vi.mocked(deps.catalog).mockRejectedValueOnce(new Error("Gateway busy"));
    const { status, body } = await call(
      routes["/kazusa/providers/key"],
      "POST",
      {
        provider: "openrouter",
        key: "unchecked",
      },
    );
    expect(status).toBe(422);
    expect(body).toEqual({
      error: "Couldn't check OpenRouter's models: Gateway busy",
    });
    expect(profiles.get("openrouter")).toBe("k");
  });

  it("never lets a failed save undo a save that came in meanwhile", async () => {
    const { routes, deps, profiles, catalog } = setup(WORLD, {}, [
      "openrouter",
    ]);
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    // The first check waits until the second save has been sent.
    vi.mocked(deps.catalog).mockImplementationOnce(async () => {
      await gate;
      return catalog();
    });
    const first = call(routes["/kazusa/providers/key"], "POST", {
      provider: "openrouter",
      key: "bad",
    });
    const second = call(routes["/kazusa/providers/key"], "POST", {
      provider: "openrouter",
      key: "good",
    });
    release();
    expect((await first).status).toBe(422);
    expect((await second).status).toBe(200);
    expect(profiles.get("openrouter")).toBe("good");
  });

  it("takes back a server on this computer that doesn't answer", async () => {
    const { routes, profiles, down } = setup({
      plugins: { allow: ["kazusa", "ollama"] },
    });
    down.add("ollama");
    const { status, body } = await call(
      routes["/kazusa/providers/key"],
      "POST",
      {
        provider: "ollama",
      },
    );
    expect(status).toBe(422);
    expect(body).toEqual({
      error: "Couldn't reach Ollama on this computer. Is it running?",
    });
    expect(profiles.has("ollama")).toBe(false);
  });

  it("moves a server to another address, and back when nothing answers there", async () => {
    const { routes, profiles, down, addresses } = setup({
      plugins: { allow: ["kazusa", "ollama"] },
    });
    const save = (body: object) =>
      call(routes["/kazusa/providers/key"], "POST", {
        provider: "ollama",
        ...body,
      });
    const moved = await save({ address: "192.168.1.5:11434/" });
    expect(ProviderSummarySchema.parse(moved.body)).toMatchObject({
      address: "http://192.168.1.5:11434",
      defaultAddress: "http://127.0.0.1:11434",
    });
    expect(addresses.get("ollama")).toBe("http://192.168.1.5:11434");

    down.add("ollama");
    expect(await save({ address: "10.0.0.9:11434" })).toEqual({
      status: 422,
      body: {
        error: "Couldn't reach Ollama at 10.0.0.9:11434. Is it running there?",
      },
    });
    expect(addresses.get("ollama")).toBe("http://192.168.1.5:11434");
    expect(profiles.get("ollama")).toBe("local");

    down.delete("ollama");
    expect((await save({ address: "" })).status).toBe(200);
    expect(addresses.has("ollama")).toBe(false);
    expect((await save({ address: "nonsense address" })).status).toBe(400);
  });

  it("puts the address back when the key can't be saved", async () => {
    const { routes, deps, addresses } = setup({
      plugins: { allow: ["kazusa", "ollama"] },
    });
    deps.keys.save.mockRejectedValueOnce(
      new Error("The key store is busy. Try again."),
    );
    await call(routes["/kazusa/providers/key"], "POST", {
      provider: "ollama",
      address: "192.168.1.5:11434",
    }).catch(() => undefined);
    expect(addresses.has("ollama")).toBe(false);
  });

  it("checks speech.cpp itself where it is said to run", async () => {
    const { routes, profiles, deps, addresses } = setup({
      plugins: { allow: ["kazusa"] },
    });
    const save = (address: string) =>
      call(routes["/kazusa/providers/key"], "POST", {
        provider: "speechcpp",
        address,
      });
    deps.checkOwn.mockResolvedValueOnce("Nothing answers there.");
    const refused = await save("127.0.0.1:8090");
    expect(refused).toEqual({
      status: 422,
      body: { error: "Nothing answers there." },
    });
    expect(profiles.has("speechcpp")).toBe(false);
    expect(addresses.has("speechcpp")).toBe(false);

    const { body } = await save("127.0.0.1:8090");
    expect(deps.checkOwn).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "speechcpp" }),
      "http://127.0.0.1:8090",
      "local",
    );
    expect(ProviderSummarySchema.parse(body)).toMatchObject({
      key: "profile",
      speech: true,
      address: "http://127.0.0.1:8090",
    });
  });

  it("connects Ollama for its decision models alone", async () => {
    const { routes, deps, profiles } = setup({
      plugins: { allow: ["kazusa", "ollama"] },
    });
    deps.catalog.mockResolvedValue({
      models: [],
      providerOutcomes: [{ provider: "ollama", status: "ready" }],
    });
    const connect = () =>
      call(routes["/kazusa/providers/key"], "POST", {
        provider: "ollama",
      });
    expect((await connect()).status).toBe(422);
    deps.decidesOnly.mockResolvedValueOnce(true);
    expect((await connect()).status).toBe(200);
    expect(profiles.has("ollama")).toBe(true);
    // Not while the Gateway still works with the old key.
    profiles.delete("ollama");
    deps.decidesOnly.mockResolvedValue(true);
    deps.call.mockRejectedValue(new Error("busy"));
    expect((await connect()).status).toBe(422);
    expect(profiles.has("ollama")).toBe(false);
  });

  it("leaves a key set by hand in openclaw.json alone", async () => {
    const { routes, deps } = setup(WORLD);
    const { status } = await call(routes["/kazusa/providers/key"], "POST", {
      provider: "zai",
      key: "z",
    });
    expect(status).toBe(409);
    expect(deps.keys.save).not.toHaveBeenCalled();
    expect(deps.call).not.toHaveBeenCalled();
  });

  it("refuses a provider whose plugin isn't allowed", async () => {
    const { routes } = setup(WORLD);
    const { status } = await call(routes["/kazusa/providers/key"], "POST", {
      provider: "openai",
      key: "sk",
    });
    expect(status).toBe(404);
  });

  it("removes a key even when the Gateway doesn't read the change in time", async () => {
    const { routes, deps, profiles } = setup(WORLD, {}, ["venice"]);
    vi.mocked(deps.call).mockRejectedValue(
      new Error("gateway timeout after 60000ms"),
    );
    const removed = await call(routes["/kazusa/providers/remove"], "POST", {
      provider: "venice",
    });
    expect(removed.status).toBe(200);
    expect(ProviderSummarySchema.parse(removed.body).key).toBe("none");
    expect(profiles.has("venice")).toBe(false);
  });
});

describe("a player's own provider", () => {
  const RIG = {
    label: "My rig",
    address: "http://127.0.0.1:8000/v1",
    models: [{ id: "qwen3", name: "Qwen3", use: "chat" as const }],
  };
  const add = (routes: ReturnType<typeof setup>["routes"], body: object) =>
    call(routes["/kazusa/providers/custom"], "POST", body);

  it("is added without a key, listed, changed in place and removed", async () => {
    const { routes, deps, profiles } = setup(WORLD);
    const added = ProviderSummarySchema.parse((await add(routes, RIG)).body);
    expect(added).toMatchObject({
      id: "custom-1",
      label: "My rig",
      key: "profile",
      custom: { models: RIG.models, keyed: false },
    });
    expect(deps.call).toHaveBeenCalledWith("models.authRefresh", {
      operation: "login",
    });
    expect(deps.addresses.write).not.toHaveBeenCalled();
    expect(deps.saved).toHaveBeenCalledWith("custom-1");

    await add(routes, { ...RIG, provider: "custom-1", key: "sk-1" });
    // No key given: it keeps the one it has.
    const renamed = await add(routes, {
      ...RIG,
      provider: "custom-1",
      label: "Rig 2",
    });
    expect(renamed.body).toMatchObject({
      label: "Rig 2",
      custom: { keyed: true },
    });
    expect(profiles.get("custom-1")).toBe("sk-1");
    expect(deps.lookUp).toHaveBeenLastCalledWith(RIG.address, "sk-1");

    const { providers } = ProvidersResponseSchema.parse(
      (await call(routes["/kazusa/providers"], "GET")).body,
    );
    expect(providers[0]?.label).toBe("Rig 2");
    const removed = await call(routes["/kazusa/providers/remove"], "POST", {
      provider: "custom-1",
    });
    expect(removed.body).toMatchObject({ id: "custom-1", key: "none" });
    expect(profiles.has("custom-1")).toBe(false);
  });

  it("isn't saved when its server doesn't answer or refuses the key", async () => {
    const { routes, deps, profiles } = setup(WORLD);
    deps.lookUp.mockResolvedValueOnce({ problem: "Couldn't reach it." });
    expect(await add(routes, RIG)).toEqual({
      status: 422,
      body: { error: "Couldn't reach it." },
    });
    expect(profiles.size).toBe(0);
  });

  it("sends a saved key only to the server it was saved for", async () => {
    const { routes, deps, profiles } = setup(WORLD);
    profiles.set("openrouter", "sk-or-SECRET");
    const models = (body: object) =>
      call(routes["/kazusa/providers/custom/models"], "POST", body);
    const elsewhere = "http://elsewhere.example/v1";
    expect(
      (await models({ provider: "openrouter", address: elsewhere })).status,
    ).toBe(404);
    expect(deps.lookUp).not.toHaveBeenCalled();

    await add(routes, { ...RIG, key: "sk-1" });
    deps.lookUp.mockClear();
    const moved = { ...RIG, provider: "custom-1", address: elsewhere };
    expect((await models(moved)).status).toBe(422);
    expect((await add(routes, moved)).status).toBe(422);
    expect(deps.lookUp).not.toHaveBeenCalled();
    expect((await add(routes, { ...moved, key: "sk-2" })).status).toBe(200);
    expect(deps.lookUp).toHaveBeenLastCalledWith(elsewhere, "sk-2");
    // A proxy may send another path to another server.
    const path = { ...moved, address: "http://elsewhere.example/b/v1" };
    expect((await models(path)).status).toBe(422);
    expect((await add(routes, path)).status).toBe(422);
    // The same server, written another way.
    await models({ provider: "custom-1", address: "http://elsewhere.example" });
    expect(deps.lookUp).toHaveBeenLastCalledWith(
      "http://elsewhere.example",
      "sk-2",
    );
    await models({ provider: "custom-1", address: elsewhere + "/models" });
    expect(deps.lookUp).toHaveBeenLastCalledWith(elsewhere + "/models", "sk-2");
  });

  it("doesn't undo a key saved, or a removal made, while it asks", async () => {
    const { routes, deps, profiles } = setup(WORLD);
    await add(routes, { ...RIG, key: "old" });
    const slowRename = async () => {
      const asked = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      deps.lookUp.mockImplementationOnce(async (address) => {
        asked.resolve();
        await answer.promise;
        return { address, models: [] };
      });
      const renamed = add(routes, { ...RIG, provider: "custom-1" });
      await asked.promise;
      return { renamed, answer: answer.resolve };
    };
    const first = await slowRename();
    const newer = add(routes, { ...RIG, provider: "custom-1", key: "new" });
    first.answer();
    await Promise.all([first.renamed, newer]);
    expect(profiles.get("custom-1")).toBe("new");

    const second = await slowRename();
    const removal = call(routes["/kazusa/providers/remove"], "POST", {
      provider: "custom-1",
    });
    second.answer();
    await Promise.all([second.renamed, removal]);
    expect(profiles.has("custom-1")).toBe(false);
  });

  it("reuses an id that a pick still names last", async () => {
    const { routes, deps } = setup(WORLD);
    deps.picked.mockResolvedValue(new Set(["custom-1"]));
    expect((await add(routes, RIG)).body).toMatchObject({ id: "custom-2" });
  });

  it("says what is wrong with a request in words", async () => {
    const { routes } = setup(WORLD);
    const { status, body } = await add(routes, { ...RIG, label: "" });
    expect(status).toBe(400);
    expect((body as { error: string }).error).not.toContain("{");
  });

  it("takes the first free id, up to the last", async () => {
    const { routes } = setup(WORLD);
    for (const id of CUSTOM_PROVIDER_IDS)
      expect((await add(routes, RIG)).body).toMatchObject({ id });
    expect((await add(routes, RIG)).status).toBe(409);
    await call(routes["/kazusa/providers/remove"], "POST", {
      provider: "custom-3",
    });
    expect((await add(routes, RIG)).body).toMatchObject({ id: "custom-3" });
    expect((await add(routes, { ...RIG, provider: "custom-9" })).status).toBe(
      404,
    );
  });
});
