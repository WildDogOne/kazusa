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
import { useLocale, useTranslations } from "use-intl";
import { useVoiceModels, useVoiceSettings } from "@/hooks/use-model-roles";
import { useModels } from "@/hooks/use-models";
import { useProviderLabel, useProviders } from "@/hooks/use-providers";
import { andList } from "@/lib/format";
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

const cachedDisplayNames = new Map<string, Intl.DisplayNames>();

function languageName(code: string, locale: string): string {
  let display = cachedDisplayNames.get(locale);
  if (!display) {
    display = new Intl.DisplayNames([locale], { type: "language" });
    cachedDisplayNames.set(locale, display);
  }
  return display.of(code) ?? code;
}

/** Past this many, languages are counted rather than named. */
const MAX_NAMED = 5;
/** Offered when the model doesn't say what it speaks. */
const COMMON_LANGUAGES = ["en", "ja", "zh", "ko", "fr", "de", "es"];

export interface SpokenLanguagesFormatter {
  readonly one: (language: string) => string;
  readonly few: (languages: string) => string;
  readonly many: (count: number) => string;
}

/** "Japanese only", "Japanese and English": what the model says it speaks. */
export function spokenLanguages(
  option: VoiceModelOption,
  locale: string,
  format: SpokenLanguagesFormatter,
): string | undefined {
  const names = (option.languages ?? []).map((code) =>
    languageName(code, locale),
  );
  if (names.length === 0) return undefined;
  if (names.length === 1) return format.one(names[0]);
  if (names.length > MAX_NAMED) return format.many(names.length);
  return format.few(andList(names, locale));
}

export type SwitchWarningFormatter = (
  silent: number,
  total: number,
  name: string,
) => string;

/**
 * Who would fall silent on a switch to `ref`: only those with a voice from its
 * provider, or a recording it takes, are heard there.
 */
export function switchWarning(
  data: VoiceModelsResponse,
  option: VoiceModelOption,
  format: SwitchWarningFormatter,
): string | undefined {
  const voiced = data.voiced[option.ref] ?? 0;
  if (data.withVoice === 0 || voiced >= data.withVoice) return undefined;
  const silent = data.withVoice - voiced;
  return format(silent, data.withVoice, option.name);
}

export interface CapabilitiesLabels {
  readonly presets: string;
  readonly clone: string;
  readonly describe: string;
}

/** What a voice model takes as a voice: "Voices · Clones · Designs". */
export function capabilities(
  option: RoleModelOption,
  labels: CapabilitiesLabels,
): string | undefined {
  const voice = option as Partial<VoiceModelOption>;
  const taken = [
    voice.presets ? labels.presets : undefined,
    voice.clone ? labels.clone : undefined,
    voice.describe ? labels.describe : undefined,
  ].filter(Boolean);
  return taken.length ? taken.join(" · ") : undefined;
}

export interface HeardOnFormatter {
  readonly none: string;
  readonly count: (covered: number, total: number) => string;
}

