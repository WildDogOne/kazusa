import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { listAgentIds } from "openclaw/plugin-sdk/agent-scope-runtime";
import {
  ContextSettingsSavePayloadSchema,
  type ContextSettingsResponse,
} from "@kazusa/client";
import { currentConfig } from "../current-config.ts";
import {
  createRouteRegistrar,
  readJsonBody,
  sendJson,
} from "../http/helpers.ts";
import { sharedBrainSlots } from "../perception/brain-slots.ts";
import { sharedReplyTiming } from "../perception/reply-timing.ts";
import { contextSettings, contextSettingsBase } from "./settings.ts";

/**
 * Serves the world's and each character's context settings (`GET
 * /kazusa/context/settings[?agentId=]`, `POST /kazusa/context/settings/save`).
 * A world save of how many think at once applies to the queue at once; of
 * whether answering players comes first, to whoever joins it from then on.
 */
export function registerContextHttp(api: OpenClawPluginApi): void {
  const route = createRouteRegistrar(api);
  const settings = contextSettings(api);
  const base = () => contextSettingsBase(api.pluginConfig);
  const unknownAgent = (agentId: string | undefined): boolean =>
    agentId !== undefined &&
    !listAgentIds(currentConfig(api)).includes(agentId);

  const read = async (
    agentId: string | undefined,
  ): Promise<ContextSettingsResponse> => {
    const resolved = await settings.resolve(base(), agentId);
    // The model's own window, as the host last resolved it for their brain.
    const window =
      agentId === undefined
        ? undefined
        : (
            await api.runtime.agent.session.getSessionEntryAsync({
              agentId,
              sessionKey: `agent:${agentId}:brain`,
            })
          )?.contextTokens;
    return {
      ...(agentId === undefined ? {} : { agentId }),
      ...resolved,
      ...(window ? { modelContextTokens: window } : {}),
    };
  };

  route("context/settings", "GET", async (req, res) => {
    const agentId =
      new URL(req.url ?? "/", "http://localhost").searchParams.get("agentId") ??
      undefined;
    if (unknownAgent(agentId)) {
      sendJson(res, 404, { error: `Unknown agent: ${agentId}.` });
      return;
    }
    sendJson(res, 200, await read(agentId));
  });

  route("context/settings/save", "POST", async (req, res) => {
    const { agentId, overrides } = ContextSettingsSavePayloadSchema.parse(
      await readJsonBody(req),
    );
    if (unknownAgent(agentId)) {
      sendJson(res, 404, { error: `Unknown agent: ${agentId}.` });
      return;
    }
    const saved = await settings.save(overrides, agentId);
    if (agentId === undefined) {
      sharedBrainSlots().choosePlayersFirst(saved.answerPlayersFirst);
      // From the next reaction on; replies already waiting keep their time.
      sharedReplyTiming().choose(saved);
      // Those waiting for a turn get one now if the limit went up.
      sharedBrainSlots().choose(
        saved.maxConcurrentBrains,
        base().maxConcurrentBrains,
      );
    }
    sendJson(res, 200, await read(agentId));
  });
}
