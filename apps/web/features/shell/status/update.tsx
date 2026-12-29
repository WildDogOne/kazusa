"use client";

import { TextButton } from "@/ui/button";
import { CircleArrowUpIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslations } from "use-intl";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useSkippedUpdateVersion } from "@/lib/update/skipped";
import { useAnnouncedRelease } from "@/hooks/use-update";
import {
  dismissUpdate,
  useDismissedUpdateVersion,
} from "@/lib/state/preferences-store";
import { toast } from "@/ui/toast";
import { useOpenSettings } from "../../settings/search-params";
import { STATUS_LINK } from "./look";

/**
 * A newer Kazusa, once its downloads are up: a notice that stays until it's
 * dismissed, and this item until Kazusa is updated. Both open Settings →
 * Updates, which installs it.
 */
export function useKazusaUpdate() {
  const t = useTranslations("shell.status.update");
  const release = useAnnouncedRelease();
  const dismissed = useDismissedUpdateVersion();
  const skipped = useSkippedUpdateVersion();
  const desktop = useMediaQuery("(min-width: 768px)");
  const openSettings = useOpenSettings();
  const version = release?.version === skipped ? undefined : release?.version;
  const shown = useRef<string | null>(null);
  const open = () => openSettings("updates");
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    const id = version ? `update:${version}` : null;
    // Installed from another page, or superseded by a newer release.
    if (shown.current && shown.current !== id) {
      toast.dismiss(shown.current);
      shown.current = null;
    }
    if (!desktop || !version || !id || dismissed === version) {
      if (shown.current) toast.dismiss(shown.current);
      shown.current = null;
      return;
    }
    shown.current = id;
    toast.info(t("availableTitle", { version }), {
      id,
      description: t("availableDescription"),
      duration: Infinity,
      action: {
        label: t("viewUpdate"),
        onAction: () => {
          dismissUpdate(version);
          openRef.current();
        },
      },
      onDismiss: () => dismissUpdate(version),
    });
  }, [version, dismissed, desktop, t]);

  return { version, open };
}

export function UpdateItem() {
  const t = useTranslations("shell.status.update");
  const { version, open } = useKazusaUpdate();
  if (!version) return null;
  return (
    <TextButton className={STATUS_LINK} onClick={open}>
      <CircleArrowUpIcon aria-hidden />
      {t("button", { version })}
    </TextButton>
  );
}
