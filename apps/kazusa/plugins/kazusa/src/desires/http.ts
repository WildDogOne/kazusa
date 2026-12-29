import { castOf } from "../console.ts";
import { currentConfig } from "../current-config.ts";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import type { DesireRecord, DesiresResponse } from "@kazusa/client";
import { createRouteRegistrar, sendJson } from "../http/helpers.ts";
import type { KazusaRealtimeBroadcaster } from "../realtime.ts";
import type { DesiresService } from "./register.ts";

/**
 * Serves the closed-form desire records so observers compute levels at any sim
 * time themselves, and pushes each re-anchored record as an SSE `desires`
 * event. Desire values stay out of Markdown and ledgers.
 */
export function registerDesiresHttp(
  api: OpenClawPluginApi,
  deps: {
    readonly desires: DesiresService;
    readonly broadcaster: KazusaRealtimeBroadcaster;
  },
): void {
  const getConfig = () => currentConfig(api);
  const route = createRouteRegistrar(api);
  const { desires, broadcaster } = deps;

  desires.onChange((agentId, record) => {
    broadcaster.broadcast({
      type: "desires",
      characterId: agentId,
      record: record satisfies DesireRecord,
    });
  });

  route("desires", "GET", async (_req, res) => {
    const agentIds = castOf(getConfig());
    // One read for everyone: a lookup per character held the Gateway's main
    // thread when a crowd of visitors asked at once.
    const stored = new Map(
      (await desires.store.entries()).map(
        ({ key, value }) => [key, value] as const,
      ),
    );
    const records: Record<string, DesireRecord> = {};
    for (const agentId of agentIds) {
      const record = stored.get(agentId);
      if (record) records[agentId] = record;
    }
    const { states, initial, catalog } = desires.config;
    sendJson(res, 200, {
      config: { states, initial, catalog },
      records,
    } satisfies DesiresResponse);
  });
}
