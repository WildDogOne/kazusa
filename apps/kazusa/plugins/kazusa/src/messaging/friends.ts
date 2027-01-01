import { isOutsider } from "../identity.ts";
import { cachedStore, type StateStore } from "../state.ts";

/**
 * Two characters on each other's phones. A pair with no record is as the world
 * began (`StartingFriends`).
 */
export interface Friendship {
  readonly friends: boolean;
  /** Who asked, until it is answered or taken back. */
  readonly asked?: {
    readonly by: string;
    /** Turned down. The one who asked is never told. */
    readonly declined?: true;
  };
  /** Who ended it. The other finds out when a text doesn't go. */
  readonly endedBy?: string;
}

/**
 * Who starts as friends, by the pages two characters have on each other: those
 * who have always known each other, unless a page's `friends` says otherwise.
 */
export interface StartingFriends {
  readonly are: (a: string, b: string) => boolean;
  /** Writes it on the pages they have on each other; throws if there is none. */
  readonly set: (a: string, b: string, friends: boolean) => void;
}

/** What adding or deleting someone came to. */
export type FriendChange =
  | "asked"
  | "accepted"
  | "already-friends"
  | "already-asked"
  | "deleted"
  | "declined"
  | "withdrawn"
  | "not-friends";

/** Puts a change in the two's chat. */
type Tell = (change: FriendChange) => Promise<void>;

/** Someone's friends, and the requests between them and others. */
export interface FriendList {
  readonly friends: readonly string[];
  /** Asked them, and wait for an answer. */
  readonly incoming: readonly string[];
  /** They asked, and wait for one; a request turned down stays here. */
  readonly outgoing: readonly string[];
  /** Who they start as friends with, whatever came of it in play. */
  readonly starting: readonly string[];
  /** Who play has a say on, so how they start no longer changes them now. */
  readonly settled: readonly string[];
  /** Who was a friend until one of them ended it. */
  readonly ended: readonly string[];
}

/** A text, or a place in a group, refused for not being friends. */
export class NotFriends extends Error {}

const pairKey = (a: string, b: string): string => [a, b].sort().join(":");

export class Friends {
  private readonly store: StateStore<Friendship>;

  constructor(
    store: StateStore<Friendship>,
    private readonly starting: StartingFriends,
  ) {
    this.store = cachedStore("friends", store);
  }

  async between(a: string, b: string): Promise<Friendship> {
    return (
      (await this.store.lookup(pairKey(a, b))) ?? {
        friends: this.starting.are(a, b),
      }
    );
  }

  /** Whether they can text: people outside the world aren't asked. */
  async canText(a: string, b: string): Promise<boolean> {
    if (a === b || isOutsider(a) || isOutsider(b)) return true;
    return (await this.between(a, b)).friends;
  }

  /**
   * Ask `other`, or say yes to their request. `tell` runs before the change is
   * kept, so one that couldn't be told can simply be tried again.
   */
  async add(actor: string, other: string, tell?: Tell): Promise<FriendChange> {
    const { friends, asked } = await this.between(actor, other);
    if (friends) return "already-friends";
    if (asked?.by === other)
      return this.change(actor, other, "accepted", { friends: true }, tell);
    if (asked) return "already-asked";
    return this.change(
      actor,
      other,
      "asked",
      { friends: false, asked: { by: actor } },
      tell,
    );
  }

  /** End it, turn their request down, or take back your own. */
  async remove(
    actor: string,
    other: string,
    tell?: Tell,
  ): Promise<FriendChange> {
    const { friends, asked } = await this.between(actor, other);
    if (friends)
      return this.change(
        actor,
        other,
        "deleted",
        { friends: false, endedBy: actor },
        tell,
      );
    if (!asked) return "not-friends";
    if (asked.by !== other)
      return this.change(actor, other, "withdrawn", { friends: false }, tell);
    if (asked.declined) return "not-friends";
    return this.change(
      actor,
      other,
      "declined",
      { friends: false, asked: { ...asked, declined: true } },
      tell,
    );
  }

  /**
   * Whether they start as friends, as whoever runs the world decides. What came
   * of it in play stays: only a pair with no record changes now.
   */
  setStart(a: string, b: string, friends: boolean): void {
    this.starting.set(a, b, friends);
  }

  async listOf(id: string, others: readonly string[]): Promise<FriendList> {
    const friends: string[] = [];
    const incoming: string[] = [];
    const outgoing: string[] = [];
    const starting: string[] = [];
    const settled: string[] = [];
    const ended: string[] = [];
    for (const other of others) {
      if (other === id) continue;
      const started = this.starting.are(id, other);
      const played = await this.store.lookup(pairKey(id, other));
      const pair: Friendship = played ?? { friends: started };
      if (started) starting.push(other);
      if (played) settled.push(other);
      if (pair.endedBy) ended.push(other);
      if (pair.friends) friends.push(other);
      else if (pair.asked?.by === id) outgoing.push(other);
      else if (pair.asked && !pair.asked.declined) incoming.push(other);
    }
    return { friends, incoming, outgoing, starting, settled, ended };
  }

  private async change(
    a: string,
    b: string,
    change: FriendChange,
    pair: Friendship,
    tell?: Tell,
  ): Promise<FriendChange> {
    await tell?.(change);
    await this.store.register(pairKey(a, b), pair);
    return change;
  }
}
