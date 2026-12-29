"use client";

import { TextButton } from "@/ui/button";
import { CircleXIcon, TriangleAlertIcon } from "lucide-react";
import { parseAsString, useQueryStates } from "nuqs";
import { useTranslations } from "use-intl";
import { useWikiLint } from "@/hooks/use-wiki";
import { Tooltip } from "@/ui/tooltip";
import { wikiPatch } from "../../wiki/open";
import { wikiParsers } from "../../wiki/search-params";
import { STATUS_DANGER, STATUS_LINK } from "./look";

/** Every wiki's problems, the characters' own included: errors, then warnings. */
export function useProblems() {
  const { data } = useWikiLint();
  const findings = data?.findings ?? [];
  const errors = findings.filter((one) => one.level === "error").length;
  const [, setParams] = useQueryStates({ ...wikiParsers, view: parseAsString });
  return {
    errors,
    warnings: findings.length - errors,
    open: () => void setParams(wikiPatch(null, { tab: "lint" })),
  };
}

export function useProblemsSummary(errors: number, warnings: number): string {
  const t = useTranslations("shell.status.problems");
  const errorText = errors ? t("errors", { count: errors }) : "";
  const warningText = warnings ? t("warnings", { count: warnings }) : "";
  if (errorText && warningText)
    return t("both", { errors: errorText, warnings: warningText });
  return errorText || warningText;
}

export function ProblemsItem() {
  const t = useTranslations("shell.status.problems");
  const { errors, warnings, open } = useProblems();
  const words = useProblemsSummary(errors, warnings);
  if (errors + warnings === 0) return null;
  return (
    <Tooltip label={t("title")}>
      <TextButton
        aria-label={t("ariaLabel", { summary: words })}
        className={`${errors ? STATUS_DANGER : STATUS_LINK} gap-2`}
        onClick={open}
      >
        {errors ? (
          <span className="inline-flex items-center gap-1">
            <CircleXIcon aria-hidden />
            <span className="tabular-nums">{errors}</span>
          </span>
        ) : null}
        {warnings ? (
          <span className="inline-flex items-center gap-1">
            <TriangleAlertIcon aria-hidden />
            <span className="tabular-nums">{warnings}</span>
          </span>
        ) : null}
      </TextButton>
    </Tooltip>
  );
}
