"use client";

import type {
  ContextOverrides,
  ContextSettings as ContextConfig,
  ContextSettingsResponse,
} from "@kazusa/client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";
import { clearThinkingLimitRequest, useUiStore } from "@/lib/state/ui-store";
import { Button } from "@/ui/button";
import { NumberField } from "@/ui/field";
import { SliderField } from "@/ui/slider";
import { SettingsSection } from "@/ui/settings";
import { SwitchRow } from "@/ui/switch";
import { toast } from "@/ui/toast";

export const CONTEXT_DOCS_URL =
  "https://github.com/f1yingbanana/kazusa/blob/main/.agents/skills/kazusa/references/context_engine.md#settings";

const numbers = new Intl.NumberFormat("en-US");

/** Reply-timing ranges whose min may not pass their max. */
const DELAY_RANGES = [
  ["withPlayerMinSeconds", "withPlayerMaxSeconds"],
  ["charactersOnlyMinSeconds", "charactersOnlyMaxSeconds"],
  ["textingMinSeconds", "textingMaxSeconds"],
] as const;

type SettingKey = keyof ContextConfig;
type UnitKey = "tokens" | "characters" | "places";

type ContextTranslations = ReturnType<
  typeof useTranslations<"settingsPages.context">
>;

function buildFormSchema(t: ContextTranslations) {
  const whole = (min: number, max: number, unitKey: UnitKey) => {
    return z
      .number({ error: t("validation.enterNumber") })
      .int({ error: t("validation.wholeNumber") })
      .min(min, {
        error: t("validation.atLeast", {
          min,
          unit: t(`units.${unitKey}`, { count: min }),
        }),
      })
      .max(max, {
        error: t("validation.atMost", {
          max,
          unit: t(`units.${unitKey}`, { count: max }),
        }),
      });
  };

  const maxContextSchema = whole(16_000, 10_000_000, "tokens");
  // Reply timing (this fork's own settings): English only, like their labels.
  const amount = (min: number, max: number, unit: string) =>
    z
      .number({ error: t("validation.enterNumber") })
      .min(min, { error: `At least ${numbers.format(min)}${unit}.` })
      .max(max, { error: `At most ${numbers.format(max)}${unit}.` });
  const delaySeconds = amount(0, 3600, " seconds");

  return z
    .object({
      contextUnlimited: z.boolean(),
      maxContextTokens: z.number().nullable(),
      onYourMindTokens: whole(0, 32_000, "tokens"),
      peopleLimit: whole(0, 200, "characters"),
      placesLimit: whole(0, 50, "places"),
      maxConcurrentBrains: whole(1, 200, "characters"),
      answerPlayersFirst: z.boolean(),
      withPlayerMinSeconds: delaySeconds,
      withPlayerMaxSeconds: delaySeconds,
      charactersOnlyMinSeconds: delaySeconds,
      charactersOnlyMaxSeconds: delaySeconds,
      textingMinSeconds: delaySeconds,
      textingMaxSeconds: delaySeconds,
      groupDelayPerCharacter: amount(0, 10, "×"),
      groupDelayMax: amount(1, 20, "×"),
      fatigueWithPlayerPerReply: amount(1, 10, "×"),
      fatigueWithPlayerMax: amount(1, 100, "×"),
    })
    .superRefine((values, ctx) => {
      for (const [min, max] of DELAY_RANGES) {
        if (values[min] > values[max]) {
          ctx.addIssue({
            code: "custom",
            path: [max],
            message: "At least the minimum.",
          });
        }
      }
      if (!values.contextUnlimited) {
        const check = maxContextSchema.safeParse(values.maxContextTokens);
        if (!check.success) {
          ctx.addIssue({
            code: "custom",
            path: ["maxContextTokens"],
            message:
              check.error.issues[0]?.message ?? t("validation.enterNumber"),
          });
        }
      }
    });
}

type FormValues = z.infer<ReturnType<typeof buildFormSchema>>;
type FieldName = keyof FormValues;
type SwitchName = "contextUnlimited" | "answerPlayersFirst";
type NumberName = Exclude<FieldName, SwitchName>;
/** Reply timing: set with sliders, not number fields. */
type TimingName =
  | "withPlayerMinSeconds"
  | "withPlayerMaxSeconds"
  | "charactersOnlyMinSeconds"
  | "charactersOnlyMaxSeconds"
  | "textingMinSeconds"
  | "textingMaxSeconds"
  | "groupDelayPerCharacter"
  | "groupDelayMax"
  | "fatigueWithPlayerPerReply"
  | "fatigueWithPlayerMax";
