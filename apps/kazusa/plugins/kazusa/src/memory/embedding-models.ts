import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import {
  CUSTOM_PROVIDER_IDS,
  MODEL_OFF,
  EmbeddingModelSelectPayloadSchema,
  type EmbeddingModelOption,
  type EmbeddingModelsResponse,
} from "@kazusa/client";
import { preferred, type ModelsConfig } from "../models/config.ts";
import { customModels } from "../providers/custom.ts";
import { providerKeyConfigured } from "../providers/keys.ts";
import type { ModelSelectionStore } from "../models/selection.ts";
import {
  createRouteRegistrar,
  readJsonBody,
  sendJson,
} from "../http/helpers.ts";

/** An OpenAI-compatible `/embeddings` model, reached with one provider's key. */
export interface EmbeddingChoice {
  /** OpenClaw's provider id, whose key it uses. */
  readonly provider: string;
  readonly model: string;
  readonly name: string;
  readonly baseUrl: string;
  /**
   * The vectors it makes. The same model through two providers makes the same
   * vectors, so they share one set and switching between them costs nothing.
   */
  readonly vectors: string;
}

const OPENAI_SMALL = "openai/text-embedding-3-small";
const OPENAI_LARGE = "openai/text-embedding-3-large";

/** Alphabetical by provider. */
export const EMBEDDING_MODELS: readonly EmbeddingChoice[] = [
  {
    provider: "google",
    model: "gemini-embedding-001",
    name: "Gemini Embedding",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    vectors: "google/gemini-embedding-001",
  },
  {
    provider: "mistral",
    model: "mistral-embed",
    name: "Mistral Embed",
    baseUrl: "https://api.mistral.ai/v1",
    vectors: "mistral/mistral-embed",
  },
  {
    provider: "openai",
    model: "text-embedding-3-small",
    name: "text-embedding-3-small",
    baseUrl: "https://api.openai.com/v1",
    vectors: OPENAI_SMALL,
  },
  {
    provider: "openai",
    model: "text-embedding-3-large",
    name: "text-embedding-3-large",
    baseUrl: "https://api.openai.com/v1",
    vectors: OPENAI_LARGE,
  },
  {
    provider: "openrp",
    model: OPENAI_SMALL,
    name: "text-embedding-3-small",
    baseUrl: "https://openrp.ai/api/v1",
    vectors: OPENAI_SMALL,
  },
  {
    provider: "openrp",
    model: OPENAI_LARGE,
    name: "text-embedding-3-large",
    baseUrl: "https://openrp.ai/api/v1",
    vectors: OPENAI_LARGE,
  },
  {
    provider: "openrouter",
    model: OPENAI_SMALL,
    name: "text-embedding-3-small",
    baseUrl: "https://openrouter.ai/api/v1",
    vectors: OPENAI_SMALL,
  },
  {
    provider: "openrouter",
    model: OPENAI_LARGE,
    name: "text-embedding-3-large",
    baseUrl: "https://openrouter.ai/api/v1",
    vectors: OPENAI_LARGE,
  },
];

export const refOf = (choice: EmbeddingChoice): string =>
  `${choice.provider}/${choice.model}`;

/**
 * `memory.embedding` in `openclaw.json`: a listed model, or the user's own
 * endpoint, whose vectors are filed under its model name as they always were.
 */
export function configuredChoice(embedding: {
  readonly baseUrl: string;
  readonly provider: string;
  readonly model: string;
}): EmbeddingChoice {
  return (
    EMBEDDING_MODELS.find(
      (choice) =>
        choice.provider === embedding.provider &&
        choice.model === embedding.model,
    ) ?? {
      ...embedding,
      name: embedding.model,
      vectors: embedding.model,
    }
  );
}

export interface EmbeddingModels {
  /**
   * The choice in force: the pick while its key works, else the unpicked
   * default; none when none is picked. With no key for either, recall uses
   * keywords.
   */
  readonly current: () => Promise<EmbeddingChoice | undefined>;
  /** Whether the provider has a key right now. */
  readonly usable: (choice: EmbeddingChoice) => boolean;
}

/**
 * The memory search model, picked like the chat model: kept in Kazusa's
 * selection (`ModelSelection.embedding`), so a switch reloads nothing.
 * Unpicked, a hand-configured `memory.embedding` endpoint runs while its key
 * works, else the first of `models.embedding` a provider with a key serves.
 * Switching changes which stored vectors the index reads; pages without one are
 * embedded in the background, and recall leans on keywords until then.
 */
