"use client";

import { ACTIVITY_MAX_CHARS, type TaskSummary } from "@kazusa/client";
import { CircleDashedIcon } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useActivityLabel } from "@/hooks/use-activity-label";
import { useMyActivity } from "@/hooks/use-my-activity";
import { usePlay } from "@/hooks/use-play";
import { taskIcon } from "@/lib/state/task-icon";
import { closeActivityDialog, useUiStore } from "@/lib/state/ui-store";
import { Button } from "@/ui/button";
import { Dialog, DialogClose, DialogPanel } from "@/ui/dialog";
import { TextField } from "@/ui/field";
import { RadioList, RadioOption } from "@/ui/radio-list";
import { toast } from "@/ui/toast";

const NOTHING = "";

/** What the character you play is doing, for the others there to see. */
export function ActivityDialog() {
  const { open } = useUiStore((state) => state.activityDialog);
  const { player } = usePlay();
  const { activity, kinds, change } = useMyActivity();
  const [saving, setSaving] = useState(false);
  return (
    <Dialog
      open={open && change !== undefined}
      onOpenChange={(next) => {
        if (!next && !saving) closeActivityDialog();
      }}
    >
      {open && change ? (
        <ActivityForm
          key={player.id}
          current={activity}
          kinds={kinds}
          change={change}
          saving={saving}
          setSaving={setSaving}
        />
      ) : null}
    </Dialog>
  );
}

function ActivityForm({
  current,
  kinds,
  change,
  saving,
  setSaving,
}: {
  current: TaskSummary | undefined;
  kinds: readonly string[];
  change: NonNullable<ReturnType<typeof useMyActivity>["change"]>;
  saving: boolean;
  setSaving: (saving: boolean) => void;
}) {
  const t = useTranslations("characters.activity");
  const label = useActivityLabel();
  const formId = useId();
  const said = (type: string) =>
    (type === current?.type ? current.description : undefined) ?? "";
  const [type, setType] = useState(current?.type ?? NOTHING);
  const [details, setDetails] = useState(said(type));
  const unchanged =
    type === (current?.type ?? NOTHING) && details.trim() === said(type);

  // Details they haven't touched belong to the activity they were given for.
  const choose = (next: string) => {
    if (details === said(type)) setDetails(said(next));
    setType(next);
  };

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (unchanged || saving) return;
    setSaving(true);
    try {
      await change(
        type === NOTHING ? null : { type, description: details.trim() },
      );
      closeActivityDialog();
    } catch (error) {
      toast.error(t("error"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <DialogPanel
      title={t("title")}
      description={t("description")}
      footer={
        <>
          <DialogClose render={<Button tone="ghost" disabled={saving} />}>
            {t("cancel")}
          </DialogClose>
          <Button
            type="submit"
            form={formId}
            tone="primary"
            disabled={unchanged}
            pending={saving}
          >
            {t("confirm")}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => void confirm(event)}
        className="-m-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-1"
      >
        <RadioList
          label={t("title")}
          value={type}
          onValueChange={choose}
          className="grid grid-cols-2"
        >
          {kinds.map((choice) => {
            const Icon = taskIcon(choice);
            return (
              <RadioOption
                key={choice}
                value={choice}
                compact
                leading={<Icon aria-hidden className="size-4.5 shrink-0" />}
                label={label(choice, true)}
              />
            );
          })}
          <RadioOption
            value={NOTHING}
            compact
            className="last:odd:col-span-2"
            leading={
              <CircleDashedIcon aria-hidden className="size-4.5 shrink-0" />
            }
            label={t("nothing")}
          />
        </RadioList>
        <TextField
          label={t("details")}
          placeholder={type === NOTHING ? undefined : t("detailsPlaceholder")}
          description={t("detailsHint")}
          value={type === NOTHING ? "" : details}
          onValueChange={setDetails}
          disabled={type === NOTHING}
          maxLength={ACTIVITY_MAX_CHARS}
          autoComplete="off"
        />
      </form>
    </DialogPanel>
  );
}
