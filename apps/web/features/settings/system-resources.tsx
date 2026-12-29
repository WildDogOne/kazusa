"use client";

import type { MachineResource } from "@kazusa/client";
import { TriangleAlertIcon } from "lucide-react";
import { useTranslations } from "use-intl";
import { useMachine } from "@/hooks/use-machine";
import { Gauge } from "@/ui/meter";
import { SettingsSection } from "@/ui/settings";
import { Remedies } from "../shell/status/machine";

const GB = 2 ** 30;

/** How much of its machine the world uses, for its owner, where it can tell. */
export function SystemResources() {
  const t = useTranslations("settingsPages.usage.resources");
  const tStatus = useTranslations("shell.status.machine.badge");
  const resources = useMachine();
  if (resources.length === 0) return null;
  const readingOf = ({ resource, used, limit }: MachineResource) =>
    resource === "processor"
      ? t("share", { share: used / limit })
      : t("gigabytes", { used: used / GB, limit: limit / GB });
  return (
    <SettingsSection title={t("title")} description={t("description")}>
      <div className="grid gap-5 sm:grid-cols-3">
        {resources.map((one) => {
          const reading = readingOf(one);
          return (
            <Gauge
              key={one.resource}
              label={t(one.resource)}
              value={Math.min((one.used / one.limit) * 100, 100)}
              reading={
                <>
                  <span className="normal-case tabular-nums">{reading}</span>
                  {one.isLow ? <TriangleAlertIcon className="ms-0.5" /> : null}
                </>
              }
              readingText={
                one.isLow ? `${reading}, ${tStatus(one.resource)}` : reading
              }
              tone={one.isLow ? "pressing" : "fine"}
            />
          );
        })}
      </div>
      <Remedies
        shortages={resources.filter(({ isLow }) => isLow)}
        align="start"
      />
    </SettingsSection>
  );
}
