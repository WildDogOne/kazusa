"use client";

import {
  ArrowUpRightIcon,
  CheckIcon,
  CircleAlertIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useUpdate, type UpdatePhase } from "@/hooks/use-update";
import {
  offered,
  reasonOf,
  useNewerKazusa,
  useWorldCheck,
  useWorldUpdate,
  versionLabel,
} from "@/hooks/use-world-update";
import { formatBytes, shortVersion } from "@/lib/format";
import type { WorldDownload } from "@/lib/run-script";
import { useSources } from "@/lib/source/provider";
import { openUpdateSaveDialog } from "@/lib/state/ui-store";
import { skipUpdate, useSkippedUpdateVersion } from "@/lib/update/skipped";
import type { UpdateChannel, UpdateTarget } from "@/lib/update/update";
import { Button, buttonClass } from "@/ui/button";
import { Note } from "@/ui/note";
import { ProgressBar } from "@/ui/progress";
import {
  Callout,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsSection,
} from "@/ui/settings";
import { toast } from "@/ui/toast";

function Ago({ date }: { date: string }) {
  const format = useFormatter();
  return <>{format.relativeTime(new Date(date), new Date())}</>;
}

function Dot() {
  return <span aria-hidden>·</span>;
}

function NotesLink({ url }: { url: string | null | undefined }) {
  const t = useTranslations("settingsPages.updates");
  if (!url) return null;
  return (
    <>
      <Dot />
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex shrink-0 items-center gap-0.5 text-xs text-ui-soft underline-offset-4 hover:text-ui-ink hover:underline"
      >
        {t("releaseNotes")}
        <ArrowUpRightIcon aria-hidden className="size-3" />
      </a>
    </>
  );
}

function CommitDate({ date }: { date: string | null | undefined }) {
  if (!date) return null;
  return (
    <>
      <Dot />
      <span>
        <Ago date={date} />
      </span>
    </>
  );
}

function VersionRow({
  label,
  version,
  details,
  note,
  warning,
  action,
}: {
  label: string;
  version: string | null;
  details?: React.ReactNode;
  note?: string;
  warning?: string;
  action?: React.ReactNode;
}) {
  const t = useTranslations("settingsPages.updates");
  return (
    <SettingsRow
      title={label}
      detail={
        <div className="flex flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-x-1.5">
            <span
              className={
                version
                  ? "font-[ui-monospace,monospace] text-xs font-semibold text-ui-ink"
                  : "text-ui-soft"
              }
            >
              {version ?? t("noneYet")}
            </span>
            {details}
          </span>
          {note ? <span className="text-xs text-ui-soft">{note}</span> : null}
        </div>
      }
      action={action}
    >
      {warning ? (
        <p className="flex items-start gap-1.5 text-xs text-ui-ink">
          <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
          {warning}
        </p>
      ) : null}
    </SettingsRow>
  );
}

function TargetAction({
  target,
  hostUrl,
  primary,
  disabled,
  onUpdate,
}: {
  target: UpdateTarget;
  hostUrl?: string | null;
  primary: boolean;
  disabled: boolean;
  onUpdate: () => void;
}) {
  const t = useTranslations("settingsPages.updates.target");
  if (target.status === "current") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-ui-soft">
        <CheckIcon aria-hidden className="size-3.5" />
        {t("installed")}
      </span>
    );
  }
  if (target.status === "older") {
    return (
      <span className="shrink-0 text-xs text-ui-soft">{t("yoursIsNewer")}</span>
    );
  }
  if (!target.installable && target.build === "building") {
    return (
      <span className="shrink-0 text-xs text-ui-soft">{t("building")}</span>
    );
  }
  if (!target.installable && target.build === "failed") return null;
  if (!target.installable) {
    return (
      <a
        href={target.url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex shrink-0 items-center gap-0.5 text-xs font-bold text-ui-primary underline-offset-4 hover:underline"
      >
        {t("getInstaller")}
        <ArrowUpRightIcon aria-hidden className="size-3" />
      </a>
    );
  }
  if (hostUrl) {
    return (
      <a
        href={hostUrl}
        target="_blank"
        rel="noreferrer"
        className={buttonClass({ size: "sm", tone: "primary" })}
      >
        {t("update")}
        <ArrowUpRightIcon aria-hidden />
      </a>
    );
  }
  return (
    <Button
      size="sm"
      tone={primary ? "primary" : "soft"}
      disabled={disabled}
      onClick={onUpdate}
    >
      {t("update")}
    </Button>
  );
}

function WorldDownloadBar({
  title,
  download,
}: {
  title: string;
  download: WorldDownload | undefined;
}) {
  const t = useTranslations("settingsPages.updates.download");
  const percent = download?.percent ?? 0;

  const remaining = (entry: WorldDownload): string | null => {
    if (entry.percent < 5 || entry.percent >= 100) return null;
    const elapsed = entry.updatedAt - entry.startedAt;
    const left = (elapsed / entry.percent) * (100 - entry.percent);
    const minutes = Math.round(left / 60_000);
    if (minutes < 1) return t("lessThanMinute");
    return t("minutesLeft", { minutes });
  };

  const status = !download
    ? t("starting")
    : download.stage === "preparing"
      ? t("preparing")
      : download.stage === "updating" || download.stage === "checking"
        ? t("unpacking")
        : [`${percent}%`, remaining(download)].filter(Boolean).join(" · ");

  return (
    <ProgressBar
      label={t("barLabel", { title })}
      value={download ? percent : null}
      statusText={status}
    />
  );
}

