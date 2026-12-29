"use client";

import { PauseIcon, PlayIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { useCast } from "@/hooks/use-characters";
import { useClockActions, useClockAnchor, useSimNow } from "@/hooks/use-clock";
import { useFormatters } from "@/lib/i18n/format";
import { useLiveStore } from "@/lib/live/state";
import { formatSimTime, simPhase } from "@/lib/time/sim";
import { Button, IconButton } from "@/ui/button";
import { TaskChip } from "../../entities/task-chip";
import { TimeField } from "@/ui/field";
import {
  Popover,
  PopoverContent,
  PopoverLabel,
  PopoverText,
  PopoverTitle,
  PopoverTrigger,
} from "@/ui/popover";
import { Segmented, SegmentedItem } from "@/ui/segmented";
import { SkipDialog } from "./skip-dialog";
import {
  formatSkipDuration,
  formatSpeedCaution,
  formatSpeedLine,
  isLargeSkip,
  landingOf,
  minutesTo,
  nextEvent,
  SKIP_PRESETS,
  SPEEDS,
  wakersBetween,
  type Skip,
} from "./skip";

/**
 * The clock is read constantly and changed rarely, so the reading is the
 * control: pause sits next to it, speed and skipping open from it.
 */
export function Clock() {
  const t = useTranslations("shell.clock");
  const tTime = useTranslations("time");
  const fmt = useFormatters();
  const anchor = useClockAnchor();
  const now = useSimNow();
  const { apply, enabled } = useClockActions();
  const lastSpeed = useRef(1);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<number | null>(null);
  const cast = useCast();
  const statuses = useLiveStore((state) => state.statuses);
  const speed = anchor?.clock.speed ?? 0;

  useEffect(() => {
    if (speed > 0) lastSpeed.current = speed;
  }, [speed]);

  if (!anchor || now === 0) {
    return <span className="text-sm text-ui-soft">{t("unavailable")}</span>;
  }
  const paused = speed === 0;
  const dateLong = fmt.simDateLong(now);

  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <IconButton
        label={paused ? t("resume") : t("pause")}
        title={enabled ? undefined : t("ownerOnly")}
        tone="accent"
        className="rounded-full"
        disabled={!enabled}
        onClick={() =>
          apply({ action: "set_speed", speed: paused ? lastSpeed.current : 0 })
        }
      >
        {paused ? <PlayIcon aria-hidden /> : <PauseIcon aria-hidden />}
      </IconButton>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          className="flex h-10 min-w-0 items-center gap-2.5 rounded-full bg-ui-surface ps-3 pe-3.5 inset-ring inset-ring-ui-line hover:bg-ui-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary data-open:bg-ui-tint"
          aria-label={
            paused
              ? t("triggerLabelPaused", { date: dateLong })
              : t("triggerLabelRunning", { date: dateLong, speed })
          }
        >
          <time
            className="text-lg font-extrabold text-ui-primary tabular-nums"
            dateTime={new Date(now).toISOString()}
          >
            {formatSimTime(now)}
          </time>
          <span className="flex min-w-0 flex-col text-start leading-[1.15]">
            <span className="text-xs whitespace-nowrap text-ui-soft max-md:hidden">
              {t("dateAndPhase", {
                date: fmt.simDate(now),
                phase: fmt.phase(simPhase(now)),
              })}
            </span>
            <span
              className="text-xs font-bold whitespace-nowrap text-ui-accent-ink data-paused:text-ui-soft"
              data-paused={paused ? "" : undefined}
            >
              {paused ? tTime("paused") : t("speedBadge", { speed })}
            </span>
          </span>
        </PopoverTrigger>
        <PopoverContent className="w-[min(23rem,calc(100vw-1.5rem))] gap-3">
          <ClockPanel
            now={now}
            speed={speed}
            enabled={enabled}
            onSpeed={(next) => void apply({ action: "set_speed", speed: next })}
            onSkip={(minutes) => {
              setOpen(false);
              void apply({ action: "advance", minutes });
            }}
            onAskSkip={(landing) => {
              setOpen(false);
              setAsking(landing);
            }}
          />
        </PopoverContent>
      </Popover>
      {asking !== null ? (
        <SkipDialog
          open
          onOpenChange={(openNow) => !openNow && setAsking(null)}
          minutes={minutesTo(asking, now)}
          landing={asking}
          wakers={wakersBetween(cast, statuses, now, asking)}
          onSkip={() =>
            void apply({ action: "advance", minutes: minutesTo(asking, now) })
          }
        />
      ) : null}
    </div>
  );
}

