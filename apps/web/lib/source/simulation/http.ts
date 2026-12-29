import {
  SimulationSettingsResponseSchema,
  type SimulationOverrides,
  type SimulationSettingsResponse,
} from "@kazusa/client";
import { buildUrl, postJson, request } from "../http";

export const SIMULATION_SETTINGS_KEY = "kazusa/simulation/settings";

export async function fetchSimulationSettings(): Promise<SimulationSettingsResponse> {
  return SimulationSettingsResponseSchema.parse(
    await request<unknown>(buildUrl("/kazusa/simulation/settings")),
  );
}

/** Replaces the world's choices; a field left out follows its default again. */
export async function saveSimulationSettings(
  overrides: SimulationOverrides,
): Promise<SimulationSettingsResponse> {
  return SimulationSettingsResponseSchema.parse(
    await postJson<unknown>(buildUrl("/kazusa/simulation/settings/save"), {
      overrides,
    }),
  );
}
