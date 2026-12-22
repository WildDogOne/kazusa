"use client";

import {
  MODEL_OFF,
  type RoleModelOption,
  type VoiceModelOption,
  type VoiceModelsResponse,
  type VoiceWhen,
} from "@kazusa/client";
import { ArrowRightIcon } from "lucide-react";
import { useState } from "react";
import { useSWRConfig } from "swr";
import { useModels } from "@/hooks/use-models";
import { useVoiceModels, useVoiceSettings } from "@/hooks/use-model-roles";
import { useProviderLabel, useProviders } from "@/hooks/use-providers";
import { VOICE_CAST_KEY } from "@/lib/source/voice/http";
import { Button } from "@/ui/button";
import { AlertDialog, AlertPanel } from "@/ui/dialog";
import { SelectField } from "@/ui/select";
import {
  Callout,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsSection,
} from "@/ui/settings";
import { modelName, refName } from "./model-labels";
import { RoleRow } from "./model-pickers";
import { ProviderMark } from "./provider-mark";
import { useOpenSettings } from "./search-params";
import { Unavailable } from "./unavailable";

const LANGUAGES = new Intl.DisplayNames(["en"], { type: "language" });
const languageName = (code: string) => LANGUAGES.of(code) ?? code;

/** Past this many, languages are counted rather than named. */
const MAX_NAMED = 5;
/** Offered when the model doesn't say what it speaks. */
const COMMON_LANGUAGES = ["en", "ja", "zh", "ko", "fr", "de", "es"];

/** "Japanese only", "Japanese and English": what the model says it speaks. */
export function spokenLanguages(option: VoiceModelOption): string | undefined {
  const names = (option.languages ?? []).map(languageName);
  if (names.length === 0) return undefined;
  if (names.length === 1) return `Speaks ${names[0]} only.`;
  if (names.length > MAX_NAMED) return `Speaks ${names.length} languages.`;
  return `Speaks ${names.slice(0, -1).join(", ")} and ${names.at(-1)}.`;
}

/**
 * Who would fall silent on a switch to `ref`: only those with a voice from its
 * provider, or a recording it takes, are heard there.
 */
export function switchWarning(
  data: VoiceModelsResponse,
  option: VoiceModelOption,
): string | undefined {
  const voiced = data.voiced[option.ref] ?? 0;
  if (data.withVoice === 0 || voiced >= data.withVoice) return undefined;
  const silent = data.withVoice - voiced;
  return `${silent} of ${data.withVoice} characters with a voice have none on ${option.name} and go silent. Their voices are kept for switching back.`;
}

/** What a voice model takes as a voice: "Voices · Clones · Designs". */
export function capabilities(option: RoleModelOption): string | undefined {
  const voice = option as Partial<VoiceModelOption>;
  const taken = [
    voice.presets ? "Voices" : undefined,
    voice.clone ? "Clones" : undefined,
    voice.describe ? "Designs" : undefined,
  ].filter(Boolean);
  return taken.length ? taken.join(" · ") : undefined;
}

/** How many of those with a voice the model in force voices. */
export function heardOn(covered: number, withVoice: number): string {
  if (withVoice === 0) return "No character has a voice yet.";
  return `${covered} of ${withVoice} characters with a voice are heard.`;
}

