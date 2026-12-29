"use client";

import type { RunFailure } from "@kazusa/client";
import { ChevronDownIcon, CircleAlertIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import { Button, IconButton } from "@/ui/button";
import { cx } from "@/ui/cx";
import { useOpenSettings } from "../../settings/search-params";
import { useFailureText, type FailureText } from "./failure-text";

/*
  Two tones, so red keeps meaning "you have to act": a failure with a fix under
  Models is drawn in the danger colour, one that passes on its own is quiet.
*/
export const failureTone = (text: FailureText) =>
  text.fix
    ? { ring: "inset-ring-ui-danger/40", ink: "text-ui-danger" }
    : { ring: "inset-ring-ui-line", ink: "text-ui-soft" };

/**
 * Why a failure happened and what to do, with a link to Models for whoever can
 * change them. Visitors are told the cause alone.
 */
export function FailureReason({
  text,
  again,
  onOpen,
}: {
  text: FailureText;
  /** What happens next when nothing needs fixing. */
  again?: string;
  /** Called as the link opens Models, so a popup around it can close. */
  onOpen?: () => void;
}) {
  const t = useTranslations("shell.status.failures");
  const { hasPermission } = useAccess();
  const openSettings = useOpenSettings();
  const nextStep = again ?? t("tryAgain");
  if (!text.fix)
    return <>{text.decision ? text.cause : `${text.cause} ${nextStep}`}</>;
  if (!hasPermission("manage")) return <>{text.cause}</>;
  return (
    <>
      {`${text.cause} ${text.fix} `}
      <Button
        tone="link"
        size="sm"
        className="inline h-auto p-0 align-baseline"
        onClick={() => {
          onOpen?.();
          openSettings("models");
        }}
      >
        {t("openModels")}
      </Button>
    </>
  );
}

/**
 * A failed turn as a card: a title, then why in full under it, since a phone
 * has no room for it beside the title. `onDismiss` closes it; `details` lets
 * the host's own text be read under it.
 */
export function FailureCard({
  title,
  failure,
  again,
  onDismiss,
  details = false,
  className,
}: {
  title: ReactNode;
  failure: Pick<RunFailure, "error" | "reason" | "provider">;
  again?: string;
  onDismiss?: () => void;
  details?: boolean;
  className?: string;
}) {
  const t = useTranslations("shell.status.failures");
  const tUi = useTranslations("ui");
  const [open, setOpen] = useState(false);
  const text = useFailureText()(failure);
  const tone = failureTone(text);
  const more = details && text.cause !== failure.error;
  return (
    <div
      role="status"
      className={cx(
        "grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 rounded-[1.125rem] py-1.5 ps-3.5 pe-1.5 text-[0.8125rem] leading-[1.45] inset-ring",
        tone.ring,
        className,
      )}
    >
      <CircleAlertIcon
        aria-hidden
        className={cx("size-4 shrink-0", tone.ink)}
      />
      <span
        className={cx(
          "min-h-8 min-w-0 content-center font-bold text-pretty",
          text.fix ? tone.ink : "text-ui-ink",
        )}
      >
        {title}
      </span>
      {onDismiss ? (
        <IconButton label={tUi("dismiss")} size="sm" onClick={onDismiss}>
          <XIcon aria-hidden />
        </IconButton>
      ) : more ? (
        <Button
          tone="ghost"
          size="sm"
          aria-expanded={open}
          className="text-ui-soft"
          onClick={() => setOpen((v) => !v)}
        >
          {t("details")}
          <ChevronDownIcon
            aria-hidden
            className={cx(
              "transition-transform duration-150",
              open && "rotate-180",
            )}
          />
        </Button>
      ) : (
        <span />
      )}
      <p className="col-start-2 col-end-4 pe-2 pb-1 text-pretty text-ui-soft">
        <FailureReason text={text} again={again} />
      </p>
      {more && open ? (
        <p className="col-start-2 col-end-4 mb-1 max-h-48 overflow-y-auto border-t border-ui-line pe-2 pt-1.5 text-xs wrap-anywhere text-ui-soft">
          {failure.error}
        </p>
      ) : null}
    </div>
  );
}
