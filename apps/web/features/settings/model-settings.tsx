"use client";

import { MODEL_OFF, type EmbeddingModelOption } from "@kazusa/client";
import { FolderOpenIcon } from "lucide-react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import {
  useDecisionModels,
  useEmbeddingModels,
  useNightModels,
  usePictureModels,
} from "@/hooks/use-model-roles";
import { useModels } from "@/hooks/use-models";
import { useProviderLabel } from "@/hooks/use-providers";
import { useSources } from "@/lib/source/provider";
import { Button } from "@/ui/button";
import { AlertDialog, AlertPanel } from "@/ui/dialog";
import {
  Callout,
  SettingsGroup,
  SettingsPage,
  SettingsSection,
} from "@/ui/settings";
import { toast } from "@/ui/toast";
import {
  ModelPicker,
  ModelRow,
  RoleRow,
  ThinkingPicker,
} from "./model-pickers";
import { ProviderSettings, useProviderRows } from "./provider-settings";
import { Unavailable } from "./unavailable";
import { VoiceModelRows } from "./voice-settings";

function ConfigFiles() {
  const t = useTranslations("settingsPages.models");
  const { isLocal } = useAccess();
  if (!isLocal) return null;

  async function reveal() {
    const response = await fetch("/reveal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file: "config" }),
    }).catch(() => null);
    const result = (await response?.json().catch(() => null)) as {
      path?: string;
      error?: string;
    } | null;
    if (!result?.path) {
      toast.error(t("configFile.openFailed"), { description: result?.error });
      return;
    }
    toast.success(t("configFile.openedFolder"), { description: result.path });
  }

  return (
    <SettingsSection
      title={t("configFile.title")}
      description={t("configFile.description")}
      action={
        <Button
          tone="soft"
          size="sm"
          icon={<FolderOpenIcon aria-hidden />}
          onClick={() => reveal()}
        >
          {t("configFile.showFile")}
        </Button>
      }
    />
  );
}

function ConsoleRow({ agentId }: { agentId: string }) {
  const t = useTranslations("settingsPages.models");
  return (
    <ModelRow title={t("console.title")} description={t("console.description")}>
      <ModelPicker
        agentId={agentId}
        label={t("console.modelLabel")}
        ownDefault={t("console.ownDefault")}
      />
      <ThinkingPicker agentId={agentId} label={t("console.reasoningLabel")} />
    </ModelRow>
  );
}

function DecisionRow() {
  const t = useTranslations("settingsPages.models");
  const { data, error, select } = useDecisionModels();
  const providerLabel = useProviderLabel();
  const options = data?.options ?? [];
  const current = options.find((option) => option.ref === data?.current);
  const missing =
    current && !current.available
      ? t("missingKey", { provider: providerLabel(current.provider) })
      : undefined;

  return (
    <RoleRow
      title={t("decisions.title")}
      model={t("decisions.modelLabel")}
      description={t("decisions.description")}
      options={options}
      current={data?.current}
      loading={!data}
      error={error}
      onSelect={(ref) => void select(ref)}
      none={{
        label: t("decisions.noneLabel"),
        hint: t("decisions.noneHint"),
      }}
      note={
        missing ? <p className="text-xs text-ui-danger">{missing}</p> : null
      }
    />
  );
}

