"use client";

import { EyeIcon, SquarePenIcon, TerminalIcon } from "lucide-react";
import { useQueryStates } from "nuqs";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import { useCharacters } from "@/hooks/use-characters";
import { useSimNow } from "@/hooks/use-clock";
import { useChats } from "@/hooks/use-chats";
import { useObservedTexts } from "@/hooks/use-observed-chats";
import { usePlay } from "@/hooks/use-play";
import { useSelfIn } from "@/hooks/use-self";
import { useFormatters } from "@/lib/i18n/format";
import { useRealtimeStore } from "@/lib/live/realtime-state";
import { messagePreview } from "@/lib/source/chats/display";
import type { ChatInfo } from "@/lib/source/chats/types";
import { useSources } from "@/lib/source/provider";
import { setDraftChat } from "@/lib/state/chat-draft";
import { serializeEntityRef } from "@/lib/state/entity-ref";
import { matchesQuery } from "@/lib/state/grouping";
import { useWatchlist } from "@/lib/state/preferences-store";
import { markQuietSelection } from "@/lib/state/ui-store";
import { Button, IconButton } from "@/ui/button";
import { SearchInput } from "@/ui/input";
import {
  Badge,
  FilterChip,
  ListPane,
  ListPaneScroll,
  ListRow,
  ListRows,
} from "@/ui/list";
import { EmptySeats } from "@/ui/empty-seats";
import { Note } from "@/ui/note";
import { Segmented, SegmentedItem } from "@/ui/segmented";
import { chatIcon } from "../entities/chat-meta";
import { ChatAvatars, chatFaces, type ChatProfiles } from "./chat-avatars";
import { CHAT_FILTERS, CONSOLE_DM, chatsParsers } from "./search-params";
import { NewChat } from "./new-chat";
import { conversationParsers, conversationPatch } from "./open";

type Show = (typeof CHAT_FILTERS)[number];

interface Row {
  readonly chat: ChatInfo;
  readonly mine: boolean;
}

/**
 * Texts, newest first. Each filter includes both the player's own chats and
 * those they can read along with. A character's "Their chats" temporarily
 * replaces the filter with that character's conversations.
 */
