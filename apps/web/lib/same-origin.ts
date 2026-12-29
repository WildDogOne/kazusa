/**
 * Whether a browser sent this from our own pages: its `Origin` is our `Host`. A
 * link from another site carries no `Origin`, but the browser says so in
 * `Sec-Fetch-Site`. Anything with neither has no page behind it.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin)
    return !/^(cross|same)-site$/.test(
      request.headers.get("sec-fetch-site") ?? "",
    );
  try {
    const host = request.headers.get("host") ?? new URL(request.url).host;
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
