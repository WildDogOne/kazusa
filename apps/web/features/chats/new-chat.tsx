"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { useCastPicks } from "@/hooks/use-cast-picks";
import { useChatActions } from "@/hooks/use-chats";
import { useFriendship } from "@/hooks/use-friends";
import { useOccupancy, usePlayer } from "@/hooks/use-location";
import { useFormatters } from "@/lib/i18n/format";
import { listNames } from "@/lib/source/chats/display";
import type { Chat } from "@/lib/source/chats/types";
import { useSources } from "@/lib/source/provider";
import { Button } from "@/ui/button";
import { Dialog, DialogClose, DialogPanel } from "@/ui/dialog";
import { TextInput } from "@/ui/input";
import { Note } from "@/ui/note";
import { PickList, type PickGroup } from "@/ui/pick-list";
import { castPickItem } from "../characters/character-picker";

/**
 * Who to text: one person opens your chat with them (the one there is, or a new
 * one); more start a group, which a name can be given once there are several.
 * Those standing with you come first, since you could just as well talk to them
 * face to face.
 */
export function NewChat({
  open,
  onOpenChange,
  onDirect,
  onGroup,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDirect: (id: string) => void;
  onGroup: (chat: Chat) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <NewChatForm
          onDirect={(id) => {
            onOpenChange(false);
            onDirect(id);
          }}
          onGroup={(chat) => {
            onOpenChange(false);
            onGroup(chat);
          }}
        />
      ) : null}
    </Dialog>
  );
}

function NewChatForm({
  onDirect,
  onGroup,
}: {
  onDirect: (id: string) => void;
  onGroup: (chat: Chat) => void;
}) {
  const t = useTranslations("chats.newChat");
  const ui = useTranslations("ui");
  const { player } = useSources();
  const { createChat } = useChatActions();
  const position = usePlayer();
  const friendshipWith = useFriendship();
  const format = useFormatters();
  const cast = useCastPicks([player.id]);
  const occupied = useOccupancy(useMemo(() => cast.map((c) => c.id), [cast]));
  const [picked, setPicked] = useState<string[]>([]);
  const [name, setName] = useState("");

  const groups = useMemo((): PickGroup[] => {
    const near = new Set(
      position.placeId ? (occupied.at.get(position.placeId) ?? []) : [],
    );
    // Playing nobody, there are no friends to tell apart.
    const known = (one: (typeof cast)[number]) => {
      const friendship = friendshipWith(one.id);
      return friendship === undefined || friendship === "friends";
    };
    // A group is for friends: with one picked, nobody else can join them.
    const grouping = cast.some((c) => picked.includes(c.id) && known(c));
    const item = (one: (typeof cast)[number]) => {
      const disabled = grouping && !known(one) && !picked.includes(one.id);
      const elsewhere = near.has(one.id)
        ? t("hereWithYou")
        : one.offstage
          ? t("inactiveHint")
          : undefined;
      // Under their own heading, strangers need no word on why they're off.
      const sub = disabled && elsewhere ? t("groups.strangers") : elsewhere;
      return { ...castPickItem(one, sub), disabled };
    };
    const away = cast.filter((c) => !near.has(c.id) && !c.offstage);
    const strangers = away.filter((c) => !known(c));
    return [
      {
        label: t("groups.hereWithYou"),
        items: cast.filter((c) => near.has(c.id)),
      },
      {
        label: strangers.length ? t("groups.friends") : t("groups.everyone"),
        items: away.filter(known),
      },
      { label: t("groups.strangers"), items: strangers },
      { label: t("groups.inactive"), items: cast.filter((c) => c.offstage) },
    ]
      .map((group) => ({ label: group.label, items: group.items.map(item) }))
      .filter((group) => group.items.length > 0);
  }, [cast, occupied, position.placeId, friendshipWith, picked, t]);

  const chosen = cast.filter((one) => picked.includes(one.id));
  const [only] = chosen;
  const group = chosen.length > 1;
  const strangers = chosen.filter((one) => {
    const friendship = friendshipWith(one.id);
    return friendship !== undefined && friendship !== "friends";
  });
  const blocked = group && strangers.length > 0;

  function start(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!only || blocked) return;
    if (!group) {
      onDirect(only.id);
      return;
    }
    const title = name.trim();
    onGroup(
      createChat({
        type: "group",
        // Untitled, it is named by its members, as any untitled group is.
        name: title || listNames(chosen.map((one) => one.name)),
        ...(title ? { title } : {}),
        members: chosen.map((one) => one.id),
      }),
    );
  }

  return (
    <DialogPanel
      title={t("title")}
      description={t("description")}
      className="sm:h-[min(36rem,90dvh)]"
      full
    >
      <form
        onSubmit={start}
        className="flex min-h-0 flex-1 flex-col gap-3"
        noValidate
      >
        <PickList
          label={t("listLabel")}
          groups={groups}
          value={picked}
          onValueChange={setPicked}
          placeholder={t("searchPlaceholder", { count: cast.length })}
          autoFocus
          className="min-h-0 flex-1"
        />
        {blocked ? (
          <Note>
            {t("groupNeedsFriends", {
              names: format.list(strangers.map((one) => one.name)),
            })}
          </Note>
        ) : group ? (
          <TextInput
            aria-label={t("groupNameLabel")}
            placeholder={t("groupNamePlaceholder")}
            value={name}
            maxLength={160}
            className="motion-safe:animate-ui-enter"
            onChange={(event) => setName(event.target.value)}
          />
        ) : null}
        <div className="flex shrink-0 justify-end gap-2 max-sm:flex-col-reverse max-sm:*:w-full">
          <DialogClose render={<Button tone="ghost" />}>
            {ui("cancel")}
          </DialogClose>
          <Button type="submit" tone="primary" disabled={!only || blocked}>
            {ui("confirm")}
          </Button>
        </div>
      </form>
    </DialogPanel>
  );
}
