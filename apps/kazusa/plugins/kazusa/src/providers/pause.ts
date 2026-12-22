import type { ClockHold } from "@kazusa/client";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import {
  ensureAuthProfileStore,
  listProfilesForProvider,
  updateAuthProfileStoreWithLock,
} from "openclaw/plugin-sdk/provider-auth";
import type { Clock } from "../clock/clock.ts";

/**
 * Pausing the world when a provider stops serving it until the owner acts: out
 * of credit or over a spending limit, or a key it rejects. Characters would
 * otherwise go on failing every turn, and a hosted world would spend its night
 * doing it.
 *
 * Which failures those are is OpenClaw's call, not ours. Every provider says it
 * differently (OpenRP and OpenRouter answer 402, OpenAI a 429 whose message
 * speaks of quota, Anthropic a 400 about its credit balance), and OpenClaw
 * sorts each into a reason it keeps on the key's auth profile: `billing`
 * benches the key for a while, `auth` cools it down. A failed call reaches
 * plugins only as `model_call_ended` with `outcome: "error"` (the turn itself
 * ends "successful"), and the profile is marked a moment later, so the profile
 * is read after a short wait. OpenRouter's and Kilo Code's keys are never
 * marked (OpenClaw's `isAuthCooldownBypassedForProvider`), so their failures
 * don't pause.
 */

/** The part of OpenClaw's per-profile usage stats read here. */
export interface ProfileStats {
  disabledUntil?: number;
  disabledReason?: string;
  cooldownUntil?: number;
  cooldownReason?: string;
  lastFailureAt?: number;
}

export interface AuthStoreView {
  readonly usageStats?: Readonly<Record<string, ProfileStats | undefined>>;
}

/**
 * What the owner has to fix about a key, if OpenClaw has set it aside for a
 * reason only they can: a billing failure benches it, an auth failure cools it
 * down.
 */
export function problemOf(
  stats: ProfileStats | undefined,
  now: number,
): ClockHold["problem"] | undefined {
  if (!stats) return undefined;
  if ((stats.disabledUntil ?? 0) > now) {
    if (stats.disabledReason === "billing") return "credit";
    if (stats.disabledReason === "auth_permanent") return "key";
  }
  if (
    (stats.cooldownUntil ?? 0) > now &&
    (stats.cooldownReason === "auth" ||
      stats.cooldownReason === "auth_permanent")
  )
    return "key";
  return undefined;
}

/** The id OpenClaw keeps a key written into `openclaw.json` under. */
export const inlineKeyId = (provider: string): string =>
  `inline-api-key:${provider}`;

/**
 * Why `provider` can't serve the world, when every key it has is set aside for
 * a reason the owner must act on and at least one was set aside by a failure
 * since `since`. A provider with one key still usable is left to OpenClaw,
 * which moves on to it.
 */
export function providerProblem(
  store: AuthStoreView,
  profiles: readonly string[],
  provider: string,
  now: number,
  since: number,
): ClockHold["problem"] | undefined {
  const ids = profiles.length ? profiles : [inlineKeyId(provider)];
  let fresh: ClockHold["problem"] | undefined;
  for (const id of ids) {
    const stats = store.usageStats?.[id];
    const problem = problemOf(stats, now);
    if (!problem) return undefined;
    if ((stats?.lastFailureAt ?? 0) >= since) fresh ??= problem;
  }
  return fresh;
}

/**
 * Waits after a failed call before reading the key's profile (ms). The mark
 * lands within a second when the Gateway is idle; the last look is for a busy
 * one, since a key set aside unseen fails every turn after it without a call.
 */
export const CHECK_DELAYS_MS: readonly number[] = [1_500, 6_000, 20_000];
/** Slack for the profile's failure time against the call's own (ms). */
const SINCE_SLACK_MS = 1_000;

export interface ProviderPauseDeps {
  readonly clock: Clock;
  /** Whether pausing is on: the owner's switch under Settings, Models. */
  readonly enabled: () => Promise<boolean>;
  readonly store?: () => AuthStoreView;
  readonly profiles?: (store: AuthStoreView, provider: string) => string[];
  /** Puts every key set aside for credit or a rejection back in use. */
  readonly reset?: () => Promise<void>;
  readonly now?: () => number;
  readonly schedule?: (run: () => void, ms: number) => void;
  readonly warn?: (message: string) => void;
}

/** Forgets OpenClaw's failures on a key, so it is tried again. */
export function clearFailures<T extends ProfileStats>(stats: T): T {
  const next = { ...stats, errorCount: 0, failureCounts: {} };
  delete next.disabledUntil;
  delete next.disabledReason;
  delete next.cooldownUntil;
  delete next.cooldownReason;
  return next;
}

/**
 * Puts every key OpenClaw set aside for credit or a rejection back in use, for
 * any provider. OpenClaw benches a key for ten minutes after its first billing
 * failure, doubling up to a day, and skips it meanwhile without asking the
 * provider, so nothing would show it again: an owner who topped up and resumed
 * would see turns go on failing. Asked again, a key still out of credit fails
 * again and pauses the world again. Every key, not only the one the world
 * paused for: another may have failed while time stood still, or the pause may
 * be gone with a loaded save while the bench stays.
 */
