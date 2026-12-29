import { PROVIDERS } from "@kazusa/client";
import type { OpenClawConfig } from "openclaw/plugin-sdk/core";
import { z } from "zod";
import type { DecisionFormat } from "./formats.ts";

/**
 * Which decision models each provider serves, from what its own model list says
 * of them, so a new one needs no change here. OpenClaw's catalogs are of chat
 * models and leave these out. Checked against each provider's live list or its
 * docs on 2026-12-25.
 */
export interface DecisionModel {
  readonly id: string;
  readonly name: string;
}

interface Source {
  /** Where it answers; absent when the player says where it runs. */
  readonly api?: string;
  /** Its model list: after `api` or the player's address, or a whole URL. */
  readonly list?: string;
  /** Every model it lists decides, so none is marked. */
  readonly all?: true;
  /** For a provider whose list doesn't tell them apart: those in its docs. */
  readonly known?: readonly DecisionModel[];
  /** Where after `api` it takes decisions; `/systemone` unless said. */
  readonly path?: string;
  /** TypeSafe's System One unless said otherwise. */
  readonly format?: DecisionFormat;
}

const SOURCES: Readonly<Record<string, Source>> = {
  deepinfra: {
    api: "https://api.deepinfra.com/v1",
    // Its OpenAI-style list has chat models only.
    list: "https://api.deepinfra.com/models/list",
  },
  fireworks: {
    api: "https://api.fireworks.ai/inference/v1",
    known: [{ id: "accounts/fireworks/models/rune", name: "Rune" }],
  },
  google: {
    api: "https://generativelanguage.googleapis.com/v1beta",
    list: "/models?pageSize=1000",
    path: "/decisions",
    format: "google",
  },
  huggingface: {
    api: "https://router.huggingface.co/v1",
    // The router's own list doesn't mark them; the Hub tags them.
    list: "https://huggingface.co/api/models?filter=decision-model&inference_provider=all&limit=100",
    all: true,
  },
  litellm: { list: "/model/info" },
  lmstudio: { list: "/api/v1/models" },
  nvidia: { api: "https://integrate.api.nvidia.com/v1", list: "/models" },
  ollama: { list: "/api/tags" },
  "ollama-cloud": {
    api: "https://ollama.com/v1",
    list: "https://ollama.com/api/tags",
  },
  openai: {
    api: "https://api.openai.com/v1",
    known: [{ id: "gpt-6-luna", name: "GPT-6 Luna" }],
    path: "/decisions",
    format: "openai",
  },
  openrouter: {
    api: "https://openrouter.ai/api/v1",
    list: "/models?output_modalities=decisions",
    // System One's own shape; its `/systemone` is documented for Jev alone.
    path: "/decisions",
  },
  typesafe: { api: "https://api.typesafe.ai/v1", list: "/models", all: true },
  venice: {
    api: "https://api.venice.ai/api/v1",
    list: "/models?type=decision",
  },
};

export const DECISION_SOURCES: readonly string[] = Object.keys(SOURCES);

/** Whether a provider runs where the player says, like Ollama. */
const isOwn = (provider: string): boolean =>
  provider in SOURCES && SOURCES[provider].api === undefined;

/** The root of a provider the player runs, without `/v1`. */
export function ownRoot(
  provider: string,
  address: string | undefined,
): string | undefined {
  if (!isOwn(provider)) return undefined;
  const usual = PROVIDERS.find(({ id }) => id === provider)?.address ?? "";
  return (address?.trim() || usual).replace(/\/+$/, "").replace(/\/v1$/i, "");
}

export const configuredRoot = (
  config: OpenClawConfig,
  provider: string,
): string | undefined =>
  ownRoot(provider, config.models?.providers?.[provider]?.baseUrl);

/**
 * Whether the owner's config sends a provider online somewhere else, such as a
 * company's proxy. Its key is for there, so its usual address never gets it.
 */
export function isElsewhere(config: OpenClawConfig, provider: string): boolean {
  const address = config.models?.providers?.[provider]?.baseUrl?.trim();
  const api = provider in SOURCES ? SOURCES[provider].api : undefined;
  if (!address || !api) return false;
  return !URL.canParse(address) || new URL(address).host !== new URL(api).host;
}

export interface DecisionEndpoint {
  readonly url: string;
  readonly format?: DecisionFormat;
  /** Set when it's on a server of the player's, which may be nearby. */
  readonly own?: string;
}

/** Where a provider takes decisions; undefined for one that isn't here. */
export function endpointOf(
  provider: string,
  root: string | undefined,
): DecisionEndpoint | undefined {
  if (!(provider in SOURCES)) return undefined;
  const { api, path = "/systemone", format } = SOURCES[provider];
  if (api === undefined)
    return root ? { url: `${root}/v1/systemone`, own: root } : undefined;
  return { url: `${api}${path}`, ...(format ? { format } : {}) };
}

const text = z.string().nullish().catch(undefined);
const texts = z.array(z.string()).nullish().catch(undefined);

