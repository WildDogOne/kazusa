import { randomBytes } from "node:crypto";

/**
 * Codes that each sign an owner in once: a host puts one in the link it opens,
 * where the Gateway token would stay good for whoever saw it. They are only
 * ever in memory, so a restart ends them too.
 *
 * What a code opens is as old as the session that asked for it, so nobody stays
 * signed in for good by asking for one after another.
 */
export const OWNER_CODE_MS = 60_000;

// One per process: Next loads this module apart for each route, and the route
// that takes a code isn't the one that made it.
const CODES = Symbol.for("kazusa.ownerCodes");

interface OwnerCode {
  /** When it stops working. */
  readonly end: number;
  /** When the session that asked for it was issued. */
  readonly issued: number;
}

function codes(): Map<string, OwnerCode> {
  const shared = globalThis as { [CODES]?: Map<string, OwnerCode> };
  return (shared[CODES] ??= new Map<string, OwnerCode>());
}

export function createOwnerCode(issued: number, now = Date.now()): string {
  for (const [code, { end }] of codes()) if (end <= now) codes().delete(code);
  const code = randomBytes(24).toString("base64url");
  codes().set(code, { end: now + OWNER_CODE_MS, issued });
  return code;
}

/**
 * When the session a code opens counts as issued, or nothing for a code that
 * doesn't work. No code works after this.
 */
export function spendOwnerCode(
  text: string,
  now = Date.now(),
): number | undefined {
  const code = text.trim();
  const found = codes().get(code);
  codes().delete(code);
  return found && now < found.end ? found.issued : undefined;
}
