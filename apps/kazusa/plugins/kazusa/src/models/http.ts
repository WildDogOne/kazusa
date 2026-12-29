import type { ServerResponse } from "node:http";
import {
  listAgentIds,
  resolveAgentConfig,
  resolveAgentEffectiveModelPrimary,
} from "openclaw/plugin-sdk/agent-runtime";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { dispatchGatewayMethod } from "openclaw/plugin-sdk/gateway-method-runtime";
import { getRuntimeConfig } from "openclaw/plugin-sdk/runtime-config-snapshot";
import {
  ModelSelectPayloadSchema,
  ThinkingLevelSchema,
  ThinkingSelectPayloadSchema,
  type ModelOption,
  type ModelProviderStatus,
  type ModelSelectResponse,
  type ModelsResponse,
  type ThinkingOption,
  type ThinkingSelectResponse,
} from "@kazusa/client";
import { z } from "zod";
import {
  createRouteRegistrar,
  readJsonBody,
  sendJson,
} from "../http/helpers.ts";
import { systemAgentOf } from "../characters/card.ts";
import type { ModelSelectionStore } from "./selection.ts";
import type { StartingModel } from "./starting.ts";

type Config = ReturnType<typeof getRuntimeConfig>;

/** The slice of a `models.list` result the client needs; the rest is dropped. */
const ModelsListResultSchema = z.object({
  models: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      provider: z.string(),
      alias: z.string().optional(),
      available: z.boolean().optional(),
      unavailableReason: z
        .enum(["missing-auth", "auth-failed", "cooldown"])
        .optional(),
      contextWindow: z.number().int().optional(),
      reasoning: z.boolean().optional(),
      supportsTools: z.boolean().optional(),
      /** What it takes in, with `includeDetails` only: `text`, `image`... */
      input: z.array(z.string()).optional(),
      thinkingLevels: z
        .array(z.object({ id: z.string(), label: z.string() }))
        .optional(),
      thinkingDefault: z.string().optional(),
    }),
  ),
  providerOutcomes: z
    .array(
      z.object({
        provider: z.string(),
        status: z.enum(["ready", "auth-rejected", "unavailable"]),
      }),
    )
    .optional(),
  /** Providers OpenClaw is still asking for models; their entries are old. */
  pendingProviders: z.array(z.string()).optional(),
});

export interface ModelsDeps {
  /** Raw `models.list` payload for one agent's view of the catalog. */
  readonly list: (params: {
    readonly agentId?: string;
    readonly refresh: boolean;
  }) => Promise<unknown>;
  readonly readConfig: () => Config;
  readonly selection: ModelSelectionStore;
  readonly starting: StartingModel;
  /** The console's own default, which it runs before the world's pick. */
  readonly consoleStarting: StartingModel;
}

function primaryOf(config: Config, agentId?: string): string | undefined {
  if (agentId !== undefined)
    return resolveAgentEffectiveModelPrimary(config, agentId);
  const model = config.agents?.defaults?.model;
  return typeof model === "string" ? model : model?.primary;
}

/**
 * What a scope runs unpicked: an agent's own model in `openclaw.json`, else the
 * world's starting model, else OpenClaw's primary.
 */
export function unpickedModel(
  config: Config,
  agentId: string | undefined,
  starting: string | undefined,
): string | undefined {
  const own =
    agentId !== undefined &&
    resolveAgentConfig(config, agentId)?.model !== undefined;
  return (own ? undefined : starting) ?? primaryOf(config, agentId);
}

/**
 * What the console runs unpicked, before the world's pick: its starting model,
 * unless it isn't the console or has its own model in `openclaw.json`.
 */
export function consoleDefault(
  config: Config,
  agentId: string | undefined,
  consoleStarting: string | undefined,
): string | undefined {
  return agentId !== undefined &&
    systemAgentOf(config) === agentId &&
    resolveAgentConfig(config, agentId)?.model === undefined
    ? consoleStarting
    : undefined;
}

/** Drops `ultra` and anything newer than the client knows. */
function thinkingOptions(
  levels: readonly { id: string; label: string }[] = [],
): ThinkingOption[] {
  return levels.flatMap(({ id, label }) => {
    const parsed = ThinkingLevelSchema.safeParse(id);
    return parsed.success ? [{ id: parsed.data, label }] : [];
  });
}

/**
 * The models in a `models.list` payload a character could run, aliased from
 * `shortlist`. Characters act through tools, so a model that can't call them
 * can't run a brain. Absent means supported, as in OpenClaw's own check.
 * `models.list` reports no output modality, so text output can't be checked
 * here; OpenClaw's OpenRouter discovery and models.dev import skip non-text
 * models themselves. A provider with no key (a bundled plugin nobody connected,
 * such as the Claude CLI) isn't a choice; a rejected or cooling key still
 * shows, with why.
 */
