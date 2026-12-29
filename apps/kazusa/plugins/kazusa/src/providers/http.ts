import type {
  OpenClawConfig,
  OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import { callGatewayFromCli } from "openclaw/plugin-sdk/gateway-runtime";
import {
  getRuntimeConfig,
  getRuntimeConfigSourceSnapshot,
} from "openclaw/plugin-sdk/runtime-config-snapshot";
import {
  CUSTOM_PROVIDER_IDS,
  CustomModelsPayloadSchema,
  CustomProviderPayloadSchema,
  PROVIDERS,
  ProviderKeyPayloadSchema,
  ProviderPausePayloadSchema,
  ProviderRemovePayloadSchema,
  type CustomModelsResponse,
  type ProviderEntry,
  type ProviderKeySource,
  type ProviderSummary,
  type ProvidersResponse,
} from "@kazusa/client";
import {
  createRouteRegistrar,
  readJsonBody,
  resolveAuthToken,
  sendJson,
} from "../http/helpers.ts";
import { providerInCatalog } from "../models/http.ts";
import {
  modelSelection,
  openModelStore,
  pickedProviders,
} from "../models/selection.ts";
import {
  baseUrls,
  customProviders,
  lookUp,
  type CustomProvider,
  type CustomProviders,
  type Lookup,
} from "./custom.ts";
import { authProfileKeys, type ProviderKeys } from "./keys.ts";
import { openPauseSetting, type PauseSetting } from "./pause.ts";

export interface ProvidersDeps {
  /** As written: the runtime snapshot holds resolved keys, not references. */
  readonly readConfig: () => OpenClawConfig;
  readonly env: () => NodeJS.ProcessEnv;
  readonly keys: ProviderKeys;
  /** Calls a Gateway method with the Gateway's own token (admin scope). */
  readonly call: (method: string, params: unknown) => Promise<unknown>;
  /**
   * The model catalog as the Gateway has it now (`models.list`). After
   * `models.authRefresh` it asks each provider whose key changed again.
   */
  readonly catalog: () => Promise<unknown>;
  readonly wait: (ms: number) => Promise<void>;
  /** A monotonic clock in milliseconds. */
  readonly now: () => number;
  /** Where a provider with an `address` runs, when someone said; see below. */
  readonly addresses: ProviderAddresses;
  /**
   * Why one of Kazusa's own providers can't be used at `address` with `key`;
   * undefined when it can. Theirs aren't in OpenClaw's catalog to check.
   */
  readonly checkOwn: (
    entry: ProviderEntry,
    address: string,
    key: string,
  ) => Promise<string | undefined>;
  /**
   * Whether what a provider serves at `address` is decision models, which
   * OpenClaw's catalog leaves out: enough to connect it for.
   */
  readonly decidesOnly: (
    entry: ProviderEntry,
    address: string | undefined,
    key: string,
  ) => Promise<boolean>;
  /** The providers the player added. */
  readonly custom: CustomProviders;
  /** Providers that the world or a character is set to a model of. */
  readonly picked: () => Promise<ReadonlySet<string>>;
  /** Asks an address what it serves. */
  readonly lookUp: (
    address: string,
    key: string | undefined,
  ) => Promise<Lookup>;
  /** A key for `provider` was saved and kept. */
  readonly saved: (provider: string) => void;
  /** Whether the world pauses itself when a provider stops serving it. */
  readonly pause: PauseSetting;
}

/**
 * A provider's address, kept where whatever speaks to it reads it: OpenClaw's
 * providers (Ollama, LM Studio, LiteLLM) in `openclaw.json`'s
 * `models.providers.<id>.baseUrl`, a change that reloads every plugin (live,
 * 2026-12-21); Kazusa's own (speech.cpp) in Kazusa's model selection.
 */
export interface ProviderAddresses {
  readonly read: (entry: ProviderEntry) => Promise<string | undefined>;
  /** `undefined` goes back to the provider's default. */
  readonly write: (
    entry: ProviderEntry,
    address: string | undefined,
  ) => Promise<void>;
}

/** An address as typed, `host:port` or a URL, without a trailing slash. */
export function normalizeProviderAddress(raw: string): string {
  const text = raw.trim();
  const url = new URL(/^https?:\/\//.test(text) ? text : `http://${text}`);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/**
 * Whether both addresses mean one API. Its path counts: a proxy may send each
 * path to a different server.
 */
const sameServer = (one: string, other: string): boolean => {
  try {
    const known = baseUrls(other);
    return baseUrls(one).some((url) => known.includes(url));
  } catch {
    return false;
  }
};

/**
 * An id for a new provider of the player's. One that a character or the world
 * is still set to comes last, or they would move to the new server unasked.
 */
const freeId = (
  taken: readonly CustomProvider[],
  picked: ReadonlySet<string>,
): string | undefined => {
  const free = CUSTOM_PROVIDER_IDS.filter(
    (id) => !taken.some((provider) => provider.id === id),
  );
  return free.find((id) => !picked.has(id)) ?? free[0];
};

/** How long a key check waits for the Gateway to ask the provider for models. */
const DISCOVERY_WAIT_MS = 60_000;
const DISCOVERY_POLL_MS = 1_000;

/** Providers whose plugin this world allows. No allowlist allows them all. */
export function availableProviders(config: OpenClawConfig): ProviderEntry[] {
  const allow = config.plugins?.allow;
  return PROVIDERS.filter((entry) => !allow || allow.includes(entry.plugin));
}

export function keySource(
  config: OpenClawConfig,
  entry: ProviderEntry,
  env: NodeJS.ProcessEnv,
  keys: ProviderKeys,
): ProviderKeySource {
  // A key written into `openclaw.json` is the user's to change there, and a
  // store reference there hides a profile from model discovery.
  if (config.models?.providers?.[entry.id]?.apiKey !== undefined)
    return "config";
  if (keys.has(entry.id)) return "profile";
  return entry.envVars.some((name) => env[name]?.trim()) ? "env" : "none";
}

function summary(
  config: OpenClawConfig,
  entry: ProviderEntry,
  env: NodeJS.ProcessEnv,
  keys: ProviderKeys,
  address: string | undefined,
): ProviderSummary {
  return {
    id: entry.id,
    label: entry.label,
    ...(entry.keysUrl ? { keysUrl: entry.keysUrl } : {}),
    keyName: entry.keyName,
    key: keySource(config, entry, env, keys),
    ...(entry.local ? { local: true } : {}),
    ...(entry.address
      ? { address: address ?? entry.address, defaultAddress: entry.address }
      : {}),
    ...(entry.speech ? { speech: true } : {}),
  };
}

function customSummary(
  provider: CustomProvider,
  keys: ProviderKeys,
): ProviderSummary {
  const key = keys.read(provider.id);
  return {
    id: provider.id,
    label: provider.label,
    keyName: "",
    key: key === undefined ? "none" : "profile",
    address: provider.address,
    custom: {
      models: provider.models,
      keyed: key !== undefined && key !== LOCAL_KEY,
    },
  };
}

/**
 * As long as a catalog refresh may take. A busy Gateway can stall for tens of
 * seconds, and an auth refresh cut off at 3 s left the catalog check judging
 * the old keys, so every new key failed (Windows, 180 characters, 2026-12-05).
 */
const REQUEST_TIMEOUT_MS = 60_000;

/**
 * What connecting a local provider without a key saves. Not the plugin's own
 * "no key" marker (`ollama-local`): saved as a profile, that leaves its models
 * unavailable (live, 2026-11-23).
 */
export const LOCAL_KEY = "local";

/**
 * `models.authRefresh` and `secrets.*` need `operator.admin`, which a
 * Gateway-authenticated HTTP route doesn't carry; like Usage, ask as the CLI
 * does, with the Gateway's token.
 */
export const adminCall =
  (api: OpenClawPluginApi) =>
  (method: string, params: unknown): Promise<unknown> =>
    callGatewayFromCli(
      method,
      {
        token: resolveAuthToken(api),
        timeout: String(REQUEST_TIMEOUT_MS),
        json: true,
      },
      params,
      { progress: false },
    );

/** Makes the Gateway read a changed profile at once, without a reload. */
export const refreshAuth = async (
  call: ProvidersDeps["call"],
  log?: (message: string) => void,
): Promise<unknown> => {
  try {
    return await call("models.authRefresh", { operation: "login" });
  } catch (error) {
    log?.(
      `Provider key saved, but Gateway auth refresh did not complete: ${String(error)}`,
    );
    return undefined;
  }
};

/**
 * Why a provider can't be used with the key it now has, from a fresh catalog;
 * undefined when it can.
 */
export function keyProblem(
  entry: ProviderEntry,
  catalog: unknown,
  /** Where it was asked, when not where it usually runs. */
  address?: string,
): string | undefined {
  const { status, models, pending } = providerInCatalog(catalog, entry.id);
  // Still being asked: whatever else it says is about the key before.
  if (pending)
    return `${entry.label} is taking too long to list its models. Try again in a minute.`;
  if (status === "auth-rejected") return `${entry.label} rejected this key.`;
  if (status === "unavailable")
    return address
      ? `Couldn't reach ${entry.label} at ${address.replace(/^https?:\/\//, "")}. Is it running there?`
      : entry.local
        ? `Couldn't reach ${entry.label} on this computer. Is it running?`
        : `Couldn't reach ${entry.label}. Try again later.`;
  if (models === 0)
    return entry.local
      ? `${entry.label} has no models yet. Download one in ${entry.label} first.`
      : `${entry.label} offers no models for this key.`;
  return undefined;
}

/**
 * Addresses as the Gateway keeps them: OpenClaw's providers' in
 * `openclaw.json`, written through the runtime so the Gateway takes them
 * without a restart; Kazusa's own in its model selection.
 */
export function gatewayAddresses(
  api: OpenClawPluginApi,
  readConfig: () => OpenClawConfig,
): ProviderAddresses {
  return {
    async read(entry) {
      if (entry.plugin === "kazusa")
        return (await modelSelection(api).read()).addresses?.[entry.id];
      return readConfig().models?.providers?.[entry.id]?.baseUrl;
    },
    async write(entry, address) {
      if (entry.plugin === "kazusa") {
        const selection = modelSelection(api);
        const { [entry.id]: _old, ...rest } =
          (await selection.read()).addresses ?? {};
        await selection.update({
          addresses: address ? { ...rest, [entry.id]: address } : rest,
        });
        return;
      }
      await api.runtime.config.mutateConfigFile({
        afterWrite: { mode: "auto" },
        mutate(draft) {
          const providers = ((draft.models ??= {}).providers ??= {});
          const own = (providers[entry.id] ??= {} as never) as {
            baseUrl?: string;
          };
          if (address) own.baseUrl = address;
          else {
            delete own.baseUrl;
            if (Object.keys(own).length === 0) delete providers[entry.id];
          }
        },
      });
    },
  };
}

/**
 * Provider keys live in OpenClaw auth profiles (`keys.ts`). Saving or removing
 * one changes only the shared auth store, then asks the Gateway to read it
 * again, so `openclaw.json` never changes and no plugin reloads. A key the user
 * wrote into `openclaw.json` is reported and left alone.
 */
export function registerProvidersHttp(
  api: OpenClawPluginApi,
  overrides: Partial<ProvidersDeps> = {},
): void {
  const deps: ProvidersDeps = {
    readConfig: () => getRuntimeConfigSourceSnapshot() ?? getRuntimeConfig(),
    env: () => process.env,
    keys: authProfileKeys,
    call: adminCall(api),
    // `refresh` would start another round of discovery on every read, so the
    // provider would never stop being pending. Asked with the Gateway's own
    // token, not as the caller: a new address is a config write, after which
    // the Gateway refuses the caller's requests ("requester authority
    // changed").
    catalog: () => adminCall(api)("models.list", { view: "all" }),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => performance.now(),
    addresses:
      overrides.addresses ?? gatewayAddresses(api, () => deps.readConfig()),
    checkOwn: async () => undefined,
    decidesOnly: async () => false,
    custom: customProviders,
    picked: () => pickedProviders(openModelStore(api)),
    lookUp,
    saved: () => undefined,
    pause: overrides.pause ?? openPauseSetting(api),
    ...overrides,
  };
  const route = createRouteRegistrar(api);
  // `models.list` is dispatched as the caller, so the Gateway must authenticate.
  const gatewayRoute = createRouteRegistrar(api, { auth: "gateway" });
  const warn = (msg: string) => api.logger?.warn?.(msg) ?? console.warn(msg);

  /**
   * Key writes run one at a time, so a failed save putting the old key back
   * can't undo a save or removal that came in meanwhile.
   */
  let writes: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(work: () => Promise<T>): Promise<T> => {
    const run = writes.then(work, work);
    writes = run.catch(() => undefined);
    return run;
  };

  /**
   * The catalog once the Gateway has asked `provider` for models with its new
   * key. `models.authRefresh` returns before that: a busy Gateway then still
   * lists the provider as pending, with the old key's models (about 15 s on a
   * stalling one), so a check right away blamed every new key.
   */
  const settledCatalog = async (provider: string): Promise<unknown> => {
    // Slow reads count too: every other key change waits behind this one.
    const deadline = deps.now() + DISCOVERY_WAIT_MS;
    for (;;) {
      const catalog = await deps.catalog();
      const left = deadline - deps.now();
      if (!providerInCatalog(catalog, provider).pending || left <= 0)
        return catalog;
      await deps.wait(Math.min(DISCOVERY_POLL_MS, left));
    }
  };

  /**
   * Saves `key` and keeps it only if the provider then serves models with it:
   * otherwise puts back the key it had before (or none) and says why. A check
   * that can't run counts as a failed one. TypeSafe serves only Jev, and a
   * speech provider only voices, which no catalog lists: those go unchecked,
   * but speech.cpp is asked itself (`checkOwn`) where it is said to run. A new
   * address goes back with the key.
   */
  const saveChecked = async (
    entry: ProviderEntry,
    key: string,
    address: string | undefined,
  ): Promise<string | undefined> => {
    const before = deps.keys.read(entry.id);
    const beforeAddress = entry.address
      ? await deps.addresses.read(entry)
      : undefined;
    const moved = entry.address !== undefined && address !== beforeAddress;
    if (moved) await deps.addresses.write(entry, address);
    try {
      await deps.keys.save(entry.id, key);
    } catch (error) {
      if (moved) await deps.addresses.write(entry, beforeAddress);
      throw error;
    }
    const putBack = async () => {
      if (moved) await deps.addresses.write(entry, beforeAddress);
      if (before === undefined)
        await deps.keys.remove(entry.id, deps.readConfig());
      else await deps.keys.save(entry.id, before);
      await refreshAuth(deps.call, warn);
    };
    // Kazusa's own and speech-only providers aren't in OpenClaw's catalog.
    if (entry.plugin === "kazusa" || entry.speech) {
      await refreshAuth(deps.call, warn);
      if (!entry.address) return undefined;
      const problem = await deps.checkOwn(entry, address ?? entry.address, key);
      if (problem) await putBack();
      return problem;
    }
    const reason = (error: unknown) =>
      error instanceof Error ? error.message : String(error);
    let problem: string | undefined;
    try {
      // Until the Gateway reads the new key, its catalog only knows the old one.
      await deps.call("models.authRefresh", { operation: "login" });
    } catch (error) {
      problem = `Couldn't check ${entry.label}'s key: Kazusa is too busy to read it right now (${reason(error)}). Try again in a minute.`;
    }
    if (!problem) {
      try {
        problem = keyProblem(entry, await settledCatalog(entry.id), address);
      } catch (error) {
        problem = `Couldn't check ${entry.label}'s models: ${reason(error)}`;
      }
      if (problem && (await deps.decidesOnly(entry, address, key)))
        problem = undefined;
    }
    if (!problem) return undefined;
    // Reading the old key (or none) again makes the Gateway ask for its models.
    await putBack();
    return problem;
  };

  const find = (id: string): ProviderEntry | undefined =>
    availableProviders(deps.readConfig()).find((entry) => entry.id === id);

  const addressOf = (entry: ProviderEntry) =>
    entry.address ? deps.addresses.read(entry) : Promise.resolve(undefined);

  const respond = async (
    res: Parameters<Parameters<typeof route>[2]>[1],
    entry: ProviderEntry,
  ) =>
    sendJson(
      res,
      200,
      summary(
        deps.readConfig(),
        entry,
        deps.env(),
        deps.keys,
        await addressOf(entry),
      ) satisfies ProviderSummary,
    );

  route("providers", "GET", async (_req, res) => {
    const config = deps.readConfig();
    const env = deps.env();
    const entries = availableProviders(config);
    const addresses = await Promise.all(entries.map(addressOf));
    sendJson(res, 200, {
      providers: [
        ...deps.custom
          .list()
          .map((provider) => customSummary(provider, deps.keys)),
        ...entries.map((entry, index) =>
          summary(config, entry, env, deps.keys, addresses[index]),
        ),
      ],
      pauseOnProblem: await deps.pause.read(),
    } satisfies ProvidersResponse);
  });

  route("providers/pause", "POST", async (req, res) => {
    const { enabled } = ProviderPausePayloadSchema.parse(
      await readJsonBody(req),
    );
    await deps.pause.write(enabled);
    sendJson(res, 200, { pauseOnProblem: enabled });
  });

  gatewayRoute("providers/key", "POST", async (req, res) => {
    const payload = ProviderKeyPayloadSchema.parse(await readJsonBody(req));
    const entry = find(payload.provider);
    if (!entry) {
      sendJson(res, 404, { error: `Unknown provider: ${payload.provider}.` });
      return;
    }
    if (
      keySource(deps.readConfig(), entry, deps.env(), deps.keys) === "config"
    ) {
      sendJson(res, 409, {
        error: `${entry.label} reads its key from openclaw.json; change it there.`,
      });
      return;
    }
    // An address alone keeps the key saved before.
    const key =
      payload.key ||
      (payload.address !== undefined ? deps.keys.read(entry.id) : undefined) ||
      (entry.local ? LOCAL_KEY : undefined);
    if (!key) {
      sendJson(res, 400, { error: `Paste a ${entry.label} key.` });
      return;
    }
    let address: string | undefined;
    if (entry.address && payload.address) {
      try {
        address = normalizeProviderAddress(payload.address);
      } catch {
        sendJson(res, 400, {
          error: `"${payload.address}" isn't an address. Write it like ${entry.address}.`,
        });
        return;
      }
      if (address === entry.address) address = undefined;
    } else if (entry.address && payload.address === undefined)
      address = await deps.addresses.read(entry);
    const problem = await oneAtATime(() => saveChecked(entry, key, address));
    if (problem) {
      sendJson(res, 422, { error: problem });
      return;
    }
    deps.saved(entry.id);
    await respond(res, entry);
  });

  const findCustom = (id: string) =>
    deps.custom.list().find((provider) => provider.id === id);

  /**
   * Asks a player's own server, with the key given or else the one saved for
   * it. A saved key goes only to the server it was given for, so nobody can
   * have it sent to another address.
   */
  const askOwn = async (
    { address, key: given }: { address: string; key?: string },
    own: CustomProvider | undefined,
  ): Promise<{ found: Lookup; key?: string }> => {
    const saved = own && deps.keys.read(own.id);
    const key = given || (saved === LOCAL_KEY ? undefined : saved);
    if (own && key && !given && !sameServer(address, own.address))
      return {
        found: { problem: "That's a different server. Enter its API key too." },
      };
    return { found: await deps.lookUp(address, key), key };
  };

  route("providers/custom/models", "POST", async (req, res) => {
    const payload = CustomModelsPayloadSchema.parse(await readJsonBody(req));
    const own = payload.provider ? findCustom(payload.provider) : undefined;
    if (payload.provider && !own) {
      sendJson(res, 404, { error: `Unknown provider: ${payload.provider}.` });
      return;
    }
    const { found } = await askOwn(payload, own);
    if ("problem" in found) sendJson(res, 422, { error: found.problem });
    else sendJson(res, 200, found satisfies CustomModelsResponse);
  });

  gatewayRoute("providers/custom", "POST", async (req, res) => {
    const payload = CustomProviderPayloadSchema.parse(await readJsonBody(req));
    // All of it in turn: a save that read the old key and then waited for the
    // server would undo a key saved, or a removal made, in the meantime.
    const saved = await oneAtATime(
      async (): Promise<CustomProvider | readonly [number, string]> => {
        const all = deps.custom.list();
        const own = all.find(({ id }) => id === payload.provider);
        if (payload.provider && !own)
          return [404, `Unknown provider: ${payload.provider}.`];
        const id = own?.id ?? freeId(all, await deps.picked());
        if (!id)
          return [
            409,
            `You can add ${CUSTOM_PROVIDER_IDS.length} providers of your own. Remove one first.`,
          ];
        // Its server has to answer and take the key; what it serves is the
        // player's to say, since not every server lists its models.
        const { found, key } = await askOwn(payload, own);
        if ("problem" in found) return [422, found.problem];
        const provider: CustomProvider = {
          id,
          label: payload.label,
          address: found.address,
          models: payload.models,
        };
        await deps.custom.save(provider, key ?? LOCAL_KEY);
        await refreshAuth(deps.call, warn);
        // The new list shows as soon as this answers.
        if (
          [...payload.models, ...(own?.models ?? [])].some(
            (model) => model.use === "chat",
          )
        )
          await settledCatalog(id).catch((error: unknown) =>
            warn(`Models of ${provider.label} not read yet: ${String(error)}`),
          );
        return provider;
      },
    );
    if (!("id" in saved)) {
      sendJson(res, saved[0], { error: saved[1] });
      return;
    }
    deps.saved(saved.id);
    sendJson(
      res,
      200,
      customSummary(saved, deps.keys) satisfies ProviderSummary,
    );
  });

  route("providers/remove", "POST", async (req, res) => {
    const { provider } = ProviderRemovePayloadSchema.parse(
      await readJsonBody(req),
    );
    const own = findCustom(provider);
    if (own) {
      await oneAtATime(async () => {
        await deps.keys.remove(own.id, deps.readConfig());
        await refreshAuth(deps.call, warn);
      });
      sendJson(
        res,
        200,
        customSummary(own, deps.keys) satisfies ProviderSummary,
      );
      return;
    }
    const entry = find(provider);
    if (!entry) {
      sendJson(res, 404, { error: `Unknown provider: ${provider}.` });
      return;
    }
    await oneAtATime(async () => {
      await deps.keys.remove(entry.id, deps.readConfig());
      await refreshAuth(deps.call, warn);
    });
    await respond(res, entry);
  });
}
