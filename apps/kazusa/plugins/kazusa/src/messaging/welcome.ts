import { listAgentIds } from "openclaw/plugin-sdk/agent-scope-runtime";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { z } from "zod";
import { inBackground } from "../background.ts";
import { createConsole } from "../console.ts";
import { currentConfig } from "../current-config.ts";
import { characterName, operatorOf } from "../identity.ts";
import type { Milestones } from "../milestones/milestones.ts";
import type { Messaging, Roster } from "./messaging.ts";

/** `plugins.entries.kazusa.config.welcome`: a world's first words to the player. */
const WELCOME = z.array(z.string().trim().min(1)).min(1).max(9).optional();

/**
 * The console's first message, once. It is written, not generated, so it costs
 * nothing and arrives before any provider has been tried. Only into a world
 * where the operator has no chat yet: the words are the template's, for who the
 * console first wears.
 */
export async function sendWelcome(
  messaging: Pick<Messaging, "listChats" | "speak">,
  welcome: {
    readonly agentId: string;
    readonly agentName: string;
    readonly userId: string;
    readonly messages: readonly string[];
    readonly agents: Roster;
  },
): Promise<boolean> {
  const { agentId, agentName, userId, messages, agents } = welcome;
  if ((await messaging.listChats(userId)).length) return false;
  await messaging.speak(
    agentId,
    agentName,
    { members: [userId], messages: [...messages], requestId: "welcome" },
    undefined,
    agents,
    true,
  );
  return true;
}

export function registerWelcome(
  api: OpenClawPluginApi,
  messaging: Messaging,
  milestones?: Pick<Milestones, "reach">,
): void {
  const messages = WELCOME.parse(api.pluginConfig?.welcome);
  if (!messages) return;
  api.registerService({
    id: "kazusa-welcome",
    // Its later bubbles are paced, and startup shouldn't wait for them.
    start: () => {
      inBackground(
        api,
        async () => {
          const config = currentConfig(api);
          const agentId = createConsole(api).member();
          if (!agentId) return;
          const sent = await sendWelcome(messaging, {
            agentId,
            agentName: await characterName(api, config, agentId),
            userId: operatorOf(api).id,
            messages,
            agents: () => new Set(listAgentIds(currentConfig(api))),
          });
          if (sent) await milestones?.reach("welcome");
        },
        (error) => api.logger.warn(`Welcome message failed: ${String(error)}`),
      );
    },
  });
}