/** A listed model, by the fields that name it or say that it decides. */
const RowSchema = z.object({
  id: text,
  name: text,
  /** LM Studio. */
  key: text,
  display_name: text,
  /** Google. */
  displayName: text,
  supportedGenerationMethods: texts,
  /** LiteLLM and DeepInfra. */
  model_name: text,
  /** DeepInfra: when it retires, in seconds; still listed after. */
  deprecated: z.number().nullish().catch(undefined),
  model_info: z.object({ mode: text }).nullish().catch(undefined),
  /** Venice; its `type`, like LM Studio's and DeepInfra's, is `decision`. */
  model_spec: z.object({ name: text }).nullish().catch(undefined),
  type: text,
  /** OpenRouter and `llama-server`. */
  architecture: z
    .object({ output_modalities: texts })
    .nullish()
    .catch(undefined),
  /** OpenRouter's, some of which only extract text. */
  endpoints: texts,
  /** Ollama. LM Studio has an object here, of what chat models can do. */
  capabilities: texts,
  /** NVIDIA. */
  supported_endpoints: texts,
});
type Row = z.infer<typeof RowSchema>;

const marked = (row: Row): boolean =>
  row.type === "decision" ||
  row.capabilities?.includes("decision") === true ||
  (row.architecture?.output_modalities?.includes("decisions") === true &&
    row.endpoints?.some((path) => path.endsWith("/decisions")) !== false) ||
  row.supported_endpoints?.some((path) => path.endsWith("/systemone")) ===
    true ||
  row.supportedGenerationMethods?.includes("createDecision") === true ||
  // LiteLLM's own catalog has Jev under `evaluation`.
  ["decisions", "evaluation"].includes(row.model_info?.mode ?? "");

/** Whether a model list says that this one of its models decides. */
export function saysItDecides(listed: unknown): boolean {
  const row = RowSchema.safeParse(listed).data;
  return row !== undefined && marked(row);
}

/**
 * Those that can't answer our questions: OpenRouter's that take a `state` in a
 * shape of their own (https://openrouter.ai/docs/guides/community/jev), Morph's
 * that only tells who wrote a text, and two with room for 8K tokens, where a
 * decision is about 9K.
 */
const UNFIT =
  /^(scaledown\/classify-1|respan\/span-01(-lite)?|langchain\/raven-1|morph\/prism|jaredpalmer\/kev-4b|fastino\/GLiDE-0\.4B)(:|$)/;

const lastPart = (id: string): string => id.slice(id.lastIndexOf("/") + 1);

/** The decision models in a list, whichever provider's; undefined if none is. */
export function decisionModelsIn(
  body: unknown,
  all = false,
): DecisionModel[] | undefined {
  const { models, data } = (body ?? {}) as { models?: unknown; data?: unknown };
  const list = [body, models, data].find((value) => Array.isArray(value));
  if (!list) return undefined;
  const found = new Map<string, DecisionModel>();
  for (const listed of list as unknown[]) {
    const row = RowSchema.safeParse(listed).data;
    if (!row || !(all || marked(row))) continue;
    if (row.deprecated && row.deprecated * 1000 <= Date.now()) continue;
    const given = row.id ?? row.key ?? row.model_name;
    const id = given ?? row.name?.replace(/^models\//, "");
    if (!id || UNFIT.test(id)) continue;
    const name =
      row.model_spec?.name ??
      row.display_name ??
      row.displayName ??
      (given ? row.name : undefined) ??
      lastPart(id);
    found.set(id, { id, name });
  }
  return [...found.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

/**
 * Whether a server the player runs has decision models. Never so for one
 * online, whose list may be open to anyone and so says nothing of the key.
 */
export const decidesAt = async (
  provider: string,
  root: string | undefined,
  key: string,
): Promise<boolean> =>
  root !== undefined && (await decisionModels(provider, root, key)).length > 0;

const LIST_MS = 3_000;
const KEEP_MS = 5 * 60_000;

/** Lists of providers online, which change by the week. */
const kept = new Map<string, { at: number; models: DecisionModel[] }>();

/**
 * The decision models `provider` serves with this key; none while it doesn't
 * answer. Only for picking one: a decision never waits for this.
 */
export async function decisionModels(
  provider: string,
  root: string | undefined,
  key: string | undefined,
  request: typeof fetch = fetch,
): Promise<readonly DecisionModel[]> {
  if (!(provider in SOURCES)) return [];
  const { api, list, all, known = [], format } = SOURCES[provider];
  const base = api ?? root;
  if (!list || base === undefined) return known;
  const url = list.startsWith("https:") ? list : `${base}${list}`;
  const saved = `${url} ${key ?? ""}`;
  const before = kept.get(saved);
  if (before && Date.now() - before.at < KEEP_MS) return before.models;
  try {
    const response = await request(url, {
      headers: !key
        ? {}
        : format === "google"
          ? { "x-goog-api-key": key }
          : { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(LIST_MS),
    });
    const models = response.ok
      ? decisionModelsIn(await response.json(), all)
      : undefined;
    if (!models) return [];
    // What's on the player's own server changes while they look.
    if (api !== undefined) kept.set(saved, { at: Date.now(), models });
    return models;
  } catch {
    return [];
  }
}