type PlainNumberName = Exclude<NumberName, TimingName>;
/** Reply-timing factors: one slider each, labelled from messages. */
type FactorName =
  | "groupDelayPerCharacter"
  | "groupDelayMax"
  | "fatigueWithPlayerPerReply"
  | "fatigueWithPlayerMax";
type DraftValues = {
  [K in FieldName]: K extends NumberName ? number | null : boolean;
};

const SETTING_OF: Record<FieldName, SettingKey> = {
  contextUnlimited: "maxContextTokens",
  maxContextTokens: "maxContextTokens",
  onYourMindTokens: "onYourMindTokens",
  peopleLimit: "peopleLimit",
  placesLimit: "placesLimit",
  maxConcurrentBrains: "maxConcurrentBrains",
  answerPlayersFirst: "answerPlayersFirst",
  withPlayerMinSeconds: "withPlayerMinSeconds",
  withPlayerMaxSeconds: "withPlayerMaxSeconds",
  charactersOnlyMinSeconds: "charactersOnlyMinSeconds",
  charactersOnlyMaxSeconds: "charactersOnlyMaxSeconds",
  textingMinSeconds: "textingMinSeconds",
  textingMaxSeconds: "textingMaxSeconds",
  groupDelayPerCharacter: "groupDelayPerCharacter",
  groupDelayMax: "groupDelayMax",
  fatigueWithPlayerPerReply: "fatigueWithPlayerPerReply",
  fatigueWithPlayerMax: "fatigueWithPlayerMax",
};

const NUMBERS: Record<
  PlainNumberName,
  {
    unitKey: UnitKey;
    min: number;
    max: number;
    step?: number;
  }
> = {
  maxContextTokens: {
    unitKey: "tokens",
    min: 16_000,
    max: 10_000_000,
    step: 1000,
  },
  onYourMindTokens: {
    unitKey: "tokens",
    min: 0,
    max: 32_000,
    step: 250,
  },
  peopleLimit: {
    unitKey: "characters",
    min: 0,
    max: 200,
  },
  placesLimit: {
    unitKey: "places",
    min: 0,
    max: 50,
  },
  maxConcurrentBrains: {
    unitKey: "characters",
    min: 1,
    max: 200,
  },
};

export function useContextSettingDisplay() {
  const t = useTranslations("settingsPages.context");
  return {
    labelOf: (key: SettingKey) => t(`fields.${key}.label`),
    describeOf: (key: SettingKey, value: ContextConfig[SettingKey]) =>
      describeSettingTranslated(t, key, value),
  };
}

function describeSettingTranslated(
  t: ContextTranslations,
  key: SettingKey,
  value: ContextConfig[SettingKey],
): string {
  switch (key) {
    case "peopleLimit":
      return t("describe.people", { count: Number(value) });
    case "placesLimit":
      return t("describe.places", { count: Number(value) });
    case "maxConcurrentBrains":
      return t("describe.atOnce", { count: Number(value) });
    case "answerPlayersFirst":
      return value ? t("describe.on") : t("describe.off");
    case "withPlayerMinSeconds":
    case "withPlayerMaxSeconds":
    case "charactersOnlyMinSeconds":
    case "charactersOnlyMaxSeconds":
    case "textingMinSeconds":
    case "textingMaxSeconds":
      return `${numbers.format(Number(value))} s`;
    case "groupDelayPerCharacter":
    case "groupDelayMax":
    case "fatigueWithPlayerPerReply":
    case "fatigueWithPlayerMax":
      return `${numbers.format(Number(value))}×`;
    case "maxContextTokens":
      if (value === "unlimited") return t("describe.unlimited");
      return t("describe.tokens", { count: Number(value) });
    default:
      return t("describe.tokens", { count: Number(value) });
  }
}

function valuesOf(settings: ContextConfig): FormValues {
  const maximum =
    settings.maxContextTokens === "unlimited"
      ? 64_000
      : settings.maxContextTokens;
  return {
    contextUnlimited: settings.maxContextTokens === "unlimited",
    maxContextTokens: maximum,
    onYourMindTokens: settings.onYourMindTokens,
    peopleLimit: settings.peopleLimit,
    placesLimit: settings.placesLimit,
    maxConcurrentBrains: settings.maxConcurrentBrains,
    answerPlayersFirst: settings.answerPlayersFirst,
    withPlayerMinSeconds: settings.withPlayerMinSeconds,
    withPlayerMaxSeconds: settings.withPlayerMaxSeconds,
    charactersOnlyMinSeconds: settings.charactersOnlyMinSeconds,
    charactersOnlyMaxSeconds: settings.charactersOnlyMaxSeconds,
    textingMinSeconds: settings.textingMinSeconds,
    textingMaxSeconds: settings.textingMaxSeconds,
    groupDelayPerCharacter: settings.groupDelayPerCharacter,
    groupDelayMax: settings.groupDelayMax,
    fatigueWithPlayerPerReply: settings.fatigueWithPlayerPerReply,
    fatigueWithPlayerMax: settings.fatigueWithPlayerMax,
  };
}

