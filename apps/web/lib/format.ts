/*
 * Chat timestamps are simulation time, a story wall clock shown in UTC (see
 * `lib/time/sim.ts`). Day boundaries are UTC too, and "today" is relative to
 * the simulation's now, not the viewer's.
 */
const cachedDateFormatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatterFor(
  locale: string | undefined,
  key: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const id = `${locale ?? ""}:${key}`;
  let formatter = cachedDateFormatters.get(id);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      ...options,
      timeZone: "UTC",
    });
    cachedDateFormatters.set(id, formatter);
  }
  return formatter;
}

const DAY = 24 * 60 * 60 * 1000;

function startOfDay(timestamp: number) {
  return Math.floor(timestamp / DAY) * DAY;
}

export function formatTime(timestamp: number, locale?: string) {
  return dateFormatterFor(locale, "time", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(timestamp);
}

export interface DayLabels {
  readonly today: string;
  readonly yesterday: string;
}

export function formatListTimestamp(
  timestamp: number,
  now: number,
  locale: string | undefined,
  labels: Pick<DayLabels, "yesterday">,
) {
  const dayDiff = Math.round((startOfDay(now) - startOfDay(timestamp)) / DAY);
  if (dayDiff <= 0) return formatTime(timestamp, locale);
  if (dayDiff === 1) return labels.yesterday;
  if (dayDiff < 7)
    return dateFormatterFor(locale, "weekday", { weekday: "short" }).format(
      timestamp,
    );
  return dateFormatterFor(locale, "shortDate", {
    month: "short",
    day: "numeric",
  }).format(timestamp);
}

export function formatDayLabel(
  timestamp: number,
  now: number,
  locale: string | undefined,
  labels: DayLabels,
) {
  const dayDiff = Math.round((startOfDay(now) - startOfDay(timestamp)) / DAY);
  if (dayDiff <= 0) return labels.today;
  if (dayDiff === 1) return labels.yesterday;
  return dateFormatterFor(locale, "longDate", {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(timestamp);
}

/**
 * A moment outside the app, where "Today" means nothing: "Tuesday, March 3,
 * 14:32".
 */
export function formatDateTime(timestamp: number, locale?: string) {
  const date = dateFormatterFor(locale, "longDate", {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(timestamp);
  return `${date}, ${formatTime(timestamp, locale)}`;
}

export function isSameDay(a: number, b: number) {
  return startOfDay(a) === startOfDay(b);
}

/** Cards can specify how someone is called, independent of name order. */
export function shortName(
  person: string | { name: string; shortName?: string },
) {
  if (typeof person !== "string" && person.shortName) return person.shortName;
  const name = typeof person === "string" ? person : person.name;
  return name.split(/\s+/)[0];
}

export function initials(name: string) {
  const parts = name
    .trim()
    .split(/[\s_-]+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

const COMPACT_TOKENS = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});

/** "12.3K". */
export function formatTokens(tokens: number) {
  return COMPACT_TOKENS.format(tokens);
}

/** Small model costs need more digits than a price tag: "$0.0008", "$1.24". */
export function formatCost(usd: number) {
  if (usd === 0) return "$0";
  return `$${usd.toFixed(usd < 1 ? 4 : 2)}`;
}

const BYTE_UNITS = ["bytes", "KB", "MB", "GB", "TB"] as const;

/** A size as people read it: `1.0 GB`, `35 MB`, in powers of 1000 like disks. */
export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < BYTE_UNITS.length - 1) {
    value /= 1000;
    unit++;
  }
  const digits = unit === 0 || value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${BYTE_UNITS[unit]}`;
}

const cachedListFormatters = new Map<string, Intl.ListFormat>();

/** "Airi", "Airi and Natsu", "Airi, Natsu and Yoshimi": how a line names them. */
export function andList(names: readonly string[], locale?: string): string {
  if (names.length < 2) return names[0] ?? "";
  if (locale) {
    let formatter = cachedListFormatters.get(locale);
    if (!formatter) {
      formatter = new Intl.ListFormat(locale, {
        style: "long",
        type: "conjunction",
      });
      cachedListFormatters.set(locale, formatter);
    }
    return formatter.format(names);
  }
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** A world's version as its page has it: a registry numbers them 1, 2, 3. */
export const shortVersion = (version: string) => version.replace(/\.0\.0$/, "");
