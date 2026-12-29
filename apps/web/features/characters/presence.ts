"use client";

import type { CharacterKind, CharacterStatus } from "@kazusa/client";
import { useCallback } from "react";
import { useTranslations } from "use-intl";
import { useCharacterStatus } from "@/hooks/use-characters";
import { presenceState } from "@/lib/state/presence";
import type { Presence } from "@/ui/avatar";

/** Translated label for each presence state, beside a face or under a name. */
export function usePresenceText(): (presence: Presence) => string {
  const t = useTranslations("characters.presence");
  return useCallback(
    (presence: Presence) => (presence === "unknown" ? "" : t(presence)),
    [t],
  );
}

/** Someone's live status, and the presence it shows as. NPCs have neither. */
export function usePresence(character: {
  readonly id: string;
  readonly kind?: CharacterKind | undefined;
}): { status: CharacterStatus | undefined; presence: Presence } {
  const status = useCharacterStatus(
    character.kind === "agent" ? character.id : undefined,
  );
  return { status, presence: presenceState(character.kind, status) };
}
