"use client";

import { isRunning } from "@kazusa/client";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { useSaves } from "@/hooks/use-saves";
import { WorldWarning } from "@/features/world/world-warning";
import { useNewerKazusa, useWorldUpdate } from "@/hooks/use-world-update";
import { closeUpdateSaveDialog, useUiStore } from "@/lib/state/ui-store";
import { Button } from "@/ui/button";
import { Dialog, DialogPanel } from "@/ui/dialog";
import { Callout } from "@/ui/settings";
import { toast } from "@/ui/toast";

const PENDING_KEY = "kazusa.saves.ask-after";

function pendingAsk(): string | null {
  try {
    return window.localStorage.getItem(PENDING_KEY);
  } catch {
    return null;
  }
}

function setPendingAsk(id: string | null): void {
  try {
    if (id) window.localStorage.setItem(PENDING_KEY, id);
    else window.localStorage.removeItem(PENDING_KEY);
  } catch {
    // Without storage the ask is lost on a reload; the save still happens.
  }
}

/**
 * Before the system agent brings a new version of the world in, offers a save
 * into the before-an-update slot, the only way back if it goes wrong. Once the
 * save is done, the system agent is asked, even after a reload.
 */
export function UpdateSaveDialog() {
  const t = useTranslations("settingsPages.updates.saveDialog");
  const ui = useTranslations("ui");
  const open = useUiStore((state) => state.updateSaveDialog.open);
  const { update, admin, ask } = useWorldUpdate();
  const { enabled, supervised, request, saveBeforeUpdate } = useSaves();
  const newer = useNewerKazusa();
  const [busy, setBusy] = useState<"save" | "ask" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  async function askNow() {
    try {
      await ask();
    } catch (caught) {
      toast.error(t("messageAdminFailed", { admin }), {
        description: caught instanceof Error ? caught.message : undefined,
      });
    }
  }

  useEffect(() => {
    const pending = pendingAsk();
    if (!request || !pending || request.id !== pending || isRunning(request))
      return;
    if (request.phase === "done" && !update) return;
    setPendingAsk(null);
    if (request.phase === "done") void askNow();
    else
      toast.error(t("saveBeforeUpdateFailed"), {
        description: request.error,
        duration: 30_000,
        action: {
          label: t("askAnyway", { admin }),
          onAction: () => void askNow(),
        },
      });
    // Once per save: `askNow` and the name change identity, not meaning.
  }, [request, update]);

  if (!enabled) return null;

  function close() {
    setFailure(null);
    closeUpdateSaveDialog();
  }

  async function saveFirst() {
    setFailure(null);
    setBusy("save");
    try {
      const result = await saveBeforeUpdate();
      if (result.request) setPendingAsk(result.request.id);
      closeUpdateSaveDialog();
    } catch (caught) {
      setFailure(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(null);
    }
  }

  async function askWithoutSaving() {
    setBusy("ask");
    try {
      await askNow();
      close();
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog
      open={open}
      dismissible={busy === null}
      onOpenChange={(next) => {
        if (!next && busy === null) close();
      }}
    >
      <DialogPanel
        title={t("title")}
        description={t("description")}
        // The answers, not a link in the notice.
        initialFocus={() => cancel.current}
        footer={
          <>
            <Button
              ref={cancel}
              tone="ghost"
              disabled={busy !== null}
              onClick={close}
            >
              {ui("cancel")}
            </Button>
            <Button
              tone="soft"
              pending={busy === "ask"}
              disabled={busy === "save"}
              onClick={() => void askWithoutSaving()}
            >
              {t("updateWithoutSaving")}
            </Button>
            <Button
              tone="primary"
              pending={busy === "save"}
              disabled={busy === "ask" || !supervised || isRunning(request)}
              onClick={() => void saveFirst()}
            >
              {t("saveThenUpdate")}
            </Button>
          </>
        }
      >
        {supervised ? null : (
          <Callout>
            {t.rich("supervisedNote", {
              code: (chunks) => (
                <code className="font-[ui-monospace,monospace] text-xs text-ui-ink">
                  {chunks}
                </code>
              ),
            })}
          </Callout>
        )}
        <WorldWarning
          newerKazusa={newer}
          own={
            update?.changes?.length
              ? {
                  title: t(update.changes.includes("code") ? "code" : "skills"),
                  trust: t("trust"),
                  explained: update.explained,
                }
              : null
          }
        />
        {failure ? (
          <Callout tone="danger" title={t("saveFailedTitle")}>
            {failure}
          </Callout>
        ) : null}
      </DialogPanel>
    </Dialog>
  );
}
