"use client";

import type { TimelineKind } from "@kazusa/client";
import { useMemo } from "react";
import { useTranslations } from "use-intl";
import { useActivityText } from "@/hooks/use-activity-label";
import { useCharacter, useCharacterStatus } from "@/hooks/use-characters";
import { useChats } from "@/hooks/use-chats";
import { usePlace } from "@/hooks/use-location";
import { useObservedChats } from "@/hooks/use-observed-chats";
import { useRecentEvents } from "@/hooks/use-timeline";
import { useLiveStore } from "@/lib/live/state";
import type { Chat, ChatInfo } from "@/lib/source/chats/types";
import { PaneBackButton } from "@/ui/pane-nav";
import { SceneView } from "./scene/scene-view";
import { BackToMap } from "./talk-view";

/**
 * The talk someone watched is in now, if any: a face-to-face one not ended,
 * with them in it, the latest first. Their own (thinking aloud) counts: it is
 * the scene they are in. Yours (`own`) when you are in it too.
 */
export function followedTalk<O extends ChatInfo>(
  characterId: string | null,
  mine: readonly O[],
  observed: readonly ChatInfo[],
): { own: O | null; observed: ChatInfo | null } {
  if (!characterId) return { own: null, observed: null };
  const latest = <C extends ChatInfo>(list: readonly C[]): C | null =>
    list
      .filter(
        (chat) =>
          chat.type === "huddle" &&
          !chat.ended &&
          chat.members.includes(characterId),
      )
      .sort(
        (a, b) =>
          (b.lastMessage?.timestamp ?? -Infinity) -
          (a.lastMessage?.timestamp ?? -Infinity),
      )[0] ?? null;
  const own = latest(mine);
  return { own, observed: own ? null : latest(observed) };
}

export function useFollowedTalk(characterId: string | null): {
  own: Chat | null;
  observed: ChatInfo | null;
} {
  const { chats } = useChats();
  const observed = useObservedChats();
  return useMemo(
    () => followedTalk(characterId, chats, observed.chats),
    [characterId, chats, observed.chats],
  );
}

/** The journal kinds that carry a thought (`monologue`). */
const THOUGHTS: readonly TimelineKind[] = ["task.started", "task.delayed"];

/**
 * Someone watched while they are in no talk: where they are, only them, and the
 * panel saying what they are doing and their latest thought. Seeing them in
 * their scene, not only when they speak. When they speak or someone turns to
 * them, the talk takes over (`useFollowedTalk`).
 */
export function AloneScene({
  characterId,
  onBack,
}: {
  characterId: string;
  onBack: () => void;
}) {
  const t = useTranslations("world.watch");
  const character = useCharacter(characterId);
  const status = useCharacterStatus(characterId);
  const location = useLiveStore((state) => state.locations.get(characterId));
  // On the way there is no place to stand in: no backdrop.
  const placeId = location && !location.trip ? location.placeId : undefined;
  const place = usePlace(placeId);
  const { events } = useRecentEvents(characterId, 1, THOUGHTS);
  const activityText = useActivityText();
  const latest = events[0];
  const thought =
    latest && "monologue" in latest.payload
      ? latest.payload.monologue
      : undefined;
  const name = character?.name ?? characterId;
  const where = location?.trip
    ? t("onTheWay")
    : (place?.name ?? t("somewhere"));
  const doing = status?.task && activityText(status.task);

  return (
    <section
      aria-label={t("label", { name })}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="flex min-h-16 shrink-0 items-center gap-3 border-b border-ui-line ps-4 pe-2.5">
        <PaneBackButton />
        <BackToMap onBack={onBack} />
        <div className="flex min-w-0 flex-col">
          <h2 className="truncate text-[0.9375rem] font-bold">{name}</h2>
          <p className="truncate text-[0.8125rem] text-ui-soft">{where}</p>
        </div>
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <SceneView
          // A new place is a new scene: they stand in it alone again.
          chat={{
            id: `watch:${characterId}@${placeId ?? "way"}`,
            name,
            placeId,
          }}
          cast={{ members: [characterId], placeId }}
          idle={
            <div data-line="idle" className="flex flex-col gap-1.5">
              <p className="text-base leading-relaxed text-ui-soft italic sm:text-lg">
                {doing
                  ? t.rich("doing", {
                      name,
                      doing,
                      person: (chunks) => (
                        <span className="font-bold text-ui-ink not-italic">
                          {chunks}
                        </span>
                      ),
                    })
                  : t.rich("alone", {
                      name,
                      person: (chunks) => (
                        <span className="font-bold text-ui-ink not-italic">
                          {chunks}
                        </span>
                      ),
                    })}
              </p>
              {thought ? (
                <p className="text-sm leading-relaxed text-ui-soft">
                  {t("thought", { thought })}
                </p>
              ) : null}
            </div>
          }
          footer={
            <p className="flex shrink-0 items-center gap-1.5 px-5 pb-2.5 text-xs font-semibold text-ui-soft">
              {t("footer", { name })}
            </p>
          }
        />
      </div>
    </section>
  );
}
