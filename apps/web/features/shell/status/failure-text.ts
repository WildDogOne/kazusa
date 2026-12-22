import type { RunFailure } from "@kazusa/client";
import { useCallback } from "react";
import { useProviderLabel } from "@/hooks/use-providers";

type Failure = Pick<RunFailure, "error" | "reason" | "provider">;

export interface FailureText {
  /** What went wrong, in a player's words. */
  readonly cause: string;
  /**
   * What the owner can change under Models to end it. Without one, it passes on
   * its own and they try again on their next turn.
   */
  readonly fix?: string;
}

/** Said once wherever failures are shown, for those without a fix. */
export const TRY_AGAIN = "They'll try again on their next turn.";

/**
 * The host's text is written for its own Control UI and command line ("open
 * Settings → Logs", "run `openclaw models auth`"), so a failure is told from
 * its reason instead, with the provider's own name.
 */
export function failureText(
  failure: Failure,
  label: (provider: string) => string,
): FailureText {
  // A bare id (`openrp`) reads as a typo: say who in general terms until the
  // provider's name is known, and to visitors, who can't read the list.
  const known = failure.provider ? label(failure.provider) : undefined;
  const name = known && known !== failure.provider ? known : "The AI service";
  const credit = failure.provider === "openrp" ? "Diamonds" : "credit";
  switch (failure.reason) {
    case "billing":
      return {
        cause: `${name} is out of ${credit}.`,
        fix: "Add more, or pick another model.",
      };
    case "auth":
    case "auth_permanent":
      return { cause: `${name} rejected its key.`, fix: "Check the key." };
    case "session_expired":
      // Signing in happens where the login was made, not in Models, but
      // another model can be picked there.
      return {
        cause: `${name} signed you out.`,
        fix: "Sign in again where you first did, or pick another model.",
      };
    case "no_key":
      return {
        cause: `No key is saved for ${name}.`,
        fix: "Add one, or pick another model.",
      };
    case "model_not_found":
      // Also said for a moment as the Gateway restarts, with the model still
      // there (Cloud, 2026-12-21): say what happened, not that it's gone.
      return {
        cause: `${name} didn't know the model it was asked for.`,
        fix: "If it happens again, pick another.",
      };
    case "context_overflow":
      return {
        cause: "This turn had more to read than the model can take at once.",
        fix: "Pick a model that reads more.",
      };
    case "rate_limit":
      return { cause: `${name} is limiting how often it answers.` };
    case "overloaded":
      return { cause: `${name} is overloaded.` };
    case "server_error":
      return { cause: `${name} had an error on its side.` };
    case "timeout":
      return { cause: `${name} took too long or dropped the connection.` };
    case "tool_loop":
      return { cause: "A tool kept failing, so the turn was stopped." };
    case "format":
      // A model that can't take the request (too many tools, say) refuses it
      // every turn: OpenClaw doesn't retry these.
      return {
        cause: `${name} turned the request down as malformed.`,
        fix: "If it happens again, pick another model.",
      };
    case "empty_response":
      return { cause: `${name} sent back an empty answer.` };
    case "tls_certificate":
      return { cause: `${name} couldn't be reached securely.` };
  }
  // Text about OpenClaw's tools or its own workings says nothing a player can
  // use, such as a failure kept from before reasons were.
  return {
    cause:
      /openclaw|control ui|auth profile|unavailable profiles|api key/i.test(
        failure.error,
      )
        ? `${name} couldn't finish the turn.`
        : failure.error,
  };
}

/** `failureText` with the provider names this world knows. */
export function useFailureText(): (failure: Failure) => FailureText {
  const label = useProviderLabel();
  return useCallback((failure) => failureText(failure, label), [label]);
}
