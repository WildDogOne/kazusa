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

const USES: readonly { value: CustomModel["use"]; label: string }[] = [
  { value: "chat", label: "Chat" },
  { value: "memory", label: "Memory search" },
  { value: "decision", label: "Decisions" },
];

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

/** What a model's closed row says of it, past its name. */
export function modelFacts(model: CustomModel): string {
  return [
    model.name === model.id ? undefined : model.id,
    model.contextWindow ? formatContext(model.contextWindow) : undefined,
    model.pictures ? "sees pictures" : undefined,
    model.reasoning ? "reasons" : undefined,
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
  const facts = modelFacts(model);
  return (
    <li>
      <Collapsible className="flex flex-col">
        <div className="flex items-center gap-1 ps-1 pe-2">
          <CollapsibleTrigger
            aria-label={`Details of ${model.id}`}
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
              {USES.find(({ value }) => value === model.use)?.label}
            </span>
          </CollapsibleTrigger>
          <IconButton
            type="button"
            label={`Remove ${model.id}`}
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
              label="Model name"
              value={model.name}
              maxLength={100}
              disabled={disabled}
              onChange={(event) =>
                onChange({ ...model, name: event.target.value })
              }
            />
            <SelectField
              label="Used for"
              value={model.use}
              options={USES}
              disabled={disabled}
              onValueChange={(use) => onChange({ ...model, use })}
            />
          </div>
          {model.use === "chat" ? (
            <>
              <NumberField
                label="Context length"
                description="How much it reads at once. Counted as 128K when empty, so set it if your server allows less."
                unit="tokens"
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
                label="Sees pictures"
                checked={model.pictures === true}
                disabled={disabled}
                onCheckedChange={(pictures) => onChange({ ...model, pictures })}
              />
              <SwitchRow
                label="Reasons before it answers"
                hint="Adds a reasoning setting. The server must accept reasoning_effort."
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
            label="Server address"
            className="sm:col-span-2"
            description="The base URL of its OpenAI-compatible API."
            mono
            autoFocus={!provider}
            placeholder="http://localhost:8000/v1"
            value={address}
            disabled={busy}
            onChange={(event) => {
              setAddress(event.target.value);
              edited();
            }}
          />
          <PasswordField
            label="Server API key"
            placeholder={keyed ? "Keep the key it has" : "Optional"}
            value={key}
            disabled={busy}
            onValueChange={(next) => {
              setKey(next);
              edited();
            }}
          />
          <TextField
            label="Provider name"
            placeholder="My server"
            maxLength={NAME_MAX}
            value={label}
            disabled={busy}
            onChange={(event) => setLabel(event.target.value)}
          />
        </div>

        <section aria-labelledby={modelsId} className="flex flex-col gap-2.5">
          <div className="flex min-h-8 items-center justify-between gap-2">
            <h3 id={modelsId} className="text-sm font-bold text-ui-ink">
              Models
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
              Find models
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
              label="Add a model"
              disabled={saving || room <= 0}
              placeholder="Add a model by its id"
              className="w-full max-w-none sm:w-80"
              options={more.map((model) => ({
                value: model.id,
                label: model.id,
              }))}
              createLabel={(query) => `Add “${query}”`}
              onAdd={(id) => {
                const model = more.find((one) => one.id === id);
                if (model) setModels((all) => [...all, model]);
              }}
              onCreate={async (typed) => {
                if (/\s/.test(typed))
                  throw new Error("A model id has no spaces.");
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
                {`Add all ${more.length}`}
              </Button>
            ) : null}
          </div>
          {more.length > room || room <= 0 ? (
            <Note>
              {`A provider holds up to ${CUSTOM_MODELS_MAX} models. Add the ones you'll use.`}
            </Note>
          ) : null}
          {found && !found.models.length ? (
            <Note>
              The server answered but doesn&apos;t list its models. Add them by
              id.
            </Note>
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
          Cancel
        </Button>
        <Button
          type={ready ? "submit" : "button"}
          tone="primary"
          pending={saving}
          disabled={!ready || looking}
        >
          Confirm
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
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} dismissible={!saving} onOpenChange={onOpenChange}>
      <DialogPanel
        size="lg"
        full
        title={provider ? `Edit ${provider.label}` : "Add your own provider"}
        description={
          provider
            ? undefined
            : "Any server with an OpenAI-compatible API, on this computer or online."
        }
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
