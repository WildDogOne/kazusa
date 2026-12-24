/**
 * A person's direct message a turn saw and left without a word. Live, Asuna
 * read Sensei's DM in the same turn as Kei's line, answered only Kei, and the
 * DM, read, never came back to her. The run's end hands it back once; left on
 * read a second time, it was on purpose. One cell per process: hooks run on
 * different registrations.
 */
export interface LeftOnRead {
  readonly sessionKey: string;
  readonly peer: string;
  readonly peerName: string;
  /** Their last line's id: one reminder per line. */
  readonly lastId: string;
  readonly lines: readonly string[];
}

const CELL = Symbol.for("kazusa.perception.unanswered");
/** Reminders remembered per character; old ones only guard old lines. */
const KEPT = 32;

function cell(): Map<string, string[]> {
  const scope = globalThis as { [CELL]?: Map<string, string[]> };
  return (scope[CELL] ??= new Map<string, string[]>());
}

/** Whether to remind them of `chat` now: once per last line, never again. */
export function remindOnce(agentId: string, chat: LeftOnRead): boolean {
  const reminded = cell().get(agentId) ?? [];
  const key = `${chat.sessionKey}\u0000${chat.lastId}`;
  if (reminded.includes(key)) return false;
  cell().set(agentId, [...reminded, key].slice(-KEPT));
  return true;
}

const QUOTED = 600;

/** The reminder, as the next turn reads it. */
export function unansweredPrompt(chat: LeftOnRead): string {
  const address = chat.sessionKey.replace(/^agent:[^:]+:/, "");
  const said = chat.lines
    .map((line) => `"${line}"`)
    .join("\n")
    .slice(-QUOTED);
  return [
    `${chat.peerName} wrote to you (${address}) and your last turn left it without an answer:`,
    said,
    `Answer them there now, unless you mean to leave it unanswered.`,
  ].join("\n");
}
