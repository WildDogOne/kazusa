import {
  TIMELINE_KINDS,
  timelineKindOf,
  type JournalEvent,
  type TimelineKind,
} from "@kazusa/client";
import { simDayStart, simPhase, type DayPhase } from "@/lib/time/sim";

export type TimelineFacetId = "task" | "social" | "chat" | "mind" | "world";

export interface TimelineFacetSpec {
  readonly id: TimelineFacetId;
  readonly kinds: readonly TimelineKind[];
}

export const TIMELINE_FACETS: readonly TimelineFacetSpec[] = [
  {
    id: "social",
    kinds: ["location.noticed"],
  },
  {
    id: "mind",
    kinds: ["memory.consolidated"],
  },
  {
    id: "chat",
    kinds: [
      "chat.created",
      "chat.members_changed",
      "chat.renamed",
      "attention.decided",
      "message.spoken",
      "message.texted",
    ],
  },
  {
    id: "task",
    kinds: ["task.started", "task.delayed", "task.stopped"],
  },
  {
    id: "world",
    kinds: ["clock.changed"],
  },
];

export type TimelineKindKey =
  | "task_started"
  | "task_delayed"
  | "task_stopped"
  | "message_spoken"
  | "message_texted"
  | "chat_created"
  | "chat_renamed"
  | "chat_members_changed"
  | "clock_changed"
  | "attention_decided"
  | "location_noticed"
  | "memory_consolidated";

export const KIND_KEY: Record<TimelineKind, TimelineKindKey> = {
  "task.started": "task_started",
  "task.delayed": "task_delayed",
  "task.stopped": "task_stopped",
  "message.spoken": "message_spoken",
  "message.texted": "message_texted",
  "chat.created": "chat_created",
  "chat.renamed": "chat_renamed",
  "chat.members_changed": "chat_members_changed",
  "clock.changed": "clock_changed",
  "attention.decided": "attention_decided",
  "location.noticed": "location_noticed",
  "memory.consolidated": "memory_consolidated",
};

export const KIND_FACET: Record<TimelineKind, TimelineFacetId> = {
  "task.started": "task",
  "task.delayed": "task",
  "task.stopped": "task",
  "location.noticed": "social",
  "message.spoken": "chat",
  "message.texted": "chat",
  "chat.created": "chat",
  "chat.renamed": "chat",
  "chat.members_changed": "chat",
  "attention.decided": "chat",
  "memory.consolidated": "mind",
  "clock.changed": "world",
};

export const HIGHLIGHT_KINDS: readonly TimelineKind[] = [
  "task.started",
  "task.delayed",
  "memory.consolidated",
];

const NOISE_IN_DEFAULT = new Set<TimelineKind>([
  "clock.changed",
  "location.noticed",
  "task.stopped",
]);

export const DEFAULT_TIMELINE_KINDS: readonly TimelineKind[] =
  TIMELINE_KINDS.filter((kind) => !NOISE_IN_DEFAULT.has(kind));

const PRESET_KINDS = {
  highlights: HIGHLIGHT_KINDS,
  activity: DEFAULT_TIMELINE_KINDS,
  everything: TIMELINE_KINDS,
  spoken: ["message.spoken"],
  texted: ["message.texted"],
} as const satisfies Record<string, readonly TimelineKind[]>;

export type TimelinePreset = keyof typeof PRESET_KINDS;

/** In the order shown: how much of the world, then only what is said. */
export const TIMELINE_PRESETS = Object.keys(PRESET_KINDS) as TimelinePreset[];

export function kindsForPreset(
  preset: TimelinePreset,
): readonly TimelineKind[] {
  return PRESET_KINDS[preset];
}

export function presetOfKinds(
  kinds: readonly TimelineKind[],
): TimelinePreset | null {
  const same = (target: readonly TimelineKind[]) =>
    kinds.length === target.length && target.every((k) => kinds.includes(k));
  return TIMELINE_PRESETS.find((preset) => same(PRESET_KINDS[preset])) ?? null;
}

export function effectiveTimelineKinds(
  param: readonly TimelineKind[],
): readonly TimelineKind[] {
  return param.length ? param : DEFAULT_TIMELINE_KINDS;
}