export function catalogModels(
  payload: unknown,
  shortlist: Readonly<Record<string, { readonly alias?: string }>> = {},
): ModelOption[] {
  return ModelsListResultSchema.parse(payload)
    .models.filter((model) => model.supportsTools !== false)
    .filter((model) => model.unavailableReason !== "missing-auth")
    .map((model): ModelOption => {
      const ref = `${model.provider}/${model.id}`;
      return {
        ref,
        provider: model.provider,
        id: model.id,
        name: model.name,
        alias: model.alias ?? shortlist[ref]?.alias,
        available: model.available !== false,
        unavailableReason: model.unavailableReason,
        contextWindow: model.contextWindow,
        reasoning: model.reasoning,
        thinkingLevels: thinkingOptions(model.thinkingLevels),
        thinkingDefault: ThinkingLevelSchema.safeParse(model.thinkingDefault)
          .data,
      };
    });
}

/** A model that takes pictures, as `pictureModels` lists it. */
export interface PictureModel {
  /** `provider/model`. */
  readonly ref: string;
  readonly provider: string;
  readonly id: string;
  /** The model's own name, which `models.picture` names it by. */
  readonly name: string;
  /** What it is shown as, when the catalog gives it another name. */
  readonly alias?: string;
  readonly available: boolean;
}

/** Providers a `models.list` payload says are still being asked for models. */
export function pendingProviders(payload: unknown): readonly string[] {
  return ModelsListResultSchema.parse(payload).pendingProviders ?? [];
}

/**
 * The models in a `models.list` payload asked `includeDetails` that take
 * pictures, tools or not: describing one calls no tool. A provider with no key
 * isn't a choice.
 */
export function pictureModels(payload: unknown): PictureModel[] {
  return ModelsListResultSchema.parse(payload)
    .models.filter((model) => model.input?.includes("image"))
    .filter((model) => model.unavailableReason !== "missing-auth")
    .map((model) => ({
      ref: `${model.provider}/${model.id}`,
      provider: model.provider,
      id: model.id,
      name: model.name,
      ...(model.alias ? { alias: model.alias } : {}),
      available: model.available !== false,
    }));
}

/**
 * What a catalog says about one provider: OpenClaw's verdict on it, if any, how
 * many of its models a character could run now, and whether OpenClaw is still
 * asking it (then the rest is from before).
 */
export function providerInCatalog(
  payload: unknown,
  provider: string,
): {
  readonly status?: ModelProviderStatus["status"];
  readonly models: number;
  readonly pending: boolean;
} {
  const result = ModelsListResultSchema.parse(payload);
  const outcome = result.providerOutcomes?.find(
    (entry) => entry.provider === provider,
  );
  return {
    ...(outcome ? { status: outcome.status } : {}),
    pending: result.pendingProviders?.includes(provider) ?? false,
    models: catalogModels(payload).filter(
      (model) => model.provider === provider && model.available,
    ).length,
  };
}

const gatewayDeps: Omit<
  ModelsDeps,
  "selection" | "starting" | "consoleStarting"
> = {
  list: async ({ agentId, refresh }) => {
    const response = await dispatchGatewayMethod(
      "models.list",
      // "default" narrows to the shortlist, and the picker offers every model.
      {
        ...(agentId ? { agentId } : {}),
        view: "all",
        ...(refresh ? { refresh: true } : {}),
      },
      { timeoutMs: 60_000 },
    );
    if (!response.ok)
      throw new Error(
        response.error?.message ?? "The Gateway couldn't list models.",
      );
    return response.payload;
  },
  readConfig: () => getRuntimeConfig(),
};

/** `models.list` as the caller: only from a route with Gateway auth. */
export const listCatalog = gatewayDeps.list;

/**
 * World defaults plus per-agent choices, kept in Kazusa's selection
 * (`selection.ts`) and falling back to `openclaw.json`. The catalog comes from
 * the Gateway, which discovers provider models itself, and lists only what the
 * world has a key for: the providers connected in Settings.
 */
