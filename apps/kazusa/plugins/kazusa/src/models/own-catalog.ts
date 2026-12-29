import {
  findModelInCatalog,
  loadPreparedModelCatalog,
} from "openclaw/plugin-sdk/agent-runtime";
import { splitModelRef } from "./selection.ts";

/**
 * How long a model still missing after a refresh isn't asked for again. Some
 * run without being listed (OpenRouter's), and a turn shouldn't wait on the
 * provider's list each time.
 */
const ASK_AGAIN_MS = 60_000;
/** When each agent's catalog was last refreshed for a model, by both. */
const asked = new Map<string, number>();

/**
 * Has `agentId`'s own model catalog list `modelRef` before a turn runs on it.
 *
 * OpenClaw keeps a catalog per agent, and a turn on a model its agent's lacks
 * fails ("Unknown model"). "Refresh models" refreshes only the world's, so a
 * character's catches up here, when it needs to. Refreshing everyone's along
 * with the world's held a 181-agent Gateway up for 2 to 6 s (lab, 2026-12-23).
 */
export async function ensureInOwnCatalog(
  agentId: string,
  modelRef: string,
  load: typeof loadPreparedModelCatalog = loadPreparedModelCatalog,
): Promise<void> {
  const ref = splitModelRef(modelRef);
  if (!ref) return;
  const catalog = await load({ agentId, readOnly: true });
  if (findModelInCatalog(catalog, ref.provider, ref.model)) return;
  const key = `${agentId} ${modelRef}`;
  const last = asked.get(key);
  if (last !== undefined && Date.now() - last < ASK_AGAIN_MS) return;
  asked.set(key, Date.now());
  await load({
    agentId,
    refreshFullCatalog: true,
    providerDiscoveryProviderIds: [ref.provider],
  });
}
