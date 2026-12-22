import type { OpenClawConfig } from "openclaw/plugin-sdk/core";

type ModelProviderConfig = NonNullable<
  NonNullable<OpenClawConfig["models"]>["providers"]
>[string];

/** `CustomModel` in `@kazusa/client`, already checked when it was saved. */
interface SavedModel {
  readonly id: string;
  readonly name: string;
  readonly use: "chat" | "memory" | "decision";
  readonly contextWindow?: number;
  readonly pictures?: boolean;
  readonly reasoning?: boolean;
}

/** The most one reply may take, and never more than half of what fits. */
const MAX_REPLY_TOKENS = 8192;

/**
 * What OpenClaw asks for a saved provider: its chat models only, since Kazusa
 * calls memory search and decision models itself. Undefined when the profile
 * holds none.
 */
export function catalogOf(
  profile: unknown,
  apiKey: string,
): ModelProviderConfig | undefined {
  const saved = (profile as { metadata?: { kazusa?: string } } | undefined)
    ?.metadata?.kazusa;
  if (!saved) return undefined;
  const { address, models } = JSON.parse(saved) as {
    readonly address: string;
    readonly models: readonly SavedModel[];
  };
  return {
    baseUrl: address,
    api: "openai-completions",
    apiKey,
    models: models
      .filter((model) => model.use === "chat")
      .map((model) => ({
        id: model.id,
        name: model.name,
        reasoning: model.reasoning === true,
        input: model.pictures ? ["text", "image"] : ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        // Absent, OpenClaw estimates and says it did.
        ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
        maxTokens: Math.min(
          MAX_REPLY_TOKENS,
          Math.floor((model.contextWindow ?? Infinity) / 2),
        ),
        // What every OpenAI-compatible server takes: older ones refuse OpenAI's
        // newer fields, and llama.cpp refuses some tool schemas.
        compat: {
          maxTokensField: "max_tokens",
          supportsDeveloperRole: false,
          supportsStore: false,
          toolSchemaProfile: "llamacpp",
        },
      })),
  };
}
