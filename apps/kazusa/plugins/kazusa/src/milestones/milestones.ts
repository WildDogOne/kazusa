import {
  MILESTONES,
  type Milestone,
  type MilestonesResponse,
} from "@kazusa/client";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { parseAgentSessionKey } from "openclaw/plugin-sdk/routing";
import { createRouteRegistrar, sendJson } from "../http/helpers.ts";

/** What a milestone keeps: when it happened, and nothing else. */
interface MilestoneRecord {
  readonly at: string;
}

/** The store's calls milestones use, so tests can pass a map. */
export interface MilestoneStore {
  registerIfAbsent(key: string, value: MilestoneRecord): Promise<boolean>;
  lookup(key: string): Promise<MilestoneRecord | undefined>;
}

/**
 * Firsts in a world's life (`MILESTONES`): each kept once, with when it
 * happened. Whoever hosts the world reads them to see where a new owner got
 * stuck (`/status` in the web app). Times only: never anything said.
 */
export interface Milestones {
  /** Keeps `name` now, unless it was kept already. Never throws. */
  reach(name: Milestone): Promise<void>;
  read(): Promise<MilestonesResponse>;
}

export function createMilestones(
  store: MilestoneStore,
  {
    now = () => new Date(),
    warn,
  }: {
    readonly now?: () => Date;
    readonly warn?: (message: string) => void;
  } = {},
): Milestones {
  // Each is asked for on every turn or message, and is kept after the first:
  // this process asks the store once.
  const reached = new Set<Milestone>();
  return {
    async reach(name) {
      if (reached.has(name)) return;
      try {
        await store.registerIfAbsent(name, { at: now().toISOString() });
        reached.add(name);
      } catch (error) {
        warn?.(`Milestone ${name} not kept: ${String(error)}`);
      }
    },
    async read() {
      const entries = await Promise.all(
        MILESTONES.map(
          async (name) =>
            [name, (await store.lookup(name))?.at ?? null] as const,
        ),
      );
      return Object.fromEntries(entries) as MilestonesResponse;
    },
  };
}

/**
 * The world's milestones, kept in its state database, with the route that reads
 * them. A character's turn is counted here (a brain run that ended well); the
 * rest are reached where they happen: the welcome, the client's play and the
 * owner's sends.
 */
export function registerMilestones(api: OpenClawPluginApi): Milestones {
  const milestones = createMilestones(
    api.runtime.state.openKeyedStore<MilestoneRecord>({
      namespace: "milestones",
      retention: "retained",
    }),
    { warn: (message) => api.logger.warn(message) },
  );
  api.on("agent_end", async (event, ctx): Promise<void> => {
    if (!event.success) return;
    if (parseAgentSessionKey(ctx.sessionKey ?? "")?.rest !== "brain") return;
    await milestones.reach("firstTurn");
  });
  createRouteRegistrar(api)("milestones", "GET", async (_req, res) => {
    sendJson(res, 200, await milestones.read());
  });
  return milestones;
}
