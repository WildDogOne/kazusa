import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { createRouteRegistrar, sendJson } from "../http/helpers.ts";
import { resolveStateDir } from "../state-dir.ts";
import { readMachine } from "./readings.ts";
import { createMachineWatch, type MachineWatch } from "./watch.ts";

const SAMPLE_MS = 30_000;

/*
 * OpenClaw can load this plugin more than once in one Gateway process: only the
 * Gateway's own registration runs the service, and any may answer the route.
 */
const CELL = Symbol.for("kazusa.machine");

function sharedWatch(): MachineWatch {
  const holder = globalThis as { [CELL]?: MachineWatch };
  return (holder[CELL] ??= createMachineWatch());
}

/**
 * Watches how much memory, processor and storage the world's own machine, its
 * container, uses, for its owner.
 */
export function registerMachine(api: OpenClawPluginApi): void {
  let timer: NodeJS.Timeout | undefined;
  api.registerService({
    id: "kazusa-machine",
    start: async () => {
      const folder = resolveStateDir();
      const sample = async () =>
        sharedWatch().add(performance.now(), await readMachine(folder));
      clearInterval(timer);
      timer = setInterval(() => void sample(), SAMPLE_MS);
      timer.unref();
      await sample();
    },
    stop: () => clearInterval(timer),
  });
  createRouteRegistrar(api)("machine", "GET", async (_req, res) => {
    sendJson(res, 200, { resources: sharedWatch().current() });
  });
}
