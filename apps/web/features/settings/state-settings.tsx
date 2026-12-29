"use client";

import type {
  StatCatalog,
  StatChangedBy,
  StatDefinition,
  StatShown,
  StatSubject,
} from "@kazusa/client";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { useStats } from "@/hooks/use-stats";
import { useFormatters } from "@/lib/i18n/format";
import {
  catalogAdvice,
  statAdvice,
  type StatAdvice,
  type StatAdviceMessages,
} from "@/lib/stats/advice";
import {
  EMPTY_DRAFT,
  STAT_EXAMPLES,
  STATS_ADVISED,
  editConflict,
  fromDraft,
  statsCharactersSee,
  toDraft,
  withLinesKept,
  type DraftErrorMessages,
  type StatDraft,
} from "@/lib/stats/draft";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";
import {
  AlertDialog,
  AlertPanel,
  Dialog,
  DialogClose,
  DialogPanel,
} from "@/ui/dialog";
import { TextareaField, TextField } from "@/ui/field";
import { Note } from "@/ui/note";
import { SelectField } from "@/ui/select";
import {
  Callout,
  SettingsGroup,
  SettingsPage,
  SettingsRowButton,
  SettingsSection,
} from "@/ui/settings";
import { toast } from "@/ui/toast";
import { BandScale } from "./band-scale";
import { Unavailable } from "./unavailable";

function statLabel(name: string): string {
  const spaced = name.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const ON_VALUES: readonly StatSubject[] = ["character", "pair", "world"];
const CHANGED_BY_VALUES: readonly StatChangedBy[] = [
  "manual",
  "character",
  "reviewed",
];
const SHOWN_VALUES: readonly StatShown[] = ["self", "everyone", "nobody"];
const KIND_VALUES: readonly StatDefinition["kind"][] = ["choice", "number"];

type ExampleName = "mood" | "warmth" | "money" | "hp" | "chapter";

const EXAMPLE_NAMES = new Set<string>([
  "mood",
  "warmth",
  "money",
  "hp",
  "chapter",
]);

function useStatAdviceMessages(): StatAdviceMessages {
  const t = useTranslations("settingsPages.states.advice");
  return useMemo(
    () => ({
      choiceReviewedText: t("choiceReviewedText"),
      choiceReviewedBrief: t("choiceReviewedBrief"),
      missingBandsText: t("missingBandsText"),
      missingBandsBrief: t("missingBandsBrief"),
      narrowBandsText: (stride, advised) =>
        t("narrowBandsText", { stride, advised }),
      narrowBandsBrief: (stride, advised) =>
        t("narrowBandsBrief", { stride, advised }),
      steadyBandsText: (stride) => t("steadyBandsText", { stride }),
      meterNoteText: t("meterNoteText"),
    }),
    [t],
  );
}

function useDraftErrorMessages(): DraftErrorMessages {
  const t = useTranslations("settingsPages.states.errors");
  return useMemo(
    () => ({
      fields: {
        name: t("name"),
        description: t("description"),
        values: t("values"),
        initial: t("initial"),
        min: t("min"),
        max: t("max"),
        bands: t("bands"),
        step: t("step"),
      },
      nameTaken: t("nameTaken"),
      nameOutfit: t("nameOutfit"),
    }),
    [t],
  );
}

function Advice({ advice }: { advice: readonly StatAdvice[] }) {
  return advice.map(({ tone, text }) => (
    <p
      key={text}
      className={cx(
        "border-s-2 ps-2.5 text-xs leading-relaxed",
        tone === "warn"
          ? "border-ui-primary font-medium text-ui-ink"
          : "border-ui-line text-ui-soft",
      )}
    >
      {text}
    </p>
  ));
}

function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
  error,
  advice,
}: {
  label: string;
  options: readonly { value: T; label: string; hint: string }[];
  value: T;
  onChange: (value: T) => void;
  error?: string;
  advice?: readonly StatAdvice[];
}) {
  return (
    <SelectField<T>
      label={label}
      options={options}
      value={value}
      onValueChange={onChange}
      error={error}
      description={options.find((option) => option.value === value)?.hint}
    >
      {advice?.length ? <Advice advice={advice} /> : null}
    </SelectField>
  );
}

