import type {
  OpenClawConfig,
  OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import {
  DecisionModelSelectPayloadSchema,
  MODEL_OFF,
  type DecisionModelsResponse,
  type ModelOption,
} from "@kazusa/client";
import {
  createRouteRegistrar,
  readJsonBody,
  sendJson,
} from "../http/helpers.ts";
import type { ModelsConfig } from "../models/config.ts";
import type { ModelSelectionStore } from "../models/selection.ts";
import { resetDecisionHealth } from "./direct.ts";
import { decisionFailures } from "./failures.ts";
import {
  decisionRoutes,
  jevRoute,
  listedRoute,
  routeRef,
  routesWithPick,
  type JevRoute,
} from "./jev.ts";
import {
  DECISION_SOURCES,
  isElsewhere,
  type DecisionModel,
} from "./catalog.ts";
import { isLlmDecision, llmDecisionModel, llmDecisionRef } from "./llm.ts";

/**
 * The decision model, picked like the chat model: Jev under each provider that
 * has it, one that a connected provider lists (`catalog.ts`), or one on a
 * player's own provider, in Kazusa's selection; unpicked, or once its key is
 * gone, the first of `models.decision` with a key (`jevRoute`). `MODEL_OFF`
 * picks none: nobody is asked, and characters react to all. A pick takes effect
 * on the next decision, with nothing written to `openclaw.json`.
 *
 * Besides those, any chat model the catalog lists can judge (`llm:` refs, see
 * `llm.ts`), offered last when `chatModels` is given.
 */
export function registerDecisionModelsHttp(
  api: OpenClawPluginApi,
  deps: {
    readonly selection: ModelSelectionStore;
    readonly keyConfigured: (provider: string) => boolean;
    readonly config: ModelsConfig;
    /** OpenClaw's, for where the player's own servers are. */
    readonly openclaw: () => OpenClawConfig;
    /** The decision models a connected provider lists. */
    readonly listed: (provider: string) => Promise<readonly DecisionModel[]>;
    /** The catalog's chat models; without it only Jev is offered. */
    readonly chatModels?: () => Promise<readonly ModelOption[]>;
  },
): void {
  const route = createRouteRegistrar(api);

  const llmOptions = async () =>
    ((await deps.chatModels?.().catch(() => [])) ?? []).map((model) => ({
      ref: llmDecisionRef(model.ref),
      provider: model.provider,
      name: `${model.alias ?? model.name} (LLM)`,
      available: model.available,
      ...(model.unavailableReason === "missing-auth"
        ? { unavailableReason: "missing-auth" as const }
        : {}),
    }));

  /**
   * What connected providers list. OpenRouter also lists its Jev under its full
   * name, `~typesafe/jev-latest`, which is offered already.
   */
  const listedRoutes = async (): Promise<JevRoute[]> => {
    const config = deps.openclaw();
    const lists = await Promise.all(
      DECISION_SOURCES.filter(
        (provider) =>
          deps.keyConfigured(provider) && !isElsewhere(config, provider),
      ).map(async (provider) =>
        // One whose key can't be read leaves the others to pick from.
        (await deps.listed(provider).catch(() => []))
          .filter(({ id }) => id !== "~typesafe/jev-latest")
          .flatMap((model) => listedRoute(provider, model, config) ?? []),
      ),
    );
    return lists.flat();
  };

  /** Picks a model or none; what the last one did doesn't count against it. */
  const pick = async (decision: string): Promise<DecisionModelsResponse> => {
    await deps.selection.update({ decision });
    resetDecisionHealth();
    decisionFailures().clear();
    return state();
  };

  const state = async (): Promise<DecisionModelsResponse> => {
    const [{ decision }, listed] = await Promise.all([
      deps.selection.read(),
      listedRoutes(),
    ]);
    const routes = routesWithPick(
      isLlmDecision(decision) ? undefined : decision,
      deps.openclaw(),
    );
    const current = isLlmDecision(decision)
      ? undefined
      : decision === MODEL_OFF
        ? undefined
        : jevRoute(decision, deps.keyConfigured, deps.config, routes);
    // A picked model comes last, by its id alone, for when its list is missing.
    const options = new Map<string, JevRoute>();
    for (const option of [...decisionRoutes(), ...listed, ...routes])
      if (!options.has(routeRef(option))) options.set(routeRef(option), option);
    return {
      ...(isLlmDecision(decision)
        ? { current: decision }
        : current
          ? { current: routeRef(current) }
          : {}),
      options: [
        ...[...options.values()].map((option) => {
          const available = deps.keyConfigured(option.provider);
          return {
            ref: routeRef(option),
            provider: option.provider,
            name: option.name,
            available,
            ...(available
              ? {}
              : { unavailableReason: "missing-auth" as const }),
          };
        }),
        ...(await llmOptions()),
      ],
    };
  };

  route("models/decision", "GET", async (_req, res) => {
    sendJson(res, 200, (await state()) satisfies DecisionModelsResponse);
  });

  route("models/decision/select", "POST", async (req, res) => {
    const { ref } = DecisionModelSelectPayloadSchema.parse(
      await readJsonBody(req),
    );
    if (ref === MODEL_OFF) {
      sendJson(
        res,
        200,
        (await pick(MODEL_OFF)) satisfies DecisionModelsResponse,
      );
      return;
    }
    if (isLlmDecision(ref)) {
      const model = (await llmOptions()).find((option) => option.ref === ref);
      if (!model) {
        sendJson(res, 404, {
          error: `${llmDecisionModel(ref)} isn't a chat model here.`,
        });
        return;
      }
      if (!model.available) {
        sendJson(res, 409, {
          error: `${model.name} through ${model.provider} needs its key first.`,
        });
        return;
      }
      sendJson(res, 200, (await pick(ref)) satisfies DecisionModelsResponse);
      return;
    }
    const option = [...decisionRoutes(), ...(await listedRoutes())].find(
      (candidate) => routeRef(candidate) === ref,
    );
    if (!option) {
      sendJson(res, 404, { error: `${ref} isn't a decision model.` });
      return;
    }
    if (!deps.keyConfigured(option.provider)) {
      sendJson(res, 409, {
        error: `${option.name} through ${option.provider} needs its key first.`,
      });
      return;
    }
    sendJson(res, 200, (await pick(ref)) satisfies DecisionModelsResponse);
  });
}
