import { describe, expect, it } from "vitest";
import type { ProfileStats } from "../providers/pause.ts";
import {
  callErrorReason,
  failureCause,
  setAsideReason,
  type FailureCauseDeps,
} from "./failure-reason.ts";

const NOW = 1_000_000;

function deps(profiles: Record<string, ProfileStats> = {}): FailureCauseDeps {
  return {
    profile: (id) => profiles[id],
    profilesOf: (provider) =>
      Object.keys(profiles).filter(
        (id) => !provider || id.startsWith(`${provider}:`),
      ),
    now: () => NOW,
  };
}

// Texts as OpenClaw 2026.10.5-naked wrote them in a Kazusa Cloud world's log
// and the v8 run's (2026-12-21).
describe("failureCause", () => {
  it("takes OpenClaw's reason when it sorted the call", () => {
    expect(
      failureCause(
        "⚠️ openrp (venice/google-gemma-4-31b-it) returned a billing error — check your account's balance and usage limits before trying again.",
        {
          provider: "openrp",
          model: "venice/google-gemma-4-31b-it",
          failoverReason: "billing",
        },
        deps(),
      ),
    ).toEqual({ reason: "billing", provider: "openrp" });
    expect(
      failureCause(
        "LLM request timed out.",
        { provider: "venice", failoverReason: "timeout" },
        deps(),
      ),
    ).toEqual({ reason: "timeout", provider: "venice" });
  });

  it("reads why a key was set aside from its profile", () => {
    const error =
      'Auth profile "openrp:manual" is temporarily unavailable for openrp/venice/google-gemma-4-31b-it.';
    expect(
      failureCause(
        error,
        undefined,
        deps({
          "openrp:manual": {
            disabledUntil: NOW + 60_000,
            disabledReason: "billing",
          },
        }),
      ),
    ).toEqual({ reason: "billing", provider: "openrp" });
    expect(
      failureCause(
        error,
        undefined,
        deps({
          "openrp:manual": {
            cooldownUntil: NOW + 30_000,
            cooldownReason: "rate_limit",
          },
        }),
      ),
    ).toEqual({ reason: "rate_limit", provider: "openrp" });
    // Set aside no longer: the provider, with no reason to give.
    expect(
      failureCause(
        error,
        undefined,
        deps({
          "openrp:manual": {
            disabledUntil: NOW - 1,
            disabledReason: "billing",
          },
        }),
      ),
    ).toEqual({ provider: "openrp" });
  });

  it("reads the provider-only form of a set-aside key", () => {
    expect(
      failureCause(
        'Auth profile "zai:manual" is temporarily unavailable for zai.',
        undefined,
        deps({
          "zai:manual": { cooldownUntil: NOW + 1, cooldownReason: "auth" },
        }),
      ),
    ).toEqual({ reason: "auth", provider: "zai" });
  });

  it("finds the reason among a provider's keys when all are set aside", () => {
    expect(
      failureCause(
        "Prepared auth profiles are temporarily unavailable for openrp/venice/google-gemma-4-31b-it.",
        undefined,
        deps({
          "openrp:manual": {
            disabledUntil: NOW + 1,
            disabledReason: "billing",
          },
        }),
      ),
    ).toEqual({ reason: "billing", provider: "openrp" });
  });

  it("reads the fallback's wording, with or without a provider", () => {
    const benched = deps({
      "zai:manual": { disabledUntil: NOW - 1, disabledReason: "billing" },
      "openrp:manual": { disabledUntil: NOW + 1, disabledReason: "billing" },
    });
    // Seen live in a lab on 2026-12-21, the turn after a 402.
    expect(
      failureCause(
        "Prepared direct auth fallback cannot bypass unavailable profiles for openrp/venice/google-gemma-4-31b-it.",
        undefined,
        benched,
      ),
    ).toEqual({ reason: "billing", provider: "openrp" });
    expect(
      failureCause(
        "Prepared direct auth cannot bypass unavailable profiles.",
        undefined,
        benched,
      ),
    ).toEqual({ reason: "billing", provider: "openrp" });
  });

  it("names a provider with no key", () => {
    expect(
      failureCause(
        'No API key found for provider "openrouter". Auth store: /app/apps/kazusa/world/.state/state/openclaw.sqlite (agentDir: /app/apps/kazusa/world/.state/agents/rio-tsukatsuki/agent). Configure an API key (openclaw models auth paste-api-key --provider openrouter; add --agent <id> for a non-default agent) or copy only portable static auth profiles from the main agentDir.',
        undefined,
        deps(),
      ),
    ).toEqual({ reason: "no_key", provider: "openrouter" });
    // OpenClaw sorts it as `auth` (a 401), the same as a rejected key.
    expect(
      failureCause(
        'No API key found for provider "openrouter". Auth store: x',
        { provider: "openrouter", failoverReason: "auth" },
        deps(),
      ),
    ).toEqual({ reason: "no_key", provider: "openrouter" });
  });

  it("blames a key the owner must fix before a passing cooldown", () => {
    expect(
      failureCause(
        "Prepared direct auth cannot bypass unavailable profiles.",
        undefined,
        deps({
          "kilo:manual": {
            cooldownUntil: NOW + 1,
            cooldownReason: "rate_limit",
          },
          "openrp:manual": {
            disabledUntil: NOW + 1,
            disabledReason: "billing",
          },
        }),
      ),
    ).toEqual({ reason: "billing", provider: "openrp" });
  });

  it("names the provider of a key written into openclaw.json", () => {
    expect(
      failureCause(
        "Prepared direct auth cannot bypass unavailable profiles.",
        undefined,
        deps({
          "inline-api-key:openrp": {
            disabledUntil: NOW + 1,
            disabledReason: "billing",
          },
        }),
      ),
    ).toEqual({ reason: "billing", provider: "openrp" });
  });

  it("reads a set-aside key behind a prefix", () => {
    expect(
      failureCause(
        '⚠️ Auth profile "openrp:manual" is temporarily unavailable for openrp/venice/google-gemma-4-31b-it.',
        undefined,
        deps({
          "openrp:manual": {
            disabledUntil: NOW + 1,
            disabledReason: "billing",
          },
        }),
      ),
    ).toEqual({ reason: "billing", provider: "openrp" });
  });

  it("reads OpenClaw's copy for a provider whose keys are all cooling down", () => {
    const cases: [string, string][] = [
      [
        "openrp rejected the request — looks like a billing issue on the account. Run `openclaw configure`.",
        "billing",
      ],
      [
        "Couldn't sign in to venice. Your saved login looks expired or no longer works.",
        "auth",
      ],
      ["venice isn't accepting your saved login anymore.", "auth_permanent"],
      [
        "venice is asking us to slow down. Please wait a moment before trying again.",
        "rate_limit",
      ],
      [
        "⚠️ venice is overloaded right now. Please wait a moment before trying again.",
        "overloaded",
      ],
      [
        "venice is having issues right now. Please wait a moment before trying again.",
        "server_error",
      ],
      [
        "venice hasn't been responding. Please wait a moment before trying again.",
        "timeout",
      ],
      [
        "venice can't find the model you're using right now.",
        "model_not_found",
      ],
    ];
    for (const [text, reason] of cases)
      expect(failureCause(text, undefined, deps()).reason).toBe(reason);
  });

  it("takes a set-aside key's reason for a text it doesn't know", () => {
    expect(
      failureCause(
        "Something new went wrong.",
        { provider: "openrp" },
        deps({
          "openrp:manual": {
            disabledUntil: NOW + 1,
            disabledReason: "billing",
          },
        }),
      ),
    ).toEqual({ reason: "billing", provider: "openrp" });
    expect(
      failureCause("Something new went wrong.", { provider: "openrp" }, deps()),
    ).toEqual({ provider: "openrp" });
  });

  it("reads a model the provider didn't know", () => {
    expect(
      failureCause(
        "Unknown model: openrp/venice/google-gemma-4-31b-it. Run `openclaw models list --refresh --provider openrp` to inspect this provider's model choices, then retry with a model supported by your account.",
        undefined,
        deps(),
      ),
    ).toEqual({ reason: "model_not_found", provider: "openrp" });
  });

  it("tells a stopped tool loop and a turn too long", () => {
    expect(
      failureCause(
        "OpenClaw stopped this turn after 3 consecutive identical tool failures. Check the tool arguments or switch to a model with native tool calling before retrying.",
        { provider: "venice", failoverReason: undefined },
        deps(),
      ),
    ).toEqual({ reason: "tool_loop", provider: "venice" });
    expect(
      callErrorReason(
        "Context window exceeded: estimated input 367112 leaves only 0 output tokens within the 256000-token context.",
      ),
    ).toBe("context_overflow");
    expect(callErrorReason("Request timed out.")).toBeUndefined();
  });

  it("drops reasons that say nothing", () => {
    expect(
      failureCause(
        "⚠️ OpenClaw couldn't finish this reply. For details, open Settings → Logs in the Control UI or run `openclaw logs --follow` in your terminal.",
        { provider: "venice", failoverReason: "unclassified" },
        deps(),
      ),
    ).toEqual({ provider: "venice" });
    expect(failureCause("Agent run failed", undefined, deps())).toEqual({});
  });
});

describe("setAsideReason", () => {
  it("prefers the bench to the cooldown", () => {
    expect(
      setAsideReason(
        {
          disabledUntil: NOW + 1,
          disabledReason: "auth_permanent",
          cooldownUntil: NOW + 1,
          cooldownReason: "rate_limit",
        },
        NOW,
      ),
    ).toBe("auth_permanent");
    expect(setAsideReason(undefined, NOW)).toBeUndefined();
  });
});
