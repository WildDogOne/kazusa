"use client";

import type { CharacterSummary, TaskSummary } from "@kazusa/client";
import { FootprintsIcon, MapPinIcon, UsersIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useCharacterStatus } from "@/hooks/use-characters";
import { useSimNow } from "@/hooks/use-clock";
import { useLocationRecord, usePlaces } from "@/hooks/use-location";
import { useSelection } from "@/hooks/use-selection";
import { useFormatters } from "@/lib/i18n/format";
import { placeName } from "@kazusa/pages/map";
import { positionAt } from "@/lib/location/positions";
import { useActivityLabel, useActivityText } from "@/hooks/use-activity-label";
import { useMyActivity } from "@/hooks/use-my-activity";
import { openActivityDialog } from "@/lib/state/ui-store";
import { Button } from "@/ui/button";
import { taskIcon } from "@/lib/state/task-icon";
import { formatSimTime, progress } from "@/lib/time/sim";
import { cx } from "@/ui/cx";
import { DetailSection } from "@/ui/detail";
import { PersonChip } from "./person-chip";

/**
 * What they're doing, where, and with whom: a line each, under one heading.
 * Offstage or never placed, a sentence says so instead.
 */
export function RightNow({
  character,
  company,
  yours = false,
}: {
  character: CharacterSummary;
  company: readonly CharacterSummary[];
  /** The one you play: you say what they're doing. */
  yours?: boolean;
}) {
  const t = useTranslations("characters.rightNow");
  const fmt = useFormatters();
  const status = useCharacterStatus(
    character.kind === "agent" ? character.id : undefined,
  );
  const places = usePlaces();
  const record = useLocationRecord(character.id);
  const now = useSimNow();
  const [, select] = useSelection();
  const { change } = useMyActivity();
  const tActivity = useTranslations("characters.activity");
  const position = record && now !== 0 ? positionAt(record, now) : undefined;
  const task = status?.task;

  const empty =
    status?.onstage === false
      ? status.queued > 0
        ? t("inactiveWaiting", { count: status.queued })
        : t("inactive")
      : !task && !position
        ? character.kind === "npc"
          ? t("notSimulated")
          : character.kind === "agent" && !status
            ? t("noStatus")
            : t("notPlaced")
        : null;

  return (
    <DetailSection
      title={t("title")}
      action={
        yours && change ? (
          <Button tone="link" size="sm" onClick={openActivityDialog}>
            {tActivity(task ? "change" : "set")}
          </Button>
        ) : null
      }
    >
      {empty ? (
        <p className="text-[0.8125rem] text-ui-soft">{empty}</p>
      ) : (
        <>
          {task ? <Task task={task} now={now} /> : null}
          {position && places ? (
            position.kind === "traveling" ? (
              <Line
                icon={<FootprintsIcon />}
                trailing={t("arrivesAt", {
                  time: formatSimTime(position.trip.arriveAt),
                })}
              >
                <span className="flex min-w-0 items-center gap-1">
                  {t.rich("toPlace", {
                    name: placeName(places, position.trip.to),
                    to: (chunks) => (
                      <span className="shrink-0 text-ui-soft">{chunks}</span>
                    ),
                    place: (chunks) => (
                      <PlaceLink
                        name={chunks}
                        onOpen={() =>
                          void select({ kind: "place", id: position.trip.to })
                        }
                      />
                    ),
                  })}
                </span>
              </Line>
            ) : (
              <Line
                icon={<MapPinIcon />}
                trailing={
                  position.since !== 0
                    ? t("durationHere", {
                        duration: fmt.duration(
                          Math.max(0, now - position.since),
                        ),
                      })
                    : undefined
                }
              >
                <PlaceLink
                  name={placeName(places, position.placeId)}
                  onOpen={() =>
                    void select({ kind: "place", id: position.placeId })
                  }
                />
              </Line>
            )
          ) : null}
          {company.length ? (
            <Line icon={<UsersIcon />} label={t("with")}>
              <ul className="flex flex-wrap gap-1">
                {company.map((m) => (
                  <li key={m.id}>
                    <PersonChip person={m} />
                  </li>
                ))}
              </ul>
            </Line>
          ) : null}
        </>
      )}
    </DetailSection>
  );
}

/** An icon, the value, and an optional time at the end. */
function Line({
  icon,
  label,
  trailing,
  children,
}: {
  icon: ReactNode;
  /** Names the icon for assistive tech, where the value alone doesn't. */
  label?: string;
  trailing?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-start gap-2.5 text-sm">
      <span
        aria-hidden={label ? undefined : true}
        aria-label={label}
        role={label ? "img" : undefined}
        className="flex h-7 shrink-0 items-center text-ui-soft [&_svg]:size-4"
      >
        {icon}
      </span>
      <div className="flex min-h-7 min-w-0 flex-1 items-center">{children}</div>
      {trailing ? (
        <span className="flex h-7 shrink-0 items-center text-xs font-semibold text-ui-soft tabular-nums">
          {trailing}
        </span>
      ) : null}
    </div>
  );
}

function PlaceLink({ name, onOpen }: { name: ReactNode; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="min-w-0 truncate rounded-md text-start font-bold hover:text-ui-primary focus-visible:outline-2 focus-visible:outline-ui-primary"
    >
      {name}
    </button>
  );
}

/** The task in their words, its time left, and how far along it is. */
function Task({ task, now }: { task: TaskSummary; now: number }) {
  const t = useTranslations("characters.rightNow");
  const fmt = useFormatters();
  const activityLabel = useActivityLabel();
  const activityText = useActivityText();
  const [expanded, setExpanded] = useState(false);
  const Icon = taskIcon(task.type);
  return (
    <div className="flex flex-col gap-1.5">
      <Line
        icon={<Icon />}
        label={activityLabel(task.type, true)}
        trailing={
          task.endAt === undefined
            ? undefined
            : now !== 0 && task.endAt > now
              ? t("timeLeft", { duration: fmt.duration(task.endAt - now) })
              : t("due")
        }
      >
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className={cx(
            "py-1 text-start leading-snug font-semibold text-pretty outline-none focus-visible:outline-2 focus-visible:outline-ui-primary",
            !expanded && "line-clamp-2",
          )}
        >
          {activityText(task)}
        </button>
      </Line>
      {task.endAt === undefined ? null : (
        <TaskProgress startedAt={task.startedAt} endAt={task.endAt} now={now} />
      )}
    </div>
  );
}

function TaskProgress({
  startedAt,
  endAt,
  now,
}: {
  startedAt: number;
  endAt: number;
  now: number;
}) {
  const t = useTranslations("characters.rightNow");
  const fraction = now !== 0 ? progress(startedAt, endAt, now) : 0;
  const span = `${formatSimTime(startedAt)}–${formatSimTime(endAt)}`;
  return (
    <div
      className="ms-6.5 h-1 overflow-hidden rounded-full bg-ui-tint"
      role="progressbar"
      aria-label={t("taskProgress", { span })}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(fraction * 100)}
    >
      <div
        className="h-full rounded-full bg-ui-primary transition-[width] duration-700 motion-reduce:transition-none"
        style={{ width: `${fraction * 100}%` }}
      />
    </div>
  );
}
