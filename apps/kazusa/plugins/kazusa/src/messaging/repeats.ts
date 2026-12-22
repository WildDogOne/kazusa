/**
 * Lines a character said aloud lately, so one said again word for word is held
 * back: Gemma 4 copies its last `speak` out of the transcript into a turn that
 * has nothing new to answer (live: Momoi said the same three lines twice,
 * fourteen minutes apart). Short lines ("giggles", "Morning!") come back
 * naturally and are never held. Kept in memory: a restart forgets.
 */

/** How long a line counts as just said, in sim milliseconds. */
export const REPEAT_WINDOW = 30 * 60_000;

/**
 * Whether a `speak` call is a replay: more than half of its lines were just
 * said. Gemma 4 pastes a stretch of its own earlier turns back, a few lines
 * reworded (live: Arona re-ran her walk to the ramen stall after the order,
 * eight lines held as repeats and two reworded ones said). All of it is then
 * held back, not only the exact copies.
 */
export const replayed = (lines: number, repeats: number): boolean =>
  repeats > 0 && repeats * 2 > lines;

/** Lines with fewer words than this are never a repeat. */
const MIN_WORDS = 4;

/** A line's words, without case, faces or punctuation. */
export const lineKey = (line: string): string =>
  (
    line
      .replace(/\[[^\]]*\]/gu, " ")
      .toLowerCase()
      .match(/[\p{L}\p{N}']+/gu) ?? []
  ).join(" ");

export interface Repeats {
  /** Whether `agentId` said `line` within the window before `now`. */
  readonly repeated: (agentId: string, line: string, now: number) => boolean;
  /** Notes `lines` as said by `agentId` at `now`. */
  readonly note: (
    agentId: string,
    lines: readonly string[],
    now: number,
  ) => void;
}

export function createRepeats(window = REPEAT_WINDOW): Repeats {
  const said = new Map<string, Map<string, number>>();
  const counted = (key: string): boolean => key.split(" ").length >= MIN_WORDS;
  return {
    repeated(agentId, line, now) {
      const key = lineKey(line);
      if (!counted(key)) return false;
      const at = said.get(agentId)?.get(key);
      return at !== undefined && now - at >= 0 && now - at < window;
    },
    note(agentId, lines, now) {
      const theirs = said.get(agentId) ?? new Map<string, number>();
      for (const [key, at] of theirs)
        if (now - at >= window) theirs.delete(key);
      for (const line of lines) {
        const key = lineKey(line);
        if (counted(key)) theirs.set(key, now);
      }
      said.set(agentId, theirs);
    },
  };
}
