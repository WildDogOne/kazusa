import {
  MessagesResponseSchema,
  ObservedChatsResponseSchema,
  type ChatType,
  type MessagesResponse,
  type ObservedChat,
  type ObservedChatsResponse,
} from "@kazusa/client";
import { MESSAGE_PAGE_SIZE } from "../chats/http";
import { buildUrl, request } from "../http";

export const OBSERVED_CHATS_KEY = "kazusa/observe/chats";
export const OBSERVED_MESSAGES_KEY = "kazusa/observe/messages";

/**
 * Which text chats a list asks for; every filter applies. `query` is matched
 * against a chat's title and latest line, and `named` are the people the client
 * found by that query, as the server can't read names.
 */
export interface ObservedTextsFilter {
  readonly kind?: Exclude<ChatType, "huddle">;
  readonly member?: string;
  readonly anyOf?: readonly string[];
  readonly query?: string;
  readonly named?: readonly string[];
}

/** The talks face to face going on now: few, so read whole. */
export function observedHuddlesKey() {
  return [OBSERVED_CHATS_KEY, "huddles"] as const;
}

/** One chat by id, ended talks included: what a link or chip names. */
export function observedChatKey(id: string) {
  return [OBSERVED_CHATS_KEY, "id", id] as const;
}

type TextsPageKey = readonly [
  typeof OBSERVED_CHATS_KEY,
  "texts",
  string,
  string | null,
];

/** A filter as part of a cache key; `""` for everyone's chats. */
export function textsFilterKey(filter: ObservedTextsFilter): string {
  const named = filter.named?.length ? [...filter.named].sort() : undefined;
  const anyOf = filter.anyOf ? [...filter.anyOf].sort() : undefined;
  const query = filter.query?.trim() || undefined;
  if (!filter.kind && !filter.member && !anyOf && !query) return "";
  return JSON.stringify({
    kind: filter.kind,
    member: filter.member,
    anyOf,
    query,
    named: query ? named : undefined,
  });
}

export function parseTextsFilterKey(key: string): ObservedTextsFilter {
  return key ? (JSON.parse(key) as ObservedTextsFilter) : {};
}

/** Pages of text chats, newest first, each after the last one's cursor. */
export function observedTextsKeyGetter(filter: string | null) {
  return (
    index: number,
    previous: ObservedChatsResponse | null,
  ): TextsPageKey | null => {
    if (filter === null) return null;
    if (index === 0) return [OBSERVED_CHATS_KEY, "texts", filter, null];
    if (!previous?.hasMore || previous.nextCursor === undefined) return null;
    return [OBSERVED_CHATS_KEY, "texts", filter, previous.nextCursor];
  };
}

/** Every cached list of text chats, whatever its filter, starts with this. */
export const TEXTS_CACHE_PREFIX = `$inf$@"${OBSERVED_CHATS_KEY}","texts",`;

/** The filter a cached list of text chats was read with. */
export function textsFilterOfCacheKey(key: string): string | undefined {
  if (!key.startsWith(TEXTS_CACHE_PREFIX)) return undefined;
  const rest = key.slice(TEXTS_CACHE_PREFIX.length);
  const end = rest.lastIndexOf(",null,");
  return end < 0 ? undefined : (JSON.parse(rest.slice(0, end)) as string);
}

const filterParams = (filter: ObservedTextsFilter) => ({
  kind: filter.kind,
  member: filter.member,
  anyOf: filter.anyOf?.length ? filter.anyOf.join(",") : undefined,
  query: filter.query?.trim() || undefined,
  named: filter.named?.length ? filter.named.join(",") : undefined,
});

export async function fetchObservedTexts(
  filter: string,
  before: string | null,
): Promise<ObservedChatsResponse> {
  const data = await request<unknown>(
    buildUrl("/kazusa/observe/chats", {
      type: "text",
      ...filterParams(parseTextsFilterKey(filter)),
      before,
    }),
  );
  return ObservedChatsResponseSchema.parse(data);
}

export async function fetchObservedHuddles(): Promise<ObservedChatsResponse> {
  const data = await request<unknown>(
    buildUrl("/kazusa/observe/chats", { type: "huddle" }),
  );
  return ObservedChatsResponseSchema.parse(data);
}

/** Chats the client asks about by id at once go in one request. */
const BATCH_MS = 20;
const BATCH_MAX = 100;
let waiting = new Map<string, ((chat: ObservedChat | null) => void)[]>();
let failing: ((error: unknown) => void)[] = [];
let batchTimer: ReturnType<typeof setTimeout> | undefined;

async function flushBatch() {
  batchTimer = undefined;
  const asked = waiting;
  const rejects = failing;
  waiting = new Map();
  failing = [];
  const ids = [...asked.keys()];
  try {
    const found = new Map<string, ObservedChat>();
    for (let start = 0; start < ids.length; start += BATCH_MAX) {
      const data = await request<unknown>(
        buildUrl("/kazusa/observe/chats", {
          ids: ids.slice(start, start + BATCH_MAX).join(","),
        }),
      );
      for (const chat of ObservedChatsResponseSchema.parse(data).chats)
        found.set(chat.id, chat);
    }
    for (const [id, resolves] of asked)
      for (const resolve of resolves) resolve(found.get(id) ?? null);
  } catch (error) {
    for (const reject of rejects) reject(error);
  }
}

/** One chat as it is now; `null` when there's none an observer may read. */
export function fetchObservedChat(id: string): Promise<ObservedChat | null> {
  return new Promise((resolve, reject) => {
    waiting.set(id, [...(waiting.get(id) ?? []), resolve]);
    failing.push(reject);
    batchTimer ??= setTimeout(() => void flushBatch(), BATCH_MS);
  });
}

export async function fetchObservedMessages(params: {
  chatId: string;
  before?: number | null;
}): Promise<MessagesResponse> {
  const data = await request<unknown>(
    buildUrl("/kazusa/observe/messages", {
      chatId: params.chatId,
      limit: MESSAGE_PAGE_SIZE,
      before: params.before,
    }),
  );
  return MessagesResponseSchema.parse(data);
}
