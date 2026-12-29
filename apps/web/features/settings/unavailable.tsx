"use client";

import type { Domain } from "@kazusa/client";
import { PlugZapIcon, UnplugIcon } from "lucide-react";
import { useTranslations } from "use-intl";
import { useSources } from "@/lib/source/provider";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/settings";
import { useOpenSettings } from "./search-params";

export function Unavailable({
  requires,
  title,
}: {
  requires: readonly Domain[];
  title?: string;
}) {
  const t = useTranslations("settingsPages.unavailable");
  const { resolved, reachable, backendError, retryBackend } = useSources();
  const openSettings = useOpenSettings();
  const missing = requires.filter(
    (domain) => resolved[domain] === "unavailable",
  );

  if (!reachable) {
    return (
      <Callout
        tone="danger"
        icon={<UnplugIcon />}
        title={t("unreachableTitle")}
        action={
          <div className="flex flex-wrap gap-2">
            <Button size="sm" tone="soft" onClick={retryBackend}>
              {t("retry")}
            </Button>
            <Button
              size="sm"
              tone="ghost"
              onClick={() => openSettings("connection")}
            >
              {t("connection")}
            </Button>
          </div>
        }
      >
        {t("unreachableBody", {
          reason: backendError?.message ?? t("noAnswer"),
        })}
      </Callout>
    );
  }

  return (
    <Callout icon={<PlugZapIcon />} title={title ?? t("defaultTitle")}>
      {t.rich("needs", {
        domains: (missing.length ? missing : requires).join(", "),
        code: (chunks) => (
          <span className="font-[ui-monospace,monospace] text-xs">
            {chunks}
          </span>
        ),
      })}
    </Callout>
  );
}
