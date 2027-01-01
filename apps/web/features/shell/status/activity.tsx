"use client";

import type { CharacterStatus, CharacterSummary } from "@kazusa/client";
import { ChevronUpIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { useActivityText } from "@/hooks/use-activity-label";
import { useCast } from "@/hooks/use-characters";
import { useSelection } from "@/hooks/use-selection";
import { useLiveStore } from "@/lib/live/state";
import { statusOf } from "@/lib/state/grouping";
import { ListRow, ListRows } from "@/ui/list";
import {
  Popover,
  PopoverContent,
  PopoverText,
  PopoverTitle,
  PopoverTrigger,
} from "@/ui/popover";
import { CharacterAvatar } from "../../characters/character-avatar";
import { STATUS_LINK } from "./look";

const GROUP_KEYS = ["thinking", "composing", "waiting"] as const;
type Busy = (typeof GROUP_KEYS)[number];

const LISTED = 30;

interface Row {
  readonly character: CharacterSummary;
  readonly status: CharacterStatus;
}

/** Who in the cast is busy right now, by what they're busy with. */
export function useActivity() {
  const cast = useCast();
  const statuses = useLiveStore((state) => state.statuses);
  return useMemo(() => {
    const groups = new Map<Busy, Row[]>(GROUP_KEYS.map((key) => [key, []]));
    for (const character of cast) {
      const status = statuses.get(character.id);
      const key = statusOf(status);
      if (status && groups.has(key as Busy))
        groups.get(key as Busy)?.push({ character, status });
    }
    const counts = GROUP_KEYS.map((key) => ({
      key,
      rows: groups.get(key) ?? [],
    }));
    return {
      groups: counts.filter((group) => group.rows.length > 0),
      total: counts.reduce((total, group) => total + group.rows.length, 0),
    };
  }, [cast, statuses]);
}

/**
 * Everyone busy, grouped; picking someone opens them. Shared by the bar's popup
 * and the phone's More sheet.
 */
export function ActivityList({ onPicked }: { onPicked?: () => void }) {
  const t = useTranslations("shell.status.activity");
  const { groups } = useActivity();
  const [, select] = useSelection();
  const activityText = useActivityText();
  const detailOf = (key: Busy, status: CharacterStatus): string | undefined => {
    if (key === "waiting") {
      return status.task
        ? t("waitingWithTask", {
            count: status.queued,
            task: activityText(status.task),
          })
        : t("waitingCount", { count: status.queued });
    }
    return status.task && activityText(status.task);
  };
  if (groups.length === 0) return <PopoverText>{t("empty")}</PopoverText>;
  return (
    <div className="-mx-2 flex flex-col gap-3">
      {groups.map((group) => {
        const heading = t(`groups.${group.key}.heading`);
        return (
          <section
            key={group.key}
            aria-label={heading}
            className="flex flex-col"
          >
            <h3 className="px-2 text-xs font-bold text-ui-soft">
              {t("groupHeading", { heading, count: group.rows.length })}
            </h3>
            <p className="px-2 pb-1 text-xs text-ui-soft">
              {t(`groups.${group.key}.about`)}
            </p>
            <ListRows>
              {group.rows.slice(0, LISTED).map(({ character, status }) => (
                <li key={character.id}>
                  <ListRow
                    leading={
                      <CharacterAvatar
                        id={character.id}
                        name={character.name}
                        avatarUrl={character.avatarUrl}
                        kind={character.kind}
                        size="sm"
                        decorative
                      />
                    }
                    title={character.name}
                    sub={detailOf(group.key, status)}
                    onClick={() => {
                      void select({ kind: "character", id: character.id });
                      onPicked?.();
                    }}
                  />
                </li>
              ))}
            </ListRows>
            {group.rows.length > LISTED ? (
              <p className="px-3 text-xs text-ui-soft">
                {t("more", { count: group.rows.length - LISTED })}
              </p>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

export function ActivityItem() {
  const t = useTranslations("shell.status.activity");
  const { total } = useActivity();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={STATUS_LINK}
        aria-label={t("triggerLabel", { count: total })}
      >
        <span>
          {t("title")}{" "}
          <span className="inline-block min-w-[3ch] text-end tabular-nums">
            {total}
          </span>
        </span>
        <ChevronUpIcon aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        className="max-h-[min(32rem,70dvh)] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto"
      >
        <PopoverTitle>{t("title")}</PopoverTitle>
        <ActivityList onPicked={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
