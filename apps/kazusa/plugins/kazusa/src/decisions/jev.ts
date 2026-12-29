import type {
  OpenClawConfig,
  OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import type {
  DecisionAnswer,
  DecisionProviderV1,
  ProviderDecisionOutcome,
} from "openclaw/plugin-sdk/decisions";
import { fetchWithSsrFGuard } from "openclaw/plugin-sdk/ssrf-runtime";
import { z } from "zod";
import { CUSTOM_PROVIDER_IDS, MODEL_OFF } from "@kazusa/client";
import { currentConfig } from "../current-config.ts";
import {
  modelsConfig,
  preferred,
  type ModelsConfig,
} from "../models/config.ts";
import { modelSelection } from "../models/selection.ts";
import { customKey, customModels } from "../providers/custom.ts";
import { authProfileKeys, providerKeyConfigured } from "../providers/keys.ts";
import { deadlineSignal } from "../deadline.ts";
import { noteCall } from "../recorder/calls.ts";
import {
  configuredRoot,
  DECISION_SOURCES,
  endpointOf,
  isElsewhere,
  type DecisionModel,
} from "./catalog.ts";
import {
  requestBody,
  systemOneUsage,
  toSystemOne,
  type DecisionFormat,
} from "./formats.ts";

/**
 * Jev, as the one decision model OpenClaw is configured with: `kazusa/jev`.
 * Which provider runs it is a Kazusa choice (`ModelSelection.decision`), read
 * per call, because changing OpenClaw's `decisionModel` reloads every plugin.
 * Nearly all serve TypeSafe's System One API, and `formats.ts` turns Google's
 * and OpenAI's into it; OpenRouter and OpenRP add fields the check below
 * ignores (OpenRP's `usage.diamonds` replaces a dollar `cost`).
 */
export const DECISION_PROVIDER_ID = "kazusa";

export interface JevRoute {
  /** Whose key pays: a provider in the Providers catalog. */
  readonly provider: string;
  readonly model: string;
  readonly name: string;
  readonly url: string;
  /** Unless it takes System One. */
  readonly format?: DecisionFormat;
  /**
   * Its base URL, on a server of the player's, which may be on this computer or
   * network.
   */
  readonly own?: string;
}

export const JEV_ROUTES: readonly JevRoute[] = [
  {
    provider: "openrouter",
    model: "jev-latest",
    name: "Jev",
    url: "https://openrouter.ai/api/v1/systemone",
  },
  {
    provider: "typesafe",
    model: "jev-latest",
    name: "Jev",
    url: "https://api.typesafe.ai/v1/systemone",
  },
  {
    provider: "openrp",
    // OpenRP serves only this pinned Jev; `typesafe/jev-latest` 404s.
    model: "typesafe/jev-1.14.0",
    name: "Jev",
    url: "https://openrp.ai/api/v1/systemone",
  },
];

/** Jev's hosted routes, then decision models on players' own providers. */
export const decisionRoutes = (
  own: ReturnType<typeof customModels> = customModels("decision"),
): readonly JevRoute[] => [
  ...JEV_ROUTES,
  ...own.map(({ provider, id, name, address }) => ({
    provider,
    model: id,
    name,
    url: `${address}/systemone`,
    own: address,
  })),
];

/** A route to one of the models that `provider` lists. */
export function listedRoute(
  provider: string,
  { id, name }: DecisionModel,
  config: OpenClawConfig,
): JevRoute | undefined {
  if (isElsewhere(config, provider)) return undefined;
  const endpoint = endpointOf(provider, configuredRoot(config, provider));
  return endpoint && { provider, model: id, name, ...endpoint };
}

/**
 * `decisionRoutes`, and the picked model where a provider listed it. Its others
 * aren't here, so none is ever run unpicked, and no decision waits for a list.
 */
export function routesWithPick(
  decision: string | undefined,
  config: OpenClawConfig,
  routes: readonly JevRoute[] = decisionRoutes(),
): readonly JevRoute[] {
  if (!decision || routes.some((route) => routeRef(route) === decision))
    return routes;
  const slash = decision.indexOf("/");
  const id = decision.slice(slash + 1);
  const name = id.slice(id.lastIndexOf("/") + 1);
  const pick = listedRoute(decision.slice(0, slash), { id, name }, config);
  return pick ? [...routes, pick] : routes;
}

export const routeRef = (route: JevRoute): string =>
  `${route.provider}/${route.model}`;

/**
 * The route decisions take: the pick while its key works, else the first of
 * `models.decision` a provider with a key serves, else any one that can run, so
 * a world decides with whichever provider it has.
 */
export function jevRoute(
  decision: string | undefined,
  keyConfigured: (provider: string) => boolean,
  config: Pick<ModelsConfig, "decision" | "providers">,
  routes: readonly JevRoute[] = decisionRoutes(),
): JevRoute {
  const picked = routes.find((route) => routeRef(route) === decision);
  if (picked && keyConfigured(picked.provider)) return picked;
  const usable = routes.filter((route) => keyConfigured(route.provider));
  return (
    preferred(usable, config.decision, config.providers, (route) => ({
      ...route,
      id: route.model,
    })) ??
    usable[0] ??
    picked ??
    JEV_ROUTES[0]
  );
}

const Probabilities = z.record(z.string(), z.number());

/** Unknown fields (OpenRouter's `id`, `provider`) are dropped. */
const ResponseSchema = z.object({
  model: z.string(),
  answers: z.record(
    z.string(),
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("noul"), noul: z.number() }),
      z.object({
        type: z.literal("choice"),
        choice: z.string(),
        confidence: z.number().optional(),
        probabilities: Probabilities,
      }),
      z.object({
        type: z.literal("score"),
        score: z.number(),
        confidence: z.number().optional(),
        probabilities: Probabilities,
      }),
    ]),
  ),
  usage: z
    .object({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      /** What OpenRouter charged, in US dollars: only its fee when BYOK. */
      cost: z.number().optional(),
      /** BYOK: what the upstream provider charged on its own bill. */
      cost_details: z
        .object({ upstream_inference_cost: z.number().nullish() })
        .nullish(),
    })
    .optional(),
});

