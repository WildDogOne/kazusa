"use client";

import type { CharacterSummary } from "@kazusa/client";
import { CanvasSpot, FaceButton, PersonPeek } from "@kazusa/pages/map";
import { memo } from "react";
import { useTranslations } from "use-intl";
import { useActivityLabel } from "@/hooks/use-activity-label";
import { usePageName } from "@/hooks/use-wiki";
import { useFormatters } from "@/lib/i18n/format";
import { taskIcon } from "@/lib/state/task-icon";
import { CharacterAvatar } from "../../characters/character-avatar";
import { usePresence } from "../../characters/presence";

/** Someone's face on the map, its ring following what their mind is doing. */
export function LiveFace({
  person,
  size = "sm",
}: {
  person: CharacterSummary;
  size?: "sm" | "md";
}) {
  return (
    <CharacterAvatar
      id={person.id}
      name={person.name}
      avatarUrl={person.avatarUrl}
      kind={person.kind}
      size={size}
      decorative
    />
  );
}

/** Someone between places, gliding along the road with the clock. */
export const Traveler = memo(function Traveler({
  person,
  x,
  y,
  selected,
  onSelect,
  onHover,
}: {
  person: CharacterSummary;
  x: number;
  y: number;
  selected: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string, on: boolean) => void;
}) {
  const t = useTranslations("world.map.traveler");
  return (
    <CanvasSpot
      x={x}
      y={y}
      glide="steady"
      layer={selected ? 10 : 1}
      className="pointer-events-auto"
    >
      <FaceButton
        label={t("label", { name: person.name })}
        selected={selected}
        onPress={() => onSelect(person.id)}
        onHover={(on) => onHover(person.id, on)}
        className="transition-[scale] duration-200 hover:scale-115"
      >
        <LiveFace person={person} />
      </FaceButton>
    </CanvasSpot>
  );
});

/**
 * The same quiet preview for someone on the map: who they are, what they're
 * doing and for how long, and where they are or are headed.
 */
export function LivePersonPeek({
  x,
  y,
  anchor,
  person,
  where,
  isPlayer,
  now,
}: {
  x: number;
  y: number;
  anchor: string;
  person: CharacterSummary;
  /** "At the library", "On the way to the station · 4 min". */
  where: string;
  isPlayer: boolean;
  /** Sim ms, for how long their task has left. */
  now: number;
}) {
  const t = useTranslations("world.map.personPeek");
  const fmt = useFormatters();
  const activityLabel = useActivityLabel();
  const { status, presence } = usePresence(person);
  const task = status?.task;
  const groupName = usePageName();
  // Only the nearest group, so it never outweighs the name.
  const group = person.groups?.[0] ? groupName(person.groups[0]) : undefined;
  const TaskIcon = taskIcon(task?.type);
  // What they're at, and what their mind is doing only while it's busy.
  const doing = [
    task ? activityLabel(task.type, true) : null,
    presence === "thinking" ||
    presence === "composing" ||
    presence === "offstage"
      ? t(`presence.${presence}`)
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <PersonPeek
      x={x}
      y={y}
      anchor={anchor}
      face={<LiveFace person={person} size="md" />}
      name={isPlayer ? t("youName", { name: person.name }) : person.name}
      group={group}
      doing={
        doing ? (
          <span className="flex items-center gap-1 text-[11px] font-bold text-ui-accent-ink">
            {task ? <TaskIcon aria-hidden className="size-3" /> : null}
            {doing}
          </span>
        ) : null
      }
      summary={person.summary}
      where={where}
    >
      {task?.description ? (
        <span className="flex flex-col gap-0.5">
          <span className="line-clamp-3 text-xs leading-snug font-bold">
            {task.description}
          </span>
          {task.endAt && task.endAt > now ? (
            <span className="text-[11px] text-ui-soft">
              {t("timeLeft", { duration: fmt.duration(task.endAt - now) })}
            </span>
          ) : null}
        </span>
      ) : null}
    </PersonPeek>
  );
}
