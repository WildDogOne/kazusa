import { timingSafeEqual } from "node:crypto";

/** Two strings compared in the same time wherever they differ. */
export function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Behind a tunnel the hop to Next is plain HTTP; the browser's isn't. */
function secure(request: Request): boolean {
  const forwarded = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim();
  return forwarded === "https" || new URL(request.url).protocol === "https:";
}

/**
 * A `Set-Cookie` for this site only, unread by its pages. `Lax`, so whoever
 * arrives by a link from elsewhere is still known, and so that Firefox sends it
 * when a page reached that way reloads, as it does after signing in. What
 * changes anything is a POST from this very origin (`isSameOrigin`).
 */
export function cookieFor(
  request: Request,
  name: string,
  value: string,
  maxAge: number,
): string {
  return [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
    ...(secure(request) ? ["Secure"] : []),
  ].join("; ");
}

/**
 * The one cookie of that name. Two of them means something set one we didn't:
 * trust neither.
 */
export function cookieOf(
  header: string | null,
  name: string,
): string | undefined {
  const values = (header ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`))
    .map((part) => part.slice(name.length + 1));
  return values.length === 1 ? values[0] : undefined;
}
