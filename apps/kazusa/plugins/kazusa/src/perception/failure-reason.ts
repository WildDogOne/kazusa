import type { ProfileStats } from "../providers/pause.ts";

/**
 * Why a brain run failed, in words a client can say plainly. OpenClaw sorts a
 * failed model call into a reason (`billing`, `auth`, `rate_limit`,
 * `overloaded`, `server_error`, `timeout`, `model_not_found`, …) and puts it on
 * the run's lifecycle event as `errorObservation.failoverReason`, but its
 * `error` text is written for its own Control UI and CLI: "check your account's
 * balance", "open Settings → Logs", "run `openclaw models auth`". Kazusa keeps
 * the reason, so the client words it for a player.
 *
 * Some failures happen before any call, and carry no reason:
 *
 * - A key OpenClaw set aside after earlier failures ("Auth profile … is
 *   temporarily unavailable"); the reason it set it aside is on the key's
 *   profile;
 * - No key at all for the model's provider;
 * - OpenClaw stopping a turn that repeated a failing tool call;
 * - A turn too long for the model, which OpenClaw reports only as "couldn't
 *   finish this reply"; the call's own error says so. Those are read from the
 *   text, the key's profile or the call's error.
 */

/** OpenClaw's failover reasons, plus the ones Kazusa adds below. */
export type FailureReason =
  | "auth"
  | "auth_permanent"
  | "format"
  | "rate_limit"
  | "overloaded"
  | "billing"
  | "server_error"
  | "timeout"
  | "tls_certificate"
  | "context_overflow"
  | "model_not_found"
  | "session_expired"
  | "empty_response"
  | "no_error_details"
  | "unclassified"
  | "unknown"
  /** No key saved for the model's provider. */
  | "no_key"
  /** OpenClaw stopped a turn that kept making the same failing tool call. */
  | "tool_loop";

const KNOWN: ReadonlySet<string> = new Set<FailureReason>([
  "auth",
  "auth_permanent",
  "format",
  "rate_limit",
  "overloaded",
  "billing",
  "server_error",
  "timeout",
  "tls_certificate",
  "context_overflow",
  "model_not_found",
  "session_expired",
  "empty_response",
  "no_error_details",
  "unclassified",
  "unknown",
  "no_key",
  "tool_loop",
]);

/** What OpenClaw put on a failed run's lifecycle event. */
export interface ErrorObservation {
  readonly provider?: string;
  readonly model?: string;
  readonly failoverReason?: string;
}

export interface FailureCause {
  readonly reason?: FailureReason;
  /** The provider of the model that failed, as OpenClaw names it. */
  readonly provider?: string;
}

/** Reasons that say nothing a client can act on. */
const VAGUE = new Set(["unclassified", "unknown", "no_error_details"]);

function reasonOf(value: string | undefined): FailureReason | undefined {
  return value && KNOWN.has(value) && !VAGUE.has(value)
    ? (value as FailureReason)
    : undefined;
}

// OpenClaw's own wording (agents/runtime-plan/prepare-auth.ts and
// resolve-auth.ts, provider-model-route-auth.ts,
// embedded-agent-runner/run/runtime-preparation.ts, the tool-loop guard). Its
// `for` clause is `<provider>/<model>` or `<provider>.`, and one text has none.
// It may come behind a prefix ("⚠️ ", "FailoverError: ").
const SET_ASIDE =
  /Auth profile "([^"]+)" is temporarily unavailable for ([^/\s]+?)[/.]/;
const ALL_SET_ASIDE =
  /(?:Prepared auth profiles are temporarily unavailable|cannot bypass unavailable profiles)(?: for ([^/\s]+?)[/.])?/;
const NO_KEY = /No API key found for provider "([^"]+)"/;
const UNKNOWN_MODEL = /Unknown model: ([^/\s]+)\//;
const TOOL_LOOP =
  /stopped this turn after \d+ consecutive identical tool failures/;
