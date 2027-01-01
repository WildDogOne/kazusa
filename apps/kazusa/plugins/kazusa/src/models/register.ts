import { setTimeout as sleep } from "node:timers/promises";
import type { ModelOption } from "@kazusa/client";
import {
  listAgentIds,
  resolveAgentConfig,
} from "openclaw/plugin-sdk/agent-runtime";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { parseAgentSessionKey } from "openclaw/plugin-sdk/routing";
import { inBackground } from "../background.ts";
import { currentConfig } from "../current-config.ts";
import { characterName } from "../identity.ts";
import { adminCall } from "../providers/http.ts";
import { providerKeyConfigured } from "../providers/keys.ts";
import { modelsConfig } from "./config.ts";
import {
  catalogModels,
  consoleDefault,
  pendingProviders,
  registerModelsHttp,
  unpickedModel,
} from "./http.ts";
import {
  createModelSelection,
  openModelStore,
  pickedProviders,
  splitModelRef,
  type ModelSelectionStore,
} from "./selection.ts";
import { ensureInOwnCatalog } from "./own-catalog.ts";
import { modelsLoading } from "./ready.ts";
import { createStartingModel, startingModel } from "./starting.ts";

/**
 * Re-reads of the catalog at Gateway start, until a chat model is served, and
 * while the provider of the console's or of a picked model is still pending: a
 * new world's catalog fills in over the first seconds, and a big one's first
 * reads can fail outright ("Chat metadata access changed while preparing its
 * metadata. Retry the request.", 145 agents). About 15 s in all when each read
 * answers at once, and no model is called before it is over (`ready.ts`) or
 * `START_LIMIT_MS` has passed. Asking with `refresh: true` instead stopped the
 * whole process tree through `callGatewayFromCli` (both seen live,
 * 2026-11-04).
 */
const START_RETRY_MS = [0, 1000, 2000, 4000, 8000];

/**
 * How long a start waits for the catalog, reads that don't answer included: as
 * long as one of them may take (`adminCall`). All of them hanging would hold
 * every turn for five minutes.
 */
const START_LIMIT_MS = 60_000;

export interface Models extends ModelSelectionStore {
  /**
   * The chat model a character runs: picked, else (unless it has its own in
   * `openclaw.json`) the starting model. Undefined leaves it to OpenClaw. For a
   * turn about to start: it waits for the character's own catalog to have it.
   */
  readonly model: (agentId: string) => Promise<string | undefined>;
  /** The world's chat model: picked, else the starting model. */
  readonly worldModel: () => Promise<string | undefined>;
}

/**
 * Every character turn runs in its `:brain` session (Perception handles wakes
 * and everything else without a model call), so that is the one place the
 * selection has to reach. The model is swapped per turn here, and the brain
 * channel also writes it onto the session before each new turn, since OpenClaw
 * checks a steer against the session's model; reasoning has no hook, so it goes
 * only on the session (`registerBrainChannel`). Unpicked, a turn runs the
 * world's starting model (`starting.ts`), and without one OpenClaw's primary.
 */