export function ChatList({ onNavigated }: { onNavigated?: () => void }) {
  const t = useTranslations("chats.list");
  const { world, operator } = useSources();
  const { canManage } = useAccess();
  const selfOf = useSelfIn();
  const { canAct } = usePlay();
  const { chats: mine, isLoading, error, reload } = useChats();
  const { characters, byId, isLoading: loadingProfiles } = useCharacters();
  const profiles = { byId, operator, isLoading: loadingProfiles };
  const now = useSimNow();
  const unread = useRealtimeStore((state) => state.unreadByChat);
  const [params, setParams] = useQueryStates({
    ...conversationParsers,
    "chats.member": chatsParsers["chats.member"],
    "chats.dm": chatsParsers["chats.dm"],
    "chats.show": chatsParsers["chats.show"],
  });
  const [query, setQuery] = useState("");
  const [newChatOpen, setNewChatOpen] = useState(false);
  const member = params["chats.member"];
  const show = member ? "all" : params["chats.show"];
  const kind = show === "direct" || show === "group" ? show : undefined;
  const watchlist = useWatchlist();
  const favorite = new Set(watchlist);
  const q = query.trim().toLowerCase();
  // Others' chats are many: the server filters them and sends a page at a time.
  const searched = useDeferredValue(q);
  const named = useMemo(
    () =>
      searched
        ? characters.filter((c) => matchesQuery(c, searched)).map((c) => c.id)
        : [],
    [characters, searched],
  );
  const observed = useObservedTexts(
    show === "favorites" && !favorite.size
      ? null
      : {
          kind,
          member: member || undefined,
          anyOf: show === "favorites" ? watchlist : undefined,
          query: searched,
          named,
        },
  );

  const all = useMemo((): Row[] => {
    const mineIds = new Set(mine.map((c) => c.id));
    return [
      ...mine.map((chat): Row => ({ chat, mine: true })),
      ...observed.chats
        .filter((chat) => !mineIds.has(chat.id))
        .map((chat): Row => ({ chat, mine: false })),
    ].filter((row) => row.chat.type !== "huddle");
  }, [mine, observed.chats]);

  const rows = all
    .filter(
      (row) =>
        (member
          ? row.chat.members.includes(member)
          : show === "favorites"
            ? row.chat.members.some((m) => favorite.has(m))
            : !kind || row.chat.type === kind) &&
        (!q ||
          row.chat.name.toLowerCase().includes(q) ||
          row.chat.lastMessage?.text.toLowerCase().includes(q) ||
          row.chat.members.some((m) => {
            const c = byId.get(m);
            return c ? matchesQuery(c, q) : false;
          })),
    )
    .sort(
      (a, b) =>
        (b.chat.lastMessage?.timestamp ?? -Infinity) -
        (a.chat.lastMessage?.timestamp ?? -Infinity),
    );

  function open(chat: ChatInfo) {
    const patch = conversationPatch(chat, selfOf(chat));
    if (patch.sel) markQuietSelection(serializeEntityRef(patch.sel));
    void setParams(patch);
    onNavigated?.();
  }

  const loadError = error ?? observed.error;
  function retry() {
    if (error) void reload();
    if (observed.error) void observed.reload();
  }

  const memberName = member ? (byId.get(member)?.name ?? member) : "";
  const placeholder = member
    ? t("searchMemberPlaceholder", { name: memberName })
    : t(`filters.${show}.searchPlaceholder`);
  const empty = q
    ? t("empty.noMatch", { query })
    : isLoading || observed.isLoading
      ? t("empty.loading")
      : member
        ? t("empty.memberEmpty")
        : show === "direct"
          ? t("empty.noDirect")
          : show === "group"
            ? t("empty.noGroups")
            : t("empty.noTexts");

  return (
    <ListPane
      head={
        <>
          <SearchInput
            aria-label={t("searchLabel")}
            placeholder={placeholder}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {canManage && world?.console ? (
            <IconButton
              label={t("console")}
              title={t("console")}
              onClick={() =>
                void setParams({ "chats.id": null, "chats.dm": CONSOLE_DM })
              }
            >
              <TerminalIcon aria-hidden />
            </IconButton>
          ) : null}
          <IconButton
            label={t("newChat")}
            title={canAct ? t("newChat") : t("newChatDisabled")}
            disabled={!canAct}
            onClick={() => setNewChatOpen(true)}
          >
            <SquarePenIcon aria-hidden />
          </IconButton>
        </>
      }
    >
      <div className="flex items-center gap-1.5 pb-3">
        {member ? (
          <FilterChip
            clearLabel={t("memberFilterClear")}
            onClear={() => void setParams({ "chats.member": null })}
          >
            {t("memberFilter", { name: memberName })}
          </FilterChip>
        ) : (
          <Segmented<Show>
            aria-label={t("filterLabel")}
            value={show}
            onValueChange={(next) =>
              next && void setParams({ "chats.show": next })
            }
            className="flex-1"
          >
            {CHAT_FILTERS.map((value) => (
              <SegmentedItem
                key={value}
                value={value}
                className="flex-auto px-1.5 whitespace-nowrap"
              >
                {t(`filters.${value}.label`)}
              </SegmentedItem>
            ))}
          </Segmented>
        )}
      </div>

      <ListPaneScroll>
        {loadError ? (
          <Note
            inset="list"
            action={
              <Button tone="link" onClick={retry}>
                {t("retry")}
              </Button>
            }
          >
            {rows.length > 0 ? t("error.partial") : t("error.unreachable")}
          </Note>
        ) : null}
        {rows.length === 0 && !loadError ? (
          show === "favorites" && !q && !isLoading && !observed.isLoading ? (
            favorite.size ? (
              <EmptySeats title={t("empty.favoritesTitle")}>
                {t("empty.favoritesBody")}
              </EmptySeats>
            ) : (
              <EmptySeats title={t("empty.noFavoritesTitle")}>
                {t("empty.noFavoritesBody")}
              </EmptySeats>
            )
          ) : (
            <Note inset="list">{empty}</Note>
          )
        ) : null}
        {rows.length > 0 ? (
          <ListRows>
            {rows.map(({ chat, mine: own }) => (
              <li key={chat.id}>
                <ChatRow
                  chat={chat}
                  own={own}
                  self={own ? selfOf(chat) : ""}
                  profiles={profiles}
                  unread={unread[chat.id] ?? 0}
                  now={now}
                  current={params["chats.id"] === chat.id}
                  onOpen={() => open(chat)}
                />
              </li>
            ))}
            {observed.hasMore && !observed.error ? (
              <MoreChats
                loading={observed.isLoadingMore}
                onMore={observed.loadMore}
              />
            ) : null}
          </ListRows>
        ) : null}
      </ListPaneScroll>

      <NewChat
        open={newChatOpen}
        onOpenChange={setNewChatOpen}
        onDirect={(id) => {
          void setParams({ view: "chats", "chats.id": null, "chats.dm": id });
          onNavigated?.();
        }}
        // A new group is a draft until its first message, so it isn't in the
        // lists yet; the conversation reads it from the draft store.
        onGroup={(chat) => {
          setDraftChat(chat);
          open(chat);
        }}
      />
    </ListPane>
  );
}

