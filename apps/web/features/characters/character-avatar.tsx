"use client";

import type { CharacterKind } from "@kazusa/client";
import { memo } from "react";
import { useTranslations } from "use-intl";
import { Avatar } from "@/ui/avatar";
import { usePresence, usePresenceText } from "./presence";

/** A character's face, its ring following their live presence. */
export const CharacterAvatar = memo(function CharacterAvatar({
  id,
  name,
  avatarUrl,
  kind,
  size,
  decorative,
}: {
  id: string;
  name: string;
  avatarUrl?: string;
  kind?: CharacterKind;
  size?: "xs" | "sm" | "md" | "lg";
  /** Inside a control that already names them. */
  decorative?: boolean;
}) {
  const t = useTranslations("characters.avatar");
  const { presence } = usePresence({ id, kind });
  const presenceText = usePresenceText();
  const text = presenceText(presence);
  return (
    <Avatar
      name={name}
      src={avatarUrl}
      presence={presence}
      size={size}
      label={text ? t("labelWithPresence", { name, presence: text }) : name}
      decorative={decorative}
    />
  );
});
