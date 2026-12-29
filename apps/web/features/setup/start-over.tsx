"use client";

import { useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/settings";
import { SetupFrame } from "./setup-frame";

const OLD_WORLDS_DIR = "apps/kazusa/old-worlds";

/**
 * What a player sees when Kazusa was updated past the world they had: worlds an
 * older Kazusa made can't run or take updates any more. Starting over sets that
 * world aside (never deletes it) and opens setup (`lib/setup/setup.ts`).
 */
export function StartOver() {
  const t = useTranslations("setup.startOver");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startOver = async () => {
    setWorking(true);
    setError(null);
    const response = await fetch("/setup/start-over", { method: "POST" }).catch(
      () => null,
    );
    if (response?.ok) {
      window.location.reload();
      return;
    }
    const body = (await response?.json().catch(() => null)) as {
      error?: string;
    } | null;
    setError(body?.error ?? t("moveFailed"));
    setWorking(false);
  };

  return (
    <SetupFrame>
      <div className="flex flex-col gap-3">
        <h1 className="text-xl font-extrabold tracking-[-0.015em] text-ui-ink">
          {t("title")}
        </h1>
        <p className="text-sm leading-relaxed text-pretty text-ui-soft">
          {t("outdated")}
        </p>
        <p className="text-sm leading-relaxed text-pretty text-ui-soft">
          {t.rich("keepsOldWorld", {
            path: OLD_WORLDS_DIR,
            code: (chunks) => (
              <code className="font-[ui-monospace,monospace] text-xs text-ui-ink">
                {chunks}
              </code>
            ),
          })}
        </p>
        <p className="text-sm leading-relaxed text-pretty text-ui-soft">
          {t("apiKeyNote")}
        </p>
      </div>
      {error ? (
        <Callout tone="danger" title={t("errorTitle")}>
          {error}
        </Callout>
      ) : null}
      <div>
        <Button
          tone="primary"
          pending={working}
          onClick={() => void startOver()}
        >
          {t("action")}
        </Button>
      </div>
    </SetupFrame>
  );
}
