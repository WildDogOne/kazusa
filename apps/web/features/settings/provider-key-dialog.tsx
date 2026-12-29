"use client";

import type { ProviderSummary } from "@kazusa/client";
import { ArrowUpRightIcon } from "lucide-react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/ui/button";
import { Dialog, DialogFoot, DialogPanel } from "@/ui/dialog";
import { PasswordField, TextField } from "@/ui/field";
import { failureText } from "./model-labels";

/** `http://127.0.0.1:8090` → `127.0.0.1:8090`. */
export const shortAddress = (address: string) =>
  address.replace(/^https?:\/\//, "");

export interface Connection {
  readonly key?: string;
  /** Empty goes back to the provider's default. */
  readonly address?: string;
}

function KeyForm({
  provider,
  saving,
  onSave,
  onClose,
}: {
  provider: ProviderSummary;
  saving: boolean;
  onSave: (connection: Connection) => Promise<unknown>;
  onClose: () => void;
}) {
  const t = useTranslations("settingsPages.providers.keyDialog");
  const ui = useTranslations("ui");
  const connected = provider.key !== "none";
  const addressable = provider.defaultAddress !== undefined;
  const optional = provider.local === true || (connected && addressable);
  const [key, setKey] = useState("");
  const [address, setAddress] = useState(
    provider.address && provider.address !== provider.defaultAddress
      ? provider.address
      : "",
  );
  const [error, setError] = useState<string>();
  const ready = Boolean(key.trim()) || optional;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || saving) return;
    setError(undefined);
    try {
      await onSave({
        ...(key.trim() ? { key: key.trim() } : {}),
        ...(addressable ? { address: address.trim() } : {}),
      });
      onClose();
    } catch (failure) {
      setError(failureText(failure));
    }
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-4"
    >
      {addressable ? (
        <TextField
          label={t("addressLabel", { label: provider.label })}
          autoFocus
          mono
          placeholder={shortAddress(provider.defaultAddress ?? "")}
          value={address}
          disabled={saving}
          onChange={(event) => {
            setAddress(event.target.value);
            setError(undefined);
          }}
        />
      ) : null}
      <PasswordField
        label={t("apiKeyLabel", { label: provider.label })}
        autoFocus={!addressable}
        placeholder={
          connected && addressable
            ? t("keepKeyPlaceholder")
            : optional
              ? t("optionalPlaceholder")
              : t("pasteKeyPlaceholder")
        }
        value={key}
        disabled={saving}
        error={error}
        onValueChange={(next) => {
          setKey(next);
          setError(undefined);
        }}
      />
      {provider.keysUrl ? (
        <a
          href={provider.keysUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-0.5 self-start text-xs font-semibold text-ui-primary underline-offset-4 hover:underline"
        >
          {provider.local
            ? t("getLocalLink", { label: provider.label })
            : t("getKeyLink", { label: provider.label })}
          <ArrowUpRightIcon aria-hidden className="size-3" />
        </a>
      ) : null}
      <DialogFoot>
        <Button type="button" tone="soft" disabled={saving} onClick={onClose}>
          {ui("cancel")}
        </Button>
        <Button type="submit" tone="primary" pending={saving} disabled={!ready}>
          {ui("confirm")}
        </Button>
      </DialogFoot>
    </form>
  );
}

/** Connects a listed provider, or changes its key or address. */
export function ProviderKeyDialog({
  open,
  provider,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  provider: ProviderSummary | undefined;
  onOpenChange: (open: boolean) => void;
  onSave: (connection: Connection) => Promise<unknown>;
}) {
  const t = useTranslations("settingsPages.providers.keyDialog");
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} dismissible={!saving} onOpenChange={onOpenChange}>
      {provider ? (
        <DialogPanel
          title={
            provider.key === "none"
              ? t("connectTitle", { label: provider.label })
              : t("editTitle", { label: provider.label })
          }
          description={
            provider.local
              ? t("localDescription", { label: provider.label })
              : t("remoteDescription")
          }
        >
          <KeyForm
            key={provider.id}
            provider={provider}
            saving={saving}
            onSave={async (connection) => {
              setSaving(true);
              try {
                await onSave(connection);
              } finally {
                setSaving(false);
              }
            }}
            onClose={() => onOpenChange(false)}
          />
        </DialogPanel>
      ) : null}
    </Dialog>
  );
}