export function registerModels(
  api: OpenClawPluginApi,
  overrides: {
    readonly call?: (method: string, params: unknown) => Promise<unknown>;
  } = {},
): Models {
  const store = openModelStore(api);
  const selection = createModelSelection(store);
  const config = modelsConfig(api.pluginConfig);
  const starting = createStartingModel(store, config);
  const consoleStarting = createStartingModel(store, config, "console");

  const isConfigured = (modelRef?: string): boolean => {
    const ref = modelRef ? splitModelRef(modelRef) : undefined;
    return Boolean(ref && providerKeyConfigured(api, ref.provider));
  };

  const model = async (agentId: string): Promise<string | undefined> => {
    const config = currentConfig(api);
    const override = (await selection.overrides(agentId)).model;
    if (override && isConfigured(override)) return override;

    const own = resolveAgentConfig(config, agentId)?.model !== undefined;
    const fallback =
      consoleDefault(config, agentId, await consoleStarting.current()) ??
      (await selection.read()).model ??
      (own ? undefined : await starting.current());

    if (!override) {
      if (fallback && !isConfigured(fallback)) {
        const name = await characterName(api, config, agentId).catch(
          () => agentId,
        );
        const ref = splitModelRef(fallback);
        api.logger?.error?.(
          `[kazusa] World model "${fallback}" for character "${name}" (${agentId}) has no configured API key for provider "${ref?.provider}".`,
        );
        throw new Error(
          `No API key configured for world model (${fallback}) for ${name}.`,
        );
      }
      return fallback;
    }

    const name = await characterName(api, config, agentId).catch(() => agentId);
    const ref = splitModelRef(override);
    if (fallback && isConfigured(fallback)) {
      api.logger?.warn?.(
        `[kazusa] Character "${name}" (${agentId}) model override "${override}" has no configured API key for provider "${ref?.provider}". Falling back to world model "${fallback}".`,
      );
      return fallback;
    }

    api.logger?.error?.(
      `[kazusa] Character "${name}" (${agentId}) model override "${override}" has no configured API key, and world model "${fallback ?? "none"}" is also unreachable.`,
    );
    throw new Error(
      `No API key configured for ${name}'s model (${override}), and world model (${fallback ?? "none"}) is also unreachable.`,
    );
  };

  api.on("before_model_resolve", async (_event, ctx) => {
    const owner = parseAgentSessionKey(ctx.sessionKey ?? "");
    if (owner?.rest !== "brain") return;
    const picked = await model(owner.agentId);
    const ref = picked ? splitModelRef(picked) : undefined;
    if (!ref) return;
    return { providerOverride: ref.provider, modelOverride: ref.model };
  });

  // Keys may have changed while the Gateway was down. No request is in scope
  // here, so ask as the CLI does, like Settings' key routes.
  const call = overrides.call ?? adminCall(api);
  const catalogAtStart = async (
    agentId: string,
    onRead: (models: ModelOption[]) => void,
  ): Promise<ModelOption[]> => {
    const picked = await pickedProviders(store);
    let models: ModelOption[] = [];
    let failure: Error | undefined;
    for (const wait of START_RETRY_MS) {
      await sleep(wait);
      let pending: readonly string[];
      try {
        const payload = await call("models.list", { agentId, view: "all" });
        models = catalogModels(payload);
        onRead(models);
        pending = pendingProviders(payload);
        failure = undefined;
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error));
        continue;
      }
      // The console's default may be at a provider still being asked; a world
      // whose providers serve none of it doesn't wait.
      if (
        startingModel(models, config) &&
        (startingModel(models, config, "console") || !pending.length) &&
        !pending.some((provider) => picked.has(provider))
      )
        break;
    }
    // Only when the last read failed too: an earlier catalog is still news.
    if (failure && !models.length) throw failure;
    return models;
  };
  api.on("gateway_start", () => {
    const loaded = modelsLoading();
    inBackground(
      api,
      async () => {
        let reading: Promise<ModelOption[]>;
        try {
          const agentId = listAgentIds(currentConfig(api))[0];
          if (!agentId) return;
          let read: ModelOption[] = [];
          reading = catalogAtStart(agentId, (models) => {
            read = models;
          });
          // Out of time: what was read so far, else the model it had before.
          const models = Promise.race([
            reading,
            sleep(START_LIMIT_MS, undefined, { ref: false }).then(() => read),
          ]);
          const [ref, consoleRef] = await Promise.all([
            starting.updateFrom(models),
            consoleStarting.updateFrom(models),
          ]);
          api.logger.info(
            `Starting model: ${ref ?? "none of models.chat is served; OpenClaw's primary runs"}. Console: ${consoleRef ?? "none of models.console is served; it follows the world"}.`,
          );
        } finally {
          loaded();
        }
        // Read after the limit, it still counts; in time, it changes nothing.
        const models = await reading;
        await Promise.all([
          starting.update(models),
          consoleStarting.update(models),
        ]);
      },
      (error) =>
        api.logger.warn(
          `Couldn't work out the starting model: ${String(error)}`,
        ),
    );
  });

  registerModelsHttp(api, { selection, starting, consoleStarting });
  return {
    ...selection,
    model: async (agentId) => {
      const picked = await model(agentId);
      if (picked)
        // The turn runs either way, and says itself what's wrong.
        await ensureInOwnCatalog(agentId, picked).catch((error: unknown) => {
          api.logger.warn(
            `Couldn't refresh the models of ${agentId} for ${picked}: ${String(error)}`,
          );
        });
      return picked;
    },
    worldModel: async () =>
      (await selection.read()).model ??
      unpickedModel(currentConfig(api), undefined, await starting.current()),
  };
}