/**
 * Best effort, from the response alone: a lookup per call would double the
 * requests. With a key of your own (BYOK) OpenRouter's `cost` is only its fee
 * and the provider bills the rest, which it reports as upstream when it does;
 * systemone has so far said only `cost: 0`.
 */
function billed(
  usage: z.infer<typeof ResponseSchema>["usage"],
): number | undefined {
  const upstream = usage?.cost_details?.upstream_inference_cost;
  if (typeof upstream === "number") return upstream + (usage?.cost ?? 0);
  return usage?.cost;
}

/** One answered call, as billed. */
export interface JevUsage {
  readonly agentId?: string;
  readonly route: JevRoute;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** US dollars; absent when the provider did not say. */
  readonly cost?: number;
}

interface JevResponse {
  readonly status: number;
  readonly retryAfter: string | null;
  readonly body: string;
}

export interface JevDeps {
  /** The picked route, else the first; none when none is picked. */
  readonly route: () => Promise<JevRoute | undefined>;
  /** Whether a provider has a key now; synchronous and offline. */
  readonly keyConfigured: (provider: string) => boolean;
  readonly resolveKey: (route: JevRoute) => Promise<string | undefined>;
  readonly post: (request: {
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
    readonly signal: AbortSignal;
    readonly beforeRequest: () => void;
    /** Whether it may be on this computer or network, over plain HTTP. */
    readonly own: boolean;
  }) => Promise<JevResponse>;
  /**
   * Every call that came back answered, whatever is made of it later: OpenClaw
   * keeps decision tokens in memory only, so nothing else counts what Jev
   * costs. Must not throw.
   */
  readonly onUsage?: (usage: JevUsage) => void;
}

