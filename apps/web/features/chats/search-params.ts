import { parseAsString, parseAsStringLiteral } from "nuqs/server";

/** How a huddle is drawn: as people in a place, or as the transcript. */
const CHAT_RENDERINGS = ["scene", "list"] as const;
export const CHAT_FILTERS = ["all", "direct", "group", "favorites"] as const;

/**
 * `chats.dm` for the operator's console: their chat with whoever it wears now,
 * new or not. No character id starts with a colon.
 */
export const CONSOLE_DM = ":console";

// `chats.as` has no default here: it depends on the huddle's art and the
// viewer's preference (`chatRendering` in `lib/scene/rendering.ts`).
export const chatsParsers = {
  "chats.id": parseAsString,
  "chats.member": parseAsString,
  "chats.show": parseAsStringLiteral(CHAT_FILTERS).withDefault("all"),
  "chats.dm": parseAsString,
  "chats.talk": parseAsString,
  "chats.msg": parseAsString,
  "chats.as": parseAsStringLiteral(CHAT_RENDERINGS),
};
