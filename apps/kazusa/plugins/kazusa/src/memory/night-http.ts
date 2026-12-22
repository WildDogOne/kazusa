import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import {
  MODEL_OFF,
  NightModelSelectPayloadSchema,
  type ModelOption,
  type NightModelsResponse,
} from "@kazusa/client";
import {
  createRouteRegistrar,
  readJsonBody,
  sendJson,
} from "../http/helpers.ts";
import type { ModelSelectionStore } from "../models/selection.ts";

/**
 * The night model, picked in Settings like the other helpers: one of the
 * catalog's chat models whose key works, kept in Kazusa's selection. It goes
 * over the day in a turn of its own after the run that puts a character to bed
 * (`sleep.ts`). Unpicked, the config's `memory.sleep.model` if any; `off`,
 * none: each goes over the day on their own model in that bedtime run. A pick
 * counts from the next bedtime, with nothing written to `openclaw.json`.
 */
export function registerNightModelsHttp(
  api: OpenClawPluginApi,
  deps: {
    readonly selection: ModelSelectionStore;
    /** The catalog's chat models. */
    readonly chatModels: () => Promise<readonly ModelOption[]>;
    /** `memory.sleep.model`, what runs while nothing is picked. */
    readonly fallback?: string;
  },
): void {
  const route = createRouteRegistrar(api);

  const options = async () =>
    (await deps.chatModels().catch(() => [])).map((model) => ({
      ref: model.ref,
      provider: model.provider,
      name: model.alias ?? model.name,
      available: model.available,
      ...(model.unavailableReason === "missing-auth"
        ? { unavailableReason: "missing-auth" as const }
        : {}),
    }));

  const state = async (): Promise<NightModelsResponse> => {
    const { night } = await deps.selection.read();
    const current = night === MODEL_OFF ? undefined : (night ?? deps.fallback);
    return {
      ...(current ? { current } : {}),
      ...(deps.fallback ? { fallback: deps.fallback } : {}),
      options: await options(),
    };
  };

  route("models/night", "GET", async (_req, res) => {
    sendJson(res, 200, (await state()) satisfies NightModelsResponse);
  });

  route("models/night/select", "POST", async (req, res) => {
    const { ref } = NightModelSelectPayloadSchema.parse(
      await readJsonBody(req),
    );
    if (ref !== MODEL_OFF) {
      const model = (await options()).find((option) => option.ref === ref);
      if (!model) {
        sendJson(res, 404, { error: `${ref} isn't a chat model here.` });
        return;
      }
      if (!model.available) {
        sendJson(res, 409, {
          error: `${model.name} through ${model.provider} needs its key first.`,
        });
        return;
      }
    }
    await deps.selection.update({ night: ref });
    sendJson(res, 200, (await state()) satisfies NightModelsResponse);
  });
}
