import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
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
import { decisionRoutes, jevRoute, routeRef } from "./jev.ts";
import { isLlmDecision, llmDecisionModel, llmDecisionRef } from "./llm.ts";

/**
 * The decision model, picked like the chat model: the same Jev under each
 * provider whose key can run it, or one on a player's own provider, kept in
 * Kazusa's selection; unpicked, or once its key is gone, the first of
 * `models.decision` with a key (`jevRoute`). `MODEL_OFF` picks none: nobody is
 * asked, and characters react to all. A pick takes effect on the next decision,
 * with nothing written to `openclaw.json`.
 *
 * Besides Jev, any chat model the catalog lists can judge (`llm:` refs, see
 * `llm.ts`), offered after the Jev routes when `chatModels` is given.
 */
export function registerDecisionModelsHttp(
  api: OpenClawPluginApi,
  deps: {
    readonly selection: ModelSelectionStore;
    readonly keyConfigured: (provider: string) => boolean;
    readonly config: ModelsConfig;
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

  const state = async (): Promise<DecisionModelsResponse> => {
    const { decision } = await deps.selection.read();
    const current = isLlmDecision(decision)
      ? decision
      : decision === MODEL_OFF
        ? undefined
        : routeRef(jevRoute(decision, deps.keyConfigured, deps.config));
    return {
      ...(current ? { current } : {}),
      options: [
        ...decisionRoutes().map((option) => {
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
      await deps.selection.update({ decision: MODEL_OFF });
      sendJson(res, 200, (await state()) satisfies DecisionModelsResponse);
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
      await deps.selection.update({ decision: ref });
      sendJson(res, 200, (await state()) satisfies DecisionModelsResponse);
      return;
    }
    const option = decisionRoutes().find(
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
    await deps.selection.update({ decision: ref });
    sendJson(res, 200, (await state()) satisfies DecisionModelsResponse);
  });
}
