import { createHmac } from "node:crypto";
import { parseAuthMode } from "@kazusa/client";
import { isSameOrigin } from "../same-origin";
import { cookieFor, cookieOf, same } from "./cookies";

/**
 * Owner sign-in for a public frontend (`npm run public`), such as one a
 * Cloudflare tunnel puts on the internet: whoever pastes the Gateway token gets
 * a cookie that makes them the owner.
 *
 * The cookie never holds the token: it is the time it was issued, signed with
 * the token. A new token signs everyone out; so does `MAX_AGE_S` running out.
 */
export const OWNER_COOKIE = "kazusa_owner";
export const MAX_AGE_S = 30 * 24 * 60 * 60;

/** This server's world has an owner who signs in; a read-only demo has none. */
export function hasOwner(): boolean {
  return process.env.KAZUSA_OWNER_SIGN_IN === "1";
}

function key(): string | undefined {
  if (!hasOwner()) return undefined;
  return process.env.OPENCLAW_GATEWAY_TOKEN?.trim() || undefined;
}

export function ownerSignInEnabled(): boolean {
  return key() !== undefined;
}

/**
 * Where whoever hosts this world signs its owner in (`KAZUSA_SIGN_IN_URL`), for
 * an owner who was never given the token. Only a web address is ever linked.
 */
export function ownerSignInUrl(): string | undefined {
  const url = process.env.KAZUSA_SIGN_IN_URL?.trim();
  return url && /^https?:\/\//.test(url) && URL.canParse(url) ? url : undefined;
}

function sign(secret: string, issued: string): string {
  return createHmac("sha256", secret)
    .update(`kazusa-owner:${issued}`)
    .digest("base64url");
}

export function checkOwnerToken(token: string): boolean {
  const secret = key();
  return secret !== undefined && same(token.trim(), secret);
}

/**
 * Whether `token` is the Gateway token, which is the owner's token a hosted
 * world was given (`KAZUSA_OWNER_TOKEN`, `scripts/dev.mjs`), whether or not
 * owner sign-in is on: for a server outside the world that already holds it.
 */
export function checkGatewayToken(token: string): boolean {
  const secret = process.env.OPENCLAW_GATEWAY_TOKEN?.trim();
  return Boolean(secret) && same(token.trim(), secret!);
}

export function ownerCookie(request: Request, now = Date.now()): string {
  const secret = key();
  if (!secret) throw new Error("Owner sign-in is off.");
  const issued = String(Math.floor(now / 1000));
  return cookieFor(
    request,
    OWNER_COOKIE,
    `${issued}.${sign(secret, issued)}`,
    MAX_AGE_S,
  );
}

export function clearedOwnerCookie(request: Request): string {
  return cookieFor(request, OWNER_COOKIE, "", 0);
}

/**
 * When the owner's session in this `Cookie` header was issued, in milliseconds;
 * nothing unless it carries one live, correctly signed session.
 */
export function ownerSessionIssued(
  cookieHeader: string | null,
  now = Date.now(),
): number | undefined {
  const secret = key();
  const session = cookieOf(cookieHeader, OWNER_COOKIE);
  if (!secret || !session) return undefined;
  const match = /^(\d{1,12})\.([\w-]+)$/.exec(session);
  if (!match) return undefined;
  const [, issued, mac] = match;
  const age = now / 1000 - Number(issued);
  if (age < -60 || age > MAX_AGE_S) return undefined;
  return same(mac, sign(secret, issued)) ? Number(issued) * 1000 : undefined;
}

/** Why this server lets nobody sign in or join with this request, if so. */
export function signInRefused(request: Request): Response | undefined {
  let mode;
  try {
    mode = parseAuthMode(process.env.KAZUSA_AUTH_MODE);
  } catch {
    return refuse(503, "Kazusa authentication is not configured correctly.");
  }
  if (mode !== "public" || !ownerSignInEnabled())
    return refuse(404, "This server has no owner sign-in.");
  if (!isSameOrigin(request))
    return refuse(403, "Use the same origin for this request.");
  return undefined;
}

function refuse(status: number, error: string): Response {
  return Response.json(
    { error },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}
