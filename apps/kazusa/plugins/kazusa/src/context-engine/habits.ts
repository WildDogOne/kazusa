/**
 * Habits in how someone talks lately: most of their lines in one conversation
 * opening with the same word, or ending on a symbol. Gemma 4 copies its own
 * recent lines, so a habit, once begun, only grows (live: Plana opened 12 of 14
 * lines with "Query.", and Arona ended every bubble on ✧, ♩ or ✨, 2026-12-24).
 * Told, they vary it; nothing is held back.
 */

export interface HabitLine {
  readonly sessionKey: string;
  readonly sender: string;
  readonly timestamp: number;
  readonly text: string;
}

export type Habit =
  | {
      readonly kind: "opens";
      /** The word, as they last wrote it. */
      readonly word: string;
      readonly count: number;
      readonly of: number;
    }
  | {
      readonly kind: "sticker";
      /** The sticker, by name. */
      readonly name: string;
      readonly count: number;
      readonly of: number;
    }
  | {
      readonly kind: "ends";
      /** The symbols they end on, most used first. */
      readonly symbols: readonly string[];
      readonly count: number;
      readonly of: number;
    };

/** Their own lines looked at, the newest, in one conversation. */
const LOOKED_AT = 8;
/** Lines of those sharing an opening that make it a habit. */
const OPENS = 4;
/** Lines of those ending on a symbol that make it a habit. */
const ENDS = 5;
/**
 * Times the same sticker among them makes it a habit. Live: Asuna sent her
 * surprised sticker six times in an hour, each after an "Ehhh?!" (2026-12-24).
 */
const STICKERS = 3;
const STICKER = /^\s*\[sticker=([^\]]+)\]\s*$/u;

/** A line without the face or sticker tags it starts with. */
const said = (text: string) => text.replace(/^(?:\s*\[[^\]]*\])+/u, "").trim();
const isAction = (text: string) => said(text).startsWith("*");
const opener = (text: string) => said(text).split(/\s+/u)[0] ?? "";
/** The comparable form of an opening: "Query." and "query" are one. */
const plain = (word: string) =>
  word.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
const SYMBOL = /([\p{So}\p{Sm}\p{Extended_Pictographic}~])\uFE0F?\s*$/u;

export function habitsOf(params: {
  readonly lines: readonly HabitLine[];
  readonly self: string;
  /** The conversations the turn is about. */
  readonly chats: ReadonlySet<string>;
}): Habit[] {
  const { lines, self, chats } = params;
  const found: Habit[] = [];
  const seen = new Set<string>();
  for (const sessionKey of chats) {
    const own = lines
      .filter((line) => line.sessionKey === sessionKey && line.sender === self)
      .sort((a, b) => a.timestamp - b.timestamp)
      .slice(-LOOKED_AT);
    // Openings: spoken lines only, an action opening with "I" is how actions
    // are written.
    const spoken = own.filter((line) => !isAction(line.text));
    const counts = new Map<string, { word: string; count: number }>();
    for (const line of spoken) {
      const word = opener(line.text);
      const key = plain(word);
      if (!key) continue;
      const entry = counts.get(key);
      counts.set(key, { word, count: (entry?.count ?? 0) + 1 });
    }
    for (const [key, { word, count }] of counts)
      if (count >= OPENS && !seen.has(`opens:${key}`)) {
        seen.add(`opens:${key}`);
        found.push({ kind: "opens", word, count, of: spoken.length });
      }
    // Stickers: the same one sent again and again.
    const sent = new Map<string, number>();
    for (const line of own) {
      const name = STICKER.exec(line.text)?.[1];
      if (name) sent.set(name, (sent.get(name) ?? 0) + 1);
    }
    for (const [name, count] of sent)
      if (count >= STICKERS && !seen.has(`sticker:${name}`)) {
        seen.add(`sticker:${name}`);
        found.push({ kind: "sticker", name, count, of: own.length });
      }
    // Endings: every line, actions too, stickers not.
    const symbols = new Map<string, number>();
    let ending = 0;
    for (const line of own.filter((line) => !STICKER.test(line.text))) {
      const symbol = SYMBOL.exec(line.text.trim())?.[1];
      if (!symbol) continue;
      ending += 1;
      symbols.set(symbol, (symbols.get(symbol) ?? 0) + 1);
    }
    if (ending >= ENDS && !seen.has("ends")) {
      seen.add("ends");
      found.push({
        kind: "ends",
        symbols: [...symbols.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([symbol]) => symbol),
        count: ending,
        of: own.length,
      });
    }
  }
  return found;
}
