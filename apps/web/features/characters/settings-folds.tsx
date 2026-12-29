"use client";

import type { ContextSettings, ContextSettingsResponse } from "@kazusa/client";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";
import { useCharacter } from "@/hooks/use-characters";
import { useContextSettings } from "@/hooks/use-context-settings";
import { useModels } from "@/hooks/use-models";
import type { EntityRef } from "@/lib/state/entity-ref";
import { Button } from "@/ui/button";
import { Dialog, DialogClose, DialogPanel, DialogTrigger } from "@/ui/dialog";
import { Note } from "@/ui/note";
import {
  CONTEXT_DOCS_URL,
  ContextFields,
  useContextDraft,
  useContextSettingDisplay,
} from "../settings/context-form";
import { ModelPicker, ThinkingPicker } from "../settings/model-pickers";
import { refName, thinkingLabel } from "../settings/model-labels";
import { useOpenSettings } from "../settings/search-params";

const LABEL = "text-sm font-bold text-ui-ink";
const HINT = "text-xs leading-relaxed text-ui-soft";

/**
 * Model and reasoning each follow the world on their own, so a character can
 * pin a model and keep the world's reasoning level.
 */
export function CharacterModelSection({ entity }: { entity: EntityRef }) {
  const t = useTranslations("characters.settingsFolds.model");
  const character = useCharacter(entity.id);
  const openSettings = useOpenSettings();
  const { data, error, select } = useModels(entity.id);
  const world = useModels();
  const name = character?.name ?? entity.id;
  const overrides = data?.overrides ?? {};
  const model = data?.models.find((option) => option.ref === data.current);
  const worldThinking = thinkingLabel(model, world.data?.thinking);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className={LABEL}>{t("chatModel")}</span>
          {overrides.model || (error && !data) ? (
            <Button
              tone="link"
              size="sm"
              className="text-xs text-ui-soft hover:text-ui-ink"
              onClick={() => void select(null)}
            >
              {t("useWorldDefault")}
            </Button>
          ) : null}
        </div>
        <ModelPicker agentId={entity.id} label={t("chatModelFor", { name })} />
        <p className={HINT}>
          {error && !data
            ? t("loadError")
            : overrides.model
              ? t("chosenFor", { name })
              : data && world.data && data.current !== world.data.current
                ? // The console's own default, or a model in `openclaw.json`.
                  t("ownDefault")
                : t("followsWorldDefault")}
        </p>
      </div>

      {model && model.thinkingLevels.length >= 2 ? (
        <div className="flex flex-col gap-1.5">
          <span className={LABEL}>{t("reasoning")}</span>
          <ThinkingPicker
            agentId={entity.id}
            label={t("reasoningFor", { name })}
          />
          <p className={HINT}>
            {overrides.thinking
              ? t("chosenFor", { name })
              : worldThinking
                ? t("followsWorldDefault")
                : t("followsModelDefault")}
          </p>
        </div>
      ) : null}

      <Button
        tone="link"
        size="sm"
        className="self-start"
        onClick={() => openSettings("models")}
      >
        {t("worldDefaults")}
      </Button>
    </div>
  );
}

export function CharacterModelSummary({ entity }: { entity: EntityRef }) {
  const t = useTranslations("characters.settingsFolds.model");
  const { data } = useModels(entity.id);
  if (!data?.current) return null;
  // Outside the catalog the ref is all there is: its last part reads best.
  const known = refName(data.models, data.current);
  const name =
    known === data.current ? (data.current.split("/").pop() ?? known) : known;
  return <>{data.overrides?.model ? name : t("worldSuffix", { name })}</>;
}

function ownSettings(data: ContextSettingsResponse): (keyof ContextSettings)[] {
  return (Object.keys(data.overrides) as (keyof ContextSettings)[]).filter(
    (key) => data.overrides[key] !== undefined,
  );
}

function ContextDialog({
  data,
  name,
  onSave,
  onClose,
}: {
  data: ContextSettingsResponse;
  name: string;
  onSave: ReturnType<typeof useContextSettings>["save"];
  onClose: () => void;
}) {
  const t = useTranslations("characters.settingsFolds.context");
  const draft = useContextDraft({ data, characterName: name, onSave });
  const formId = useId();
  return (
    <DialogPanel
      size="lg"
      full
      title={t("dialogTitle", { name })}
      description={t.rich("dialogDescription", {
        link: (chunks) => (
          <a
            href={CONTEXT_DOCS_URL}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-4 hover:text-ui-ink"
          >
            {chunks}
          </a>
        ),
      })}
      footer={
        <>
          <DialogClose
            render={
              <Button type="button" tone="soft" disabled={draft.saving} />
            }
          >
            {t("cancel")}
          </DialogClose>
          <Button
            type="submit"
            form={formId}
            tone="primary"
            pending={draft.saving}
            disabled={!draft.dirty}
          >
            {t("confirm")}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        className="-me-2 flex min-h-0 flex-1 flex-col gap-7 overflow-y-auto pe-2"
        onSubmit={(event) =>
          void draft.submit(event).then((saved) => saved && onClose())
        }
      >
        <ContextFields draft={draft} />
      </form>
    </DialogPanel>
  );
}

/** Only what differs from the world, so the fold stays short. */
export function CharacterContextSection({ entity }: { entity: EntityRef }) {
  const t = useTranslations("characters.settingsFolds.context");
  const { labelOf, describeOf } = useContextSettingDisplay();
  const character = useCharacter(entity.id);
  const { data, error, save } = useContextSettings(entity.id);
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState(0);
  const name = character?.name ?? entity.id;

  if (error) return <Note>{t("loadError", { message: error.message })}</Note>;
  if (!data) return <Note>{t("loading")}</Note>;
  const own = ownSettings(data);

  return (
    <div className="flex flex-col gap-3">
      {own.length === 0 ? (
        <p className={HINT}>{t("followsWorld")}</p>
      ) : (
        <dl className="flex flex-col gap-1.5 text-sm">
          {own.map((key) => (
            <div
              key={key}
              className="flex items-baseline justify-between gap-3"
            >
              <dt className="text-ui-soft">{labelOf(key)}</dt>
              <dd className="font-semibold text-ui-ink tabular-nums">
                {describeOf(key, data.effective[key])}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next) setSession((count) => count + 1);
          setOpen(next);
        }}
      >
        <DialogTrigger
          render={<Button tone="link" size="sm" className="self-start" />}
        >
          {t("customize")}
        </DialogTrigger>
        <ContextDialog
          key={session}
          data={data}
          name={name}
          onSave={save}
          onClose={() => setOpen(false)}
        />
      </Dialog>
    </div>
  );
}

export function CharacterContextSummary({ entity }: { entity: EntityRef }) {
  const t = useTranslations("characters.settingsFolds.context");
  const { data } = useContextSettings(entity.id);
  if (!data) return null;
  const own = ownSettings(data).length;
  return <>{own === 0 ? t("summaryWorld") : t("summaryOwn", { count: own })}</>;
}
