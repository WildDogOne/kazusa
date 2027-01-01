import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startChunkIndex, type ChunkIndexDeps } from "./chunk-index.ts";
import type { MessageStore } from "./message-database.ts";

/** What OpenClaw throws through a registration whose runtime is gone. */
const gone = () => new Error('Plugin "kazusa" runtime is no longer active.');

/** A store with nothing to embed: each pass only asks for the embedder. */
const store = () => ({ closeQuiet: () => {} }) as unknown as MessageStore;

/** One registration's deps; its embedder answers no model, or throws. */
function registration(target: MessageStore, failing = false) {
  let live = true;
  const deps = {
    store: target,
    embedder: vi.fn(async () => {
      if (failing) throw gone();
      return undefined;
    }),
    now: () => 0,
    warn: vi.fn(),
    live: () => live,
    forget: vi.fn(() => {
      live = false;
    }),
  } satisfies ChunkIndexDeps;
  return deps;
}

describe("chunk index across registrations", () => {
  let stop: AbortController;
  beforeEach(() => {
    vi.useFakeTimers();
    stop = new AbortController();
  });
  afterEach(() => {
    stop.abort();
    vi.useRealTimers();
  });

  // Live (2026-12-18 bench): the Gateway registered the plugin twice. The
  // index took the newest registration's embedder; when that registration's
  // runtime went, every pass failed, every ten minutes, until a restart.
  it("keeps the Gateway's registration when a later one's runtime has gone", async () => {
    const target = store();
    const gateway = registration(target);
    const later = registration(target, true);
    startChunkIndex(gateway, stop.signal);
    startChunkIndex(later, stop.signal);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(gateway.embedder.mock.calls.length).toBeGreaterThan(5);
    expect(later.embedder).not.toHaveBeenCalled();
    expect(gateway.warn).not.toHaveBeenCalled();
  });

  it("moves to the next registration when the one it uses loses its runtime", async () => {
    const target = store();
    const first = registration(target, true);
    const second = registration(target);
    startChunkIndex(first, stop.signal);
    startChunkIndex(second, stop.signal);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(first.embedder).toHaveBeenCalledOnce();
    expect(first.forget).toHaveBeenCalledOnce();
    expect(first.warn).toHaveBeenCalledWith(
      expect.stringContaining("move to another registration"),
    );
    expect(second.embedder.mock.calls.length).toBeGreaterThan(2);
  });

  it("asks for no embedder until the models are ready", async () => {
    let ready = false;
    const only = registration(store());
    startChunkIndex({ ...only, modelsReady: () => ready }, stop.signal);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(only.embedder).not.toHaveBeenCalled();
    ready = true;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(only.embedder).toHaveBeenCalled();
  });

  it("backs off when no registration is left", async () => {
    const only = registration(store(), true);
    startChunkIndex(only, stop.signal);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(only.embedder).toHaveBeenCalledOnce();
    expect(only.warn).toHaveBeenCalledWith(
      expect.stringContaining("not embedded, trying again in 15 s"),
    );
  });
});