export function registerModelsHttp(
  api: OpenClawPluginApi,
  overrides: Pick<ModelsDeps, "selection" | "starting" | "consoleStarting"> &
    Partial<ModelsDeps>,
): void {
  const deps: ModelsDeps = { ...gatewayDeps, ...overrides };

  // `models.list` is dispatched as the caller, so the Gateway must authenticate.
  const route = createRouteRegistrar(api, { auth: "gateway" });

  const knownScope = (
    agentId: string | undefined,
    res: ServerResponse,
  ): boolean => {
    if (
      agentId === undefined ||
      listAgentIds(deps.readConfig()).includes(agentId)
    )
      return true;
    sendJson(res, 404, { error: `Unknown agent: ${agentId}.` });
    return false;
  };

  const catalog = async (
    refresh: boolean,
    targetId?: string,
  ): Promise<ModelsResponse> => {
    const config = deps.readConfig();
    let result: unknown;
    try {
      result = await deps.list({ agentId: targetId, refresh });
    } catch (error) {
      if (targetId !== undefined) {
        result = await deps.list({ refresh });
      } else {
        throw error;
      }
    }
    // Only for aliases: the shortlist isn't shown as its own group.
    const shortlist = {
      ...config.agents?.defaults?.models,
      ...(targetId === undefined
        ? {}
        : resolveAgentConfig(config, targetId)?.models),
    };
    const selected = await deps.selection.read(targetId);
    const models = catalogModels(result, shortlist);
    if (targetId !== undefined) {
      // What a refresh of the world's has found since can be picked too: the
      // character's next turn adds it to their own (`own-catalog.ts`). Not
      // what theirs lists as something they can't use.
      const world = await deps.list({ refresh: false }).catch(() => undefined);
      const own = new Set(
        ModelsListResultSchema.parse(result).models.map(
          ({ provider, id }) => `${provider}/${id}`,
        ),
      );
      if (world)
        models.push(
          ...catalogModels(world, shortlist).filter(({ ref }) => !own.has(ref)),
        );
    }
    // Only the world's view decides the world's starting model.
    const starting =
      targetId === undefined
        ? await deps.starting.update(models)
        : await deps.starting.current();
    const ownConsole = consoleDefault(
      config,
      targetId,
      targetId === undefined
        ? await deps.consoleStarting.update(models)
        : await deps.consoleStarting.current(),
    );
    const own =
      targetId === undefined
        ? undefined
        : await deps.selection.overrides(targetId);
    return {
      ...(targetId === undefined
        ? {}
        : {
            agentId: targetId,
            overrides: own,
          }),
      current:
        own?.model ??
        ownConsole ??
        selected.model ??
        unpickedModel(config, targetId, starting),
      configured: ownConsole ?? unpickedModel(config, targetId, starting),
      thinking: selected.thinking,
      models,
      providers: ModelsListResultSchema.parse(result).providerOutcomes ?? [],
    };
  };

  route("models", "GET", async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const agentId = url.searchParams.get("agentId") ?? undefined;
    if (!knownScope(agentId, res)) return;
    sendJson(
      res,
      200,
      (await catalog(
        url.searchParams.has("refresh"),
        agentId,
      )) satisfies ModelsResponse,
    );
  });

  route("model", "POST", async (req, res) => {
    const { ref, agentId } = ModelSelectPayloadSchema.parse(
      await readJsonBody(req),
    );
    if (!knownScope(agentId, res)) return;
    if (ref === null) {
      await deps.selection.update({ model: undefined }, agentId);
      const selected = await deps.selection.read(agentId);
      sendJson(res, 200, {
        ...(agentId === undefined ? {} : { agentId }),
        current:
          consoleDefault(
            deps.readConfig(),
            agentId,
            await deps.consoleStarting.current(),
          ) ??
          selected.model ??
          unpickedModel(
            deps.readConfig(),
            agentId,
            await deps.starting.current(),
          ),
      } satisfies ModelSelectResponse);
      return;
    }
    const model = (await catalog(false, agentId)).models.find(
      (option) => option.ref === ref,
    );
    if (!model) {
      sendJson(res, 404, { error: `${ref} isn't in the model catalog.` });
      return;
    }
    if (!model.available) {
      sendJson(res, 409, {
        error: `${model.name} can't run yet: ${model.unavailableReason ?? "unavailable"}.`,
      });
      return;
    }
    await deps.selection.update({ model: ref }, agentId);
    sendJson(res, 200, {
      ...(agentId === undefined ? {} : { agentId }),
      current: ref,
    } satisfies ModelSelectResponse);
  });

  route("thinking", "POST", async (req, res) => {
    const { level, agentId } = ThinkingSelectPayloadSchema.parse(
      await readJsonBody(req),
    );
    if (!knownScope(agentId, res)) return;
    if (level) {
      const { current, models } = await catalog(false, agentId);
      const model = models.find((option) => option.ref === current);
      if (!model) {
        sendJson(res, 409, {
          error: "The current model isn't in this agent's catalog.",
        });
        return;
      }
      if (!model.thinkingLevels.some((option) => option.id === level)) {
        sendJson(res, 409, {
          error: `${model.alias ?? model.name} can't think at "${level}".`,
        });
        return;
      }
    }
    await deps.selection.update({ thinking: level ?? undefined }, agentId);
    const selected = await deps.selection.read(agentId);
    sendJson(res, 200, {
      ...(agentId === undefined ? {} : { agentId }),
      ...(selected.thinking ? { thinking: selected.thinking } : {}),
    } satisfies ThinkingSelectResponse);
  });
}