function MemorySearchRow() {
  const t = useTranslations("settingsPages.models");
  const { data, error, select } = useEmbeddingModels();
  const providerLabel = useProviderLabel();
  const [pending, setPending] = useState<EmbeddingModelOption>();
  const options = data?.options ?? [];
  const current = options.find((option) => option.ref === data?.current);

  const choose = (ref: string) => {
    if (ref === MODEL_OFF) return void select(ref);
    const next = options.find((option) => option.ref === ref);
    if (!next) return;
    if (current && next.vectors !== current.vectors) setPending(next);
    else void select(next.ref);
  };

  const progress = data?.progress;
  const status = !current
    ? undefined
    : !current.available
      ? t("missingKey", { provider: providerLabel(current.provider) })
      : progress && progress.embedded < progress.total
        ? t("memorySearch.indexing", {
            embedded: progress.embedded,
            total: progress.total,
          })
        : undefined;

  return (
    <>
      <RoleRow
        title={t("memorySearch.title")}
        model={t("memorySearch.modelLabel")}
        description={t("memorySearch.description")}
        options={options}
        current={data?.current}
        loading={!data}
        error={error}
        onSelect={choose}
        none={{
          label: t("memorySearch.noneLabel"),
          hint: t("memorySearch.noneHint"),
        }}
        note={status ? <p className="text-xs text-ui-soft">{status}</p> : null}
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
              ? t("memorySearch.switchTitle", { name: pending.name })
              : t("memorySearch.switchTitleFallback")
          }
          description={t("memorySearch.switchDescription")}
          agentConfirm={
            pending
              ? t("memorySearch.switchConfirm", { name: pending.name })
              : t("memorySearch.switchConfirmFallback")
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

/**
 * Who goes over the day at night and writes what characters remember. Picked,
 * it runs as a turn of its own after the bedtime one; none, each does it on
 * their own model as they go to bed.
 */
function NightRow() {
  const { data, error, select } = useNightModels();
  const providerLabel = useProviderLabel();
  const options = data?.options ?? [];
  const current = options.find((option) => option.ref === data?.current);
  const fallback = data?.fallback
    ? (options.find((option) => option.ref === data.fallback)?.name ??
      data.fallback)
    : undefined;
  const note = !data
    ? undefined
    : current && !current.available
      ? `Add a key for ${providerLabel(current.provider)} under Providers to use this.`
      : !data.current && fallback
        ? `Turned off here, so the configured ${fallback} isn't used either.`
        : undefined;

  return (
    <RoleRow
      title="Nights"
      model="Night model"
      description="Goes over each character's day as they fall asleep and writes what they remember. A stronger model here keeps memories without slowing every turn."
      options={options}
      current={data?.current}
      loading={!data}
      error={error}
      onSelect={(ref) => void select(ref)}
      none={{
        label: "Their own model",
        hint: "Each goes over the day as they go to bed",
      }}
      note={note ? <p className="text-xs text-ui-soft">{note}</p> : null}
    />
  );
}

function PictureRow() {
  const t = useTranslations("settingsPages.models");
  const { data, error, select } = usePictureModels();
  const providerLabel = useProviderLabel();
  const options = data?.options ?? [];
  const current = options.find((option) => option.ref === data?.current);
  const note = !data
    ? undefined
    : !data.current && data.configured
      ? t("pictures.nonePicked")
      : !data.current
        ? t("pictures.noneCapable")
        : current && !current.available
          ? t("missingKey", { provider: providerLabel(current.provider) })
          : undefined;

  return (
    <RoleRow
      title={t("pictures.title")}
      model={t("pictures.modelLabel")}
      description={t("pictures.description")}
      options={options}
      current={data?.current}
      loading={!data}
      error={error}
      onSelect={(ref) => void select(ref)}
      none={{
        label: t("pictures.noneLabel"),
        hint: t("pictures.noneHint"),
      }}
      note={note ? <p className="text-xs text-ui-soft">{note}</p> : null}
    />
  );
}

export function ModelSettings() {
  const t = useTranslations("settingsPages.models");
  const { enabled, data, error } = useModels();
  const { world } = useSources();
  const console = world?.console?.agent;
  // With no provider there is nothing to pick, so only the way to add one shows.
  const { phase } = useProviderRows();

  return (
    <SettingsPage title={t("title")}>
      {!enabled ? (
        <>
          <Unavailable requires={["models"]} title={t("unavailableTitle")} />
          <ConfigFiles />
        </>
      ) : (
        <>
          <ProviderSettings />

          {phase === "ready" ? (
            <>
              <SettingsSection title={t("mainSectionTitle")}>
                {error && !data ? (
                  <Callout tone="danger">{error.message}</Callout>
                ) : null}
                <SettingsGroup>
                  <ModelRow
                    title={t("characters.title")}
                    description={t("characters.description")}
                  >
                    <ModelPicker label={t("characters.chatModelLabel")} />
                    <ThinkingPicker label={t("characters.reasoningLabel")} />
                  </ModelRow>
                  {console ? <ConsoleRow agentId={console} /> : null}
                </SettingsGroup>
              </SettingsSection>

              <SettingsSection
                title={t("helpers.title")}
                description={t("helpers.description")}
              >
                <SettingsGroup>
                  <DecisionRow />
                  <MemorySearchRow />
                  <NightRow />
                  <PictureRow />
                  <VoiceModelRows />
                </SettingsGroup>
              </SettingsSection>
            </>
          ) : null}

          {phase === "loading" ? null : <ConfigFiles />}
        </>
      )}
    </SettingsPage>
  );
}
