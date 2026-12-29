"use client";

import type { BridgeStatus } from "@kazusa/client";
import { HashIcon, KeyRoundIcon, UserRoundIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { useChatTitle } from "@/features/entities/chat-meta";
import { useBridgeAccount } from "@/hooks/use-bridge-account";
import { useBridges } from "@/hooks/use-bridges";
import { useObservedChats } from "@/hooks/use-observed-chats";
import { makeLinkCode, unlinkAccount } from "@/lib/source/bridges/http";
import { createOpenGroup } from "@/lib/source/chats/http";
import { Button } from "@/ui/button";
import { PasswordField, TextField } from "@/ui/field";
import { Fold, Folds } from "@/ui/fold";
import { Note } from "@/ui/note";
import {
  Callout,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  StatusPill,
  type StatusTone,
} from "@/ui/settings";
import { toast } from "@/ui/toast";

function failed(what: string, error: unknown) {
  toast.error(what, {
    description: error instanceof Error ? error.message : String(error),
  });
}

function RowBadge({ icon }: { icon: React.ReactNode }) {
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-full bg-ui-tint text-ui-soft [&_svg]:size-4"
    >
      {icon}
    </span>
  );
}

function BotState({ status }: { status: BridgeStatus | "unknown" }) {
  const t = useTranslations("settingsPages.chatApps.botState");
  const state = status === "unknown" ? "off" : status.state;
  const label = t(state);
  const tone: StatusTone =
    state === "connected"
      ? "ok"
      : state === "failed"
        ? "error"
        : state === "connecting"
          ? "pending"
          : "idle";
  return <StatusPill tone={tone} label={label} />;
}

