"use client";

import type { ContextOverrides, ContextSettingsResponse } from "@kazusa/client";
import { ArrowUpRightIcon } from "lucide-react";
import { useTranslations } from "use-intl";
import { useContextSettings } from "@/hooks/use-context-settings";
import { Note } from "@/ui/note";
import { Callout, SaveBar, SettingsPage } from "@/ui/settings";
import {
  CONTEXT_DOCS_URL,
  ContextFields,
  useContextDraft,
} from "./context-form";
import { Unavailable } from "./unavailable";

function ContextForm({
  data,
  onSave,
}: {
  data: ContextSettingsResponse;
  onSave: (overrides: ContextOverrides) => Promise<boolean>;
}) {
  const t = useTranslations("settingsPages.context");
  const draft = useContextDraft({ data, onSave });
  return (
    <form
      noValidate
      onSubmit={(event) => void draft.submit(event)}
      className="flex flex-col gap-7"
    >
      <ContextFields draft={draft} />
      <SaveBar
        dirty={draft.dirty}
        saving={draft.saving}
        discardLabel={t("reset")}
        onDiscard={draft.discard}
      />
    </form>
  );
}

export function ContextSettings() {
  const t = useTranslations("settingsPages.context");
  const { enabled, data, error, save } = useContextSettings();

  return (
    <SettingsPage title={t("title")} description={t("description")}>
      <div className="-mt-5">
        <a
          href={CONTEXT_DOCS_URL}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs font-bold text-ui-soft underline-offset-4 hover:text-ui-ink hover:underline"
        >
          {t("howContextWorks")}
          <ArrowUpRightIcon aria-hidden className="size-3.5" />
        </a>
      </div>
      {!enabled ? (
        <Unavailable requires={["context"]} title={t("unavailableTitle")} />
      ) : error ? (
        <Callout tone="danger" title={t("loadErrorTitle")}>
          {error.message}
        </Callout>
      ) : !data ? (
        <Note>{t("loading")}</Note>
      ) : (
        <ContextForm data={data} onSave={save} />
      )}
    </SettingsPage>
  );
}
