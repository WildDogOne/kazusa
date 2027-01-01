import { personLabel } from "../person-label.ts";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import type { SessionCatalogTranscriptItem } from "openclaw/plugin-sdk/session-catalog";
dayjs.extend(utc);

/**
 * Format a simulation timestamp as UTC `ddd YYYY-MM-DD HH:mm` (e.g. `Fri
 * 2026-10-23 08:00`). Dropping seconds, 'T', and 'Z' saves significant token
 * budget across large histories.
 */
export function formatSimTime(timestamp: number): string {
  return dayjs.utc(timestamp).format("ddd YYYY-MM-DD HH:mm");
}

/**
 * A time as a clock on the same day as `now` shows it (`14:05`), with the day
 * only when it is another day (`Sun 2026-11-22 06:57`).
 */
export function formatClock(timestamp: number, now: number): string {
  const at = formatSimTime(timestamp);
  return at.slice(0, 14) === formatSimTime(now).slice(0, 14)
    ? at.slice(15)
    : at;
}

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** A day (`YYYY-MM-DD`) as `Nov 22`. */
export const shortDate = (date: string): string => {
  const [, month, day] = date.split("-");
  return `${MONTHS[Number(month) - 1]} ${Number(day)}`;
};

/**
 * How long ago, as a chat app lists a conversation: `just now`, `12 min ago`,
 * `3 h ago`, `yesterday`, else the date.
 */
export function formatAgo(timestamp: number, now: number): string {
  const minutes = Math.floor((now - timestamp) / 60_000);
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 12) return `${hours} h ago`;
  const days =
    Math.floor(now / 86_400_000) - Math.floor(timestamp / 86_400_000);
  if (days <= 0) return `${hours} h ago`;
  if (days === 1) return "yesterday";
  return formatSimTime(timestamp).slice(0, 14);
}

/**
 * A day (`YYYY-MM-DD`) counted from `now`'s: `today`, `tomorrow`, `yesterday`,
 * `in 3 days`, `3 days ago`.
 */
export function formatDayFrom(date: string, now: number): string {
  const days = Math.round(
    (Date.parse(`${date}T00:00:00Z`) -
      Math.floor(now / 86_400_000) * 86_400_000) /
      86_400_000,
  );
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return days > 0 ? `in ${days} days` : `${-days} days ago`;
}

/**
 * Strips internal prefix `agent:<agentId>:` to yield clean stream headers (e.g.
 * `tasks`, `chat:direct:bob`).
 */
export function formatSessionHeader(sessionKey: string): string {
  const parts = sessionKey.split(":");
  if (parts.length >= 3 && parts[0] === "agent") {
    return parts.slice(2).join(":");
  }
  return sessionKey;
}

/**
 * One record for the decision model: `[<speaker> <sim time>] <text>`, each
 * person by id. A character's own records are worded by their skills
 * (`renderLedgerRecords`).
 */
export function formatEnvelopeRecord(params: {
  sessionKey: string;
  message: SessionCatalogTranscriptItem;
  timestamp: number;
}): string {
  const time = formatSimTime(params.timestamp);
  const text = params.message.text?.trim() ?? "";

  const stream = formatSessionHeader(params.sessionKey);
  if (stream === "tasks") {
    return `\n\n[${time}] ${text}`;
  }

  // The catalog projects __openclaw.senderIdentity into sender.identity.
  // Roles, dialogue, display names and peer keys are never author evidence.
  const sender = params.message.sender?.identity.id;
  const owner = params.sessionKey.split(":")[1];
  let speaker = "unknown";
  if (sender)
    speaker = sender === owner ? "(self)" : personLabel(undefined, sender);
  return `\n\n[${speaker} ${time}] ${text}`;
}