export function timelineKindsParam(
  kinds: readonly TimelineKind[],
): TimelineKind[] | null {
  const isDefault =
    kinds.length === DEFAULT_TIMELINE_KINDS.length &&
    DEFAULT_TIMELINE_KINDS.every((kind) => kinds.includes(kind));
  return isDefault ? null : [...kinds];
}

export type ChronicleRow =
  | {
      readonly type: "day";
      readonly key: string;
      readonly start: number;
      readonly count: number;
    }
  | {
      readonly type: "phase";
      readonly key: string;
      readonly dayStart: number;
      readonly phase: DayPhase;
    }
  | {
      readonly type: "event";
      readonly key: string;
      readonly event: JournalEvent;
      readonly dayStart: number;
      readonly phase: DayPhase;
    }
  | {
      readonly type: "burst";
      readonly key: string;
      readonly category: "task" | "message";
      readonly label: string;
      readonly chatId?: string;
      readonly events: readonly JournalEvent[];
      readonly dayStart: number;
      readonly phase: DayPhase;
    }
  | {
      /** Messages the people followed only heard, whatever chats they were in. */
      readonly type: "heard";
      readonly key: string;
      readonly events: readonly MessageSentEvent[];
      readonly dayStart: number;
      readonly phase: DayPhase;
    };

export type MessageSentEvent = Extract<JournalEvent, { kind: "message.sent" }>;

function burstSignature(event: JournalEvent): {
  readonly category: "task" | "message";
  readonly key: string;
  readonly label: string;
  readonly chatId?: string;
} | null {
  if (event.kind === "task.started" && !event.payload.monologue) {
    return {
      category: "task",
      key: `task:${event.payload.type}`,
      label: event.payload.type,
    };
  }
  if (event.kind === "message.sent" && event.chatId) {
    return {
      category: "message",
      key: `msg:${event.chatId}`,
      label: event.chatId,
      chatId: event.chatId,
    };
  }
  return null;
}

/**
 * Groups newest-first events by sim day and phase of day, collapsing
 * consecutive quiet task starts of the same category or message bursts in the
 * same chat.
 *
 * With `following`, chats where none of them said anything fold together into
 * one row until something of theirs comes: what they said is what stands out.
 *
 * A folded row is named by its oldest event, so it stays the same row, open if
 * it was opened, as new ones join it.
 */
export function buildChronicle(
  events: readonly JournalEvent[],
  following?: ReadonlySet<string>,
): ChronicleRow[] {
  const countsByDay = new Map<number, number>();
  for (const event of events) {
    const start = simDayStart(event.simTime);
    countsByDay.set(start, (countsByDay.get(start) ?? 0) + 1);
  }

  const rows: ChronicleRow[] = [];
  let currentDay: number | null = null;
  let currentPhase: DayPhase | null = null;

  let index = 0;
  while (index < events.length) {
    const event = events[index];
    const dayStart = simDayStart(event.simTime);
    const phase = simPhase(event.simTime);

    if (dayStart !== currentDay) {
      currentDay = dayStart;
      currentPhase = null;
      rows.push({
        type: "day",
        key: `day-${dayStart}`,
        start: dayStart,
        count: countsByDay.get(dayStart) ?? 0,
      });
    }
    if (phase !== currentPhase) {
      currentPhase = phase;
      rows.push({
        type: "phase",
        key: `phase-${dayStart}-${phase}-${event.id}`,
        dayStart,
        phase,
      });
    }

    const sig = burstSignature(event);
    if (sig) {
      const group: JournalEvent[] = [event];
      let nextIndex = index + 1;
      while (nextIndex < events.length) {
        const candidate = events[nextIndex];
        if (
          simDayStart(candidate.simTime) !== dayStart ||
          simPhase(candidate.simTime) !== phase
        ) {
          break;
        }
        const candidateSig = burstSignature(candidate);
        if (!candidateSig || candidateSig.key !== sig.key) break;
        group.push(candidate);
        nextIndex += 1;
      }

      const messages = group.filter((e) => e.kind === "message.sent");
      if (
        following?.size &&
        messages.length > 0 &&
        !messages.some((e) => following.has(e.payload.senderId))
      ) {
        const above = rows.at(-1);
        if (above?.type === "heard")
          rows[rows.length - 1] = {
            ...above,
            key: `heard-${messages[messages.length - 1].id}`,
            events: [...above.events, ...messages],
          };
        else
          rows.push({
            type: "heard",
            key: `heard-${messages[messages.length - 1].id}`,
            events: messages,
            dayStart,
            phase,
          });
        index = nextIndex;
        continue;
      }

      // Even one line of theirs shows whole, as a burst does.
      if (group.length >= 2 || (following?.size && messages.length > 0)) {
        rows.push({
          type: "burst",
          key: `burst-${group[group.length - 1].id}`,
          category: sig.category,
          label: sig.label,
          chatId: sig.chatId,
          events: group,
          dayStart,
          phase,
        });
        index = nextIndex;
        continue;
      }
    }

    rows.push({
      type: "event",
      key: `e-${event.id}`,
      event,
      dayStart,
      phase,
    });
    index += 1;
  }

  return rows;
}