const post: JevDeps["post"] = async ({
  url,
  headers,
  body,
  signal,
  beforeRequest,
  own,
}) => {
  const { response, release } = await fetchWithSsrFGuard({
    url,
    requireHttps: !own,
    ...(own ? { policy: { allowPrivateNetwork: true } } : {}),
    maxRedirects: 0,
    signal,
    beforeRequest,
    init: {
      method: "POST",
      headers: {
        ...headers,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body,
    },
  });
  try {
    return {
      status: response.status,
      retryAfter: response.headers.get("retry-after"),
      body: await response.text(),
    };
  } finally {
    await release();
  }
};

/** Keys wherever OpenClaw keeps them; the route from Kazusa's selection. */
export function gatewayJevDeps(api: OpenClawPluginApi): JevDeps {
  const selection = modelSelection(api);
  const config = modelsConfig(api.pluginConfig);
  // TypeSafe is no model provider, so only its auth profile can hold a key.
  const keyConfigured = (provider: string): boolean =>
    provider === "typesafe"
      ? authProfileKeys.has(provider)
      : providerKeyConfigured(api, provider);
  return {
    route: async () => {
      const { decision } = await selection.read();
      return decision === MODEL_OFF
        ? undefined
        : jevRoute(
            decision,
            keyConfigured,
            config,
            routesWithPick(decision, currentConfig(api)),
          );
    },
    keyConfigured,
    resolveKey: async ({ provider, own }) =>
      own !== undefined && CUSTOM_PROVIDER_IDS.includes(provider)
        ? customKey(provider, own)
        : (await api.runtime.modelAuth.resolveApiKeyForProvider({ provider }))
            .apiKey,
    post,
  };
}

async function apiKeyFor(
  deps: JevDeps,
  route: JevRoute,
): Promise<string | undefined> {
  if (!deps.keyConfigured(route.provider)) return undefined;
  return (await deps.resolveKey(route))?.trim() || undefined;
}

/** An outcome with why it failed in `RunFailure`'s words, for the owner. */
export type JevOutcome = ProviderDecisionOutcome & { readonly why?: string };

/** How servers say a request is longer than the model's context. */
const TOO_LONG =
  /context (size|length|window)|too (long|large)|max.{0,20}token/i;

/** Bodies can echo the request, so a failure carries only what kind it is. */
function failure(response: JevResponse): JevOutcome {
  const { status } = response;
  // 402 is OpenRouter out of credits: the owner has to act, as with a bad key.
  // Google answers a wrong key with 400.
  const badKey = status === 400 && /api key not valid/i.test(response.body);
  if (badKey || [401, 402, 403].includes(status))
    return {
      status: "unavailable",
      reason: "authentication",
      why: status === 402 ? "billing" : "auth",
    };
  if ([400, 413, 422].includes(status))
    return {
      status: "unavailable",
      reason: "unsupported-input",
      why:
        status === 413 || TOO_LONG.test(response.body)
          ? "context_overflow"
          : "format",
    };
  if (status === 429) {
    const seconds = Number(response.retryAfter ?? NaN);
    return {
      status: "unavailable",
      reason: "rate-limited",
      why: "rate_limit",
      ...(seconds >= 0 ? { retryAfterMs: seconds * 1000 } : {}),
    };
  }
  return {
    status: "unavailable",
    reason: "transport",
    why: status === 404 ? "model_not_found" : "server_error",
  };
}

/**
 * Jev's own routes take a score's levels as they are, objects with the minutes
 * beside the words. Others may refuse anything but text, Venice's Jev
 * included.
 */
const takesObjects = (route: JevRoute): boolean =>
  JEV_ROUTES.some((jev) => routeRef(jev) === routeRef(route));

function parseAnswers(
  { format, model }: JevRoute,
  body: string,
): z.infer<typeof ResponseSchema> | undefined {
  try {
    return ResponseSchema.parse(toSystemOne(format, model, JSON.parse(body)));
  } catch {
    return undefined;
  }
}

/** The usage alone, read even when the answers don't parse. */
function parseUsage(
  { format }: JevRoute,
  body: string,
): z.infer<typeof ResponseSchema>["usage"] {
  try {
    const usage = ResponseSchema.shape.usage.safeParse(
      systemOneUsage(format, JSON.parse(body)),
    );
    return usage.success ? usage.data : undefined;
  } catch {
    return undefined;
  }
}

export type JevProvider = Omit<DecisionProviderV1, "evaluate"> & {
  readonly evaluate: (
    ...args: Parameters<DecisionProviderV1["evaluate"]>
  ) => Promise<JevOutcome>;
};

export function createJevProvider(deps: JevDeps): JevProvider {
  return {
    id: DECISION_PROVIDER_ID,
    contractVersion: 1,
    // The pick needs a store read, so ready means any route could run.
    isReady: () =>
      DECISION_SOURCES.some(deps.keyConfigured) ||
      decisionRoutes().some((route) => deps.keyConfigured(route.provider)),
    async evaluate(batch, context) {
      const route = await deps.route();
      // None picked: nobody is asked, as without a key.
      if (!route)
        return { status: "unavailable", reason: "credentials-unavailable" };
      const apiKey = await apiKeyFor(deps, route);
      if (!apiKey)
        return { status: "unavailable", reason: "credentials-unavailable" };
      const remaining = context.deadlineMonotonicMs - performance.now();
      if (remaining <= 0) return { status: "unavailable", reason: "transport" };
      // Every attempt is reported, failed ones with why.
      const attempted = (
        outcome: string,
        usage?: Parameters<typeof billed>[0],
      ) => {
        const cost = usage ? billed(usage) : undefined;
        noteCall({
          kind: "decision",
          ...(context.agentId ? { agentId: context.agentId } : {}),
          provider: route.provider,
          model: route.model,
          questions: Object.keys(batch.questions),
          outcome,
          ...(usage
            ? {
                input: usage.input_tokens ?? 0,
                output: usage.output_tokens ?? 0,
              }
            : {}),
          ...(cost === undefined ? {} : { cost }),
        });
      };
      let response: JevResponse;
      const deadline = deadlineSignal(Math.ceil(remaining), [context.signal]);
      try {
        response = await deps.post({
          url: route.url,
          headers:
            route.format === "google"
              ? { "x-goog-api-key": apiKey }
              : { Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(
            requestBody(route.format, route.model, batch, !takesObjects(route)),
          ),
          signal: deadline.signal,
          own: route.own !== undefined,
          beforeRequest: () => {
            if (context.isAdmissible && !context.isAdmissible())
              throw new Error("No longer admitted.");
          },
        });
      } catch {
        attempted(context.signal.aborted ? "aborted" : "transport");
        context.signal.throwIfAborted();
        return { status: "unavailable", reason: "transport" };
      } finally {
        deadline.dispose();
      }
      // Cancelled after it answered: what it was billed is still kept.
      if (context.signal.aborted)
        attempted(
          "aborted",
          response.status >= 200 && response.status < 300
            ? parseUsage(route, response.body)
            : undefined,
        );
      context.signal.throwIfAborted();
      if (response.status < 200 || response.status >= 300) {
        attempted(`http-${response.status}`);
        return failure(response);
      }
      const parsed = parseAnswers(route, response.body);
      if (!parsed) {
        attempted("invalid-response", parseUsage(route, response.body));
        return { status: "unavailable", reason: "invalid-response" };
      }
      const cost = billed(parsed.usage);
      deps.onUsage?.({
        ...(context.agentId ? { agentId: context.agentId } : {}),
        route,
        inputTokens: parsed.usage?.input_tokens ?? 0,
        outputTokens: parsed.usage?.output_tokens ?? 0,
        ...(cost === undefined ? {} : { cost }),
      });
      // Billed whether or not its answers fit the questions.
      const answered = (outcome: string) =>
        noteCall({
          kind: "decision",
          ...(context.agentId ? { agentId: context.agentId } : {}),
          provider: route.provider,
          model: route.model,
          questions: Object.keys(batch.questions),
          outcome,
          input: parsed.usage?.input_tokens ?? 0,
          output: parsed.usage?.output_tokens ?? 0,
          ...(cost === undefined ? {} : { cost }),
        });

      const answers: Record<string, DecisionAnswer> = {};
      for (const [id, answer] of Object.entries(parsed.answers)) {
        const question = batch.questions[id];
        if (answer.type === "noul")
          answers[id] = { type: "boolean", probabilityTrue: answer.noul };
        else if (answer.type === "choice") answers[id] = answer;
        else if (question?.type === "score") {
          const probabilities = question.criteria.map(
            (_level, index) => answer.probabilities[String(index)] ?? NaN,
          );
          answers[id] = { ...answer, probabilities };
        } else {
          answered("invalid-response");
          return { status: "unavailable", reason: "invalid-response" };
        }
      }
      answered("ok");
      return {
        status: "ok",
        result: {
          model: parsed.model,
          answers,
          ...(parsed.usage
            ? {
                usage: {
                  inputTokens: parsed.usage.input_tokens,
                  outputTokens: parsed.usage.output_tokens,
                },
              }
            : {}),
        },
      };
    },
  };
}