function AccountRow({
  bot,
  isOwner,
}: {
  bot: string | null;
  isOwner: boolean;
}) {
  const t = useTranslations("settingsPages.chatApps.account");
  const ui = useTranslations("ui");
  const [code, setCode] = useState<{ code: string; until: number } | null>(
    null,
  );
  const { data, error, mutate } = useBridgeAccount(code !== null);
  const [busy, setBusy] = useState(false);
  const linked = data?.account;

  useEffect(() => {
    if (!code || !linked || linked.linkedAt < code.until - 10 * 60_000) return;
    setCode(null);
    toast.success(t("linkedToast", { name: linked.name }));
  }, [code, linked, t]);

  useEffect(() => {
    if (!code) return;
    const left = code.until - Date.now();
    if (left <= 0) {
      setCode(null);
      return;
    }
    const timer = setTimeout(() => {
      setCode(null);
      toast(t("codeExpiredToast"));
    }, left);
    return () => clearTimeout(timer);
  }, [code, t]);

  async function start() {
    setBusy(true);
    try {
      setCode(await makeLinkCode());
    } catch (error) {
      failed(t("codeFailedToast"), error);
    } finally {
      setBusy(false);
    }
  }

  async function unlink() {
    setBusy(true);
    try {
      await mutate(await unlinkAccount(), { revalidate: false });
      toast.success(t("unlinkedToast"));
    } catch (error) {
      failed(t("unlinkFailedToast"), error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsRow
      icon={<RowBadge icon={<UserRoundIcon />} />}
      title={linked ? linked.name : t("titleFallback")}
      detail={
        // The owner sees their bot's state beside this.
        !data
          ? undefined
          : !bot && !isOwner
            ? t("detailOwnersBotOff")
            : linked
              ? t("detailLinked")
              : bot
                ? t("detailReady")
                : t("detailNeedsBot")
      }
      action={
        error && !data ? null : !data ? (
          <span className="text-xs text-ui-soft">{t("loading")}</span>
        ) : linked ? (
          <Button
            tone="ghost"
            size="sm"
            pending={busy}
            onClick={() => void unlink()}
          >
            {t("unlink")}
          </Button>
        ) : code ? (
          <Button tone="ghost" size="sm" onClick={() => setCode(null)}>
            {ui("cancel")}
          </Button>
        ) : (
          <Button
            tone="soft"
            size="sm"
            pending={busy}
            disabled={!bot}
            onClick={() => void start()}
          >
            {t("link")}
          </Button>
        )
      }
    >
      {code && !linked ? (
        <div className="flex flex-col gap-1.5 rounded-[0.875rem] bg-ui-tint px-3.5 py-2.5">
          <span
            aria-label={t("codeAriaLabel")}
            className="font-[ui-monospace,monospace] text-lg font-extrabold tracking-[0.25em] text-ui-ink select-all"
          >
            {code.code}
          </span>
          <span className="text-xs text-pretty text-ui-soft">
            {t.rich("codeInstructions", {
              bot: bot ?? "",
              code: code.code,
              cmd: (chunks) => (
                <code className="font-[ui-monospace,monospace]">{chunks}</code>
              ),
            })}
          </span>
          <span className="text-xs font-semibold text-ui-soft">
            {t("waitingForDiscord")}
          </span>
        </div>
      ) : null}
    </SettingsRow>
  );
}

function BotRow({
  status,
  hasToken,
  onSave,
}: {
  status: BridgeStatus;
  hasToken: boolean;
  onSave: (token: string | null) => Promise<void>;
}) {
  const t = useTranslations("settingsPages.chatApps.bot");
  const ui = useTranslations("ui");
  const [editing, setEditing] = useState(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [error, setError] = useState<string>();

  async function save(next: string | null) {
    setBusy(next === null ? "remove" : "save");
    setError(undefined);
    try {
      await onSave(next);
      setToken("");
      setEditing(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      failed(t("saveFailedToast"), failure);
    } finally {
      setBusy(null);
    }
  }

  return (
    <SettingsRow
      icon={<RowBadge icon={<KeyRoundIcon />} />}
      title={status.state === "connected" ? status.name : t("titleFallback")}
      detail={
        status.state === "failed" ? (
          <span className="text-ui-danger">
            {status.error.replace(/^Error: /, "")}
          </span>
        ) : status.state === "connected" ? (
          t("detailConnected")
        ) : hasToken ? (
          t("detailTokenSaved")
        ) : (
          t("detailNoBot")
        )
      }
      action={
        editing ? null : (
          <Button
            tone={hasToken ? "ghost" : "soft"}
            size="sm"
            onClick={() => {
              setError(undefined);
              setEditing(true);
            }}
          >
            {hasToken ? t("changeToken") : t("addToken")}
          </Button>
        )
      }
    >
      {editing ? (
        <form
          className="flex flex-col gap-2.5 pt-1"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (token.trim()) void save(token.trim());
          }}
        >
          <PasswordField
            label={t("tokenLabel")}
            autoFocus
            placeholder={t("tokenPlaceholder")}
            value={token}
            disabled={busy !== null}
            error={error}
            onValueChange={(next) => {
              setToken(next);
              setError(undefined);
            }}
            description={t("tokenDescription")}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              tone="primary"
              size="sm"
              pending={busy === "save"}
              disabled={!token.trim() || busy === "remove"}
            >
              {t("connect")}
            </Button>
            <Button
              type="button"
              tone="ghost"
              size="sm"
              disabled={busy !== null}
              onClick={() => {
                setToken("");
                setError(undefined);
                setEditing(false);
              }}
            >
              {ui("cancel")}
            </Button>
            {hasToken ? (
              <Button
                type="button"
                tone="danger"
                size="sm"
                className="ms-auto"
                pending={busy === "remove"}
                disabled={busy === "save"}
                onClick={() => void save(null)}
              >
                {t("removeToken")}
              </Button>
            ) : null}
          </div>
        </form>
      ) : null}
    </SettingsRow>
  );
}

function ChannelRow({
  chatId,
  channelId,
  channelName,
  server,
  problem,
}: {
  chatId: string;
  channelId: string;
  channelName?: string;
  server?: string;
  problem?: string;
}) {
  const t = useTranslations("settingsPages.chatApps.channels");
  const { title } = useChatTitle(chatId);
  return (
    <SettingsRow
      icon={<RowBadge icon={<HashIcon />} />}
      title={
        channelName ? (
          server ? (
            t.rich("inServer", {
              channel: channelName,
              server,
              muted: (chunks) => (
                <span className="font-normal text-ui-soft">{chunks}</span>
              ),
            })
          ) : (
            channelName
          )
        ) : (
          <span className="font-[ui-monospace,monospace] text-xs">
            {channelId}
          </span>
        )
      }
      detail={
        problem ? (
          <span role="alert" className="text-ui-danger">
            {problem}
          </span>
        ) : (
          t("linkedTo", { title })
        )
      }
    />
  );
}

function NewChannelGroup({
  disabled = false,
  link,
}: {
  disabled?: boolean;
  link: (chatId: string, channelId: string | null) => Promise<void>;
}) {
  const t = useTranslations("settingsPages.chatApps.newGroup");
  const { reload } = useObservedChats();
  const [title, setTitle] = useState("");
  const [channel, setChannel] = useState("");
  const [channelError, setChannelError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const created = useRef<{ title: string; chatId: string } | null>(null);
  const named = title.trim();
  const channelId = channel.trim();

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !named || !channelId || saving) return;
    if (!/^\d+$/.test(channelId)) {
      setChannelError(t("invalidChannelId"));
      return;
    }
    setChannelError(undefined);
    setSaving(true);
    try {
      const chatId =
        created.current?.title === named
          ? created.current.chatId
          : await createOpenGroup(named);
      created.current = { title: named, chatId };
      await link(chatId, channelId);
      await reload();
      created.current = null;
      setTitle("");
      setChannel("");
      toast.success(t("createdToast", { name: named }));
    } catch (error) {
      failed(t("createFailedToast"), error);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={(event) => void create(event)}
      className="flex flex-col gap-3 rounded-2xl bg-ui-ground p-4 inset-ring inset-ring-ui-line"
      noValidate
    >
      <p className="text-xs leading-normal text-ui-soft">{t("description")}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TextField
          label={t("nameLabel")}
          placeholder={t("namePlaceholder")}
          value={title}
          maxLength={160}
          disabled={disabled || saving}
          onValueChange={setTitle}
        />
        <TextField
          label={t("channelIdLabel")}
          placeholder="123456789012345678"
          inputMode="numeric"
          mono
          value={channel}
          error={channelError}
          disabled={disabled || saving}
          onValueChange={(next) => {
            setChannel(next);
            setChannelError(undefined);
          }}
        />
      </div>
      <div>
        <Button
          type="submit"
          tone="primary"
          size="sm"
          pending={saving}
          disabled={disabled || !named || !channelId}
        >
          {t("submit")}
        </Button>
      </div>
    </form>
  );
}

/** Someone invited sees only their own account: the rest is the owner's. */
export function ChatAppsSettings() {
  const t = useTranslations("settingsPages.chatApps");
  const bridges = useBridges();
  const isOwner = bridges.enabled;
  const account = useBridgeAccount();
  const status: BridgeStatus | "unknown" =
    bridges.data?.discord.status ??
    (account.data
      ? account.data.bot
        ? { state: "connected", name: account.data.bot }
        : { state: "off" }
      : "unknown");
  const bot =
    status !== "unknown" && status.state === "connected" ? status.name : null;
  const links = bridges.data?.links ?? [];

  return (
    <SettingsPage title={t("title")}>
      <SettingsSection
        title={t("discord.title")}
        description={t("discord.description")}
        action={isOwner ? <BotState status={status} /> : undefined}
      >
        {bridges.error || account.error ? (
          <Callout tone="danger" title={t("discord.loadErrorTitle")}>
            {(bridges.error ?? account.error)?.message}
          </Callout>
        ) : null}

        <SettingsGroup>
          <AccountRow bot={bot} isOwner={isOwner} />
          {bridges.data ? (
            <BotRow
              status={bridges.data.discord.status}
              hasToken={bridges.data.discord.hasToken}
              onSave={bridges.saveToken}
            />
          ) : null}
        </SettingsGroup>

        {isOwner ? (
          <>
            <div className="flex flex-col gap-3 pt-1">
              <h3 className="text-xs font-extrabold text-ui-soft">
                {t("channels.heading")}
              </h3>
              {links.length ? (
                <SettingsGroup>
                  {links.map((link) => (
                    <ChannelRow key={link.chatId} {...link} />
                  ))}
                </SettingsGroup>
              ) : (
                <div className="rounded-2xl border border-dashed border-ui-line p-4">
                  <Note>{t("channels.emptyNote")}</Note>
                </div>
              )}
              <NewChannelGroup disabled={!bot} link={bridges.link} />
            </div>

            <Folds>
              <Fold value="bot-setup" title={t("setupGuide.title")}>
                <ol className="ms-5 flex list-decimal flex-col gap-1.5 pt-1 leading-relaxed text-ui-soft">
                  <li>
                    {t.rich("setupGuide.step1", {
                      portal: (chunks) => (
                        <a
                          href="https://discord.com/developers/applications"
                          target="_blank"
                          rel="noreferrer"
                          className="underline underline-offset-4 hover:text-ui-ink"
                        >
                          {chunks}
                        </a>
                      ),
                    })}
                  </li>
                  <li>{t("setupGuide.step2")}</li>
                  <li>
                    {t.rich("setupGuide.step3", {
                      bot: (chunks) => (
                        <code className="font-[ui-monospace,monospace] text-xs">
                          {chunks}
                        </code>
                      ),
                      commands: (chunks) => (
                        <code className="font-[ui-monospace,monospace] text-xs">
                          {chunks}
                        </code>
                      ),
                    })}
                  </li>
                  <li>{t("setupGuide.step4")}</li>
                  <li>{t("setupGuide.step5")}</li>
                </ol>
              </Fold>
            </Folds>
          </>
        ) : null}
      </SettingsSection>
    </SettingsPage>
  );
}