function settingsOf(values: FormValues): ContextConfig {
  return {
    maxContextTokens: values.contextUnlimited
      ? "unlimited"
      : (values.maxContextTokens ?? 64_000),
    onYourMindTokens: values.onYourMindTokens,
    peopleLimit: values.peopleLimit,
    placesLimit: values.placesLimit,
    maxConcurrentBrains: values.maxConcurrentBrains,
    answerPlayersFirst: values.answerPlayersFirst,
    withPlayerMinSeconds: values.withPlayerMinSeconds,
    withPlayerMaxSeconds: values.withPlayerMaxSeconds,
    charactersOnlyMinSeconds: values.charactersOnlyMinSeconds,
    charactersOnlyMaxSeconds: values.charactersOnlyMaxSeconds,
    textingMinSeconds: values.textingMinSeconds,
    textingMaxSeconds: values.textingMaxSeconds,
    groupDelayPerCharacter: values.groupDelayPerCharacter,
    groupDelayMax: values.groupDelayMax,
    fatigueWithPlayerPerReply: values.fatigueWithPlayerPerReply,
    fatigueWithPlayerMax: values.fatigueWithPlayerMax,
  };
}

type Own = Partial<Record<SettingKey, true>>;

interface Draft {
  readonly values: DraftValues;
  readonly own: Own;
}

function ownOf(overrides: ContextOverrides): Own {
  return Object.fromEntries(
    (Object.keys(overrides) as SettingKey[])
      .filter((key) => overrides[key] !== undefined)
      .map((key) => [key, true]),
  );
}

function sameDraft(a: Draft, b: Draft): boolean {
  const ownKeys = (own: Own) => Object.keys(own).sort().join();
  return (
    JSON.stringify(a.values) === JSON.stringify(b.values) &&
    ownKeys(a.own) === ownKeys(b.own)
  );
}

export interface ContextDraft {
  readonly values: DraftValues;
  readonly errors: Partial<Record<FieldName, string>>;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly character: boolean;
  readonly inherited: ContextConfig;
  readonly isOwn: (setting: SettingKey) => boolean;
  readonly update: <K extends FieldName>(
    name: K,
    value: DraftValues[K],
  ) => void;
  readonly followWorld: (setting: SettingKey) => void;
  readonly discard: () => void;
  readonly submit: (
    event: React.FormEvent<HTMLFormElement>,
  ) => Promise<boolean>;
}

/**
 * The world's settings keep only what differs from the built-in defaults; a
 * character's keep only the ones they own, and changing a field makes it
 * theirs.
 */
export function useContextDraft({
  data,
  characterName,
  onSave,
}: {
  data: ContextSettingsResponse;
  characterName?: string;
  onSave: (overrides: ContextOverrides) => Promise<boolean>;
}): ContextDraft {
  const t = useTranslations("settingsPages.context");
  const formSchema = useMemo(() => buildFormSchema(t), [t]);
  const character = characterName !== undefined;
  const saved = useMemo<Draft>(
    () => ({
      values: valuesOf(data.effective),
      own: character ? ownOf(data.overrides) : {},
    }),
    [data, character],
  );
  const [edited, setEdited] = useState<Draft | null>(null);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);

  const draft = edited ?? saved;
  const parsed = formSchema.safeParse(draft.values);
  const errors: Partial<Record<FieldName, string>> = {};
  if (tried && !parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as FieldName | undefined;
      if (key && !errors[key]) errors[key] = issue.message;
    }
  }

  return {
    values: draft.values,
    errors,
    dirty: !sameDraft(draft, saved),
    saving,
    character,
    inherited: data.inherited,
    isOwn: (setting) => draft.own[setting] === true,
    update: (name, value) => {
      setEdited((current) => {
        const base = current ?? saved;
        return {
          values: { ...base.values, [name]: value },
          own: character ? { ...base.own, [SETTING_OF[name]]: true } : base.own,
        };
      });
    },
    followWorld: (setting) => {
      const world = valuesOf(data.inherited);
      setEdited((current) => {
        const base = current ?? saved;
        const values = { ...base.values };
        for (const name of Object.keys(SETTING_OF) as FieldName[]) {
          if (SETTING_OF[name] === setting)
            Object.assign(values, { [name]: world[name] });
        }
        const own = { ...base.own };
        delete own[setting];
        return { values, own };
      });
    },
    discard: () => {
      setEdited(null);
      setTried(false);
    },
    submit: async (event) => {
      event.preventDefault();
      setTried(true);
      if (!parsed.success || saving) return false;
      const chosen = settingsOf(parsed.data);
      const keys = Object.keys(chosen) as SettingKey[];
      const overrides = Object.fromEntries(
        keys
          .filter((key) =>
            character
              ? draft.own[key] === true
              : chosen[key] !== data.inherited[key],
          )
          .map((key) => [key, chosen[key]]),
      ) as ContextOverrides;
      const submitted = edited;
      setSaving(true);
      try {
        if (!(await onSave(overrides))) return false;
        setEdited((current) => (current === submitted ? null : current));
        setTried(false);
        toast.success(
          character
            ? t("savedCharacterToast", { name: characterName })
            : t("savedWorldToast"),
        );
        return true;
      } finally {
        setSaving(false);
      }
    },
  };
}

