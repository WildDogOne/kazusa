import type { Access } from "@kazusa/client";
import { resolveViewer } from "./access";

/** One event stream to a browser, and who it was opened for. */
interface Held {
  readonly headers: Headers;
  readonly viewer: Access;
  readonly end: AbortController;
}

// One per process: Next loads this module apart for each route, and the route
// that takes access back isn't the one streaming.
const HELD = Symbol.for("kazusa.openStreams");

function held(): Set<Held> {
  const shared = globalThis as { [HELD]?: Set<Held> };
  return (shared[HELD] ??= new Set());
}

const name = ({ role, person }: Access): string => `${role} ${person?.id}`;

/** Whether these headers are still from who they were: access can go. */
export function isStill(headers: Headers, viewer: Access): boolean {
  try {
    return name(resolveViewer(headers)) === name(viewer);
  } catch {
    return false;
  }
}

/**
 * A stream that outlives the check on its request. Its signal aborts when the
 * browser leaves, or once it may no longer watch (`recheckStreams`); `release`
 * is for a stream that ended by itself.
 */
export function holdStream(
  request: Request,
  viewer: Access,
): { readonly signal: AbortSignal; readonly release: () => void } {
  const stream: Held = {
    headers: request.headers,
    viewer,
    end: new AbortController(),
  };
  held().add(stream);
  const leave = () => {
    held().delete(stream);
    stream.end.abort();
  };
  if (request.signal.aborted) leave();
  else request.signal.addEventListener("abort", leave, { once: true });
  return {
    signal: stream.end.signal,
    release: () => held().delete(stream),
  };
}

/** Ends every open stream whose browser isn't who it was, or may not enter. */
export function recheckStreams(): void {
  for (const stream of held()) {
    if (isStill(stream.headers, stream.viewer)) continue;
    held().delete(stream);
    stream.end.abort();
  }
}
