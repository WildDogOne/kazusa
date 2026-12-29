"use client";

import { ArrowUpRightIcon, BookOpenIcon } from "lucide-react";
import { parseAsString, useQueryStates } from "nuqs";
import { useTranslations } from "use-intl";
import { useChats } from "@/hooks/use-chats";
import { useObservedChat } from "@/hooks/use-observed-chats";
import { useSelfIn } from "@/hooks/use-self";
import { usePageName } from "@/hooks/use-wiki";
import { useDraftChat } from "@/lib/state/chat-draft";
import { Button } from "@/ui/button";
import { conversationParsers, conversationPatch } from "../chats/open";
import { wikiParsers } from "../wiki/search-params";
import { wikiPatch } from "../wiki/open";

export function WikiPageChip({
  id,
  isNew = false,
}: {
  id: string;
  isNew?: boolean;
}) {
  const t = useTranslations("timeline");
  const pageName = usePageName();
  const [, setParams] = useQueryStates({
    view: parseAsString,
    ...wikiParsers,
  });
  return (
    <button
      type="button"
      className="inline-flex max-w-48 min-w-0 items-center gap-1 rounded-full bg-ui-surface px-2 py-0.5 text-xs font-bold text-ui-ink inset-ring inset-ring-ui-line transition-colors duration-150 hover:text-ui-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ui-primary"
      onClick={() => void setParams(wikiPatch(id))}
    >
      <BookOpenIcon aria-hidden className="size-3 shrink-0 text-ui-soft" />
      <span className="truncate">{pageName(id)}</span>
      {isNew ? (
        <span className="rounded-full bg-ui-accent px-1.5 py-px text-[0.625rem] font-extrabold text-ui-on-accent uppercase">
          {t("chips.newPage")}
        </span>
      ) : null}
    </button>
  );
}

/** Routes huddles to World and text chats to Chats using conversationPatch. */
export function OpenConversationButton({
  chatId,
  messageId,
}: {
  chatId: string;
  messageId?: string;
}) {
  const t = useTranslations("timeline");
  const { chats } = useChats();
  const draft = useDraftChat();
  const selfOf = useSelfIn();
  const { chat: observed } = useObservedChat(
    chats.some((c) => c.id === chatId) ? null : chatId,
  );
  const [, setParams] = useQueryStates({
    ...conversationParsers,
    "chats.msg": parseAsString,
  });

  const target =
    chats.find((c) => c.id === chatId) ??
    (draft?.id === chatId ? draft : undefined) ??
    observed;
  if (!target) return null;

  const mine = chats.some((c) => c.id === chatId) || draft?.id === chatId;
  const huddle = target.type === "huddle";
  const label = huddle
    ? mine
      ? t("chips.openTalk")
      : t("chips.listenIn")
    : mine
      ? t("chips.openChat")
      : t("chips.peekChat");

  return (
    <Button
      tone="ghost"
      size="sm"
      onClick={() => {
        const patch = conversationPatch(target, mine ? selfOf(target) : "");
        void setParams({
          ...patch,
          "chats.msg": !huddle && messageId ? messageId : null,
        });
      }}
    >
      <span className="inline-flex items-center gap-1">
        <span>{label}</span>
        <ArrowUpRightIcon aria-hidden className="size-3.5 shrink-0" />
      </span>
    </Button>
  );
}