function ProgressNotice({ phase }: { phase: UpdatePhase }) {
  const t = useTranslations("settingsPages.updates.progress");
  return (
    <Callout
      title={
        phase.step === "downloading"
          ? phase.version
            ? t("downloadingVersion", { version: phase.version })
            : t("downloadingUpdate")
          : t("restarting", { version: phase.version })
      }
    >
      {phase.step === "restarting" ? t("restartingBody") : t("downloadingBody")}
    </Callout>
  );
}

function WorldVersion() {
  const t = useTranslations("settingsPages.updates.world");
  const tUpdates = useTranslations("settingsPages.updates");
  const unknownVersion = tUpdates("kazusa.unknownVersion");
  const { world, worldResource } = useSources();
  const { update, admin, canAsk, asking } = useWorldUpdate();
  const checker = useWorldCheck();
  const newer = useNewerKazusa();
  const [starting, setStarting] = useState(false);
  const credit = world?.package;
  const check = checker.result;

  useEffect(() => {
    void worldResource.mutate();
  }, [worldResource]);

  if (!credit) return null;

  async function handleCheck() {
    try {
      await checker.check();
    } catch (failure) {
      toast.error(t("checkFailedToast"), {
        description: failure instanceof Error ? failure.message : undefined,
      });
    }
  }

  async function handleDownload() {
    setStarting(true);
    try {
      await checker.download();
    } catch (failure) {
      toast.error(t("downloadFailedToast"), {
        description: failure instanceof Error ? failure.message : undefined,
      });
    } finally {
      setStarting(false);
    }
  }

  const downloading = check?.downloading === true;
  const download = downloading ? check?.progress : undefined;
  const available = !update && offered(check);
  const failed = check?.lastDownload?.error;
  const yourNote = checker.error ? checker.error.message : undefined;
  const reason = update ? reasonOf(update) : undefined;

  return (
    <SettingsSection
      title={t("title")}
      description={t("description", { name: credit.name, admin })}
      action={
        checker.enabled ? (
          <Button
            tone="ghost"
            size="sm"
            pending={checker.checking}
            disabled={downloading}
            icon={<RefreshCwIcon aria-hidden />}
            onClick={() => void handleCheck()}
          >
            {t("checkWorld")}
          </Button>
        ) : null
      }
    >
      <SettingsGroup>
        <VersionRow
          label={t("yourWorld")}
          version={
            check?.current
              ? versionLabel(
                  {
                    ...check.current,
                    version: check.current.version ?? credit.version,
                  },
                  unknownVersion,
                )
              : credit.version
                ? shortVersion(credit.version)
                : null
          }
          note={yourNote}
          action={
            update || available || downloading || checker.error ? null : (
              <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-ui-soft">
                <CheckIcon aria-hidden className="size-3.5" />
                {t("upToDate")}
              </span>
            )
          }
        />
        {available && check?.latest ? (
          <VersionRow
            label={t("newVersion")}
            version={versionLabel(check.latest, unknownVersion)}
            details={
              <>
                {check.size ? (
                  <>
                    <Dot />
                    <span>{formatBytes(check.size)}</span>
                  </>
                ) : null}
                <NotesLink url={check.latest.url} />
              </>
            }
            note={
              failed
                ? t("downloadFailedNote", { error: failed })
                : t("downloadingPlaysNote")
            }
            warning={
              newer ? t("newerKazusaNote", { version: newer }) : undefined
            }
            action={
              downloading ? null : (
                <Button
                  tone={newer ? "soft" : "primary"}
                  size="sm"
                  pending={starting}
                  onClick={() => void handleDownload()}
                >
                  {t("downloadButton")}
                </Button>
              )
            }
          />
        ) : null}
        {update ? (
          <VersionRow
            label={t("newVersion")}
            version={versionLabel(update, unknownVersion)}
            details={
              <>
                <CommitDate date={update.date} />
                <NotesLink url={update.url} />
              </>
            }
            note={
              canAsk
                ? reason
                  ? t("downloadedReadyWithReason", { reason, admin })
                  : t("downloadedReady", { admin })
                : t("askOwnerNote", { admin })
            }
            warning={
              newer ? t("newerKazusaNote", { version: newer }) : undefined
            }
            action={
              canAsk ? (
                <Button
                  tone={newer ? "soft" : "primary"}
                  size="sm"
                  pending={asking}
                  onClick={openUpdateSaveDialog}
                >
                  {t("askAdminButton", { admin })}
                </Button>
              ) : null
            }
          />
        ) : null}
      </SettingsGroup>

      {downloading ? (
        <div className="flex flex-col gap-1.5">
          <WorldDownloadBar
            title={`${credit.name} ${check?.latest?.version ?? ""}`.trim()}
            download={download}
          />
          <p className="text-xs text-ui-soft">
            {t("downloadingAdminNote", { admin })}
          </p>
        </div>
      ) : null}
    </SettingsSection>
  );
}

