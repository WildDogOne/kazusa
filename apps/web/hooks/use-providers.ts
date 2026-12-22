"use client";

import { useCallback } from "react";
import useSWR, { useSWRConfig } from "swr";
import type {
  CustomProviderPayload,
  ProviderKeyPayload,
  ProviderSummary,
  ProvidersResponse,
} from "@kazusa/client";
import {
  MODELS_KEY,
  PROVIDERS_KEY,
  fetchProviders,
  removeProviderKey,
  saveCustomProvider,
  saveProviderKey,
  setPauseOnProblem,
} from "@/lib/source/models/http";
import { useAccess } from "@/hooks/use-access";
import { useSources } from "@/lib/source/provider";
import { isRoleModelsKey } from "./use-model-roles";
import { followsWorldKey, useModels } from "./use-models";

function useProvidersResource() {
  const { resolved } = useSources();
  const { canManage } = useAccess();
  const enabled = canManage && resolved.models === "live";
  const resource = useSWR<ProvidersResponse, Error>(
    enabled ? ([PROVIDERS_KEY] as const) : null,
    () => fetchProviders(),
    { revalidateOnFocus: false },
  );
  return { enabled, resource, canManage };
}

/** The list with `summary` in it: a player's own goes when its key does. */
export function withProvider(
  providers: readonly ProviderSummary[],
  summary: ProviderSummary,
): ProviderSummary[] {
  if (summary.custom && summary.key === "none")
    return providers.filter((entry) => entry.id !== summary.id);
  if (!providers.some((entry) => entry.id === summary.id))
    return [summary, ...providers];
  return providers.map((entry) => (entry.id === summary.id ? summary : entry));
}

/**
 * Every provider the Gateway can use and where its key comes from. Saving or
 * removing a key changes which models exist, so the promise settles once the
 * new models are in. A save the provider fails rejects with the Gateway's
 * reason, and the Gateway has already put the key it had before back.
 */
export function useProviders() {
  const { enabled, resource, canManage } = useProvidersResource();
  const { refresh } = useModels();
  const { mutate: mutateMatching } = useSWRConfig();
  const { mutate } = resource;

  const settle = useCallback(
    async (
      write: Promise<ProviderSummary>,
      // A save has asked every provider again itself; a removal hasn't.
      refreshed: boolean,
    ): Promise<ProviderSummary> => {
      try {
        const summary = await write;
        await mutate(
          (data) =>
            data && {
              ...data,
              providers: withProvider(data.providers, summary),
            },
          { revalidate: false },
        );
        return summary;
      } finally {
        // A key decides which decision and memory search models can run too.
        await Promise.all([
          refreshed ? mutateMatching([MODELS_KEY, ""]) : refresh(),
          mutateMatching(isRoleModelsKey),
        ]);
        // Reading the world's models settles the starting one, so what runs it
        // unpicked is read after.
        await mutateMatching(followsWorldKey);
      }
    },
    [mutate, mutateMatching, refresh],
  );

  const saveKey = useCallback(
    (payload: ProviderKeyPayload) => {
      if (!canManage) {
        throw new Error("You do not have permission to manage provider keys.");
      }
      return settle(saveProviderKey(payload), true);
    },
    [canManage, settle],
  );

  const saveCustom = useCallback(
    (payload: CustomProviderPayload) => {
      if (!canManage) {
        throw new Error("You do not have permission to manage providers.");
      }
      return settle(saveCustomProvider(payload), true);
    },
    [canManage, settle],
  );

  const removeKey = useCallback(
    (provider: string) => {
      if (!canManage) {
        throw new Error("You do not have permission to manage provider keys.");
      }
      return settle(removeProviderKey(provider), false);
    },
    [canManage, settle],
  );

  const setPause = useCallback(
    async (enabled: boolean) => {
      if (!canManage) {
        throw new Error("You do not have permission to change this.");
      }
      const pauseOnProblem = await setPauseOnProblem(enabled);
      await mutate((data) => data && { ...data, pauseOnProblem }, {
        revalidate: false,
      });
    },
    [canManage, mutate],
  );

  return {
    enabled,
    data: resource.data,
    error: resource.error,
    saveKey,
    saveCustom,
    removeKey,
    setPause,
  };
}

/** A provider's name as the Gateway's catalog gives it, else its id. */
export function useProviderLabel(): (provider: string) => string {
  const { data } = useProvidersResource().resource;
  return useCallback(
    (provider: string) =>
      data?.providers.find((entry) => entry.id === provider)?.label ?? provider,
    [data],
  );
}

/** Whether provider names are in, so a label isn't a bare id for a moment. */
export function useProvidersLoaded(): boolean {
  const { enabled, resource } = useProvidersResource();
  return (
    !enabled || resource.data !== undefined || resource.error !== undefined
  );
}