export function registerEmbeddingModels(
  api: OpenClawPluginApi,
  deps: {
    readonly selection: ModelSelectionStore;
    readonly configured: EmbeddingChoice;
    readonly config: Pick<ModelsConfig, "embedding" | "providers">;
    readonly useVectors: (vectors: string) => void;
    readonly progress: () => { embedded: number; total: number };
    /** Embeds what the new choice lacks, without waiting. */
    readonly fillIn: () => void;
    /** Whether the provider has a key right now. */
    readonly keyConfigured?: (provider: string) => boolean;
    /** Memory search models on players' own providers. */
    readonly custom?: () => ReturnType<typeof customModels>;
  },
): EmbeddingModels {
  const own = deps.custom ?? (() => customModels("memory"));
  const choices = (): EmbeddingChoice[] => [
    ...EMBEDDING_MODELS,
    ...(EMBEDDING_MODELS.some(
      (choice) => refOf(choice) === refOf(deps.configured),
    )
      ? []
      : [deps.configured]),
    // Filed by server too: a model id there is whatever its owner called it,
    // like `default`, so two servers' may be different models.
    ...own().map(({ provider, id, name, address }) => ({
      provider,
      model: id,
      name,
      baseUrl: address,
      vectors: `${id}@${address}`,
    })),
  ];
  const keyConfigured =
    deps.keyConfigured ??
    ((provider: string) => providerKeyConfigured(api, provider));
  const usable = (choice: EmbeddingChoice): boolean =>
    keyConfigured(choice.provider);
  const unpicked = (): EmbeddingChoice => {
    const { configured } = deps;
    const byHand = !EMBEDDING_MODELS.some(
      (choice) => refOf(choice) === refOf(configured),
    );
    if (byHand && usable(configured)) return configured;
    const ready = choices().filter(usable);
    return (
      preferred(
        ready,
        deps.config.embedding,
        deps.config.providers,
        (choice) => ({ ...choice, id: choice.model }),
      ) ??
      // A player who adds a memory search model means it to be used.
      ready.find((choice) => CUSTOM_PROVIDER_IDS.includes(choice.provider)) ??
      configured
    );
  };
  const current = async (): Promise<EmbeddingChoice | undefined> => {
    const { embedding } = await deps.selection.read();
    if (embedding === MODEL_OFF) return undefined;
    const picked = choices().find((choice) => refOf(choice) === embedding);
    if (picked && usable(picked)) return picked;
    const fallback = unpicked();
    return usable(fallback) ? fallback : (picked ?? fallback);
  };

  const state = async (): Promise<EmbeddingModelsResponse> => {
    const choice = await current();
    if (choice) deps.useVectors(choice.vectors);
    return {
      ...(choice ? { current: refOf(choice) } : {}),
      configured: refOf(unpicked()),
      options: choices().map((option): EmbeddingModelOption => {
        const available = usable(option);
        return {
          ref: refOf(option),
          provider: option.provider,
          name: option.name,
          vectors: option.vectors,
          available,
          ...(available ? {} : { unavailableReason: "missing-auth" }),
        };
      }),
      progress: deps.progress(),
    };
  };

  const route = createRouteRegistrar(api);
  route("models/embedding", "GET", async (_req, res) => {
    sendJson(res, 200, (await state()) satisfies EmbeddingModelsResponse);
  });
  route("models/embedding/select", "POST", async (req, res) => {
    const { ref } = EmbeddingModelSelectPayloadSchema.parse(
      await readJsonBody(req),
    );
    if (ref === MODEL_OFF) {
      await deps.selection.update({ embedding: MODEL_OFF });
      // No model's vectors: a background embed sends no more batches.
      deps.useVectors("");
      sendJson(res, 200, (await state()) satisfies EmbeddingModelsResponse);
      return;
    }
    const choice = ref
      ? choices().find((option) => refOf(option) === ref)
      : unpicked();
    if (!choice) {
      sendJson(res, 404, { error: `${ref} isn't a memory search model.` });
      return;
    }
    if (!usable(choice)) {
      sendJson(res, 409, {
        error: `${choice.name} needs a ${choice.provider} key first.`,
      });
      return;
    }
    // No ref clears the pick, so the default follows keys again.
    await deps.selection.update({ embedding: ref ? refOf(choice) : undefined });
    deps.useVectors(choice.vectors);
    deps.fillIn();
    sendJson(res, 200, (await state()) satisfies EmbeddingModelsResponse);
  });

  return { current, usable };
}
