"use client";

import type { BrainCall, BrainRun, BrainUsage } from "@kazusa/client";
import {
  BrainIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleSlashIcon,
  HourglassIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  MessageSquareOffIcon,
  NotebookPenIcon,
  SparklesIcon,
} from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { formatCost, formatTokens } from "@/lib/format";
import type { BrainActivity, ToolStep } from "@/lib/source/brain/activity";
import { Button } from "@/ui/button";
import { Trace, TraceBlock, TraceFold, TraceLine } from "@/ui/trace";

/** A long job can make hundreds of calls; the chat should stay readable. */
const SHOWN_CALLS = 6;

function usageDetail(
  usage: BrainUsage,
  t: ReturnType<typeof useTranslations<"chats.brain">>,
): string {
  return [
    t("usage.input", { count: usage.input }),
    t("usage.output", { count: usage.output }),
    usage.cacheRead > 0 && t("usage.cached", { count: usage.cacheRead }),
    usage.cacheWrite > 0 && t("usage.cacheWrite", { count: usage.cacheWrite }),
    usage.reasoning && t("usage.reasoning", { count: usage.reasoning }),
    usage.cost !== undefined && formatCost(usage.cost),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What the system admin did between two messages: its model calls. */
export function BrainActivityRows({
  activity,
  running,
}: {
  activity: BrainActivity;
  running: boolean;
}) {
  const t = useTranslations("chats.brain");
  const [expanded, setExpanded] = useState(false);
  const hidden = expanded ? 0 : activity.calls.length - SHOWN_CALLS;
  const calls = hidden > 0 ? activity.calls.slice(hidden) : activity.calls;
  return (
    <div className="flex flex-col gap-1.5 ps-10">
      {hidden > 0 ? (
        <Button
          tone="link"
          size="sm"
          className="w-fit"
          onClick={() => setExpanded(true)}
        >
          {t("showEarlierCalls", { count: hidden })}
        </Button>
      ) : null}
      <Trace>
        {calls.map((call) => (
          <CallSteps key={call.id} call={call} running={running} />
        ))}
      </Trace>
    </div>
  );
}

/** The system admin is working: often for a long time before saying anything. */
export function BrainThinking() {
  const t = useTranslations("chats.brain");
  return (
    <div className="ps-10">
      <TraceLine
        icon={
          <LoaderCircleIcon
            aria-hidden
            className="motion-safe:animate-ui-spin"
          />
        }
        title={t("thinking")}
        status="running"
      />
    </div>
  );
}

/** How long since `at` (real time), counting up: "42s", "2m 5s". */
function Elapsed({ at }: { at: number }) {
  const t = useTranslations("chats.brain");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  return seconds < 60
    ? t("elapsed.seconds", { seconds })
    : t("elapsed.minutes", {
        minutes: Math.floor(seconds / 60),
        seconds: seconds % 60,
      });
}

/** What a run is waiting for right now, and for how long. */
export function RunLine({ run }: { run: BrainRun }) {
  const t = useTranslations("chats.brain");
  return (
    <TraceLine
      icon={
        run.phase === "waiting" ? (
          <HourglassIcon aria-hidden />
        ) : (
          <LoaderCircleIcon
            aria-hidden
            className="motion-safe:animate-ui-spin"
          />
        )
      }
      title={
        run.phase === "thinking" && run.model
          ? t("run.model", { model: run.model })
          : t(`run.${run.phase}`)
      }
      detail={run.since === undefined ? undefined : <Elapsed at={run.since} />}
      status={run.phase === "waiting" ? undefined : "running"}
    />
  );
}

/** What the text a run ended on was, over the text itself. */
function ClosingLine({ closing }: { closing: BrainCall["closing"] }) {
  const t = useTranslations("chats.brain");
  if (closing === "typed")
    return (
      <TraceLine
        icon={<MessageSquareOffIcon aria-hidden />}
        title={t("closing.typed")}
        status="error"
      />
    );
  if (closing === undefined)
    return (
      <TraceLine
        icon={<CircleAlertIcon aria-hidden />}
        title={t("closing.empty")}
        status="error"
      />
    );
  const Icon = closing === "note" ? NotebookPenIcon : CircleSlashIcon;
  return (
    <TraceLine icon={<Icon aria-hidden />} title={t(`closing.${closing}`)} />
  );
}

export function CallSteps({
  call,
  running,
  since,
}: {
  call: BrainCall;
  running: boolean;
  /** When the tool now running was called. */
  since?: number;
}) {
  const t = useTranslations("chats.brain");
  const firstText = call.steps.findIndex((step) => step.type === "text");
  const empty =
    !call.error &&
    call.stopReason !== "aborted" &&
    call.steps.every(({ type }) => type === "thinking");
  const pending = call.steps.find(
    (step) => step.type === "tool" && step.result === undefined,
  );
  return (
    <>
      <TraceLine
        icon={<SparklesIcon aria-hidden />}
        title={call.model ?? t("modelCall")}
        detail={
          call.usage
            ? t("tokens", { count: formatTokens(call.usage.total) })
            : t("noUsage")
        }
        hint={call.usage ? usageDetail(call.usage, t) : undefined}
      />
      {call.steps.map((step, index) => {
        if (step.type === "tool")
          return (
            <ToolStepRow
              key={step.id || index}
              step={step}
              running={running}
              since={step === pending ? since : undefined}
            />
          );
        if (step.type === "thinking")
          return (
            <TraceFold
              key={index}
              defaultOpen
              line={
                <TraceLine
                  icon={<BrainIcon aria-hidden />}
                  title={t("thought")}
                />
              }
            >
              <p className="whitespace-pre-wrap italic">{step.text}</p>
            </TraceFold>
          );
        if (call.closing)
          return (
            <Fragment key={index}>
              {index === firstText ? (
                <ClosingLine closing={call.closing} />
              ) : null}
              {call.closing === "silent" ? null : (
                <p className="ms-2 min-w-0 border-s border-ui-line ps-4 text-[0.8125rem] wrap-break-word whitespace-pre-wrap">
                  {step.text}
                </p>
              )}
            </Fragment>
          );
        return (
          <div
            key={index}
            className="flex min-w-0 items-start gap-2 text-[0.8125rem]"
          >
            <MessageSquareIcon
              aria-hidden
              className="mt-0.5 size-4 shrink-0 text-ui-soft"
            />
            <p className="min-w-0 wrap-break-word whitespace-pre-wrap">
              {step.text}
            </p>
          </div>
        );
      })}
      {empty ? <ClosingLine closing={undefined} /> : null}
      {call.error ? (
        <TraceLine
          icon={<CircleAlertIcon aria-hidden />}
          title={call.error}
          status="error"
        />
      ) : null}
    </>
  );
}

/** One tool call: its status at a glance, then what went in and came back. */
function ToolStepRow({
  step,
  running,
  since,
}: {
  step: ToolStep;
  running: boolean;
  since?: number;
}) {
  const t = useTranslations("chats.brain");
  const answered = step.result !== undefined;
  const status = step.isError
    ? "error"
    : !answered && running
      ? "running"
      : undefined;
  const icon = step.isError ? (
    <CircleAlertIcon aria-hidden />
  ) : answered ? (
    <CircleCheckIcon aria-hidden />
  ) : running ? (
    <LoaderCircleIcon aria-hidden className="motion-safe:animate-ui-spin" />
  ) : (
    <CircleDashedIcon aria-hidden />
  );
  return (
    <TraceFold
      line={
        <TraceLine
          icon={icon}
          title={step.name}
          detail={
            status === "running" && since !== undefined ? (
              <Elapsed at={since} />
            ) : undefined
          }
          status={status}
        />
      }
    >
      <div className="flex flex-col gap-2">
        <TraceBlock label={t("tool.input")} text={step.input} />
        {answered ? (
          <TraceBlock
            label={step.isError ? t("tool.error") : t("tool.result")}
            text={step.result ?? ""}
          />
        ) : running ? null : (
          // The transcript can miss a result for a call that did run.
          <p className="text-xs">{t("tool.noResult")}</p>
        )}
      </div>
    </TraceFold>
  );
}
