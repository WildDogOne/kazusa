/**
 * Whether the Gateway has read its models since it started. Until then a call
 * can fail on a model that is only not listed yet ("Unknown model"), so nothing
 * Kazusa does by itself calls one: Perception hands over and judges nothing,
 * and nothing is embedded. Shared by every registration in the process.
 */
interface ReadyCell {
  /** The read under way; a later start's replaces it. */
  loading?: symbol;
  ready: boolean;
  readonly waiting: Set<() => void>;
}

const CELL = Symbol.for("kazusa.models.ready");

function cell(): ReadyCell {
  const holder = globalThis as { [CELL]?: ReadyCell };
  return (holder[CELL] ??= { ready: false, waiting: new Set() });
}

export function modelsReady(): boolean {
  return cell().ready;
}

/** Runs `run` once the models are ready: now, if they are. */
export function onceModelsReady(run: () => void): void {
  if (cell().ready) run();
  else cell().waiting.add(run);
}

/**
 * The Gateway started and reads its models. Call what this returns when that is
 * over, also when it failed: a world never waits forever, and a turn then says
 * what is wrong.
 */
export function modelsLoading(): () => void {
  const shared = cell();
  const loading = Symbol("models");
  shared.loading = loading;
  shared.ready = false;
  return () => {
    if (shared.loading !== loading) return;
    shared.ready = true;
    const waiting = [...shared.waiting];
    shared.waiting.clear();
    for (const run of waiting) run();
  };
}

/** As at process start, for tests. */
export function resetModelsReady(): void {
  const shared = cell();
  shared.loading = undefined;
  shared.ready = false;
  shared.waiting.clear();
}
