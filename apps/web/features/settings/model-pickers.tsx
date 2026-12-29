"use client";

import {
  MODEL_OFF,
  ThinkingLevelSchema,
  type ModelOption,
  type RoleModelOption,
  type ThinkingLevel,
} from "@kazusa/client";
import {
  BrainIcon,
  CircleOffIcon,
  RefreshCwIcon,
  Undo2Icon,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useModels } from "@/hooks/use-models";
import { useProviderLabel } from "@/hooks/use-providers";
import { Button } from "@/ui/button";
import {
  CommandDialog,
  CommandGroup,
  CommandItem,
  CommandTrigger,
} from "@/ui/command";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
} from "@/ui/select";
import { Callout } from "@/ui/settings";
import {
  formatContext,
  modelName,
  refName,
  thinkingLabel,
} from "./model-labels";
import { ProviderMark } from "./provider-mark";

const INHERIT = "__inherit";

type ThinkingKey =
  | "off"
  | "on"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "adaptive"
  | "max";

const THINKING_KEYS = new Set<string>([
  "off",
  "on",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "adaptive",
  "max",
]);

function groupByProvider<T extends { readonly provider: string }>(
  items: readonly T[],
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(item.provider);
    if (group) group.push(item);
    else groups.set(item.provider, [item]);
  }
  return groups;
}

export function ModelPicker({
  agentId,
  label,
  className,
  ownDefault,
}: {
  agentId?: string;
  label?: string;
  className?: string;
  /**
   * Names the agent's own default, which it runs unpicked instead of the
   * world's model (the console's), as the reset's label.
   */
  ownDefault?: string;
}) {
  const t = useTranslations("settingsPages.models");
  const resolvedLabel = label ?? t("picker.defaultChatModelLabel");
  const { data, error, isLoading, refreshing, select, refresh } =
    useModels(agentId);
  const world = useModels();
  const providerLabel = useProviderLabel();
  const [open, setOpen] = useState(false);

  const models = data?.models ?? (agentId ? (world.data?.models ?? []) : []);
  const byProvider = useMemo(() => groupByProvider(models), [models]);
  const current = models.find((model) => model.ref === data?.current);
  const statusOf = new Map(
    (data?.providers ?? world.data?.providers ?? []).map((entry) => [
      entry.provider,
      entry.status,
    ]),
  );
  const own = agentId === undefined || data?.overrides?.model !== undefined;
  const canReset = own || !data;

  const inherit =
    agentId !== undefined
      ? ownDefault
        ? data?.configured && {
            label: ownDefault,
            target: refName(models, data.configured),
            checked: !own,
          }
        : world.data?.current && {
            label: t("picker.worldDefault"),
            target: refName(world.data.models, world.data.current),
            checked: Boolean(data) && !own,
          }
      : data?.configured &&
        data.configured !== data.current && {
          label: t("picker.openClawDefault"),
          target: refName(models, data.configured),
          checked: false,
        };

  const choose = (ref: string | null) => {
    setOpen(false);
    if (ref === null ? canReset : ref !== data?.current || !own)
      void select(ref);
  };

  const unavailable = Boolean(
    error && !data && (!agentId || !world.data?.models?.length),
  );

  return (
    <>
      <CommandTrigger
        label={resolvedLabel}
        pending={isLoading && !data}
        disabled={unavailable}
        onClick={() => setOpen(true)}
        className={className}
        icon={
          current ? <ProviderMark provider={current.provider} /> : undefined
        }
        hint={current ? providerLabel(current.provider) : undefined}
      >
        {unavailable
          ? t("picker.unavailable")
          : current
            ? modelName(current)
            : data?.current
              ? t("picker.unreachable", { name: refName(models, data.current) })
              : isLoading
                ? t("picker.loading")
                : t("picker.noModel")}
      </CommandTrigger>

      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        title={
          agentId
            ? t("picker.dialogTitleCharacter")
            : t("picker.dialogTitleWorld")
        }
        label={t("picker.searchChatModels")}
        placeholder={t("picker.searchPlaceholder")}
        empty={t("picker.empty")}
        start={own && current?.available ? current.ref : undefined}
        footer={
          <Button
            type="button"
            tone="ghost"
            size="sm"
            pending={refreshing}
            icon={<RefreshCwIcon aria-hidden />}
            onClick={() => void refresh()}
            className="w-full justify-start"
          >
            {t("picker.refreshCatalog")}
          </Button>
        }
      >
        {inherit ? (
          <CommandGroup label={t("picker.defaultGroup")}>
            <CommandItem
              value={INHERIT}
              label={inherit.label}
              keywords={[
                "default",
                "inherit",
                "reset",
                inherit.label,
                inherit.target,
              ]}
              hint={inherit.target}
              checked={inherit.checked}
              icon={<Undo2Icon aria-hidden />}
              onSelect={() => choose(null)}
            >
              {inherit.label}
            </CommandItem>
          </CommandGroup>
        ) : null}

        {[...byProvider].map(([provider, group]) => {
          const status = statusOf.get(provider);
          const heading =
            status && status !== "ready"
              ? t("picker.providerHeadingWithStatus", {
                  provider: providerLabel(provider),
                  status: t(`status.providerLower.${status}`),
                })
              : providerLabel(provider);
          return (
            <CommandGroup key={provider} label={heading}>
              {group.map((model) => (
                <CommandItem
                  key={model.ref}
                  value={model.ref}
                  label={modelName(model)}
                  keywords={[
                    model.name,
                    model.alias ?? "",
                    model.ref,
                    providerLabel(model.provider),
                  ]}
                  disabled={!model.available}
                  checked={own && model.ref === data?.current}
                  icon={
                    <ProviderMark
                      provider={model.provider}
                      className="text-ui-soft"
                    />
                  }
                  trailing={
                    !model.available && model.unavailableReason ? (
                      <span className="text-xs text-ui-soft">
                        {t(`status.unavailable.${model.unavailableReason}`)}
                      </span>
                    ) : model.contextWindow ? (
                      <span className="font-[ui-monospace,monospace] text-xs text-ui-soft tabular-nums">
                        {formatContext(model.contextWindow)}
                      </span>
                    ) : null
                  }
                  onSelect={() => choose(model.ref)}
                >
                  {modelName(model)}
                </CommandItem>
              ))}
            </CommandGroup>
          );
        })}
      </CommandDialog>
    </>
  );
}

