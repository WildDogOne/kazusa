/**
 * Where a page of theirs comes from (memory.md §7.8): the stretches of their
 * chats it was made of, so what they remember can be held against what was
 * said. Kept in its front matter as `<chat>#<first>-<last>`, by the sequence
 * their messages were accepted in, which never changes.
 */
export interface Said {
  readonly chatId: string;
  /** The first and the last message, both included. */
  readonly from: number;
  readonly to: number;
}

/** Who said something, by the name they went by. */
export interface Speaker {
  readonly id: string;
  readonly name: string;
}

/** What a page's `said` lists; nothing of one that can't be read. */
export const saidIn = (listed: readonly string[]): Said[] =>
  listed.flatMap((one) => {
    const [, chatId, from, to] = /^(.+)#(\d+)-(\d+)$/.exec(one) ?? [];
    return chatId ? [{ chatId, from: Number(from), to: Number(to) }] : [];
  });
