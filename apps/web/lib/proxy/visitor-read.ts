import { VIEWER_ROLE_HEADER } from "@kazusa/client";
import { cacheLife } from "next/cache";
import { readGateway } from "./gateway-fetch";

/** The Gateway's answer, whole: 200 or its refusal, passed on as it is. */
export interface Answer {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
}

const TIMEOUT_MS = 30_000;

/**
 * Answers kept for longer, in seconds, whatever happens in the world. Every
 * page's status bar counts the wiki's problems, and each count goes over every
 * wiki on the Gateway's main thread (0.46 s for 172 characters).
 */
const KEPT_S: ReadonlyMap<string, number> = new Map([["wiki/lint", 5 * 60]]);

/**
 * What a visitor reads from the Gateway, kept in Next's cache: every visitor is
 * shown the same, so Next shares one read among everyone asking and keeps its
 * answer for a second, or for as long as `KEPT_S` says.
 *
 * `changes` (`world-changes.ts`) is part of the cache key: a read asked for
 * after an event is a new entry, never the answer from before it. No answer at
 * all (a timeout, a dropped connection) throws.
 */
export function readShared(path: string, changes: number): Promise<Answer> {
  // These take no parameters: with any, it is still the same answer.
  const [route = path] = path.split("?");
  const kept = KEPT_S.get(route);
  return kept === undefined ? read(path, 1, changes) : read(route, kept, 0);
}

/** `changes` is only there to be part of the key. */
async function read(
  path: string,
  seconds: number,
  changes: number,
): Promise<Answer> {
  "use cache";
  void changes;
  const base = (
    process.env.KAZUSA_GATEWAY_URL ?? "http://127.0.0.1:18789"
  ).replace(/\/+$/, "");
  const token = process.env.OPENCLAW_GATEWAY_TOKEN?.trim();
  if (!token) throw new Error("The Kazusa Gateway credential is missing.");
  const response = await readGateway(new URL(`${base}/kazusa/${path}`), {
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      [VIEWER_ROLE_HEADER]: "visitor",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // A refusal is never kept for long: the Gateway may only be starting.
  const revalidate = response.ok ? seconds : 1;
  cacheLife({ revalidate, expire: revalidate * 2 });
  return {
    status: response.status,
    contentType: response.headers.get("content-type") ?? "application/json",
    body: await response.text(),
  };
}
