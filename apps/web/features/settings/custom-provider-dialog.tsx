"use client";

import {
  CUSTOM_MODELS_MAX,
  customModel,
  type CustomModel,
  type CustomModelsPayload,
  type CustomModelsResponse,
  type CustomProviderPayload,
  type ProviderSummary,
} from "@kazusa/client";
import { ChevronDownIcon, SearchIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";
import { Button, IconButton } from "@/ui/button";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/ui/collapsible";
import { AddPicker } from "@/ui/combobox";
import { Dialog, DialogFoot, DialogPanel } from "@/ui/dialog";
import { NumberField, PasswordField, TextField } from "@/ui/field";
import { Note } from "@/ui/note";
import { SelectField } from "@/ui/select";
import { SwitchRow } from "@/ui/switch";
import { failureText, formatContext } from "./model-labels";

const USE_VALUES: readonly CustomModel["use"][] = [
  "chat",
  "memory",
  "decision",
];

const DEFAULT_CUSTOM_ADDRESS = "http://localhost:8000/v1";

/** A server with this many models or fewer has them all added at once. */
const ADD_ALL_UP_TO = 12;

const NAME_MAX = 60;

/** `http://127.0.0.1:8000/v1` → `127.0.0.1:8000`, to name a server by. */
export function hostOf(address: string): string {
  return address
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/[/?#].*$/, "")
    .slice(0, NAME_MAX);
}

export interface ModelFactsLabels {
  readonly seesPictures: string;
  readonly reasons: string;
}

/** What a model's closed row says of it, past its name. */
export function modelFacts(
  model: CustomModel,
  labels: ModelFactsLabels,
): string {
  return [
    model.name === model.id ? undefined : model.id,
    model.contextWindow ? formatContext(model.contextWindow) : undefined,
    model.pictures ? labels.seesPictures : undefined,
    model.reasoning ? labels.reasons : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Kept out of the component so it runs once, as the details open. */
const reveal = (details: HTMLElement | null) =>
  details?.scrollIntoView({ block: "nearest" });

function ModelRow({
  model,
  disabled,
  onChange,
  onRemove,
}: {
  model: CustomModel;
  disabled: boolean;
  onChange: (model: CustomModel) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("settingsPages.providers.customDialog");
  const uses = USE_VALUES.map((value) => ({
    value,
    label: t(`use.${value}`),
  }));
  const facts = modelFacts(model, {
    seesPictures: t("factsSeesPictures"),
    reasons: t("factsReasons"),
  });
  return (
    <li>
      <Collapsible className="flex flex-col">
        <div className="flex items-center gap-1 ps-1 pe-2">
          <CollapsibleTrigger
            aria-label={t("detailsAriaLabel", { id: model.id })}
            className="group flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2.5 py-2 text-start outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ui-primary"
          >
            <ChevronDownIcon
              aria-hidden
              className="size-4 shrink-0 -rotate-90 text-ui-soft transition-transform duration-200 group-aria-expanded:rotate-0 motion-reduce:transition-none"
            />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm font-bold text-ui-ink group-hover:text-ui-primary">
                {model.name}
              </span>
              {facts ? (
                <span className="truncate text-xs text-ui-soft">{facts}</span>
              ) : null}
            </span>
            <span className="shrink-0 text-xs font-semibold text-ui-soft">
              {t(`use.${model.use}`)}
            </span>
          </CollapsibleTrigger>
          <IconButton
            type="button"
            label={t("removeAriaLabel", { id: model.id })}
            size="sm"
            disabled={disabled}
            onClick={onRemove}
          >
            <XIcon aria-hidden />
          </IconButton>
        </div>
        <CollapsiblePanel
          ref={reveal}
          className="flex flex-col gap-3 px-4 pt-1 pb-4"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              label={t("modelNameLabel")}
              value={model.name}
              maxLength={100}
              disabled={disabled}
              onChange={(event) =>
                onChange({ ...model, name: event.target.value })
              }
            />
            <SelectField
              label={t("usedForLabel")}
              value={model.use}
              options={uses}
              disabled={disabled}
              onValueChange={(use) => onChange({ ...model, use })}
            />
          </div>
          {model.use === "chat" ? (
            <>
              <NumberField
                label={t("contextLengthLabel")}
                description={t("contextLengthDescription")}
                unit={t("tokensUnit")}
                value={model.contextWindow ?? null}
                min={1}
                step={1024}
                disabled={disabled}
                onValueChange={(next) => {
                  const { contextWindow: _old, ...rest } = model;
                  onChange(next ? { ...rest, contextWindow: next } : rest);
                }}
              />
              <SwitchRow
                label={t("seesPictures")}
                checked={model.pictures === true}
                disabled={disabled}
                onCheckedChange={(pictures) => onChange({ ...model, pictures })}
              />
              <SwitchRow
                label={t("reasonsLabel")}
                hint={t("reasonsHint")}
                checked={model.reasoning === true}
                disabled={disabled}
                onCheckedChange={(reasoning) =>
                  onChange({ ...model, reasoning })
                }
              />
            </>
          ) : null}
        </CollapsiblePanel>
      </Collapsible>
    </li>
  );
}

function CustomProviderForm({
  provider,
  saving,
  onLookUp,
  onSave,
  onClose,
}: {
  provider: ProviderSummary | undefined;
  saving: boolean;
  onLookUp: (payload: CustomModelsPayload) => Promise<CustomModelsResponse>;
  onSave: (payload: CustomProviderPayload) => Promise<unknown>;
  onClose: () => void;
}) {
  const t = useTranslations("settingsPages.providers.customDialog");
  const ui = useTranslations("ui");
  const modelsId = useId();
  const [label, setLabel] = useState(provider?.label ?? "");
  const [address, setAddress] = useState(provider?.address ?? "");
  const [key, setKey] = useState("");
  const [models, setModels] = useState<readonly CustomModel[]>(
    provider?.custom?.models ?? [],
  );
  const [found, setFound] = useState<CustomModelsResponse>();
  const [looking, setLooking] = useState(false);
  const busy = looking || saving;
  const [error, setError] = useState<string>();

  const keyed = provider?.custom?.keyed === true;
  const target = {
    ...(provider ? { provider: provider.id } : {}),
    address: address.trim(),
    ...(key.trim() ? { key: key.trim() } : {}),
  };
  const added = new Set(models.map((model) => model.id));
  const more = (found?.models ?? []).filter((model) => !added.has(model.id));
  const room = CUSTOM_MODELS_MAX - models.length;
  const unnamed = models.some((model) => !model.name.trim());
  const ready = Boolean(target.address) && models.length > 0 && !unnamed;

  async function lookUp() {
    if (!target.address || busy) return;
    setLooking(true);
    setError(undefined);
    try {
      const answer = await onLookUp(target);
      setFound(answer);
      setAddress(answer.address);
      setLabel((current) => current || hostOf(answer.address));
      if (answer.models.length <= ADD_ALL_UP_TO)
        setModels((all) => (all.length ? all : answer.models));
    } catch (failure) {
      setFound(undefined);
      setError(failureText(failure));
    } finally {
      setLooking(false);
    }
  }

  async function save() {
    setError(undefined);
    try {
      await onSave({
        ...target,
        label: label.trim() || hostOf(target.address),
        models: models.map((model) => ({ ...model, name: model.name.trim() })),
      });
      onClose();
    } catch (failure) {
      setError(failureText(failure));
    }
  }

  const edited = () => {
    setFound(undefined);
    setError(undefined);
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (ready) void save();
        else void lookUp();
      }}
    >
      <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1 py-0.5">
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label={t("addressLabel")}
            className="sm:col-span-2"
            description={t("addressDescription")}
            mono
            autoFocus={!provider}
            placeholder={DEFAULT_CUSTOM_ADDRESS}
            value={address}
            disabled={busy}
            onChange={(event) => {
              setAddress(event.target.value);
              edited();
            }}
          />
          <PasswordField
            label={t("apiKeyLabel")}
            placeholder={
              keyed ? t("keepKeyPlaceholder") : t("optionalPlaceholder")
            }
            value={key}
            disabled={busy}
            onValueChange={(next) => {
              setKey(next);
              edited();
            }}
          />
          <TextField
            label={t("nameLabel")}
            placeholder={t("namePlaceholder")}
            maxLength={NAME_MAX}
            value={label}
            disabled={busy}
            onChange={(event) => setLabel(event.target.value)}
          />
        </div>

        <section aria-labelledby={modelsId} className="flex flex-col gap-2.5">
          <div className="flex min-h-8 items-center justify-between gap-2">
            <h3 id={modelsId} className="text-sm font-bold text-ui-ink">
              {t("modelsHeading")}
            </h3>
            <Button
              // Enter presses a form's first submit button, and only if enabled.
              type={ready ? "button" : "submit"}
              tone={models.length ? "ghost" : "soft"}
              size="sm"
              icon={<SearchIcon aria-hidden />}
              pending={looking}
              disabled={!target.address || saving}
              onClick={ready ? () => void lookUp() : undefined}
            >
              {t("findModels")}
            </Button>
          </div>
          {models.length ? (
            <ul className="flex flex-col divide-y divide-ui-line rounded-2xl bg-ui-ground inset-ring inset-ring-ui-line">
              {models.map((model) => (
                <ModelRow
                  key={model.id}
                  model={model}
                  disabled={saving}
                  onChange={(next) =>
                    setModels((all) =>
                      all.map((one) => (one.id === next.id ? next : one)),
                    )
                  }
                  onRemove={() =>
                    setModels((all) => all.filter((one) => one.id !== model.id))
                  }
                />
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <AddPicker
              label={t("addModelLabel")}
              disabled={saving || room <= 0}
              placeholder={t("addModelPlaceholder")}
              className="w-full max-w-none sm:w-80"
              options={more.map((model) => ({
                value: model.id,
                label: model.id,
              }))}
              createLabel={(query) => t("createModelLabel", { query })}
              onAdd={(id) => {
                const model = more.find((one) => one.id === id);
                if (model) setModels((all) => [...all, model]);
              }}
              onCreate={async (typed) => {
                if (/\s/.test(typed)) throw new Error(t("modelIdNoSpaces"));
                if (!added.has(typed))
                  setModels((all) => [...all, customModel(typed)]);
              }}
            />
            {more.length > 1 && more.length <= room ? (
              <Button
                type="button"
                tone="ghost"
                size="sm"
                disabled={saving}
                onClick={() => setModels((all) => [...all, ...more])}
              >
                {t("addAll", { count: more.length })}
              </Button>
            ) : null}
          </div>
          {more.length > room || room <= 0 ? (
            <Note>{t("maxModelsNote", { max: CUSTOM_MODELS_MAX })}</Note>
          ) : null}
          {found && !found.models.length ? (
            <Note>{t("noModelsListedNote")}</Note>
          ) : null}
        </section>
      </div>

      {error ? (
        <p role="alert" className="text-sm font-semibold text-ui-danger">
          {error}
        </p>
      ) : null}
      <DialogFoot>
        <Button type="button" tone="soft" disabled={saving} onClick={onClose}>
          {ui("cancel")}
        </Button>
        <Button
          type={ready ? "submit" : "button"}
          tone="primary"
          pending={saving}
          disabled={!ready || looking}
        >
          {ui("confirm")}
        </Button>
      </DialogFoot>
    </form>
  );
}

/** Adds an OpenAI-compatible provider, or changes `provider`. */
export function CustomProviderDialog({
  open,
  provider,
  onOpenChange,
  onLookUp,
  onSave,
}: {
  open: boolean;
  provider: ProviderSummary | undefined;
  onOpenChange: (open: boolean) => void;
  onLookUp: (payload: CustomModelsPayload) => Promise<CustomModelsResponse>;
  onSave: (payload: CustomProviderPayload) => Promise<unknown>;
}) {
  const t = useTranslations("settingsPages.providers.customDialog");
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} dismissible={!saving} onOpenChange={onOpenChange}>
      <DialogPanel
        size="lg"
        full
        title={
          provider ? t("editTitle", { label: provider.label }) : t("addTitle")
        }
        description={provider ? undefined : t("addDescription")}
      >
        <CustomProviderForm
          key={provider?.id ?? "new"}
          provider={provider}
          saving={saving}
          onLookUp={onLookUp}
          onSave={async (payload) => {
            setSaving(true);
            try {
              await onSave(payload);
            } finally {
              setSaving(false);
            }
          }}
          onClose={() => onOpenChange(false)}
        />
      </DialogPanel>
    </Dialog>
  );
}
