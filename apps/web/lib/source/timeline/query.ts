import {
  timelineKindOf,
  type JournalEvent,
  type TimelineQuery,
} from "@kazusa/client";

/**
 * Events a page of the feed holds. The first screen shows about ten, and the
 * feed's rows cost most of opening the tab (ui-sdk's Timeline places each
 * one).
 */
export const TIMELINE_PAGE_SIZE = 50;

/** Same filters as the plugin route, for the live tail it hasn't filtered. */
export function matchesTimelineQuery(
  event: JournalEvent,
  query: TimelineQuery,
) {
  if (query.kinds?.length && !query.kinds.includes(timelineKindOf(event)))
    return false;
  const actors = query.actors;
  if (actors?.length && !event.actors.some((actor) => actors.includes(actor)))
    return false;
  if (
    query.chats?.length &&
    (!event.chatId || !query.chats.includes(event.chatId))
  )
    return false;
  return true;
}
