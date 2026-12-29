"use client";

import { createContext, use, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { usePlayedBy } from "@/hooks/use-play";
import { useSources } from "@/lib/source/provider";
import { cx } from "@/ui/cx";

const Shown = createContext(false);

/**
 * Whether this world shows the notice (`showsAiNotice`), which the server
 * knows.
 */
export function AiNoticeProvider({
  shown,
  children,
}: {
  shown: boolean;
  children: ReactNode;
}) {
  return <Shown value={shown}>{children}</Shown>;
}

/**
 * Says who writes the messages of a chat, for as long as it is open, in a world
 * that shows it. It never calls a person AI: someone else playing a member, or
 * writing in from Discord. A visitor isn't told who is played, so theirs always
 * allows for it.
 */
export function AiNotice({
  members = [],
  className,
}: {
  members?: readonly string[];
  className?: string;
}) {
  const t = useTranslations("chats.aiNotice");
  const playedBy = usePlayedBy();
  const { data: world } = useSources().worldResource;
  if (!use(Shown)) return null;
  const people =
    (world !== undefined && world.players === undefined) ||
    members.some((id) => id.startsWith("guest:") || playedBy(id) !== undefined);
  return (
    <p className={cx("text-[0.5625rem]/3 text-ui-soft", className)}>
      {people ? t("withPeople") : t("written")}
    </p>
  );
}