/** How many of those with a voice the model in force voices. */
export function heardOn(
  covered: number,
  withVoice: number,
  format: HeardOnFormatter,
): string {
  if (withVoice === 0) return format.none;
  return format.count(covered, withVoice);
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
  const t = useTranslations("settingsPages.voice");
  const { data, error, select, options, picked } = useVoiceModel();
  const settings = useVoiceSettings();
  const chat = useModels();
  const [pending, setPending] = useState<VoiceModelOption | undefined>();

  const formatWarning: SwitchWarningFormatter = (silent, total, name) =>
    t("switchWarning", { silent, total, name });

  const choose = (ref: string) => {
    if (!data || ref === picked) return;
    const option = options.find((one) => one.ref === ref);
    if (option && switchWarning(data, option, formatWarning))
      setPending(option);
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

  const capabilityLabels: CapabilitiesLabels = {
    presets: t("capabilities.presets"),
    clone: t("capabilities.clone"),
    describe: t("capabilities.describe"),
  };

  return (
    <>
      <RoleRow
        title={t("modelRows.voiceTitle")}
        model={t("modelRows.voiceModelLabel")}
        description={t("modelRows.voiceDescription")}
        options={options}
        current={picked}
        loading={!data}
        error={error}
        onSelect={choose}
        none={{
          label: t("modelRows.voiceNoneLabel"),
          hint: t("modelRows.voiceNoneHint"),
        }}
        trailing={(option) => capabilities(option, capabilityLabels)}
        note={
          data?.problem ? (
            <p className="text-xs text-ui-danger">{data.problem}</p>
          ) : null
        }
      />
      <RoleRow
        title={t("modelRows.translationTitle")}
        model={t("modelRows.translationModelLabel")}
        description={t("modelRows.translationDescription")}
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
          label: t("modelRows.translationNoneLabel"),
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
          title={
            pending
              ? t("modelRows.switchTitle", { name: pending.name })
              : t("modelRows.switchTitleFallback")
          }
          description={
            pending && data
              ? (switchWarning(data, pending, formatWarning) ?? "")
              : ""
          }
          agentConfirm={
            pending
              ? t("modelRows.switchConfirm", { name: pending.name })
              : t("modelRows.switchConfirmFallback")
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
const WHEN_VALUES: readonly VoiceWhen[] = [
  "asked",
  "players",
  "anyone",
  "always",
];

/** The Select's value for lines spoken as written. */
const NOT_TRANSLATED = "none";

/** Languages a model says it speaks, those with a name, by name. */
export function translateOptions(
  codes: readonly string[],
  locale: string,
): { value: string; label: string }[] {
  return [...new Set(codes.length ? codes : COMMON_LANGUAGES)]
    .map((code) => {
      const raw = languageName(code, locale);
      const label =
        raw && raw !== code
          ? raw.charAt(0).toLocaleUpperCase(locale) + raw.slice(1)
          : raw;
      return { value: code, label };
    })
    .filter((option) => option.label !== option.value)
    .toSorted((a, b) => a.label.localeCompare(b.label, locale));
}

/**
 * Settings → Voice: what speaks lines and what translates them, picked under
 * Models, and the language lines are translated into.
 */
export function VoiceSettings() {
  const t = useTranslations("settingsPages.voice");
  const locale = useLocale();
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
      <SettingsPage title={t("title")}>
        <Unavailable requires={["models"]} title={t("unavailableTitle")} />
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

  const whenOptions = WHEN_VALUES.map((value) => ({
    value,
    label: t(`generationSection.when.${value}`),
  }));

  return (
    <SettingsPage title={t("title")} description={t("description")}>
      <SettingsSection
        title={t("modelsSection.title")}
        action={
          <Button
            tone="soft"
            size="sm"
            icon={<ArrowRightIcon aria-hidden />}
            onClick={() => openSettings("models")}
          >
            {t("modelsSection.change")}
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
            title={t("modelsSection.voiceRowTitle")}
            detail={
              pickedName
                ? `${model?.name ?? pickedName} · ${providerLabel(provider ?? "")}`
                : data
                  ? t("modelsSection.none")
                  : t("modelsSection.loading")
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
            title={t("modelsSection.translationRowTitle")}
            detail={
              settings.data?.translationModel
                ? (translatorName ?? settings.data.translationModel)
                : translatorName
                  ? t("modelsSection.worldChatModelWithName", {
                      name: translatorName,
                    })
                  : t("modelsSection.worldChatModel")
            }
          />
        </SettingsGroup>
        {data?.problem ? (
          <Callout tone="danger" title={t("modelsSection.nobodyHeardTitle")}>
            <p>{data.problem}</p>
            {provider === "speechcpp" && pickedName ? (
              <code className="mt-2 block rounded-lg bg-ui-ground px-3 py-2 font-mono text-xs text-ui-ink inset-ring inset-ring-ui-line">
                {startCommand(pickedName, speechCpp?.address)}
              </code>
            ) : null}
          </Callout>
        ) : model && data ? (
          <p className="text-xs text-ui-soft">
            {heardOn(covered, data.withVoice, {
              none: t("heardOn.none"),
              count: (heard, total) =>
                t("heardOn.count", { covered: heard, total }),
            })}
          </p>
        ) : null}
      </SettingsSection>

      <SettingsSection
        title={t("generationSection.title")}
        description={t("generationSection.description")}
      >
        <SelectField
          label={t("generationSection.makeVoicesLabel")}
          className="max-w-md"
          value={shownWhen}
          disabled={!settings.data}
          onValueChange={(next) => {
            setWhen(next);
            void settings.save({ when: next }).then(() => setWhen(undefined));
          }}
          options={whenOptions}
          description={
            shownWhen === "always"
              ? t("generationSection.whenAlwaysNote")
              : undefined
          }
        />
      </SettingsSection>

      <SettingsSection
        title={t("translationSection.title")}
        description={t("translationSection.description")}
      >
        <SelectField
          label={t("translationSection.targetLanguageLabel")}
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
            {
              value: NOT_TRANSLATED,
              label: t("translationSection.notTranslated"),
            },
            ...translateOptions(model?.languages ?? [], locale),
          ]}
        />
      </SettingsSection>
    </SettingsPage>
  );
}