export function ThinkingPicker({
  agentId,
  label,
  className,
}: {
  agentId?: string;
  label?: string;
  className?: string;
}) {
  const t = useTranslations("settingsPages.models");
  const resolvedLabel = label ?? t("picker.defaultReasoningLabel");
  const { data, setThinking } = useModels(agentId);
  const world = useModels();
  const model = data?.models.find((option) => option.ref === data.current);
  if (!model || model.thinkingLevels.length < 2) return null;

  const translateThinking = (
    m: ModelOption,
    level: ThinkingLevel | undefined,
  ): string | undefined => {
    if (!level) return undefined;
    const raw =
      m.thinkingLevels.find((option) => option.id === level)?.label ?? level;
    const key = raw.toLowerCase();
    if (THINKING_KEYS.has(key)) return t(`thinking.${key as ThinkingKey}`);
    return thinkingLabel(m, level);
  };

  const effective = data?.thinking;
  const chosen = agentId === undefined ? effective : data?.overrides?.thinking;
  const modelDefault = translateThinking(model, model.thinkingDefault);
  const inherit =
    agentId === undefined
      ? { label: t("picker.modelDefault"), hint: modelDefault }
      : {
          label: t("picker.worldDefault"),
          hint: translateThinking(model, world.data?.thinking) ?? modelDefault,
        };

  const items = [
    ...model.thinkingLevels.map((option) => ({
      value: option.id,
      label: translateThinking(model, option.id) ?? option.id,
    })),
    {
      value: INHERIT,
      label: inherit.hint
        ? t("picker.inheritWithHint", {
            label: inherit.label,
            hint: inherit.hint,
          })
        : inherit.label,
    },
  ];

  return (
    <Select<string>
      items={items}
      value={chosen ?? INHERIT}
      onValueChange={(next) => {
        if (!next) return;
        const level = ThinkingLevelSchema.safeParse(next).data ?? null;
        if (level !== (chosen ?? null)) void setThinking(level);
      }}
    >
      <SelectTrigger aria-label={resolvedLabel} className={className}>
        <span className="flex min-w-0 items-center gap-2">
          <BrainIcon aria-hidden className="size-4 shrink-0 text-ui-soft" />
          <span className="shrink-0">
            {translateThinking(model, effective) ??
              modelDefault ??
              t("picker.defaultOption")}
          </span>
          {!chosen ? (
            <span className="min-w-0 truncate text-xs font-normal text-ui-soft">
              {inherit.label}
            </span>
          ) : null}
        </span>
      </SelectTrigger>
      <SelectContent>
        {model.thinkingLevels.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            {translateThinking(model, option.id)}
          </SelectItem>
        ))}
        <SelectSeparator />
        <SelectItem value={INHERIT}>
          <span className="flex items-baseline gap-2">
            <span>{inherit.label}</span>
            {inherit.hint ? (
              <span className="text-xs font-normal text-ui-soft">
                {inherit.hint}
              </span>
            ) : null}
          </span>
        </SelectItem>
      </SelectContent>
    </Select>
  );
}

