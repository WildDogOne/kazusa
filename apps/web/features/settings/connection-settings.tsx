"use client";

import { useState } from "react";
import useSWR from "swr";
import { useTranslations } from "use-intl";
import { AccessCodeForm } from "@/features/setup/access-code-form";
import { OwnerSignIn } from "@/features/setup/owner-sign-in";
import { useAccess } from "@/hooks/use-access";
import { useRealtimeStore } from "@/lib/live/realtime-state";
import { useSources } from "@/lib/source/provider";
import { Button } from "@/ui/button";
import { PasswordField, TextField } from "@/ui/field";
import { Fold, Folds } from "@/ui/fold";
import {
  Callout,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  StatusDot,
  type StatusTone,
} from "@/ui/settings";
import { toast } from "@/ui/toast";

const LOCAL_GATEWAY_URL = "http://127.0.0.1:18789";
const CODE_CLASS = "font-[ui-monospace,monospace] text-xs text-ui-ink";

interface ConnectionInfo {
  readonly url: string;
  readonly hasToken: boolean;
  readonly defaultUrl: string;
  readonly isDefault: boolean;
}

async function fetchConnection(fallbackError: string): Promise<ConnectionInfo> {
  const response = await fetch("/connection", { cache: "no-store" });
  const body = (await response.json().catch(() => null)) as
    (ConnectionInfo & { error?: string }) | null;
  if (!response.ok || !body) {
    throw new Error(body?.error ?? fallbackError);
  }
  return body;
}

