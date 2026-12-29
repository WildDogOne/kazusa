"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "use-intl";
import {
  andList,
  formatDateTime,
  formatDayLabel,
  formatListTimestamp,
  formatTime,
} from "../format";
import {
  MINUTE,
  formatSimDate,
  formatSimDateLong,
  type DayPhase,
} from "../time/sim";

type TimeTranslator = ReturnType<typeof useTranslations<"time">>;

/** Formats a sim duration ("34m", "1h 20m", "2d 3h"), translated. */
export function formatDuration(ms: number, t: TimeTranslator): string {
  const minutes = Math.max(0, Math.floor(ms / MINUTE));
  if (minutes < 60) return t("duration.minutes", { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest
      ? t("duration.hoursMinutes", { hours, minutes: rest })
      : t("duration.hours", { hours });
  }
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return rest
    ? t("duration.daysHours", { days, hours: rest })
    : t("duration.days", { days });
}

/** Locale-aware simulation time and list formatting helpers. */
export function useFormatters() {
  const locale = useLocale();
  const t = useTranslations("time");

  const time = useCallback(
    (timestamp: number) => formatTime(timestamp, locale),
    [locale],
  );

  const listTimestamp = useCallback(
    (timestamp: number, now: number) =>
      formatListTimestamp(timestamp, now, locale, {
        yesterday: t("yesterday"),
      }),
    [locale, t],
  );

  const dayLabel = useCallback(
    (timestamp: number, now: number) =>
      formatDayLabel(timestamp, now, locale, {
        today: t("today"),
        yesterday: t("yesterday"),
      }),
    [locale, t],
  );

  const dateTime = useCallback(
    (timestamp: number) => formatDateTime(timestamp, locale),
    [locale],
  );

  const simDate = useCallback(
    (timestamp: number) => formatSimDate(timestamp, locale),
    [locale],
  );

  const simDateLong = useCallback(
    (timestamp: number) => formatSimDateLong(timestamp, locale),
    [locale],
  );

  const phase = useCallback(
    (value: DayPhase) => {
      switch (value) {
        case "Morning":
          return t("phases.morning");
        case "Afternoon":
          return t("phases.afternoon");
        case "Evening":
          return t("phases.evening");
        case "Night":
          return t("phases.night");
      }
    },
    [t],
  );

  const speed = useCallback(
    (value: number) =>
      value === 0
        ? t("paused")
        : `${Number.isInteger(value) ? value : value.toFixed(1)}×`,
    [t],
  );

  const duration = useCallback((ms: number) => formatDuration(ms, t), [t]);

  const list = useCallback(
    (names: readonly string[]) => andList(names, locale),
    [locale],
  );

  const typing = useCallback(
    (
      names: readonly string[],
      mode: "typing" | "speaking" | "recording" = "typing",
    ) => {
      if (names.length === 0) return "";
      if (names.length === 1) return t(`${mode}.one`, { name: names[0] });
      if (names.length === 2)
        return t(`${mode}.two`, { first: names[0], second: names[1] });
      return t(`${mode}.many`, { name: names[0], others: names.length - 1 });
    },
    [t],
  );

  return {
    locale,
    time,
    listTimestamp,
    dayLabel,
    dateTime,
    simDate,
    simDateLong,
    phase,
    speed,
    duration,
    list,
    typing,
  };
}