// What OpenClaw says when every key of a provider is cooling down and no
// fallback model is set (user-facing-text.ts, AUTH_PROFILE_COOLDOWN_COPY): the
// provider comes first.
const COOLING: readonly (readonly [RegExp, FailureReason])[] = [
  [/^(\S+) rejected the request — looks like a billing issue/, "billing"],
  [/^Couldn't sign in to (\S+)\. Your saved login/, "auth"],
  [/^(\S+) isn't accepting your saved login/, "auth_permanent"],
  [/^(\S+) is asking us to slow down/, "rate_limit"],
  [/^(\S+) is overloaded right now/, "overloaded"],
  [/^(\S+) is having issues right now/, "server_error"],
  [/^(\S+) hasn't been responding/, "timeout"],
  [/^(\S+) can't find the model you're using/, "model_not_found"],
];
const TOO_LONG =
  /context window exceeded|context length exceeded|maximum context length|prompt is too long/i;

/**
 * Why OpenClaw set a key aside, while it still is: a bench (`disabled…`) for
 * billing or a permanent rejection, a cooldown for the rest.
 */
export function setAsideReason(
  stats: ProfileStats | undefined,
  now: number,
): FailureReason | undefined {
  if (!stats) return undefined;
  if ((stats.disabledUntil ?? 0) > now) {
    const reason = reasonOf(stats.disabledReason);
    if (reason) return reason;
  }
  if ((stats.cooldownUntil ?? 0) > now) return reasonOf(stats.cooldownReason);
  return undefined;
}

/** The owner has to act on these, so they outrank a passing cooldown. */
const FIXABLE = new Set<FailureReason>(["billing", "auth", "auth_permanent"]);

export interface FailureCauseDeps {
  /** Usage stats for one key's profile. */
  readonly profile: (profileId: string) => ProfileStats | undefined;
  /** Every key's profile id for a provider, or for all of them. */
  readonly profilesOf: (provider?: string) => readonly string[];
  readonly now: () => number;
}

/**
 * The reason a run failed and whose model it was, from OpenClaw's observation
 * when it made one, else from its text and the key's profile.
 */
export function failureCause(
  error: string,
  observation: ErrorObservation | undefined,
  deps: FailureCauseDeps,
): FailureCause {
  // OpenClaw files a missing key under `auth`, as a rejected one: the text
  // tells them apart, and the fix differs.
  const noKey = NO_KEY.exec(error);
  if (noKey) return { reason: "no_key", provider: noKey[1] };
  const provider = observation?.provider;
  const observed = reasonOf(observation?.failoverReason);
  if (observed) return { reason: observed, provider };

  const one = SET_ASIDE.exec(error);
  if (one) {
    const reason = setAsideReason(deps.profile(one[1]), deps.now());
    return { ...(reason ? { reason } : {}), provider: one[2] };
  }
  const all = ALL_SET_ASIDE.exec(error);
  if (all) {
    // Without the provider, the key set aside is the one that failed.
    const aside = setAside(all[1], deps);
    const found = all[1] ?? (aside ? providerOf(aside.id) : undefined);
    return {
      ...(aside ? { reason: aside.reason } : {}),
      ...(found ? { provider: found } : {}),
    };
  }
  for (const [pattern, reason] of COOLING) {
    const match = pattern.exec(error.replace(/^⚠️\s*/, ""));
    if (match) return { reason, provider: match[1] };
  }
  const unknown = UNKNOWN_MODEL.exec(error);
  if (unknown) return { reason: "model_not_found", provider: unknown[1] };
  if (TOOL_LOOP.test(error)) return { reason: "tool_loop", provider };
  if (TOO_LONG.test(error)) return { reason: "context_overflow", provider };
  if (!provider) return {};
  // A text this doesn't know, with a key of that provider set aside: that's
  // most likely why.
  const aside = setAside(provider, deps);
  return aside ? { reason: aside.reason, provider } : { provider };
}

// A key written into `openclaw.json` is kept as `inline-api-key:<provider>`
// (`inlineKeyId`); a saved one as `<provider>:<name>`.
const INLINE = "inline-api-key:";
const providerOf = (id: string): string =>
  id.startsWith(INLINE) ? id.slice(INLINE.length) : (id.split(":")[0] ?? id);

/** A key of the provider (or any) set aside, one the owner must fix first. */
function setAside(
  provider: string | undefined,
  deps: FailureCauseDeps,
): { id: string; reason: FailureReason } | undefined {
  const now = deps.now();
  const aside = deps.profilesOf(provider).flatMap((id) => {
    const reason = setAsideReason(deps.profile(id), now);
    return reason ? [{ id, reason }] : [];
  });
  return aside.find((key) => FIXABLE.has(key.reason)) ?? aside[0];
}

/**
 * The reason a call's own error gives when the run's text hid it: a turn too
 * long for the model is the one OpenClaw leaves unclassified.
 */
export function callErrorReason(
  callError: string | undefined,
): FailureReason | undefined {
  return callError && TOO_LONG.test(callError) ? "context_overflow" : undefined;
}
