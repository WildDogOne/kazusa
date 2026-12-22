"use client";

import { useMemo } from "react";
import {
  useDecisionModels,
  useEmbeddingModels,
  usePictureModels,
  useVoiceModels,
  useVoiceSettings,
} from "@/hooks/use-model-roles";
import { useModels } from "@/hooks/use-models";
import { useSources } from "@/lib/source/provider";

/** What each model in force is for, in the page's order. */
export type Uses = readonly (readonly [use: string, ref: string | undefined])[];

/** `["characters", "decisions"]` by provider id, from the models in force. */
export function usesByProvider(uses: Uses): ReadonlyMap<string, string[]> {
  const byProvider = new Map<string, string[]>();
  for (const [use, ref] of uses) {
    const provider = ref?.slice(0, ref.indexOf("/"));
    if (!provider) continue;
    const known = byProvider.get(provider);
    if (known) known.push(use);
    else byProvider.set(provider, [use]);
  }
  return byProvider;
}

const list = new Intl.ListFormat("en", { type: "conjunction" });

/** "Runs characters, console and decisions". */
export function runsLine(uses: readonly string[] | undefined): string {
  return uses?.length ? `Runs ${list.format(uses)}` : "Not used yet";
}

/** What removing a provider does, naming what it runs. */
export function removalNote(
  uses: readonly string[] | undefined,
  own: boolean,
): string {
  return [
    uses?.length
      ? `It runs ${list.format(uses)}, which will need another model. So will any character set to one of its models.`
      : "Any character set to one of its models will need another.",
    own ? "Its address and model list are forgotten." : undefined,
  ]
    .filter(Boolean)
    .join(" ");
}

export function useProviderUses(): ReadonlyMap<string, string[]> {
  const consoleAgent = useSources().world?.console?.agent;
  const chat = useModels().data?.current;
  const console = useModels(consoleAgent).data?.current;
  const decision = useDecisionModels().data?.current;
  const memory = useEmbeddingModels().data?.current;
  const picture = usePictureModels().data?.current;
  const voice = useVoiceModels().data?.current;
  const translation = useVoiceSettings().data?.translationModel;
  return useMemo(
    () =>
      usesByProvider([
        ["characters", chat],
        ["console", consoleAgent ? console : undefined],
        ["decisions", decision],
        ["memory search", memory],
        ["pictures", picture],
        ["voices", voice],
        ["translation", translation || undefined],
      ]),
    [
      chat,
      console,
      consoleAgent,
      decision,
      memory,
      picture,
      translation,
      voice,
    ],
  );
}
