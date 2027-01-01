"use client";

import type { PlayedActivityPayload } from "@kazusa/client";
import { useCallback } from "react";
import { useCharacterStatus } from "@/hooks/use-characters";
import { usePlay } from "@/hooks/use-play";
import { updateStatuses, useLiveStore } from "@/lib/live/state";
import { setActivity } from "@/lib/source/player/http";
import { useSources } from "@/lib/source/provider";

/**
 * What the character you play is doing, the kinds this world has, and `change`
 * to say so (`null`: nothing). `change` is absent while watching or without the
 * permission.
 */
export function useMyActivity() {
  const { resolved, world } = useSources();
  const { player, canAct } = usePlay();
  const status = useCharacterStatus(canAct ? player.id : undefined);
  const change = useCallback(
    async (activity: PlayedActivityPayload["activity"]) => {
      const current = () => useLiveStore.getState().statuses.get(player.id);
      const before = current();
      const { status: next } = await setActivity(activity);
      // SSE brings the same status; don't wait for it, or undo a newer one.
      if (current() === before) updateStatuses([[player.id, next]]);
    },
    [player.id],
  );
  return {
    activity: status?.task,
    kinds: world?.activities ?? [],
    change: canAct && resolved.status === "live" ? change : undefined,
  };
}
