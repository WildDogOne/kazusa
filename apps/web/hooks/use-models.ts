"use client";

import { useCallback, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { useTranslations } from "use-intl";
import { toast } from "@/ui/toast";
import type { ModelsResponse, ThinkingLevel } from "@kazusa/client";
import {
  MODELS_KEY,
  PICTURE_MODELS_KEY,
  fetchModels,
  selectModel,
  selectThinking,
} from "@/lib/source/models/http";
import { useSources } from "@/lib/source/provider";
import { useAccess } from "@/hooks/use-access";
import { useCharacter } from "./use-characters";

const EMPTY: ModelsResponse = { models: [], providers: [] };

function isAgentModelsKey(key: unknown): boolean {
  return Array.isArray(key) && key[0] === MODELS_KEY && key[1] !== "";
}

/**
 * What follows the world's chat model: characters without their own, and the
 * picture model when it falls back to the world's.
 */
export function followsWorldKey(key: unknown): boolean {
  return (
    isAgentModelsKey(key) ||
    (Array.isArray(key) && key[0] === PICTURE_MODELS_KEY)
  );
}

function describe(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The Gateway's model catalog and one scope's model and reasoning level.
 * Without `agentId` that scope is the world default every character inherits;
 * with one, it is that character's effective choice (`overrides` says which
 * fields are its own). `enabled` is false without a Gateway.
 */
export function useModels(agentId?: string) {
  const t = useTranslations("hooks.models");
  const { resolved } = useSources();
  const { canManage } = useAccess();
  const { mutate: mutateMatching } = useSWRConfig();
  const enabled = canManage && resolved.models === "live";
  const [refreshing, setRefreshing] = useState(false);

  const resource = useSWR<ModelsResponse, Error>(
    enabled ? ([MODELS_KEY, agentId ?? ""] as const) : null,
    () => fetchModels({ agentId }),
    { revalidateOnFocus: false },
  );
  const { mutate } = resource;

  /**
   * Both choices are a write to Kazusa's own state, not `openclaw.json`, so
   * they show at once and roll back if the Gateway refuses. A world change
   * moves every character that inherits it, so their cached reads refetch.
   * Returns whether it took.
   */
  const write = useCallback(
    async (
      optimistic: (data: ModelsResponse) => ModelsResponse,
      save: () => Promise<Partial<ModelsResponse>>,
      failure: string,
    ): Promise<boolean> => {
      if (!canManage) return false;
      try {
        await mutate(
          async (data) => {
            const saved = await save();
            return data && { ...optimistic(data), ...saved };
          },
          {
            optimisticData: (data) => optimistic(data ?? EMPTY),
            rollbackOnError: true,
            populateCache: true,
            revalidate: false,
          },
        );
        if (agentId === undefined) void mutateMatching(followsWorldKey);
        return true;
      } catch (error) {
        toast.error(failure, { description: describe(error) });
        return false;
      }
    },
    [agentId, canManage, mutate, mutateMatching],
  );

  /** `null` clears this scope's choice (a character follows the world again). */
  const select = useCallback(
    (ref: string | null) =>
      write(
        (data) => ({
          ...data,
          ...(ref ? { current: ref } : {}),
          ...(agentId
            ? { overrides: { ...data.overrides, model: ref ?? undefined } }
            : {}),
        }),
        async () => {
          const { current } = await selectModel(ref, { agentId });
          return { current };
        },
        t("switchError"),
      ),
    [agentId, t, write],
  );

  const setThinking = useCallback(
    (level: ThinkingLevel | null) =>
      write(
        (data) => ({
          ...data,
          // An agent that stops choosing inherits a level only the server knows.
          ...(level || !agentId ? { thinking: level ?? undefined } : {}),
          ...(agentId
            ? { overrides: { ...data.overrides, thinking: level ?? undefined } }
            : {}),
        }),
        async () => {
          const { thinking } = await selectThinking(level, { agentId });
          return { thinking };
        },
        t("reasoningError"),
      ),
    [agentId, t, write],
  );

  const refresh = useCallback(async () => {
    if (!canManage) return;
    setRefreshing(true);
    try {
      await mutate(fetchModels({ agentId, refresh: true }), {
        revalidate: false,
      });
      if (agentId === undefined) void mutateMatching(isAgentModelsKey);
    } catch (error) {
      toast.error(t("refreshError"), { description: describe(error) });
    } finally {
      setRefreshing(false);
    }
  }, [agentId, canManage, mutate, mutateMatching, t]);

  return {
    enabled,
    data: resource.data,
    error: resource.error,
    isLoading: resource.isLoading,
    refreshing,
    select,
    setThinking,
    refresh,
  };
}

/**
 * Whether a character has a model of its own to choose: a live agent. Players
 * and NPCs never take a model turn.
 */
export function useRunsOnModel(entity: { readonly id: string }): boolean {
  const { resolved } = useSources();
  const { canManage } = useAccess();
  const character = useCharacter(entity.id);
  return (
    canManage &&
    resolved.models === "live" &&
    resolved.characters === "live" &&
    character?.kind === "agent"
  );
}
