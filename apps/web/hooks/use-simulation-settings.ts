"use client";

import type {
  SimulationOverrides,
  SimulationSettingsResponse,
} from "@kazusa/client";
import { useCallback } from "react";
import useSWR from "swr";
import { useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import { useSources } from "@/lib/source/provider";
import {
  SIMULATION_SETTINGS_KEY,
  fetchSimulationSettings,
  saveSimulationSettings,
} from "@/lib/source/simulation/http";
import { toast } from "@/ui/toast";

/** How the world's characters are simulated. `save` replaces its choices. */
export function useSimulationSettings() {
  const t = useTranslations("hooks.simulation");
  const { resolved } = useSources();
  const { canManage } = useAccess();
  const enabled = canManage && resolved.simulation === "live";
  const { data, error, mutate } = useSWR<SimulationSettingsResponse, Error>(
    enabled ? SIMULATION_SETTINGS_KEY : null,
    fetchSimulationSettings,
    { revalidateOnFocus: false },
  );

  const save = useCallback(
    async (overrides: SimulationOverrides): Promise<boolean> => {
      if (!canManage) return false;
      try {
        await mutate(saveSimulationSettings(overrides), { revalidate: false });
        return true;
      } catch (error) {
        toast.error(t("saveError"), {
          description: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
    [canManage, mutate, t],
  );

  return { enabled, data, error, save };
}
