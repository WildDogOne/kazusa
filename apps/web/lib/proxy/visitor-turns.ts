import type { Answer } from "./visitor-read";
import { worldChanges } from "./world-changes";

interface Running {
  readonly changes: number;
  readonly answer: Promise<Answer>;
}

const running = new Map<string, Running>();
/** Reads that start once the one running for the same path ends. */
const next = new Map<string, Promise<Answer>>();

/**
 * One read of a path at a time, whoever asks. The count of changes is part of
 * the cache key, and it moves several times a second, so without this a slow
 * Gateway is asked for the same thing again at every event, on top of the reads
 * it hasn't answered.
 *
 * Someone asking after a change isn't given the read that started before it:
 * they share the next one, which starts when this one ends.
 */
export function readInTurn(
  path: string,
  read: (path: string, changes: number) => Promise<Answer>,
): Promise<Answer> {
  const waiting = next.get(path);
  if (waiting) return waiting;
  const current = running.get(path);
  if (!current) return start(path, read);
  if (current.changes === worldChanges()) return current.answer;
  const after = () => {
    next.delete(path);
    return start(path, read);
  };
  const turn = current.answer.then(after, after);
  next.set(path, turn);
  return turn;
}

function start(
  path: string,
  read: (path: string, changes: number) => Promise<Answer>,
): Promise<Answer> {
  const changes = worldChanges();
  const answer = read(path, changes).finally(() => running.delete(path));
  running.set(path, { changes, answer });
  return answer;
}
