/**
 * The Gateway closed a kept-alive connection as this server reused it, so the
 * read never got an answer. Node's `fetch` gives up on that by itself.
 */
function closedOnUs(err: unknown): boolean {
  const cause = err instanceof Error ? err.cause : undefined;
  const code =
    cause && typeof cause === "object" && "code" in cause
      ? cause.code
      : undefined;
  return code === "ECONNRESET" || code === "UND_ERR_SOCKET";
}

/**
 * A read from the Gateway, asked once more when its connection was closed under
 * it. Only for reads: a write may have been carried out before the close. A
 * timeout or a refused connection isn't asked again.
 */
export async function readGateway(
  url: URL,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (!closedOnUs(err)) throw err;
    return fetch(url, init);
  }
}
