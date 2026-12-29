"use client";

import { useCallback } from "react";
import useSWR, { useSWRConfig } from "swr";
import { useTranslations } from "use-intl";
import { toast } from "@/ui/toast";
import type { ContextOverrides, ContextSettingsResponse } from "@kazusa/client";
import {
  CONTEXT_SETTINGS_KEY,
  fetchContextSettings,
  saveContextSettings,
} from "@/lib/source/context/http";
import { useAccess } from "@/hooks/use-access";
import { useSources } from "@/lib/source/provider";

function describe(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** A character's cached read, which a world change can move. */
function isAgentContextKey(key: unknown): boolean {
  return Array.isArray(key) && key[0] === CONTEXT_SETTINGS_KEY && key[1] !== "";
}

/**
 * The world's context settings, or one character's (`agentId`). `save` replaces
 * the scope's choices and waits for the Gateway's answer, which may refuse a
 * value out of range.
 */
export function useContextSettings(agentId?: string) {
  const t = useTranslations("hooks.context");
  const { resolved } = useSources();
  const { canManage } = useAccess();
  const { mutate: mutateMatching } = useSWRConfig();
  const enabled = canManage && resolved.context === "live";
  const resource = useSWR<ContextSettingsResponse, Error>(
    enabled ? ([CONTEXT_SETTINGS_KEY, agentId ?? ""] as const) : null,
    () => fetchContextSettings(agentId),
    { revalidateOnFocus: false },
  );
  const { mutate } = resource;

  const save = useCallback(
    async (overrides: ContextOverrides): Promise<boolean> => {
      if (!canManage) return false;
      try {
        await mutate(saveContextSettings(overrides, agentId), {
          revalidate: false,
        });
        // Characters who follow the world follow it to the new value.
        if (agentId === undefined) void mutateMatching(isAgentContextKey);
        return true;
      } catch (error) {
        toast.error(t("saveError"), {
          description: describe(error),
        });
        return false;
      }
    },
    [agentId, canManage, mutate, mutateMatching, t],
  );

  return {
    enabled,
    data: resource.data,
    error: resource.error,
    save,
  };
}
