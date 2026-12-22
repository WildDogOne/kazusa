import { readFileSync } from "node:fs";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { ensureAuthProfileStore } from "openclaw/plugin-sdk/provider-auth";
import { catalogOf } from "./catalog.ts";

const manifest = JSON.parse(
  readFileSync(new URL("../openclaw.plugin.json", import.meta.url), "utf8"),
) as { readonly providers: readonly string[] };

/**
 * Serves the providers a player added in Settings → Models to OpenClaw. Each
 * one's address and models sit on its key's auth profile (`kazusa`'s
 * `providers/custom.ts` writes them), so `models.authRefresh` brings a change
 * in at once. The same list in `openclaw.json`'s `models.providers` would make
 * the Gateway reload every plugin (live, 2026-12-21).
 *
 * A plugin of its own, because OpenClaw may load a provider's plugin again just
 * to ask for its models, which would start a second Kazusa.
 */
export default definePluginEntry({
  id: "kazusa-custom-providers",
  name: "Kazusa custom providers",
  description: "OpenAI-compatible providers a player added in Settings.",
  register(api: OpenClawPluginApi): void {
    for (const id of manifest.providers)
      api.registerProvider({
        id,
        label: id,
        auth: [],
        catalog: {
          order: "simple",
          run: async (ctx) => {
            const { apiKey } = ctx.resolveProviderApiKey(id);
            if (!apiKey) return null;
            const profile = ensureAuthProfileStore().profiles[`${id}:manual`];
            const provider = catalogOf(profile, apiKey);
            return provider ? { provider } : null;
          },
        },
      });
  },
});