function KazusaVersion() {
  const t = useTranslations("settingsPages.updates");
  const { status, error, checking, phase, check, update } = useUpdate();
  const busy = phase !== null || !!status?.blocked;

  async function handleUpdate(to: UpdateChannel) {
    try {
      await update(to);
    } catch (failure) {
      toast.error(t("kazusa.updateFailedToast"), {
        description: failure instanceof Error ? failure.message : undefined,
      });
    }
  }

  const skipped = useSkippedUpdateVersion();
  const development = status?.development;
  const release = status?.release;
  const newChanges =
    development?.status === "newer" && development.changes
      ? t("kazusa.newChanges", { count: development.changes })
      : null;

  const releaseNoteText = (target: UpdateTarget | null | undefined) => {
    if (!target || target.installable || target.status !== "newer") {
      return undefined;
    }
    if (target.build === "building") return t("releaseNote.building");
    if (target.build === "failed") return t("releaseNote.failed");
    return undefined;
  };

  return (
    <SettingsSection
      title={t("kazusa.title")}
      description={t("kazusa.description")}
      action={
        <Button
          tone="ghost"
          size="sm"
          pending={checking}
          disabled={phase !== null}
          icon={<RefreshCwIcon aria-hidden />}
          onClick={() => void check()}
        >
          {t("kazusa.checkAgain")}
        </Button>
      }
    >
      {status?.failed ? (
        <Callout
          tone="danger"
          icon={<CircleAlertIcon />}
          title={t("kazusa.updateFailedTitle", {
            version: status.failed.version,
          })}
        >
          {t("kazusa.updateFailedBody", { error: status.failed.error })}
        </Callout>
      ) : null}

      {status ? (
        <SettingsGroup>
          <VersionRow
            label={t("kazusa.thisCopy")}
            version={status.current.version ?? t("kazusa.unknownVersion")}
            details={
              status.current.branch && status.current.branch !== "main" ? (
                <>
                  <Dot />
                  <span className="truncate">
                    {t("kazusa.onBranch", { branch: status.current.branch })}
                  </span>
                </>
              ) : null
            }
          />
          {status.error ? null : (
            <>
              <VersionRow
                label={t("kazusa.latestRelease")}
                version={release?.version ?? null}
                details={
                  release ? (
                    <>
                      <Dot />
                      <span>
                        <Ago date={release.date} />
                      </span>
                      <NotesLink url={release.url} />
                    </>
                  ) : null
                }
                note={
                  release?.version === skipped
                    ? t("kazusa.skippedNote")
                    : releaseNoteText(release)
                }
                action={
                  release ? (
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {release.status === "newer" &&
                      release.version !== skipped ? (
                        <Button
                          tone="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() => skipUpdate(release.version)}
                        >
                          {t("kazusa.skipButton")}
                        </Button>
                      ) : null}
                      <TargetAction
                        target={release}
                        hostUrl={status.updateUrl}
                        primary
                        disabled={busy}
                        onUpdate={() => void handleUpdate("release")}
                      />
                    </div>
                  ) : null
                }
              />
              {/* A host only offers releases. */}
              {status.updateUrl ? null : (
                <VersionRow
                  label={t("kazusa.development")}
                  version={development?.version ?? null}
                  details={
                    development ? (
                      <>
                        <Dot />
                        <span>
                          <Ago date={development.date} />
                        </span>
                        {newChanges ? (
                          <>
                            <Dot />
                            <span>{newChanges}</span>
                          </>
                        ) : null}
                      </>
                    ) : null
                  }
                  note={
                    development?.installable === false
                      ? t("kazusa.devNotInstallableNote")
                      : t("kazusa.devInstallableNote")
                  }
                  action={
                    development &&
                    (development.installable ||
                      development.status === "current" ||
                      development.status === "older") ? (
                      <TargetAction
                        target={development}
                        primary={false}
                        disabled={busy}
                        onUpdate={() => void handleUpdate("development")}
                      />
                    ) : null
                  }
                />
              )}
            </>
          )}
        </SettingsGroup>
      ) : error ? null : (
        <Note>{t("kazusa.checking")}</Note>
      )}

      {phase ? (
        <ProgressNotice phase={phase} />
      ) : status?.error || error ? (
        <Callout tone="danger">{status?.error ?? error?.message}</Callout>
      ) : status?.blocked ? (
        <Note>
          {status.blockedCode === "container" ||
          status.blockedCode === "dirty" ||
          status.blockedCode === "unsupervised"
            ? t(`kazusa.blocked.${status.blockedCode}`)
            : status.blocked}
        </Note>
      ) : null}
    </SettingsSection>
  );
}

export function UpdateSettings() {
  const t = useTranslations("settingsPages.updates");
  return (
    <SettingsPage title={t("title")} description={t("description")}>
      <KazusaVersion />
      <WorldVersion />
    </SettingsPage>
  );
}
