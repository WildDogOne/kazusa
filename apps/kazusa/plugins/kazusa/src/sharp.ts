import { createRequire } from "node:module";
import path from "node:path";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import type sharp from "sharp";
import { drawWith } from "./draw.ts";

/** Once for all registrations: OpenClaw registers the plugin more than once. */
let warned = false;

/**
 * Draws with the `sharp` installed beside the plugin. OpenClaw runs plugins
 * from a copy that puts `libvips` where `sharp` doesn't look for it on Linux:
 * loaded from there it fails, and nothing is drawn (2026-12-29: no cut sticker
 * reached Discord).
 */
export function registerSharp(
  api: Pick<OpenClawPluginApi, "rootDir" | "logger">,
): void {
  if (!api.rootDir) return;
  const installed = createRequire(path.join(api.rootDir, "package.json"));
  drawWith(async () => {
    try {
      return installed("sharp") as typeof sharp;
    } catch (error) {
      if (!warned) api.logger.warn(`Pictures can't be drawn: ${String(error)}`);
      warned = true;
      throw error;
    }
  });
}