function StateDialog({
  initial,
  replaces,
  taken,
  onClose,
  onSave,
  onDelete,
}: {
  initial: StatDraft;
  replaces?: string;
  taken: ReadonlySet<string>;
  onClose: () => void;
  onSave: (stat: StatDefinition) => Promise<boolean>;
  onDelete: () => Promise<boolean>;
}) {
  const t = useTranslations("settingsPages.states");
  const ui = useTranslations("ui");
  const adviceMessages = useStatAdviceMessages();
  const errorMessages = useDraftErrorMessages();
  const [draft, setDraft] = useState(initial);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const result = fromDraft(draft, taken, errorMessages);
  const errors = tried ? (result.errors ?? {}) : {};
  const advice = result.stat ? statAdvice(result.stat, adviceMessages) : [];
  const adviceOn = (field: StatAdvice["field"]) =>
    advice.filter((entry) => entry.field === field);
  const put = <K extends keyof StatDraft>(key: K, value: StatDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const onOptions = ON_VALUES.map((value) => ({
    value,
    label: t(`on.${value}.label`),
    hint: t(`on.${value}.hint`),
  }));
  const kindOptions = KIND_VALUES.map((value) => ({
    value,
    label: t(`kind.${value}.label`),
    hint: t(`kind.${value}.hint`),
  }));
  const changedBy = CHANGED_BY_VALUES.filter(
    (value) =>
      draft.on === "character" ||
      (draft.on === "pair" ? value !== "character" : value === "manual"),
  ).map((value) => ({
    value,
    label: t(`changedBy.${value}.label`),
    hint: t(`changedBy.${value}.hint`),
  }));
  const shown = SHOWN_VALUES.filter(
    (value) => draft.on !== "pair" || value !== "everyone",
  ).map((value) => ({
    value,
    label: t(`shown.${value}.label`),
    hint: t(`shown.${value}.hint`),
  }));
  const setOn = (on: StatSubject) =>
    setDraft((current) => ({
      ...current,
      on,
      changedBy:
        on === "world" || (on === "pair" && current.changedBy === "character")
          ? "manual"
          : current.changedBy,
      shown:
        on === "pair" && current.shown === "everyone" ? "self" : current.shown,
    }));

  const number = draft.kind === "number";
  const formId = "state-editor-form";

  return (
    <>
      <Dialog
        open
        dismissible={!saving}
        onOpenChange={(open) => !open && !saving && onClose()}
      >
        <DialogPanel
          size="lg"
          title={replaces ? t("dialog.editTitle") : t("dialog.newTitle")}
          description={t("dialog.description")}
          footer={
            <>
              {replaces ? (
                <Button
                  type="button"
                  tone="danger"
                  disabled={saving}
                  className="sm:me-auto"
                  onClick={() => setConfirmDelete(true)}
                >
                  {t("dialog.delete")}
                </Button>
              ) : null}
              <DialogClose
                render={<Button type="button" tone="soft" disabled={saving} />}
              >
                {ui("cancel")}
              </DialogClose>
              <Button
                type="submit"
                form={formId}
                tone="primary"
                pending={saving}
              >
                {ui("confirm")}
              </Button>
            </>
          }
        >
          <form
            id={formId}
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pe-1"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              setTried(true);
              if (!result.stat) return;
              setSaving(true);
              void onSave(result.stat).then((saved) => {
                setSaving(false);
                if (saved) onClose();
              });
            }}
          >
            {replaces ? null : (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="me-1 text-xs font-semibold text-ui-soft">
                  {t("dialog.startFrom")}
                </span>
                {STAT_EXAMPLES.map(({ label, stat }) => (
                  <Button
                    key={stat.name}
                    type="button"
                    tone="soft"
                    size="sm"
                    onClick={() => {
                      setDraft(toDraft(stat));
                      setTried(false);
                    }}
                  >
                    {EXAMPLE_NAMES.has(stat.name)
                      ? t(`examples.${stat.name as ExampleName}`)
                      : label}
                  </Button>
                ))}
              </div>
            )}

            <TextField
              label={t("dialog.nameLabel")}
              value={draft.name}
              onValueChange={(value) => put("name", value)}
              error={errors.name}
              mono
              disabled={saving}
              placeholder={t("dialog.namePlaceholder")}
              description={
                replaces && draft.name.trim() !== replaces
                  ? t("dialog.nameDescriptionRename")
                  : t("dialog.nameDescriptionDefault")
              }
            />

            <TextareaField
              label={t("dialog.ruleLabel")}
              value={draft.description}
              onValueChange={(value) => put("description", value)}
              error={errors.description}
              rows={3}
              disabled={saving}
              placeholder={t("dialog.rulePlaceholder")}
              description={t("dialog.ruleDescription")}
            />

            <Choice
              label={t("dialog.whoHasItLabel")}
              options={onOptions}
              value={draft.on}
              onChange={setOn}
            />

            <Choice
              label={t("dialog.kindLabel")}
              options={kindOptions}
              value={draft.kind}
              advice={adviceOn("kind")}
              onChange={(kind) =>
                setDraft((current) => ({ ...current, kind, initial: "" }))
              }
            />

            {number ? (
              <>
                <div className="grid grid-cols-3 gap-3">
                  <TextField
                    label={t("dialog.lowestLabel")}
                    value={draft.min}
                    onValueChange={(value) => put("min", value)}
                    error={errors.min}
                    mono
                    disabled={saving}
                  />
                  <TextField
                    label={t("dialog.highestLabel")}
                    value={draft.max}
                    onValueChange={(value) => put("max", value)}
                    error={errors.max}
                    mono
                    disabled={saving}
                  />
                  <TextField
                    label={t("dialog.startsAtLabel")}
                    value={draft.initial}
                    onValueChange={(value) => put("initial", value)}
                    error={errors.initial}
                    mono
                    disabled={saving}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <TextareaField
                    label={t("dialog.bandsLabel")}
                    value={draft.bands}
                    onValueChange={(value) => put("bands", value)}
                    error={errors.bands}
                    rows={3}
                    mono
                    disabled={saving}
                    placeholder={t("dialog.bandsPlaceholder")}
                    description={t("dialog.bandsDescription")}
                  />
                  {result.stat?.kind === "number" ? (
                    <BandScale stat={result.stat} />
                  ) : null}
                  {adviceOn("bands").length ? (
                    <Advice advice={adviceOn("bands")} />
                  ) : null}
                </div>
                {draft.bands.trim() || draft.step.trim() ? (
                  <TextField
                    label={t("dialog.stepLabel")}
                    value={draft.step}
                    onValueChange={(value) => put("step", value)}
                    error={errors.step}
                    mono
                    disabled={saving}
                    placeholder="1"
                    description={t("dialog.stepDescription")}
                  />
                ) : null}
              </>
            ) : (
              <>
                <TextareaField
                  label={t("dialog.valuesLabel")}
                  value={draft.values}
                  onValueChange={(value) => put("values", value)}
                  error={errors.values}
                  rows={4}
                  mono
                  disabled={saving}
                  placeholder={t("dialog.valuesPlaceholder")}
                  description={t("dialog.valuesDescription")}
                />
                <TextField
                  label={t("dialog.startsAtLabel")}
                  value={draft.initial}
                  onValueChange={(value) => put("initial", value)}
                  error={errors.initial}
                  mono
                  disabled={saving}
                  placeholder={t("dialog.startsAtPlaceholder")}
                  description={t("dialog.startsAtDescription")}
                />
              </>
            )}

            <Choice
              label={t("dialog.whatChangesItLabel")}
              options={changedBy}
              value={draft.changedBy}
              onChange={(value) => put("changedBy", value)}
              error={errors.changedBy}
            />

            <Choice
              label={t("dialog.whoReadsItLabel")}
              options={shown}
              value={draft.shown}
              onChange={(value) => put("shown", value)}
              error={errors.shown}
              advice={adviceOn("shown")}
            />

            {errors[""] ? (
              <p className="text-xs font-semibold text-ui-danger">
                {errors[""]}
              </p>
            ) : null}
          </form>
        </DialogPanel>
      </Dialog>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertPanel
          danger
          title={
            replaces
              ? t("deleteDialog.title", { name: statLabel(replaces) })
              : t("deleteDialog.titleFallback")
          }
          description={t("deleteDialog.description")}
          agentConfirm={
            replaces
              ? t("deleteDialog.agentConfirm", { name: replaces })
              : t("deleteDialog.agentConfirmFallback")
          }
          onConfirm={() => {
            setConfirmDelete(false);
            setSaving(true);
            void onDelete().then((deleted) => {
              setSaving(false);
              if (deleted) onClose();
            });
          }}
        />
      </AlertDialog>
    </>
  );
}