async function resetBenchedKeys(): Promise<void> {
  const now = Date.now();
  const benched = Object.entries(ensureAuthProfileStore().usageStats ?? {})
    .filter(([, stats]) => problemOf(stats, now))
    .map(([profileId]) => profileId);
  const failed: string[] = [];
  for (const profileId of benched) {
    // The SDK's writer answers null where the write didn't happen (a busy
    // store or a lock it couldn't take) instead of throwing.
    const written = await updateAuthProfileStoreWithLock({
      profileId,
      updater: (current) => {
        const stats = current.usageStats?.[profileId];
        if (!current.usageStats || !stats || !problemOf(stats, Date.now()))
          return false;
        current.usageStats[profileId] = clearFailures(stats);
        return true;
      },
    });
    if (!written) failed.push(profileId);
  }
  if (failed.length)
    throw new Error(
      `the key store didn't take the change (${failed.join(", ")})`,
    );
}

const LISTENING = Symbol.for("kazusa.providerPause.listening");
const RESUMED_AT = Symbol.for("kazusa.providerPause.resumedAt");

/**
 * When time last ran again, process-wide: a failure from before then was
 * answered by the resume (its key reset), so it can't pause the world again.
 */
const resumes = globalThis as { [RESUMED_AT]?: number };
const lastResumedAt = (): number => resumes[RESUMED_AT] ?? 0;

export function registerProviderPause(
  api: OpenClawPluginApi,
  deps: ProviderPauseDeps,
): void {
  const store = deps.store ?? (() => ensureAuthProfileStore());
  const profiles =
    deps.profiles ??
    ((view: AuthStoreView, provider: string) =>
      listProfilesForProvider(
        view as Parameters<typeof listProfilesForProvider>[0],
        provider,
      ));
  const reset = deps.reset ?? resetBenchedKeys;
  const now = deps.now ?? Date.now;
  const schedule =
    deps.schedule ??
    ((run: () => void, ms: number) => {
      setTimeout(run, ms).unref?.();
    });
  const warn = deps.warn ?? ((message: string) => api.logger.warn(message));

  const check = async (provider: string, since: number): Promise<void> => {
    try {
      // The setting first: a resume while it's read must not be undone by a
      // key state read before that resume.
      if (!(await deps.enabled())) return;
      const view = store();
      const problem = providerProblem(
        view,
        profiles(view, provider),
        provider,
        now(),
        Math.max(since, lastResumedAt()),
      );
      if (!problem) return;
      const held = await deps.clock.hold({ provider, problem, at: now() });
      if (held)
        warn(
          `Paused the world: ${provider} ${problem === "credit" ? "is out of credit" : "rejected its key"}.`,
        );
    } catch (error) {
      warn(`Couldn't check ${provider} after a failed call: ${String(error)}`);
    }
  };

  api.on("model_call_ended", (event) => {
    if (event.outcome !== "error") return;
    const since = now() - event.durationMs - SINCE_SLACK_MS;
    for (const delay of CHECK_DELAYS_MS)
      schedule(() => void check(event.provider, since), delay);
  });

  // The clock is shared by every copy of the plugin in the process: one
  // listener puts the keys back when time runs again, owned by the first
  // registration until it's disposed.
  const scope = globalThis as { [LISTENING]?: () => void };
  if (scope[LISTENING]) return;
  const stop = resetOnResume(deps.clock, reset, warn, now);
  scope[LISTENING] = stop;
  api.lifecycle?.onDispose?.(() => {
    if (scope[LISTENING] !== stop) return;
    stop();
    delete scope[LISTENING];
  });
}

/**
 * Puts benched keys back in use whenever time runs again, whoever ran it: the
 * owner after a pause for credit, or anything else that paused the world while
 * a key failed. Returns how to stop listening.
 */
export function resetOnResume(
  clock: Clock,
  reset: () => Promise<void>,
  warn: (message: string) => void,
  now: () => number = Date.now,
): () => void {
  return clock.onClockChange(async (snapshot, previous) => {
    if (previous.speed > 0 || snapshot.speed === 0) return;
    resumes[RESUMED_AT] = now();
    try {
      await reset();
    } catch (error) {
      warn(`Couldn't put a provider's key back in use: ${String(error)}`);
    }
  });
}

/** The owner's switch: on unless turned off. */
export interface PauseSetting {
  readonly read: () => Promise<boolean>;
  readonly write: (enabled: boolean) => Promise<void>;
}

interface PauseRecord {
  readonly enabled: boolean;
}

/**
 * Kept in the retained `providerSettings` store, which a save's load keeps
 * (saves' `MACHINE`): how this machine treats its providers, not a game's.
 */
export function openPauseSetting(api: OpenClawPluginApi): PauseSetting {
  const store = api.runtime.state.openKeyedStore<PauseRecord>({
    namespace: "providerSettings",
    retention: "retained",
  });
  return {
    read: async () => (await store.lookup("pause"))?.enabled !== false,
    write: (enabled) => store.register("pause", { enabled }),
  };
}
