"use client";

import type {
  ContextOverrides,
  ContextSettings as ContextConfig,
  ContextSettingsResponse,
} from "@kazusa/client";
import { useMemo, useState } from "react";
import { toast } from "@/ui/toast";
import { z } from "zod";
import { Button } from "@/ui/button";
import { NumberField } from "@/ui/field";
import { SettingsSection } from "@/ui/settings";
import { SwitchRow } from "@/ui/switch";

export const CONTEXT_DOCS_URL =
  "https://github.com/f1yingbanana/kazusa/blob/main/.agents/skills/kazusa/references/context_engine.md#settings";

const numbers = new Intl.NumberFormat("en-US");

type SettingKey = keyof ContextConfig;

const whole = (min: number, max: number, unit: string) =>
  z
    .number({ error: "Enter a number." })
    .int({ error: "Use a whole number." })
    .min(min, { error: `At least ${numbers.format(min)} ${unit}.` })
    .max(max, { error: `At most ${numbers.format(max)} ${unit}.` });

const maxContextSchema = whole(16_000, 10_000_000, "tokens");

const amount = (min: number, max: number, unit: string) =>
  z
    .number({ error: "Enter a number." })
    .min(min, { error: `At least ${numbers.format(min)}${unit}.` })
    .max(max, { error: `At most ${numbers.format(max)}${unit}.` });
const delaySeconds = amount(0, 3600, " seconds");

/** Reply-timing ranges whose min may not pass their max. */
const DELAY_RANGES = [
  ["withPlayerMinSeconds", "withPlayerMaxSeconds"],
  ["charactersOnlyMinSeconds", "charactersOnlyMaxSeconds"],
  ["textingMinSeconds", "textingMaxSeconds"],
] as const;

const FormSchema = z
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
          message: check.error.issues[0]?.message ?? "Enter a number.",
        });
      }
    }
  });

type FormValues = z.infer<typeof FormSchema>;
type FieldName = keyof FormValues;
type SwitchName = "contextUnlimited" | "answerPlayersFirst";
type NumberName = Exclude<FieldName, SwitchName>;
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

export const SETTING_LABELS: Record<SettingKey, string> = {
  maxContextTokens: "Maximum context",
  onYourMindTokens: "Wiki memories",
  peopleLimit: "Characters",
  placesLimit: "Places",
  maxConcurrentBrains: "Thinking at once",
  answerPlayersFirst: "Answer players first",
  withPlayerMinSeconds: "With a player: shortest",
  withPlayerMaxSeconds: "With a player: longest",
  charactersOnlyMinSeconds: "No player: shortest",
  charactersOnlyMaxSeconds: "No player: longest",
  textingMinSeconds: "Texting: shortest",
  textingMaxSeconds: "Texting: longest",
  groupDelayPerCharacter: "Per extra character",
  groupDelayMax: "Group slowdown at most",
  fatigueWithPlayerPerReply: "Per recent reply",
  fatigueWithPlayerMax: "Tiring at most",
};

const NUMBERS: Record<
  NumberName,
  {
    unit: string;
    min: number;
    max: number;
    step?: number;
    description: string;
  }
> = {
  maxContextTokens: {
    unit: "tokens",
    min: 16_000,
    max: 10_000_000,
    step: 1000,
    description: "Hard ceiling on tokens sent per prompt.",
  },
  onYourMindTokens: {
    unit: "tokens",
    min: 0,
    max: 32_000,
    step: 250,
    description:
      "Room reserved for relevant wiki notes about people, places, and things.",
  },
  peopleLimit: {
    unit: "characters",
    min: 0,
    max: 200,
    description: "Maximum familiar people listed each turn.",
  },
  placesLimit: {
    unit: "places",
    min: 0,
    max: 50,
    description: "Maximum familiar and nearby places listed each turn.",
  },
  maxConcurrentBrains: {
    unit: "characters",
    min: 1,
    max: 200,
    description:
      "Raising it lets waiting characters start now. Lowering it lets turns already running finish first.",
  },
  withPlayerMinSeconds: {
    unit: "seconds",
    min: 0,
    max: 3600,
    description: "In person, with you or another player in the conversation.",
  },
  withPlayerMaxSeconds: {
    unit: "seconds",
    min: 0,
    max: 3600,
    description: "Each reaction waits a random time between the two.",
  },
  charactersOnlyMinSeconds: {
    unit: "seconds",
    min: 0,
    max: 3600,
    description: "In person, with no player there.",
  },
  charactersOnlyMaxSeconds: {
    unit: "seconds",
    min: 0,
    max: 3600,
    description: "Slower here keeps characters-only talk from racing ahead.",
  },
  textingMinSeconds: {
    unit: "seconds",
    min: 0,
    max: 3600,
    description: "Texts. The least they wait; they may decide to take longer.",
  },
  textingMaxSeconds: {
    unit: "seconds",
    min: 0,
    max: 3600,
    description: "The upper end of that least wait.",
  },
  groupDelayPerCharacter: {
    unit: "×",
    min: 0,
    max: 10,
    step: 0.1,
    description:
      "Each character beyond two adds this much of the delay (0.5 = half). Players don't count.",
  },
  groupDelayMax: {
    unit: "×",
    min: 1,
    max: 20,
    step: 0.5,
    description: "The most a big group multiplies the delay by.",
  },
  fatigueWithPlayerPerReply: {
    unit: "×",
    min: 1,
    max: 10,
    step: 0.1,
    description:
      "With a player there, each recent reply of a character in that conversation multiplies their next delay by this.",
  },
  fatigueWithPlayerMax: {
    unit: "×",
    min: 1,
    max: 100,
    step: 0.5,
    description: "The most that tiring slows them down.",
  },
};