export function RolePicker({
  title,
  options,
  current,
  loading,
  onSelect,
  className,
  none,
  trailing,
}: {
  title: string;
  options: readonly RoleModelOption[];
  current: string | undefined;
  loading: boolean;
  /** `MODEL_OFF` for `none`. */
  onSelect: (ref: string) => void;
  className?: string;
  /** The choice of no model, first: what it's called and what it means. */
  none?: { readonly label: string; readonly hint?: string };
  /** Said beside a model, after why it can't be picked. */
  trailing?: (option: RoleModelOption) => string | undefined;
}) {
  const t = useTranslations("settingsPages.models");
  const providerLabel = useProviderLabel();
  const [open, setOpen] = useState(false);
  const noteOf = (option: RoleModelOption) =>
    option.unavailableReason
      ? t(`status.unavailable.${option.unavailableReason}`)
      : trailing?.(option);

  const byProvider = useMemo(() => groupByProvider(options), [options]);

  const selected = options.find((option) => option.ref === current);

  return (
    <>
      <CommandTrigger
        label={title}
        pending={loading && options.length === 0}
        onClick={() => setOpen(true)}
        className={className}
        icon={
          selected ? <ProviderMark provider={selected.provider} /> : undefined
        }
        hint={selected ? providerLabel(selected.provider) : undefined}
      >
        {selected?.name ?? current ?? none?.label ?? t("picker.noneOption")}
      </CommandTrigger>

      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        title={title}
        label={t("picker.searchRoleModels", { title })}
        placeholder={t("picker.searchPlaceholder")}
        empty={t("picker.empty")}
        start={selected?.available ? selected.ref : undefined}
      >
        {none ? (
          <CommandGroup label={t("picker.noneGroup")}>
            <CommandItem
              value={MODEL_OFF}
              label={none.label}
              keywords={["none", "off", none.label]}
              hint={none.hint}
              checked={current === undefined}
              icon={<CircleOffIcon aria-hidden />}
              onSelect={() => {
                setOpen(false);
                // Also with nothing running: a key added later can't turn
                // the default on over it.
                onSelect(MODEL_OFF);
              }}
            >
              {none.label}
            </CommandItem>
          </CommandGroup>
        ) : null}
        {[...byProvider].map(([provider, group]) => (
          <CommandGroup key={provider} label={providerLabel(provider)}>
            {group.map((option) => (
              <CommandItem
                key={option.ref}
                value={option.ref}
                label={option.name}
                keywords={[option.name, option.ref, providerLabel(provider)]}
                disabled={!option.available}
                checked={option.ref === current}
                icon={
                  <ProviderMark
                    provider={option.provider}
                    className="text-ui-soft"
                  />
                }
                trailing={
                  noteOf(option) ? (
                    <span className="text-xs text-ui-soft">
                      {noteOf(option)}
                    </span>
                  ) : null
                }
                onSelect={() => {
                  setOpen(false);
                  if (option.ref !== current) onSelect(option.ref);
                }}
              >
                {option.name}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandDialog>
    </>
  );
}

/**
 * One model setting in a SettingsGroup: what it's for on the left, its pickers
 * on the right, and under them what's wrong or worth knowing.
 */
export function ModelRow({
  title,
  description,
  note,
  children,
}: {
  title: string;
  description: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:pt-0.5">
        <span className="text-sm font-bold text-ui-ink">{title}</span>
        <span className="text-xs leading-normal text-pretty text-ui-soft">
          {description}
        </span>
      </div>
      <div className="flex flex-col gap-2 sm:w-72 sm:shrink-0">
        {children}
        {note}
      </div>
    </li>
  );
}

/** A model role besides chat, as a row: its name, what it does, its picker. */
export function RoleRow({
  title,
  model,
  description,
  options,
  current,
  loading,
  error,
  onSelect,
  note,
  none,
  trailing,
}: {
  title: string;
  /** What its picker is called: "Decision model". */
  model: string;
  description: string;
  options: readonly RoleModelOption[];
  current: string | undefined;
  loading: boolean;
  error?: Error;
  onSelect: (ref: string) => void;
  note?: ReactNode;
  none?: { readonly label: string; readonly hint?: string };
  trailing?: (option: RoleModelOption) => string | undefined;
}) {
  return (
    <ModelRow title={title} description={description} note={note}>
      {error && loading ? (
        <Callout tone="danger">{error.message}</Callout>
      ) : (
        <RolePicker
          title={model}
          options={options}
          current={current}
          loading={loading}
          onSelect={onSelect}
          none={none}
          trailing={trailing}
        />
      )}
    </ModelRow>
  );
}