function FollowWorld({
  draft,
  setting,
}: {
  draft: ContextDraft;
  setting: SettingKey;
}) {
  const t = useTranslations("settingsPages.context");
  if (!draft.character || !draft.isOwn(setting)) return null;
  return (
    <Button
      type="button"
      tone="link"
      size="sm"
      className="text-xs text-ui-soft hover:text-ui-ink"
      onClick={() => draft.followWorld(setting)}
    >
      {t("followWorld", {
        value: describeSettingTranslated(t, setting, draft.inherited[setting]),
      })}
    </Button>
  );
}

function NumberSetting({
  draft,
  name,
}: {
  draft: ContextDraft;
  name: PlainNumberName;
}) {
  const t = useTranslations("settingsPages.context");
  const setting = SETTING_OF[name];
  const spec = NUMBERS[name];
  return (
    <NumberField
      horizontal
      label={t(`fields.${name}.label`)}
      unit={t(`units.${spec.unitKey}`, { count: draft.values[name] ?? 0 })}
      min={spec.min}
      max={spec.max}
      step={spec.step}
      value={draft.values[name]}
      error={draft.errors[name]}
      muted={draft.character && !draft.isOwn(setting)}
      action={<FollowWorld draft={draft} setting={setting} />}
      onValueChange={(next) => {
        if (next !== draft.values[name]) draft.update(name, next);
      }}
      description={t(`fields.${name}.description`)}
    />
  );
}

const fmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/** A reply delay's shortest and longest, as one two-thumb slider. */
function DelayRange({
  draft,
  min,
  max,
  label,
  scale,
  description,
}: {
  draft: ContextDraft;
  min: TimingName;
  max: TimingName;
  label: string;
  /** The slider's end, in seconds; a saved value past it widens it. */
  scale: number;
  description: string;
}) {
  const t = useTranslations("settingsPages.context.replyTiming");
  const low = draft.values[min] ?? 0;
  const high = draft.values[max] ?? 0;
  return (
    <SliderField
      label={label}
      thumbLabels={[t("shortest"), t("longest")]}
      value={[low, high] as [number, number]}
      min={0}
      max={Math.max(scale, high)}
      shown={([a, b]) => `${fmt.format(a)}–${fmt.format(b)} s`}
      onValueChange={([a, b]) => {
        if (a !== low) draft.update(min, a);
        if (b !== high) draft.update(max, b);
      }}
      description={description}
      error={draft.errors[min] ?? draft.errors[max]}
    />
  );
}

/** A reply-timing factor, as a one-thumb slider. */
function FactorSetting({
  draft,
  name,
  min,
  scale,
  step,
  description,
}: {
  draft: ContextDraft;
  name: FactorName;
  min: number;
  /** The slider's end; a saved value past it widens it. */
  scale: number;
  step: number;
  description: string;
}) {
  const t = useTranslations("settingsPages.context");
  const value = draft.values[name] ?? min;
  return (
    <SliderField
      label={t(`fields.${name}.label`)}
      value={value}
      min={min}
      max={Math.max(scale, value)}
      step={step}
      shown={(v) => `${fmt.format(v)}×`}
      onValueChange={(v) => {
        if (v !== value) draft.update(name, v);
      }}
      description={description}
      error={draft.errors[name]}
    />
  );
}

