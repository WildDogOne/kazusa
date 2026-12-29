"use client";

import { useTranslations } from "use-intl";
import type { WorldDownload } from "@/lib/run-script";
import { cx } from "@/ui/cx";
import { ProgressBar } from "@/ui/progress";

/** Roughly how many minutes are left, once enough has come in to tell. */
function remainingMinutes(download: WorldDownload): number | null {
  if (download.percent < 5 || download.percent >= 100) return null;
  const elapsed = download.updatedAt - download.startedAt;
  const left = (elapsed / download.percent) * (100 - download.percent);
  return Math.round(left / 60_000);
}

/** A template's download as git reports it: a bar, a percent, time left. */
export function DownloadProgress({
  download,
  className,
}: {
  download: WorldDownload | undefined;
  className?: string;
}) {
  const t = useTranslations("setup.downloadProgress");
  const percent = download?.percent ?? 0;
  const indeterminate = !download || download.stage === "preparing";
  const left = download ? remainingMinutes(download) : null;
  const remainingText =
    left === null
      ? null
      : left < 1
        ? t("lessThanMinuteLeft")
        : t("minutesLeft", { minutes: left });
  const status = !download
    ? t("starting")
    : download.stage === "preparing"
      ? t("preparing")
      : download.stage === "updating" || download.stage === "checking"
        ? t("unpacking")
        : remainingText
          ? // Time left only where it fits beside the label.
            (["percentWithRemaining", "percent"] as const).map((key, at) => (
              <span
                key={key}
                className={at ? "@3xs:hidden" : "hidden @3xs:inline"}
              >
                {t(key, { percent, remaining: remainingText })}
              </span>
            ))
          : t("percent", { percent });

  return (
    <div role="status" className={cx("@container", className)}>
      <ProgressBar
        label={t("downloading")}
        value={indeterminate ? null : percent}
        statusText={status}
      />
    </div>
  );
}