export interface EventNameLookup {
  readonly characterName: (id: string) => string;
  readonly placeName: (id: string) => string;
  readonly chatTitle: (id: string) => string;
  readonly kindLabel: (kind: TimelineKind) => string;
  readonly clockTerms: readonly string[];
}

/** Matches a journal event against a free-text filter using resolved names. */
export function matchesEventQuery(
  event: JournalEvent,
  rawQuery: string,
  names: EventNameLookup,
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;

  const has = (text: string | undefined) =>
    Boolean(text && text.toLowerCase().includes(q));

  if (has(names.kindLabel(timelineKindOf(event)))) return true;
  if (event.actors.some((id) => has(names.characterName(id)) || has(id)))
    return true;
  if (
    event.placeId &&
    (has(names.placeName(event.placeId)) || has(event.placeId))
  )
    return true;
  if (event.chatId && has(names.chatTitle(event.chatId))) return true;

  switch (event.kind) {
    case "task.started":
      return (
        has(event.payload.type) ||
        has(event.payload.description) ||
        has(event.payload.monologue) ||
        has(event.payload.spot) ||
        has(event.payload.unknown) ||
        (event.payload.where
          ? has(names.placeName(event.payload.where))
          : false) ||
        (event.payload.from ? has(names.placeName(event.payload.from)) : false)
      );
    case "task.delayed":
      return has(event.payload.reason) || has(event.payload.monologue);
    case "task.stopped":
      return has(event.payload.type) || has(event.payload.description);
    case "message.sent":
      return (
        has(event.payload.preview) ||
        has(names.characterName(event.payload.senderId))
      );
    case "chat.created":
      return (
        has(event.payload.title) ||
        event.payload.members.some((id) => has(names.characterName(id)))
      );
    case "chat.renamed":
      return has(event.payload.title);
    case "chat.members_changed":
      return (
        event.payload.added.some((id) => has(names.characterName(id))) ||
        event.payload.removed.some((id) => has(names.characterName(id)))
      );
    case "clock.changed":
      return names.clockTerms.some((term) => has(term));
    case "attention.decided":
      return (
        event.payload.lines.some(
          (line) =>
            has(line.excerpt) ||
            has(names.characterName(line.sender)) ||
            has(names.chatTitle(line.chatId)),
        ) ||
        has(event.payload.activity?.description) ||
        (event.payload.tunedOut
          ? has(names.chatTitle(event.payload.tunedOut))
          : false)
      );
    case "location.noticed":
      return (
        has(event.payload.word) ||
        has(names.placeName(event.payload.placeId)) ||
        (event.payload.between
          ? has(names.placeName(event.payload.between))
          : false) ||
        event.payload.subjects.some((id) => has(names.characterName(id)))
      );
    case "memory.consolidated":
      return (
        has(event.payload.dream) ||
        event.payload.pages.some((p) => has(p)) ||
        event.payload.newPages.some((p) => has(p))
      );
  }
}
