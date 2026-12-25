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

/**
 * Words a line has to share with one just said, beyond being the same line, to
 * count as said again: the one said inside the other.
 */
const MIN_CONTAINED = 6;

/** A line's words, without case, faces, @mentions or punctuation. */
export const lineKey = (line: string): string =>
  (
    line
      .replace(/\[[^\]]*\]/gu, " ")
      .replace(/@[^\s@]+(?:-senpai|-chan|-san|-kun)?/gu, " ")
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
      const recent = (at: number) => now - at >= 0 && now - at < window;
      const theirs = said.get(agentId);
      const at = theirs?.get(key);
      if (at !== undefined) return recent(at);
      // The same line with a word of address before it, or a mention more
      // (live: Hina's "I'm eating. I just... wasn't hungry the moment I sat
      // down." came back as "It's fine, Chinatsu. I'm eating. …").
      const padded = ` ${key} `;
      for (const [other, when] of theirs ?? []) {
        if (!recent(when)) continue;
        const [shorter, longer] =
          other.length < key.length
            ? [` ${other} `, padded]
            : [padded, ` ${other} `];
        if (
          shorter.trim().split(" ").length >= MIN_CONTAINED &&
          longer.includes(shorter)
        )
          return true;
      }
      return false;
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

/** How long a gesture counts as just made, in sim milliseconds. */
export const GESTURE_WINDOW = 10 * 60_000;
/** Times a gesture is made within the window before the next is held. */
const GESTURE_LIMIT = 2;

/**
 * The gesture an action line opens with, its first word (`*slams the folder
 * shut*` → `slams`), or nothing for a line that isn't an action. A bubble
 * already read as an action comes without its asterisks.
 */
export const gestureOf = (line: string, action = false): string | undefined => {
  const words = (action ? line : /^\*([^*]+)\*/u.exec(line.trim())?.[1]) ?? "";
  // Who does it is no gesture: `*I sit down*` is sitting (live: a third
  // first-person action line in ten minutes was held as a third "I").
  return (words.toLowerCase().match(/[\p{L}']+/gu) ?? []).find(
    (word) => !DOERS.has(word),
  );
};

/** Words an action line can open with before its gesture. */
const DOERS = new Set([
  "i",
  "i'm",
  "me",
  "my",
  "we",
  "you",
  "he",
  "she",
  "they",
  "his",
  "her",
  "their",
  "then",
  "and",
  "just",
]);

export interface Gestures {
  /**
   * Which of these lines make a gesture `agentId` already made `GESTURE_LIMIT`
   * times lately, counting those earlier in the same call: Gemma 4 has a
   * character slam the desk again and again in new words (live: Arona eight
   * times in nine minutes, the last "one more time").
   */
  readonly held: (
    agentId: string,
    gestures: readonly (string | undefined)[],
    now: number,
  ) => boolean[];
  /** Notes the gestures `agentId` made at `now`. */
  readonly note: (
    agentId: string,
    gestures: readonly (string | undefined)[],
    now: number,
  ) => void;
}

export function createGestures(window = GESTURE_WINDOW): Gestures {
  const made = new Map<string, { gesture: string; at: number }[]>();
  const recent = (agentId: string, now: number) =>
    (made.get(agentId) ?? []).filter(
      (entry) => now - entry.at >= 0 && now - entry.at < window,
    );
  return {
    held(agentId, gestures, now) {
      const counts = new Map<string, number>();
      for (const { gesture } of recent(agentId, now))
        counts.set(gesture, (counts.get(gesture) ?? 0) + 1);
      return gestures.map((gesture) => {
        if (gesture === undefined) return false;
        const count = counts.get(gesture) ?? 0;
        if (count >= GESTURE_LIMIT) return true;
        counts.set(gesture, count + 1);
        return false;
      });
    },
    note(agentId, gestures, now) {
      made.set(agentId, [
        ...recent(agentId, now),
        ...gestures.flatMap((gesture) =>
          gesture === undefined ? [] : [{ gesture, at: now }],
        ),
      ]);
    },
  };
}
