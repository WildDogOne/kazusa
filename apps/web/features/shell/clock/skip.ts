import type { CharacterStatus, CharacterSummary } from "@kazusa/client";
import type { useTranslations } from "use-intl";
import { DAY, HOUR, MINUTE, simDayStart } from "@/lib/time/sim";

export const SPEEDS = [1, 2, 5, 10, 60] as const;

type ClockTranslator = ReturnType<typeof useTranslations<"shell.clock">>;

/** What a speed means in real time, translated. */
export function formatSpeedLine(speed: number, t: ClockTranslator): string {
  if (speed <= 0) return t("speedLinePaused");
  if (speed === 1) return t("speedLineRealtime");
  const minutes = 60 / speed;
  return minutes >= 1
    ? t("speedLineMinutes", { minutes: Math.round(minutes) })
    : t("speedLineSeconds", { seconds: Math.round(minutes * 60) });
}

/** High-speed caution explaining that characters still think in real time. */
export function formatSpeedCaution(
  speed: number,
  t: ClockTranslator,
): string | null {
  if (speed < 10) return null;
  const minutes = Math.round((30 * speed) / 60);
  return minutes >= 60
    ? t("speedCautionHours", { hours: minutes / 60 })
    : t("speedCautionMinutes", { minutes });
}

/** Short skip duration ("2 h 30 min", "45 min"), translated. */
export function formatSkipDuration(
  minutes: number,
  t: ClockTranslator,
): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return t("skipDurationMinutes", { minutes: rest });
  return rest
    ? t("skipDurationHoursMinutes", { hours, minutes: rest })
    : t("skipDurationHours", { hours });
}

export type Skip =
  | { readonly by: "minutes"; readonly minutes: number }
  | { readonly by: "time"; readonly time: string }
  | { readonly by: "next" };

export const SKIP_PRESETS = [10, 60, 360, 1440] as const;

export interface Waker {
  readonly id: string;
  readonly name: string;
  /** The kind of thing they're doing, like "studying". */
  readonly type: string;
  readonly endAt: number;
}

/**
 * Whose plan ends, and so who wakes to decide what's next, if the clock jumps
 * from `from` to `to`: onstage characters thinking for themselves (not played
 * by someone), soonest first.
 */
export function wakersBetween(
  cast: readonly CharacterSummary[],
  statuses: ReadonlyMap<string, CharacterStatus>,
  from: number,
  to: number,
): Waker[] {
  return cast
    .flatMap((character) => {
      const status = statuses.get(character.id);
      const task = status?.task;
      if (!status?.onstage || status.playedBy || !task) return [];
      if (!task.endAt || task.endAt <= from || task.endAt > to) return [];
      return [
        {
          id: character.id,
          name: character.name,
          type: task.type,
          endAt: task.endAt,
        },
      ];
    })
    .sort((a, b) => a.endAt - b.endAt);
}

/** The next moment someone's plan ends, after `now`. */
export function nextEvent(
  cast: readonly CharacterSummary[],
  statuses: ReadonlyMap<string, CharacterStatus>,
  now: number,
): Waker | undefined {
  return wakersBetween(cast, statuses, now, Number.POSITIVE_INFINITY)[0];
}

/**
 * When a skip lands, in sim time: a duration from now, the next time of day
 * (tomorrow if it's already past), or just after the next plan ends.
 */
export function landingOf(
  skip: Skip,
  now: number,
  next: Waker | undefined,
): number | undefined {
  if (skip.by === "minutes") return now + skip.minutes * MINUTE;
  if (skip.by === "next") return next ? next.endAt + MINUTE : undefined;
  const match = /^(\d{1,2}):(\d{2})$/.exec(skip.time);
  if (!match) return undefined;
  const dayStart = simDayStart(now);
  let at = dayStart + Number(match[1]) * HOUR + Number(match[2]) * MINUTE;
  if (at <= now) at += DAY;
  return at;
}

/** Whole minutes to advance the clock by to land at `at`; 0 for none. */
export function minutesTo(at: number, now: number): number {
  return Math.max(0, Math.ceil((at - now) / MINUTE));
}

/** A skip big enough to stop and explain first. */
export function isLargeSkip(minutes: number, wakers: number): boolean {
  return minutes >= 180 || wakers >= 5;
}
