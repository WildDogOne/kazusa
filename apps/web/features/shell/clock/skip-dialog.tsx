"use client";

import {
  CoinsIcon,
  FastForwardIcon,
  HeartPulseIcon,
  SaveIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useSaves } from "@/hooks/use-saves";
import { useFormatters } from "@/lib/i18n/format";
import { openSavesDialog } from "@/lib/state/ui-store";
import { formatSimTime, simPhase } from "@/lib/time/sim";
import { Button } from "@/ui/button";
import { AlertDialog, AlertPanel } from "@/ui/dialog";
import type { Waker } from "./skip";

const NAMED = 4;

function Point({
  icon,
  lead,
  children,
}: {
  icon: ReactNode;
  lead: string;
  children: ReactNode;
}) {
  return (
    <li className="flex gap-3 text-sm leading-normal text-pretty [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-ui-primary">
      {icon}
      <span className="text-ui-soft">
        <strong className="font-bold text-ui-ink">{lead}</strong> {children}
      </span>
    </li>
  );
}

/**
 * Before a big skip: what a jump in time does, in the terms a player weighs it
 * by (what they miss, what it costs, how the characters take it).
 */
export function SkipDialog({
  open,
  onOpenChange,
  minutes,
  landing,
  wakers,
  onSkip,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  minutes: number;
  landing: number;
  wakers: readonly Waker[];
  onSkip: () => void;
}) {
  const t = useTranslations("shell.clock");
  const fmt = useFormatters();
  const saves = useSaves();
  const n = wakers.length;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  const duration = !hours
    ? t("skipDurationMinutes", { minutes: restMinutes })
    : restMinutes
      ? t("skipDurationHoursMinutes", { hours, minutes: restMinutes })
      : t("skipDurationHours", { hours });
  const named = wakers.slice(0, NAMED).map((waker) => waker.name);
  const moreWakers = wakers.length - named.length;
  const names =
    moreWakers > 0
      ? t("confirm.whoWakesMore", {
          names: named.join(", "),
          count: moreWakers,
        })
      : fmt.list(named);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertPanel
        size="md"
        title={t("confirm.title", { duration })}
        description={t("confirm.description", {
          date: fmt.simDate(landing),
          time: formatSimTime(landing),
          phase: fmt.phase(simPhase(landing)).toLowerCase(),
        })}
        agentConfirm={t("confirm.agentConfirm", { duration })}
        onConfirm={onSkip}
        aside={
          saves.enabled ? (
            <Button
              tone="ghost"
              icon={<SaveIcon aria-hidden />}
              onClick={() => {
                onOpenChange(false);
                openSavesDialog();
              }}
            >
              {t("confirm.saveFirst")}
            </Button>
          ) : null
        }
      >
        <ul className="flex flex-col gap-3">
          <Point
            icon={<FastForwardIcon aria-hidden />}
            lead={t("confirm.nothingBetweenLead")}
          >
            {t("confirm.nothingBetweenBody")}
          </Point>
          {n === 0 ? (
            <Point
              icon={<CoinsIcon aria-hidden />}
              lead={t("confirm.littleTokensLead")}
            >
              {t("confirm.littleTokensBody")}
            </Point>
          ) : (
            <Point
              icon={<CoinsIcon aria-hidden />}
              lead={t("confirm.burstTokensLead")}
            >
              {t("confirm.burstTokensBody", { count: n, names })}
            </Point>
          )}
          <Point
            icon={<HeartPulseIcon aria-hidden />}
            lead={t("confirm.feelHoursLead")}
          >
            {t("confirm.feelHoursBody")}
          </Point>
          <Point icon={<SaveIcon aria-hidden />} lead={t("confirm.noUndoLead")}>
            {t("confirm.noUndoBody")}
          </Point>
        </ul>
      </AlertPanel>
    </AlertDialog>
  );
}