async function sendConnection(
  payload: {
    url?: string;
    token?: string;
    reset?: boolean;
  },
  fallbackError: string,
): Promise<ConnectionInfo> {
  const response = await fetch("/connection", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = (await response.json().catch(() => null)) as
    (ConnectionInfo & { error?: string }) | null;
  if (!response.ok || !body) {
    throw new Error(body?.error ?? fallbackError);
  }
  return body;
}

function RemoteGatewaySection() {
  const t = useTranslations("settingsPages.connection");
  const { isLocal } = useAccess();
  const { data, error, mutate } = useSWR<ConnectionInfo, Error>(
    isLocal ? "kazusa/connection" : null,
    () => fetchConnection(t("errors.readFailed")),
    { revalidateOnFocus: false },
  );
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [formError, setFormError] = useState<string>();

  if (!isLocal) return null;

  const url = urlDraft ?? data?.url ?? "";
  const dirty =
    data !== undefined && (url.trim() !== data.url || token.trim().length > 0);
  const canReset =
    data !== undefined &&
    (!data.isDefault || data.hasToken || urlDraft !== null);

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || resetting) return;
    setSaving(true);
    setFormError(undefined);
    try {
      const saved = await sendConnection(
        {
          url,
          ...(token.trim() ? { token: token.trim() } : {}),
        },
        t("errors.saveFailed"),
      );
      await mutate(saved, { revalidate: false });
      setUrlDraft(null);
      setToken("");
      toast.success(t("remote.savedToast"), {
        description: t("remote.reloadingDescription"),
      });
      window.location.reload();
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : String(caught));
      setSaving(false);
    }
  }

  async function handleReset() {
    if (saving || resetting) return;
    setResetting(true);
    setFormError(undefined);
    try {
      const saved = await sendConnection(
        { reset: true },
        t("errors.saveFailed"),
      );
      await mutate(saved, { revalidate: false });
      setUrlDraft(null);
      setToken("");
      toast.success(t("remote.restoredToast"), {
        description: t("remote.reloadingDescription"),
      });
      window.location.reload();
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : String(caught));
      setResetting(false);
    }
  }

  return (
    <SettingsSection
      title={t("remote.title")}
      description={t("remote.description")}
    >
      {error && !data ? (
        <Callout tone="danger" title={t("remote.loadErrorTitle")}>
          {error.message}
        </Callout>
      ) : null}

      <form
        onSubmit={(event) => void handleSave(event)}
        className="flex flex-col gap-4 rounded-2xl bg-ui-ground p-4 inset-ring inset-ring-ui-line"
        noValidate
      >
        <TextField
          label={t("remote.urlLabel")}
          type="url"
          inputMode="url"
          mono
          placeholder={data?.defaultUrl ?? LOCAL_GATEWAY_URL}
          value={url}
          disabled={!data || saving || resetting}
          onChange={(event) => {
            setUrlDraft(event.target.value);
            setFormError(undefined);
          }}
          description={t("remote.urlDescription")}
        />
        <PasswordField
          label={t("remote.tokenLabel")}
          value={token}
          disabled={!data || saving || resetting}
          onValueChange={(next) => {
            setToken(next);
            setFormError(undefined);
          }}
          placeholder={
            data?.hasToken
              ? t("remote.tokenPlaceholderSaved")
              : t("remote.tokenPlaceholderEmpty")
          }
          description={t("remote.tokenDescription")}
        />
        {formError ? (
          <p role="alert" className="text-xs font-semibold text-ui-danger">
            {formError}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="submit"
            tone="primary"
            size="sm"
            pending={saving}
            disabled={!data || !dirty || resetting}
          >
            {t("remote.saveAndConnect")}
          </Button>
          {canReset ? (
            <Button
              type="button"
              tone="ghost"
              size="sm"
              pending={resetting}
              disabled={saving}
              onClick={() => void handleReset()}
            >
              {t("remote.resetToLocal")}
            </Button>
          ) : null}
        </div>
      </form>

      <Folds>
        <Fold value="remote-guide" title={t("remote.guideTitle")}>
          <ol className="ms-5 flex list-decimal flex-col gap-1.5 leading-relaxed text-ui-soft">
            <li>
              {t.rich("remote.guideStep1", {
                code: (chunks) => <code className={CODE_CLASS}>{chunks}</code>,
              })}
            </li>
            <li>
              {t.rich("remote.guideStep2", {
                code: (chunks) => <code className={CODE_CLASS}>{chunks}</code>,
                path: (chunks) => <code className={CODE_CLASS}>{chunks}</code>,
              })}
            </li>
            <li>{t("remote.guideStep3")}</li>
          </ol>
        </Fold>
      </Folds>
    </SettingsSection>
  );
}

function AccessSection() {
  const t = useTranslations("settingsPages.connection");
  const { access, isOwner } = useAccess();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!access.signIn) return null;

  if (!isOwner)
    return (
      <SettingsSection
        title={t("access.title")}
        description={
          access.signInUrl ? t("access.linkOnly") : t("access.description")
        }
      >
        <AccessCodeForm labelHidden />
        {access.signInUrl ? <OwnerSignIn url={access.signInUrl} /> : null}
      </SettingsSection>
    );

  async function signOut() {
    setBusy(true);
    setFailed(false);
    const response = await fetch("/sign-in", { method: "DELETE" }).catch(
      () => null,
    );
    if (response?.ok) window.location.reload();
    else {
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <SettingsSection
      title={t("owner.accessTitle")}
      description={t("owner.accessDescription")}
    >
      <div className="flex flex-col items-start gap-2">
        <Button
          size="sm"
          tone="soft"
          pending={busy}
          onClick={() => void signOut()}
        >
          {t("owner.signOut")}
        </Button>
        {failed ? (
          <p role="alert" className="text-xs font-semibold text-ui-danger">
            {t("errors.ownerReachFailed")}
          </p>
        ) : null}
      </div>
    </SettingsSection>
  );
}

export function ConnectionSettings() {
  const t = useTranslations("settingsPages.connection");
  const status = useRealtimeStore((state) => state.status);
  const { reachable, backendError, retryBackend } = useSources();
  const { isLocal } = useAccess();
  const { data } = useSWR<ConnectionInfo>(
    isLocal ? "kazusa/connection" : null,
    () => fetchConnection(t("errors.readFailed")),
    { revalidateOnFocus: false },
  );

  const down = !reachable || status === "error";
  const tone: StatusTone = down
    ? "error"
    : status === "open"
      ? "ok"
      : "pending";
  const statusLabel = !reachable
    ? t("status.unreachable")
    : t(`status.${status}`);
  const detail =
    !reachable && backendError
      ? backendError.message
      : data?.url
        ? t("detail.proxying", { url: data.url })
        : t("detail.sameOrigin");

  return (
    <SettingsPage title={t("title")} description={t("description")}>
      <SettingsGroup>
        <SettingsRow
          icon={<StatusDot tone={tone} />}
          title={<span role="status">{statusLabel}</span>}
          detail={
            <span className="font-[ui-monospace,monospace] text-xs">
              {detail}
            </span>
          }
          action={
            down ? (
              <Button size="sm" tone="soft" onClick={retryBackend}>
                {t("retry")}
              </Button>
            ) : null
          }
        />
      </SettingsGroup>

      <RemoteGatewaySection />

      <AccessSection />
    </SettingsPage>
  );
}