function ClockPanel({
  now,
  speed,
  enabled,
  onSpeed,
  onSkip,
  onAskSkip,
}: {
  now: number;
  speed: number;
  enabled: boolean;
  onSpeed: (speed: number) => void;
  onSkip: (minutes: number) => void;
  onAskSkip: (landing: number) => void;
}) {
  const t = useTranslations("shell.clock");
  const tTime = useTranslations("time");
  const fmt = useFormatters();
  const speedDescription = formatSpeedLine(speed, t);
  const caution = formatSpeedCaution(speed, t);
  return (
    <>
      <div className="flex flex-col gap-0.5">
        <PopoverTitle>{fmt.simDateLong(now)}</PopoverTitle>
        <PopoverText>
          {t("panelSubtitle", { phase: fmt.phase(simPhase(now)) })}
        </PopoverText>
      </div>
      <PopoverLabel>{t("speedHeading")}</PopoverLabel>
      <Segmented
        aria-label={t("speedAriaLabel")}
        stretch
        value={
          speed === 0
            ? "0"
            : (SPEEDS.map(String).find((s) => Number(s) === speed) ?? null)
        }
        disabled={!enabled}
        onValueChange={(value) => value && onSpeed(Number(value))}
      >
        <SegmentedItem
          value="0"
          aria-label={tTime("paused")}
          className="px-0 [&_svg]:mx-auto [&_svg]:size-4"
        >
          <PauseIcon aria-hidden />
        </SegmentedItem>
        {SPEEDS.map((s) => (
          <SegmentedItem key={s} value={String(s)} className="px-0">
            {`${s}×`}
          </SegmentedItem>
        ))}
      </Segmented>
      <PopoverText>{speedDescription}</PopoverText>
      {caution ? <PopoverText>{caution}</PopoverText> : null}
      {enabled ? (
        <SkipAhead now={now} onSkip={onSkip} onAskSkip={onAskSkip} />
      ) : (
        <PopoverText>{t("ownerOnly")}</PopoverText>
      )}
    </>
  );
}

const DAY_KEYS = ["dayToday", "dayTomorrow"] as const;

/**
 * Pick how far (a preset, the next time someone's plan ends, or a time of day),
 * see where it lands and who it wakes, then skip. A big skip asks first.
 */
function SkipAhead({
  now,
  onSkip,
  onAskSkip,
}: {
  now: number;
  onSkip: (minutes: number) => void;
  onAskSkip: (landing: number) => void;
}) {
  const t = useTranslations("shell.clock");
  const cast = useCast();
  const statuses = useLiveStore((state) => state.statuses);
  const [skip, setSkip] = useState<Skip>({ by: "minutes", minutes: 60 });
  const next = nextEvent(cast, statuses, now);
  const landing = landingOf(skip, now, next);
  const minutes = landing === undefined ? 0 : minutesTo(landing, now);
  const wakers =
    landing === undefined ? [] : wakersBetween(cast, statuses, now, landing);
  const preset =
    skip.by === "next"
      ? "next"
      : skip.by === "minutes"
        ? String(skip.minutes)
        : null;
  const dayKey =
    landing === undefined
      ? undefined
      : DAY_KEYS[
          Math.floor(landing / 86_400_000) - Math.floor(now / 86_400_000)
        ];

  const formatDuration = (mins: number) => formatSkipDuration(mins, t);

  const go = () => {
    if (!minutes || landing === undefined) return;
    if (isLargeSkip(minutes, wakers.length)) onAskSkip(landing);
    else onSkip(minutes);
  };

  return (
    <>
      <PopoverLabel>{t("skipHeading")}</PopoverLabel>
      <Segmented
        aria-label={t("skipAriaLabel")}
        stretch
        value={preset}
        onValueChange={(value) => {
          if (!value) return;
          setSkip(
            value === "next"
              ? { by: "next" }
              : { by: "minutes", minutes: Number(value) },
          );
        }}
      >
        {next ? (
          <SegmentedItem value="next" className="px-0">
            {t("skipNext")}
          </SegmentedItem>
        ) : null}
        {SKIP_PRESETS.map((presetMinutes) => (
          <SegmentedItem
            key={presetMinutes}
            value={String(presetMinutes)}
            className="px-0"
          >
            {t(`presets.${presetMinutes}`)}
          </SegmentedItem>
        ))}
      </Segmented>
      <TimeField
        label={t("skipTo")}
        value={landing === undefined ? null : formatSimTime(landing)}
        onValueChange={(time) => time && setSkip({ by: "time", time })}
        after={dayKey ? t(dayKey) : t("dayLater")}
      />
      <PopoverText>
        {skip.by === "next" && next
          ? wakers.length > 1
            ? t.rich("nextSummaryWithMore", {
                name: next.name,
                type: next.type,
                more: wakers.length - 1,
                task: () => <TaskChip type={next.type} actor={next.id} />,
              })
            : t.rich("nextSummary", {
                name: next.name,
                type: next.type,
                task: () => <TaskChip type={next.type} actor={next.id} />,
              })
          : wakers.length === 0
            ? t("nobodyWakes")
            : t("someWake", { count: wakers.length })}
      </PopoverText>
      <Button tone="primary" disabled={!minutes} onClick={go}>
        {minutes
          ? t("skipButton", { duration: formatDuration(minutes) })
          : t("skipButtonEmpty")}
      </Button>
    </>
  );
}