/** The end of what's loaded: more load as it scrolls into view. */
function MoreChats({
  loading,
  onMore,
}: {
  loading: boolean;
  onMore: () => void;
}) {
  const t = useTranslations("chats.list");
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onMore();
      },
      { rootMargin: "200px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [onMore]);
  return (
    <li ref={ref} className="py-2 text-center">
      <Button tone="link" disabled={loading} onClick={onMore}>
        {loading ? t("loadingOlder") : t("showOlder")}
      </Button>
    </li>
  );
}

function ChatRow({
  chat,
  own,
  self,
  profiles,
  unread,
  now,
  current,
  onOpen,
}: {
  chat: ChatInfo;
  own: boolean;
  self: string;
  profiles: ChatProfiles;
  unread: number;
  now: number;
  current: boolean;
  onOpen: () => void;
}) {
  const t = useTranslations("chats.list");
  const previewT = useTranslations("chats.display.preview");
  const format = useFormatters();
  const icon = chatFaces(chat, self, profiles);
  const last = chat.lastMessage;
  const preview = last
    ? messagePreview(
        last,
        chat,
        self,
        (id) => profiles.byId.get(id)?.name ?? chat.gone?.[id] ?? "",
        {
          sticker: previewT("sticker"),
          picture: previewT("picture"),
          voice: previewT("voice"),
          you: (text) => previewT("you", { text }),
          sender: (name, text) => previewT("sender", { name, text }),
        },
      )
    : t("noMessages");
  const ChatTypeIcon = chatIcon(chat.type);
  return (
    <ListRow
      current={current}
      onClick={onOpen}
      leading={
        <span className="grid size-12 shrink-0 place-items-center">
          {icon.faces.length > 0 ? (
            <ChatAvatars {...icon} />
          ) : (
            <span className="grid size-10 place-items-center rounded-full bg-ui-tint text-ui-soft [&_svg]:size-4.5">
              <ChatTypeIcon aria-hidden />
            </span>
          )}
        </span>
      }
      title={
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate">{chat.name}</span>
          {chat.members.some((id) => id.startsWith("user:")) ? (
            <span className="shrink-0 rounded-full bg-ui-tint px-1.5 py-px text-[0.625rem] font-extrabold tracking-wide text-ui-soft uppercase">
              {t("adminBadge")}
            </span>
          ) : null}
          {last && now ? (
            <span className="shrink-0 text-xs font-semibold text-ui-soft tabular-nums">
              {format.listTimestamp(last.timestamp, now)}
            </span>
          ) : null}
        </span>
      }
      sub={
        own ? (
          preview
        ) : (
          <>
            <EyeIcon
              aria-label={t("readingAlong")}
              className="me-1 inline size-3.5 align-[-0.15em]"
            />
            {preview}
          </>
        )
      }
      trailing={
        unread > 0 ? <Badge count={unread} label={t("unread")} /> : null
      }
    />
  );
}
