"use client";

import type { Actor, CharacterSummary } from "@kazusa/client";
import type { ChatInfo } from "@/lib/source/chats/types";
import { Avatar, AvatarStack, avatarCountClass } from "@/ui/avatar";
import { cx } from "@/ui/cx";
import { CharacterAvatar } from "../characters/character-avatar";

type Face = Pick<CharacterSummary, "id" | "name" | "avatarUrl"> & {
  kind?: CharacterSummary["kind"];
  /** Deleted: only their name is left. */
  gone?: true;
};

type Conversation = Pick<ChatInfo, "type" | "members" | "gone">;

export interface ChatProfiles {
  byId: ReadonlyMap<string, Face>;
  operator: Actor;
  isLoading: boolean;
}

/** Count the same other people for the icon and the header subtitle. */
export function chatRoster(
  chat: Conversation,
  self: string,
  { byId, operator, isLoading }: ChatProfiles,
) {
  const members = chat.members.filter((id) => id !== self);
  const grid = chat.type === "group" && members.length >= 3;
  const limit = grid && members.length === 4 ? 4 : 3;
  // The operator can be a participant without a character profile, and someone
  // deleted has only their name left.
  const profile = (id: string): Face | undefined => {
    const name = chat.gone?.[id];
    return (
      byId.get(id) ??
      (id === operator.id ? operator : undefined) ??
      (name ? { id, name, gone: true } : undefined)
    );
  };
  const pending = chat.type === "group" && isLoading;
  return { members, grid, limit, profile, pending };
}

export function chatFaces(
  chat: Conversation,
  self: string,
  profiles: ChatProfiles,
) {
  const { members, grid, limit, profile, pending } = chatRoster(
    chat,
    self,
    profiles,
  );
  if (pending) return { faces: [], grid, more: 0 };
  const more = grid ? members.length - limit : 0;
  const faces: Face[] =
    chat.type === "group"
      ? members.slice(0, limit).map((id) => profile(id) ?? { id, name: "?" })
      : members.map(profile).filter((face) => face !== undefined);
  return { faces, grid, more };
}

export function ChatAvatars({
  faces,
  grid,
  more,
  header = false,
  direct = false,
}: ReturnType<typeof chatFaces> & { header?: boolean; direct?: boolean }) {
  const size = faces.length > 1 || (header && !direct) ? "sm" : "md";
  const visible = grid ? faces : faces.slice(0, header ? 3 : 2);
  const portraits = visible.map((face) =>
    face.gone ? (
      <Avatar
        key={face.id}
        name={face.name}
        presence="offstage"
        size={size}
        decorative={header}
      />
    ) : (
      <CharacterAvatar
        key={face.id}
        id={face.id}
        name={face.name}
        avatarUrl={face.avatarUrl}
        kind={face.kind}
        size={size}
        decorative={header}
      />
    ),
  );
  if (!grid)
    return <AvatarStack size={header ? "md" : size}>{portraits}</AvatarStack>;

  return (
    // Fixed columns, not a wrapping row: two faces fill the width exactly, so
    // at some browser zooms rounding would drop each one onto its own line.
    <span
      className="grid w-12 shrink-0 grid-cols-[repeat(2,1.25rem)] place-items-center p-1 *:-m-1 *:nth-3:last:col-span-2"
      dir="ltr"
    >
      {portraits}
      {more > 0 ? (
        <span
          aria-hidden={header}
          className={cx(
            avatarCountClass("sm"),
            "relative size-7 min-w-0 bg-ui-tint px-0",
            more >= 1000 ? "text-[7px]" : more >= 100 && "text-[9px]",
          )}
        >
          +{more}
        </span>
      ) : null}
    </span>
  );
}
