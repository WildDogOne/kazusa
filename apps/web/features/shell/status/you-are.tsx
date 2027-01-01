"use client";

import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { TextButton } from "@/ui/button";
import { useAccess } from "@/hooks/use-access";
import { usePlace, usePlayer } from "@/hooks/use-location";
import { useSelection } from "@/hooks/use-selection";
import { useSources } from "@/lib/source/provider";
import { useActivityText } from "@/hooks/use-activity-label";
import { useMyActivity } from "@/hooks/use-my-activity";
import { taskIcon } from "@/lib/state/task-icon";
import {
  openActivityDialog,
  openPlayDialog,
  openVisitorWelcome,
} from "@/lib/state/ui-store";
import { Tooltip } from "@/ui/tooltip";
import { STATUS_LINK } from "./look";

/**
 * Who the person is here and where they are, the same in the bar and on a
 * phone.
 */
export function useYouAre() {
  const t = useTranslations("shell.status.youAre");
  const { player: who, watching } = useSources();
  const player = usePlayer();
  const place = usePlace(player.placeId);
  const { canPlay, isReadOnly, isLoading } = useAccess();
  const visitor = isReadOnly && !isLoading;
  return {
    shown: watching || Boolean(who.id),
    watching,
    name: watching ? t("observer") : who.name,
    id: who.id,
    place: watching ? undefined : place,
    visitor,
    /** Opens Play as, or for a visitor what they were told on arriving. */
    switchWho: visitor
      ? openVisitorWelcome
      : canPlay
        ? () => openPlayDialog()
        : undefined,
    switchLabel: visitor
      ? t("switchVisitor")
      : watching
        ? t("switchWatching")
        : t("switchPlaying"),
  };
}

/**
 * "You are Sensei at Schale": who they play (or an observer) opens Play as; the
 * place opens that place.
 */
export function YouAreItem() {
  const t = useTranslations("shell.status.youAre");
  const you = useYouAre();
  const [, select] = useSelection();
  if (!you.shown) return null;
  const who = (chunks: ReactNode) =>
    you.switchWho ? (
      <Tooltip label={you.switchLabel}>
        <TextButton className={STATUS_LINK} onClick={you.switchWho}>
          {chunks}
        </TextButton>
      </Tooltip>
    ) : (
      <span className="font-bold text-ui-ink">{chunks}</span>
    );
  return (
    <span className="inline-flex min-w-0 items-center gap-1 whitespace-nowrap">
      {you.place
        ? t.rich("withPlace", {
            name: you.name,
            place: you.place.name,
            who,
            placeLink: (chunks) => (
              <TextButton
                className={`${STATUS_LINK} min-w-0`}
                onClick={() =>
                  void select({ kind: "place", id: you.place?.id ?? "" })
                }
              >
                <span className="truncate">{chunks}</span>
              </TextButton>
            ),
          })
        : t.rich("withoutPlace", { name: you.name, who })}
    </span>
  );
}

/**
 * What they have who they play doing, only while there is something: it stands
 * until they change it, so it's easy to forget.
 */
export function MyActivityItem() {
  const t = useTranslations("characters.activity");
  const { activity, change } = useMyActivity();
  const activityText = useActivityText();
  if (!activity || !change) return null;
  const Icon = taskIcon(activity.type);
  return (
    <Tooltip label={t("change")}>
      <TextButton
        className={`${STATUS_LINK} max-w-64 min-w-0`}
        onClick={openActivityDialog}
      >
        <Icon aria-hidden />
        <span className="truncate">{activityText(activity)}</span>
      </TextButton>
    </Tooltip>
  );
}