export function StateSettings() {
  const t = useTranslations("settingsPages.states");
  const { list } = useFormatters();
  const adviceMessages = useStatAdviceMessages();
  const { enabled, canManage, data, error, saveCatalog, stale, refresh } =
    useStats();
  const [editing, setEditing] = useState<
    | {
        readonly draft: StatDraft;
        readonly opened?: StatDefinition;
      }
    | undefined
  >();
  const latest = useRef<{ catalog: StatCatalog; revision: string }>({
    catalog: [],
    revision: "",
  });
  useEffect(() => {
    if (data) latest.current = data;
  });

  if (!enabled) {
    return (
      <SettingsPage title={t("title")} description={t("description")}>
        <Unavailable requires={["stats"]} title={t("unavailableTitle")} />
      </SettingsPage>
    );
  }

  if (!data) {
    return (
      <SettingsPage title={t("title")} description={t("description")}>
        {error ? (
          <Callout tone="danger" title={t("loadErrorTitle")}>
            {error.message}
          </Callout>
        ) : (
          <Note>{t("loading")}</Note>
        )}
      </SettingsPage>
    );
  }

  const { catalog, revision } = data;
  const seen = statsCharactersSee(catalog);

  const summary = (stat: StatDefinition): string => {
    const values =
      stat.kind === "choice"
        ? stat.values.map(({ name }) => name).join(", ")
        : stat.bands?.length
          ? stat.bands.map(({ name }) => name).join(", ")
          : t("summary.range", { min: stat.min, max: stat.max });
    return t("summary.line", {
      subject: t(`on.${stat.on}.label`),
      values,
      changedBy: t(`changedBy.${stat.changedBy}.summary`),
    });
  };

  const save = async (
    next: StatCatalog,
    base: string,
    done: string,
    undo?: () => void,
  ): Promise<boolean> => {
    try {
      await saveCatalog(next, base);
      toast.success(
        done,
        undo
          ? { action: { label: t("toasts.undo"), onAction: undo } }
          : undefined,
      );
      return true;
    } catch (cause) {
      toast.error(t("toasts.saveFailed"), {
        description: cause instanceof Error ? cause.message : String(cause),
      });
      return false;
    }
  };

  const changedElsewhere = (
    opened: StatDefinition,
    doing: "save" | "delete",
  ): boolean => {
    const conflict = editConflict(catalog, opened);
    if (!conflict) return false;
    const label = statLabel(opened.name);
    toast.error(
      doing === "save"
        ? t("toasts.conflictSave", { name: label.toLowerCase() })
        : t("toasts.conflictDelete", { name: label.toLowerCase() }),
      {
        description:
          conflict === "deleted"
            ? t("toasts.conflictDeletedDescription", { name: label })
            : t("toasts.conflictChangedDescription", { name: label }),
      },
    );
    return true;
  };

  const remove = (stat: StatDefinition) => {
    const at = catalog.findIndex(({ name }) => name === stat.name);
    return save(
      catalog.filter(({ name }) => name !== stat.name),
      revision,
      t("toasts.deleted"),
      () => {
        const now = latest.current;
        if (now.catalog.some(({ name }) => name === stat.name)) {
          toast.error(
            t("toasts.restoreFailed", {
              name: statLabel(stat.name).toLowerCase(),
            }),
            { description: t("toasts.restoreNameTaken") },
          );
          return;
        }
        void save(
          [...now.catalog.slice(0, at), stat, ...now.catalog.slice(at)],
          now.revision,
          t("toasts.restored"),
        );
      },
    );
  };

  const catalogNotes = catalogAdvice(catalog, {
    reviewedTogether: (names) =>
      t("advice.reviewedTogether", {
        count: names.length,
        names: list(names),
      }),
  });

  return (
    <SettingsPage title={t("title")} description={t("description")}>
      <SettingsSection
        title={t("sectionTitle")}
        action={
          canManage ? (
            <Button
              tone="primary"
              size="sm"
              icon={<PlusIcon aria-hidden />}
              onClick={() => setEditing({ draft: EMPTY_DRAFT })}
            >
              {t("newStateButton")}
            </Button>
          ) : null
        }
      >
        {stale ? (
          <Callout
            title={t("stale.title")}
            action={
              <Button
                size="sm"
                tone="soft"
                onClick={() =>
                  void refresh().catch(() =>
                    toast.error(t("stale.refreshFailedTitle"), {
                      description: t("stale.refreshFailedDescription"),
                    }),
                  )
                }
              >
                {t("stale.readAgain")}
              </Button>
            }
          >
            {t("stale.body")}
          </Callout>
        ) : null}

        {catalog.length ? (
          <SettingsGroup>
            {catalog.map((stat) => (
              <li key={stat.name}>
                <SettingsRowButton
                  aria-label={t("editAriaLabel", { name: stat.name })}
                  disabled={!canManage}
                  onClick={() =>
                    setEditing({ draft: toDraft(stat), opened: stat })
                  }
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-sm font-bold text-ui-ink">
                      {statLabel(stat.name)}
                    </span>
                    <span className="truncate text-xs text-ui-soft">
                      {summary(stat)}
                    </span>
                    {statAdvice(stat, adviceMessages).map(({ brief }) =>
                      brief ? (
                        <span
                          key={brief}
                          className="mt-1 border-s-2 border-ui-primary ps-2 text-xs text-ui-ink"
                        >
                          {brief}
                        </span>
                      ) : null,
                    )}
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className="size-4 shrink-0 text-ui-soft"
                  />
                </SettingsRowButton>
              </li>
            ))}
          </SettingsGroup>
        ) : (
          <div className="rounded-2xl border border-dashed border-ui-line p-4">
            <Note>{t("emptyNote")}</Note>
          </div>
        )}

        {catalog.length ? (
          <p
            className={cx(
              "text-xs",
              seen > STATS_ADVISED
                ? "font-semibold text-ui-ink"
                : "text-ui-soft",
            )}
          >
            {seen > STATS_ADVISED
              ? t("trackedCount.over", { seen, advised: STATS_ADVISED })
              : t("trackedCount.advised", { seen, advised: STATS_ADVISED })}
          </p>
        ) : null}

        {catalogNotes.map((text) => (
          <p key={text} className="text-xs text-ui-soft">
            {text}
          </p>
        ))}
      </SettingsSection>

      {editing ? (
        <StateDialog
          initial={editing.draft}
          replaces={editing.opened?.name}
          taken={
            new Set(
              catalog
                .map(({ name }) => name)
                .filter((name) => name !== editing.opened?.name),
            )
          }
          onClose={() => setEditing(undefined)}
          onSave={async (stat) => {
            const { opened } = editing;
            if (!opened) {
              return save([...catalog, stat], revision, t("toasts.added"));
            }
            if (changedElsewhere(opened, "save")) return false;
            const made = withLinesKept(stat, opened);
            return save(
              catalog.map((entry) =>
                entry.name === opened.name ? made : entry,
              ),
              revision,
              t("toasts.saved"),
            );
          }}
          onDelete={async () => {
            const { opened } = editing;
            if (!opened || changedElsewhere(opened, "delete")) return false;
            return remove(opened);
          }}
        />
      ) : null}
    </SettingsPage>
  );
}