/** How to start speech.cpp again with the picked model, at its address. */
export function startCommand(model: string, address?: string): string {
  const url = address ? URL.parse(address) : null;
  const local =
    !url || ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  return [
    `speech serve ${model}`,
    url?.port ? `--port ${url.port}` : "",
    local || !url ? "" : `--host ${url.hostname}`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** The voice model's pick, and whether it can be heard right now. */
function useVoiceModel() {
  const { enabled, data, error, select: pick } = useVoiceModels();
  const { mutate } = useSWRConfig();
  // Who is heard follows the model, everywhere lines are shown.
  const select = async (ref: string) => {
    await pick(ref);
    await mutate([VOICE_CAST_KEY]);
  };
  const options = data?.options ?? [];
  const picked = data?.current ?? data?.picked;
  const model = options.find((option) => option.ref === picked);
  return { enabled, data, error, select, options, picked, model };
}

/**
 * The Models tab's voice rows: what speaks lines, and what translates them
 * first. How lines are spoken is the Voice tab's.
 */
export function VoiceModelRows() {
  const { data, error, select, options, picked } = useVoiceModel();
  const settings = useVoiceSettings();
  const chat = useModels();
  const [pending, setPending] = useState<VoiceModelOption | undefined>();

  const choose = (ref: string) => {
    if (!data || ref === picked) return;
    const option = options.find((one) => one.ref === ref);
    if (option && switchWarning(data, option)) setPending(option);
    else void select(ref);
  };

  const world = chat.data?.current;
  const translators: RoleModelOption[] = (chat.data?.models ?? []).map(
    (model) => ({
      ref: model.ref,
      provider: model.provider,
      name: modelName(model),
      available: model.available,
    }),
  );

  return (
    <>
      <RoleRow
        title="Voice"
        model="Voice model"
        description="Speaks lines aloud. Voices are kept per provider, so a switch can leave characters silent."
        options={options}
        current={picked}
        loading={!data}
        error={error}
        onSelect={choose}
        none={{ label: "None", hint: "Scenes are silent" }}
        trailing={capabilities}
        note={
          data?.problem ? (
            <p className="text-xs text-ui-danger">{data.problem}</p>
          ) : null
        }
      />
      <RoleRow
        title="Translation"
        model="Translation model"
        description="Translates lines before they are spoken, when Voice has a target language."
        options={translators}
        current={settings.data?.translationModel}
        loading={!settings.data || !chat.data}
        error={settings.error}
        onSelect={(ref) =>
          void settings.save({
            translationModel: ref === MODEL_OFF ? "" : ref,
          })
        }
        none={{
          label: "World chat model",
          ...(world && chat.data
            ? { hint: refName(chat.data.models, world) }
            : {}),
        }}
      />

      <AlertDialog
        open={pending !== undefined}
        onOpenChange={(open) => {
          if (!open) setPending(undefined);
        }}
      >
        <AlertPanel
          title={pending ? `Use ${pending.name} for voices?` : "Switch?"}
          description={
            pending && data ? (switchWarning(data, pending) ?? "") : ""
          }
          agentConfirm={
            pending
              ? `Switches the voice model to ${pending.name}`
              : "Switches the voice model"
          }
          onConfirm={() => {
            if (pending) void select(pending.ref);
            setPending(undefined);
          }}
        />
      </AlertDialog>
    </>
  );
}

/** Each widens the one before: who hears lines as they're said. */
const WHEN_OPTIONS: readonly { value: VoiceWhen; label: string }[] = [
  { value: "asked", label: "When a player presses play" },
  { value: "players", label: "As players watch" },
  { value: "anyone", label: "As anyone watches, visitors too" },
  { value: "always", label: "For every line, watched or not" },
];

/** What a level costs that its name doesn't say. */
const WHEN_NOTE: Partial<Record<VoiceWhen, string>> = {
  always: "Costs the most: lines are voiced even when nobody watches.",
};

/** The Select's value for lines spoken as written. */
const NOT_TRANSLATED = "none";

/** Languages a model says it speaks, those with a name, by name. */
export function translateOptions(
  codes: readonly string[],
): { value: string; label: string }[] {
  return [...new Set(codes.length ? codes : COMMON_LANGUAGES)]
    .map((code) => ({ value: code, label: languageName(code) }))
    .filter((option) => option.label !== option.value)
    .toSorted((a, b) => a.label.localeCompare(b.label));
}

/**
 * Settings → Voice: what speaks lines and what translates them, picked under
 * Models, and the language lines are translated into.
 */
export function VoiceSettings() {
  const { enabled, data, error, model, picked } = useVoiceModel();
  const settings = useVoiceSettings();
  const chat = useModels();
  const providers = useProviders();
  const providerLabel = useProviderLabel();
  const openSettings = useOpenSettings();
  const [language, setLanguage] = useState<string>();
  const [when, setWhen] = useState<VoiceWhen>();
  const shownWhen = when ?? settings.data?.when ?? "players";
  const shownLanguage = language ?? settings.data?.language ?? NOT_TRANSLATED;

  if (!enabled)
    return (
      <SettingsPage title="Voice">
        <Unavailable
          requires={["models"]}
          title="Voice settings need a live Gateway"
        />
      </SettingsPage>
    );

  const provider = picked?.slice(0, picked.indexOf("/"));
  const pickedName = picked?.slice(picked.indexOf("/") + 1);
  const speechCpp = providers.data?.providers.find(
    (entry) => entry.id === "speechcpp",
  );
  const translator = settings.data?.translationModel ?? chat.data?.current;
  const translatorName =
    translator && chat.data ? refName(chat.data.models, translator) : undefined;
  const covered = model ? (data?.voiced[model.ref] ?? 0) : 0;

  return (
    <SettingsPage
      title="Voice"
      description="Each character's voice is set on their Voice tab."
    >
      <SettingsSection
        title="Models"
        action={
          <Button
            tone="soft"
            size="sm"
            icon={<ArrowRightIcon aria-hidden />}
            onClick={() => openSettings("models")}
          >
            Change
          </Button>
        }
      >
        {error && !data ? (
          <Callout tone="danger">{error.message}</Callout>
        ) : null}
        <SettingsGroup className="max-w-md">
          <SettingsRow
            icon={
              provider ? (
                <ProviderMark provider={provider} className="text-ui-soft" />
              ) : undefined
            }
            title="Voice"
            detail={
              pickedName
                ? `${model?.name ?? pickedName} · ${providerLabel(provider ?? "")}`
                : data
                  ? "None"
                  : "Loading…"
            }
          />
          <SettingsRow
            icon={
              translator ? (
                <ProviderMark
                  provider={translator.slice(0, translator.indexOf("/"))}
                  className="text-ui-soft"
                />
              ) : undefined
            }
            title="Translation"
            detail={
              settings.data?.translationModel
                ? (translatorName ?? settings.data.translationModel)
                : translatorName
                  ? `World chat model · ${translatorName}`
                  : "World chat model"
            }
          />
        </SettingsGroup>
        {data?.problem ? (
          <Callout tone="danger" title="Nobody is heard right now">
            <p>{data.problem}</p>
            {provider === "speechcpp" && pickedName ? (
              <code className="mt-2 block rounded-lg bg-ui-ground px-3 py-2 font-mono text-xs text-ui-ink inset-ring inset-ring-ui-line">
                {startCommand(pickedName, speechCpp?.address)}
              </code>
            ) : null}
          </Callout>
        ) : model && data ? (
          <p className="text-xs text-ui-soft">
            {heardOn(covered, data.withVoice)}
          </p>
        ) : null}
      </SettingsSection>

      <SettingsSection
        title="Generation"
        description="Each line is voiced once and kept; replays are free."
      >
        <SelectField
          label="Make voices"
          className="max-w-md"
          value={shownWhen}
          disabled={!settings.data}
          onValueChange={(next) => {
            setWhen(next);
            void settings.save({ when: next }).then(() => setWhen(undefined));
          }}
          options={WHEN_OPTIONS}
          description={WHEN_NOTE[shownWhen]}
        />
      </SettingsSection>

      <SettingsSection
        title="Translation"
        description="Uses an additional LLM call to translate written text into the target language before generating voice."
      >
        <SelectField
          label="Target language"
          className="max-w-md"
          value={shownLanguage}
          disabled={!settings.data}
          onValueChange={(next) => {
            setLanguage(next);
            void settings
              .save({ language: next === NOT_TRANSLATED ? "" : next })
              .then(() => setLanguage(undefined));
          }}
          options={[
            { value: NOT_TRANSLATED, label: "Not translated" },
            ...translateOptions(model?.languages ?? []),
          ]}
        />
      </SettingsSection>
    </SettingsPage>
  );
}
