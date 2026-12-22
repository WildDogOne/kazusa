/**
 * Questions the person asked lately in the conversations a character is in, so
 * one meant for them isn't lost under the others' banter: Gemma 4 answers the
 * newest jab (live: Momoi traded four turns of quips with Arona before
 * answering Sensei's "you here to help or just to keep arona from work?", and
 * only once asked again).
 */

/** A line as `openQuestions` needs it (`ChatLine`). */
export interface QuestionLine {
  readonly sessionKey: string;
  readonly sender: string;
  readonly senderName: string;
  readonly timestamp: number;
  readonly text: string;
}

/** A question still worth answering. */
export interface OpenQuestion {
  readonly sender: string;
  readonly senderName: string;
  readonly timestamp: number;
  readonly text: string;
}

/** How long a question stays open, in sim milliseconds. */
export const QUESTION_WINDOW = 10 * 60_000;
/** Lines the character says after a question before it counts as had. */
const ANSWER_LINES = 6;
/** Questions shown at most, the newest. */
const SHOWN = 2;

/**
 * The person's newest questions in `chats` within the window, oldest first: a
 * line of theirs with a question mark that isn't an action. One is dropped once
 * the character has said `ANSWER_LINES` lines after it there: whether they
 * answered is theirs to judge until then.
 */
export function openQuestions(params: {
  readonly lines: readonly QuestionLine[];
  readonly self: string;
  /** Who the person is in the world: whoever they play, or themselves. */
  readonly people: ReadonlySet<string>;
  readonly chats: ReadonlySet<string>;
  readonly now: number;
}): OpenQuestion[] {
  const { lines, self, people, chats, now } = params;
  const inChats = lines
    .filter((line) => chats.has(line.sessionKey))
    .sort((a, b) => a.timestamp - b.timestamp);
  const open = inChats.filter(
    (line, at) =>
      people.has(line.sender) &&
      line.sender !== self &&
      now - line.timestamp < QUESTION_WINDOW &&
      !line.text.trim().startsWith("*") &&
      line.text.includes("?") &&
      inChats
        .slice(at + 1)
        .filter(
          (later) =>
            later.sender === self && later.sessionKey === line.sessionKey,
        ).length < ANSWER_LINES,
  );
  return open.slice(-SHOWN).map(({ sender, senderName, timestamp, text }) => ({
    sender,
    senderName,
    timestamp,
    text: text.trim(),
  }));
}
