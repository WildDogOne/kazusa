import {
  SimulationOverridesSchema,
  SimulationSettingsSavePayloadSchema,
  SimulationSettingsSchema,
  type SimulationOverrides,
  type SimulationSettings,
  type SimulationSettingsResponse,
} from "@kazusa/client";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { z } from "zod";
import {
  createRouteRegistrar,
  readJsonBody,
  sendJson,
} from "../http/helpers.ts";

const { slowAfterHours, slowTurnMinutes, minActivityMinutes } =
  SimulationSettingsSchema.shape;

/** The plugin config's part of these settings. */
const CONFIG = z.object({
  simulation: z
    .object({
      slowAfterHours: slowAfterHours.default(6),
      slowTurnMinutes: slowTurnMinutes.default(90),
    })
    .prefault({}),
  taskman: z
    .object({ minDuration: minActivityMinutes.default(10) })
    .prefault({}),
});

/**
 * The world's choices in Settings, over the plugin config. Kept in plugin
 * state, not `openclaw.json`, so a change doesn't reload every plugin, and in
 * memory for the whole process: tools are described and inboxes looked at
 * without waiting for a database.
 */
const CHOSEN = Symbol.for("kazusa.simulation.settings");
const shared = globalThis as { [CHOSEN]?: SimulationOverrides };

const bases = new WeakMap<OpenClawPluginApi, SimulationSettings>();
function baseOf(api: OpenClawPluginApi): SimulationSettings {
  let base = bases.get(api);
  if (!base) {
    const { simulation, taskman } = CONFIG.parse(api.pluginConfig ?? {});
    base = { ...simulation, minActivityMinutes: taskman.minDuration };
    bases.set(api, base);
  }
  return base;
}

/** The settings the world runs on now. */
export function simulationNow(api: OpenClawPluginApi): SimulationSettings {
  return { ...baseOf(api), ...shared[CHOSEN] };
}

/** Another world's choices are not this one's: each test starts fresh. */
export function resetSimulation(): void {
  delete shared[CHOSEN];
}

const KEY = "world";

/**
 * Loads the world's choices as the Gateway starts, and serves them (`GET
 * /kazusa/simulation/settings`, `POST /kazusa/simulation/settings/save`). A
 * save applies at once.
 */
export function registerSimulation(api: OpenClawPluginApi): void {
  const store = () =>
    api.runtime.state.openKeyedStore<SimulationOverrides>({
      namespace: "simulationSettings",
      retention: "retained",
    });
  const read = (): SimulationSettingsResponse => ({
    inherited: baseOf(api),
    overrides: shared[CHOSEN] ?? {},
    effective: simulationNow(api),
  });

  api.on("gateway_start", async () => {
    try {
      const saved = SimulationOverridesSchema.safeParse(
        (await store().lookup(KEY)) ?? {},
      );
      if (saved.success) shared[CHOSEN] = saved.data;
    } catch (error) {
      api.logger.warn(
        `Simulation: can't read the world's settings; using the config's: ${String(error)}`,
      );
    }
  });

  const route = createRouteRegistrar(api);
  route("simulation/settings", "GET", async (_req, res) => {
    sendJson(res, 200, read());
  });
  route("simulation/settings/save", "POST", async (req, res) => {
    const { overrides } = SimulationSettingsSavePayloadSchema.parse(
      await readJsonBody(req),
    );
    await store().register(KEY, overrides);
    shared[CHOSEN] = overrides;
    sendJson(res, 200, read());
  });
}