function UnlimitedSetting({
  draft,
  name,
  label,
  hint,
}: {
  draft: ContextDraft;
  name: SwitchName;
  label: string;
  hint: string;
}) {
  const on = draft.values[name];
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="self-stretch">
        <SwitchRow
          label={label}
          hint={hint}
          checked={on}
          onCheckedChange={(checked) => draft.update(name, checked)}
        />
      </div>
      {on ? <FollowWorld draft={draft} setting={SETTING_OF[name]} /> : null}
    </div>
  );
}

export function ContextFields({ draft }: { draft: ContextDraft }) {
  const t = useTranslations("settingsPages.context");
  const requested = useUiStore((state) => state.thinkingLimitRequested);
  const thinkingLimit = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!requested || !thinkingLimit.current) return;
    thinkingLimit.current.scrollIntoView({ block: "center" });
    clearThinkingLimitRequest();
  }, [requested]);
  return (
    <>
      <SettingsSection
        title={t("sections.promptSize.title")}
        description={t("sections.promptSize.description")}
      >
        <div className="flex flex-col gap-4">
          <UnlimitedSetting
            draft={draft}
            name="contextUnlimited"
            label={t("fields.contextUnlimited.label")}
            hint={t("fields.contextUnlimited.hint")}
          />
          {draft.values.contextUnlimited ? null : (
            <NumberSetting draft={draft} name="maxContextTokens" />
          )}
        </div>
      </SettingsSection>

      <SettingsSection
        title={t("sections.longTermMemory.title")}
        description={t("sections.longTermMemory.description")}
      >
        <div className="flex flex-col gap-4">
          <NumberSetting draft={draft} name="onYourMindTokens" />
          <NumberSetting draft={draft} name="peopleLimit" />
          <NumberSetting draft={draft} name="placesLimit" />
        </div>
      </SettingsSection>

      {draft.character ? null : (
        <SettingsSection
          title={t("sections.modelRequests.title")}
          description={t("sections.modelRequests.description")}
        >
          <div className="flex flex-col gap-4">
            <div ref={thinkingLimit}>
              <NumberSetting draft={draft} name="maxConcurrentBrains" />
            </div>
            <SwitchRow
              label={t("fields.answerPlayersFirst.label")}
              hint={t("fields.answerPlayersFirst.hint")}
              checked={draft.values.answerPlayersFirst}
              onCheckedChange={(on) => draft.update("answerPlayersFirst", on)}
            />
          </div>
        </SettingsSection>
      )}

      {draft.character ? null : (
        <SettingsSection
          title={t("sections.replyTiming.title")}
          description={t("sections.replyTiming.description")}
        >
          <div className="flex flex-col gap-4">
            <DelayRange
              draft={draft}
              min="withPlayerMinSeconds"
              max="withPlayerMaxSeconds"
              label={t("replyTiming.ranges.withPlayer.label")}
              scale={60}
              description={t("replyTiming.ranges.withPlayer.description")}
            />
            <DelayRange
              draft={draft}
              min="charactersOnlyMinSeconds"
              max="charactersOnlyMaxSeconds"
              label={t("replyTiming.ranges.charactersOnly.label")}
              scale={120}
              description={t("replyTiming.ranges.charactersOnly.description")}
            />
            <DelayRange
              draft={draft}
              min="textingMinSeconds"
              max="textingMaxSeconds"
              label={t("replyTiming.ranges.texting.label")}
              scale={300}
              description={t("replyTiming.ranges.texting.description")}
            />
            <FactorSetting
              draft={draft}
              name="groupDelayPerCharacter"
              min={0}
              scale={2}
              step={0.1}
              description={t(
                "replyTiming.factors.groupDelayPerCharacter.description",
              )}
            />
            <FactorSetting
              draft={draft}
              name="groupDelayMax"
              min={1}
              scale={5}
              step={0.5}
              description={t("replyTiming.factors.groupDelayMax.description")}
            />
            <FactorSetting
              draft={draft}
              name="fatigueWithPlayerPerReply"
              min={1}
              scale={2}
              step={0.05}
              description={t(
                "replyTiming.factors.fatigueWithPlayerPerReply.description",
              )}
            />
            <FactorSetting
              draft={draft}
              name="fatigueWithPlayerMax"
              min={1}
              scale={5}
              step={0.5}
              description={t(
                "replyTiming.factors.fatigueWithPlayerMax.description",
              )}
            />
          </div>
        </SettingsSection>
      )}
    </>
  );
}