export function describeSetting(
  key: SettingKey,
  value: ContextConfig[SettingKey],
): string {
  switch (key) {
    case "peopleLimit":
      return `${value} people`;
    case "placesLimit":
      return `${value} places`;
    case "maxConcurrentBrains":
      return `${value} at once`;
    case "answerPlayersFirst":
      return value ? "On" : "Off";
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
      if (value === "unlimited") return "The model's whole window";
      return `${numbers.format(Number(value))} tokens`;
    default:
      return `${numbers.format(Number(value))} tokens`;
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
  const parsed = FormSchema.safeParse(draft.values);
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
            ? `Saved ${characterName}'s settings`
            : "Context settings saved",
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
  if (!draft.character || !draft.isOwn(setting)) return null;
  return (
    <Button
      type="button"
      tone="link"
      size="sm"
      className="text-xs text-ui-soft hover:text-ui-ink"
      onClick={() => draft.followWorld(setting)}
    >
      Use world default ({describeSetting(setting, draft.inherited[setting])})
    </Button>
  );
}

function NumberSetting({
  draft,
  name,
}: {
  draft: ContextDraft;
  name: NumberName;
}) {
  const setting = SETTING_OF[name];
  const spec = NUMBERS[name];
  return (
    <NumberField
      horizontal
      label={SETTING_LABELS[setting]}
      unit={spec.unit}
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
      description={spec.description}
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
  return (
    <>
      <SettingsSection
        title="Prompt size"
        description="Total tokens a character can send each turn. Recent activities, chats and every memory budget below fit inside this limit."
      >
        <div className="flex flex-col gap-4">
          <UnlimitedSetting
            draft={draft}
            name="contextUnlimited"
            label="Use the model's whole window"
            hint="Fill as much context as the selected model allows."
          />
          {draft.values.contextUnlimited ? null : (
            <NumberSetting draft={draft} name="maxContextTokens" />
          )}
        </div>
      </SettingsSection>

      <SettingsSection
        title="Long-term memory"
        description="Wiki facts brought to mind from who they're with, where they are, and what they're doing."
      >
        <div className="flex flex-col gap-4">
          <NumberSetting draft={draft} name="onYourMindTokens" />
          <NumberSetting draft={draft} name="peopleLimit" />
          <NumberSetting draft={draft} name="placesLimit" />
        </div>
      </SettingsSection>

      {draft.character ? null : (
        <SettingsSection
          title="Model requests"
          description="Each thinking character waits on one chat model request at a time, so this limits requests in flight. When every place is taken, characters wait in line, and what reaches them while they wait joins the turn they then take. Quick checks on whether to respond aren't counted."
        >
          <div className="flex flex-col gap-4">
            <NumberSetting draft={draft} name="maxConcurrentBrains" />
            <SwitchRow
              label={SETTING_LABELS.answerPlayersFirst}
              hint="Characters replying to you or another player get a head start in line, a longer one when it's one-to-one. Off, everyone goes in the order they asked. Those already in line keep their place."
              checked={draft.values.answerPlayersFirst}
              onCheckedChange={(on) => draft.update("answerPlayersFirst", on)}
            />
          </div>
        </SettingsSection>
      )}

      {draft.character ? null : (
        <SettingsSection
          title="Reply timing"
          description="How long an idle character takes to react to what they heard: a random time between the shortest and longest, then made longer by the size of the group and by how much they've already said there. Characters already busy, and wakes that need no judgment, aren't delayed. A change applies from the next reaction; replies already waiting keep their time."
        >
          <div className="flex flex-col gap-4">
            <NumberSetting draft={draft} name="withPlayerMinSeconds" />
            <NumberSetting draft={draft} name="withPlayerMaxSeconds" />
            <NumberSetting draft={draft} name="charactersOnlyMinSeconds" />
            <NumberSetting draft={draft} name="charactersOnlyMaxSeconds" />
            <NumberSetting draft={draft} name="textingMinSeconds" />
            <NumberSetting draft={draft} name="textingMaxSeconds" />
            <NumberSetting draft={draft} name="groupDelayPerCharacter" />
            <NumberSetting draft={draft} name="groupDelayMax" />
            <NumberSetting draft={draft} name="fatigueWithPlayerPerReply" />
            <NumberSetting draft={draft} name="fatigueWithPlayerMax" />
          </div>
        </SettingsSection>
      )}
    </>
  );
}
