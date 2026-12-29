import {
  CUSTOM_PROVIDER_IDS,
  PROVIDERS,
  type RunFailure,
} from "@kazusa/client";
import { useCallback } from "react";
import { useTranslations } from "use-intl";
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
  /** A decision's: they carried on without it, so nothing is tried again. */
  readonly decision?: true;
}

/** Run by the player, so one that's down stays down until they start it. */
const OWN: ReadonlySet<string> = new Set([
  ...CUSTOM_PROVIDER_IDS,
  ...PROVIDERS.flatMap(({ id, local }) => (local ? [id] : [])),
]);

type FailureTranslator = ReturnType<
  typeof useTranslations<"shell.status.failures">
>;

/**
 * The host's text is written for its own Control UI and command line ("open
 * Settings → Logs", "run `openclaw models auth`"), so a failure is told from
 * its reason instead, with the provider's own name, translated.
 */
export function formatFailureText(
  failure: Failure,
  label: (provider: string) => string,
  t: FailureTranslator,
): FailureText {
  const known = failure.provider ? label(failure.provider) : undefined;
  const provider = known && known !== failure.provider ? known : t("aiService");
  switch (failure.reason) {
    case "billing":
      return {
        cause:
          failure.provider === "openrp"
            ? t("reasons.billingDiamonds.cause", { provider })
            : t("reasons.billingCredit.cause", { provider }),
        fix: t("reasons.billing.fix"),
      };
    case "auth":
    case "auth_permanent":
      return {
        cause: t("reasons.auth.cause", { provider }),
        fix: t("reasons.auth.fix"),
      };
    case "session_expired":
      return {
        cause: t("reasons.sessionExpired.cause", { provider }),
        fix: t("reasons.sessionExpired.fix"),
      };
    case "no_key":
      return {
        cause: t("reasons.noKey.cause", { provider }),
        fix: t("reasons.noKey.fix"),
      };
    case "model_not_found":
      return {
        cause: t("reasons.modelNotFound.cause", { provider }),
        fix: t("reasons.modelNotFound.fix"),
      };
    case "context_overflow":
      return {
        cause: t("reasons.contextOverflow.cause"),
        fix: t("reasons.contextOverflow.fix"),
      };
    case "rate_limit":
      return { cause: t("reasons.rateLimit.cause", { provider }) };
    case "overloaded":
      return { cause: t("reasons.overloaded.cause", { provider }) };
    case "server_error":
      return { cause: t("reasons.serverError.cause", { provider }) };
    case "timeout":
      return { cause: t("reasons.timeout.cause", { provider }) };
    case "tool_loop":
      return { cause: t("reasons.toolLoop.cause") };
    case "format":
      return {
        cause: t("reasons.format.cause", { provider }),
        fix: t("reasons.format.fix"),
      };
    case "empty_response":
      return { cause: t("reasons.emptyResponse.cause", { provider }) };
    case "tls_certificate":
      return { cause: t("reasons.tlsCertificate.cause", { provider }) };
    case "unreachable":
      return {
        cause: t("reasons.unreachable.cause", { provider }),
        ...(OWN.has(failure.provider ?? "")
          ? { fix: t("reasons.unreachable.fix") }
          : {}),
      };
    case "bad_answer":
      return {
        cause: t("reasons.badAnswer.cause", { provider }),
        fix: t("reasons.format.fix"),
      };
  }
  return {
    cause:
      /openclaw|control ui|auth profile|unavailable profiles|api key/i.test(
        failure.error,
      )
        ? t("reasons.generic.cause", { provider })
        : failure.error,
  };
}

/** The same for a decision, which says so: another model makes those. */
export function formatDecisionFailureText(
  failure: Failure,
  label: (provider: string) => string,
  t: FailureTranslator,
): FailureText {
  const text =
    failure.reason === "context_overflow"
      ? {
          cause: t("reasons.decisionOverflow.cause"),
          fix: t("reasons.decisionOverflow.fix"),
        }
      : formatFailureText(failure, label, t);
  return {
    ...text,
    cause: t("decision", { cause: text.cause }),
    decision: true,
  };
}

/**
 * Each cause once, with who it stopped: what to fix comes first, and a list cut
 * to `limit` names still has one for every cause.
 */
export function groupFailures(
  failing: readonly { readonly id: string; readonly text: FailureText }[],
  limit: number,
) {
  const groups = Map.groupBy(failing, ({ text }) => text.cause);
  let room = limit;
  return [...groups.values()]
    .map((group) => ({ text: group[0].text, ids: group.map(({ id }) => id) }))
    .sort((a, b) => Number(Boolean(b.text.fix)) - Number(Boolean(a.text.fix)))
    .map(({ text, ids }) => {
      const listed = ids.slice(0, Math.max(1, room));
      room -= listed.length;
      return { text, ids: listed };
    });
}

/** `formatFailureText` with the provider names this world knows, translated. */
export function useFailureText(): (failure: Failure) => FailureText {
  const label = useProviderLabel();
  const t = useTranslations("shell.status.failures");
  return useCallback(
    (failure) => formatFailureText(failure, label, t),
    [label, t],
  );
}

/** `formatDecisionFailureText`, likewise. */
export function useDecisionFailureText(): (failure: Failure) => FailureText {
  const label = useProviderLabel();
  const t = useTranslations("shell.status.failures");
  return useCallback(
    (failure) => formatDecisionFailureText(failure, label, t),
    [label, t],
  );
}
