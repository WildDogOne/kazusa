"use client";

import { useCallback } from "react";
import useSWR, { useSWRConfig } from "swr";
import { toast } from "@/ui/toast";
import type {
  DecisionModelsResponse,
  EmbeddingModelsResponse,
  NightModelsResponse,
  PictureModelsResponse,
  VoiceModelsResponse,
  VoiceSettings,
  VoiceSettingsPayload,
} from "@kazusa/client";
import {
  DECISION_MODELS_KEY,
  EMBEDDING_MODELS_KEY,
  NIGHT_MODELS_KEY,
  PICTURE_MODELS_KEY,
  fetchDecisionModels,
  fetchEmbeddingModels,
  fetchNightModels,
  fetchPictureModels,
  selectDecisionModel,
  selectEmbeddingModel,
  selectNightModel,
  selectPictureModel,
} from "@/lib/source/models/http";
import {
  fetchVoiceModels,
  fetchVoiceSettings,
  saveVoiceSettings,
  selectVoiceModel,
  VOICE_CAST_KEY,
  VOICE_MODELS_KEY,
  VOICE_SETTINGS_KEY,
} from "@/lib/source/voice/http";
import { useAccess } from "@/hooks/use-access";
import { useSources } from "@/lib/source/provider";

function describe(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Matches any role's cached read, so a new key can refresh them all. */
export function isRoleModelsKey(key: unknown): boolean {
  return (
    Array.isArray(key) &&
    (key[0] === DECISION_MODELS_KEY ||
      key[0] === EMBEDDING_MODELS_KEY ||
      key[0] === PICTURE_MODELS_KEY ||
      key[0] === VOICE_MODELS_KEY)
  );
}

/**
 * One model role besides chat: its choices and the one in force. A pick waits
 * for the Gateway (it may refuse one without a key), then shows its answer.
 */
function useRole<T extends { readonly current?: string }>(
  key: string,
  fetcher: () => Promise<T>,
  selecter: (ref: string | null) => Promise<T>,
  failure: string,
) {
  const { resolved } = useSources();
  const { canManage } = useAccess();
  const enabled = canManage && resolved.models === "live";
  const resource = useSWR<T, Error>(
    enabled ? ([key] as const) : null,
    () => fetcher(),
    { revalidateOnFocus: false },
  );
  const { mutate } = resource;

  const select = useCallback(
    async (ref: string | null): Promise<boolean> => {
      if (!canManage) return false;
      try {
        await mutate(selecter(ref), { revalidate: false });
        return true;
      } catch (error) {
        toast.error(failure, { description: describe(error) });
        return false;
      }
    },
    [canManage, failure, mutate, selecter],
  );

  return {
    enabled,
    data: resource.data,
    error: resource.error,
    select,
    refresh: () => mutate(),
  };
}

/** The decision model: which judge decides what reaches a character. */
export function useDecisionModels() {
  return useRole<DecisionModelsResponse>(
    DECISION_MODELS_KEY,
    fetchDecisionModels,
    selectDecisionModel,
    "Couldn't change the decision model",
  );
}

/** The memory search model, and how much of the wikis it has covered. */
export function useEmbeddingModels() {
  return useRole<EmbeddingModelsResponse>(
    EMBEDDING_MODELS_KEY,
    fetchEmbeddingModels,
    selectEmbeddingModel,
    "Couldn't change the memory search model",
  );
}

/** The night model: who goes over the day and writes what characters remember. */
export function useNightModels() {
  return useRole<NightModelsResponse>(
    NIGHT_MODELS_KEY,
    fetchNightModels,
    selectNightModel,
    "Couldn't change the night model",
  );
}

/** The picture model: who describes the pictures people send. */
export function usePictureModels() {
  return useRole<PictureModelsResponse>(
    PICTURE_MODELS_KEY,
    fetchPictureModels,
    selectPictureModel,
    "Couldn't change the picture model",
  );
}

/** What speaks characters' lines aloud. */
export function useVoiceModels() {
  return useRole<VoiceModelsResponse>(
    VOICE_MODELS_KEY,
    fetchVoiceModels,
    selectVoiceModel,
    "Couldn't change the voice model",
  );
}

/** How lines are spoken: their language, and whether they're translated. */
export function useVoiceSettings() {
  const { resolved } = useSources();
  const { canManage } = useAccess();
  const enabled = canManage && resolved.models === "live";
  const resource = useSWR<VoiceSettings, Error>(
    enabled ? ([VOICE_SETTINGS_KEY] as const) : null,
    () => fetchVoiceSettings(),
    { revalidateOnFocus: false },
  );
  const { mutate } = resource;
  const { mutate: refresh } = useSWRConfig();
  const save = useCallback(
    async (patch: VoiceSettingsPayload): Promise<boolean> => {
      try {
        await mutate(saveVoiceSettings(patch), { revalidate: false });
        // Whether lines are said unasked comes with the cast.
        await refresh([VOICE_CAST_KEY]);
        return true;
      } catch (error) {
        toast.error("Couldn't change how lines are spoken", {
          description: describe(error),
        });
        return false;
      }
    },
    [mutate, refresh],
  );
  return { enabled, data: resource.data, error: resource.error, save };
}
