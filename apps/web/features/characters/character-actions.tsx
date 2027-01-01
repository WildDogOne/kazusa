"use client";

import type { CharacterStatus, CharacterSummary } from "@kazusa/client";
import {
  BookOpenIcon,
  BrainIcon,
  EllipsisIcon,
  EyeIcon,
  HistoryIcon,
  IdCardIcon,
  MapPinIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
  NotebookPenIcon,
  PowerIcon,
  SpeechIcon,
  SquareIcon,
  StarIcon,
  UserMinusIcon,
  UserXIcon,
} from "lucide-react";
import { parseAsString, useQueryStates } from "nuqs";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { useActivityText } from "@/hooks/use-activity-label";
import { useAccess } from "@/hooks/use-access";
import { useCharacterStatus } from "@/hooks/use-characters";
import { useChats } from "@/hooks/use-chats";
import { useFriendship } from "@/hooks/use-friends";
import { usePlace, usePlayer, usePosition } from "@/hooks/use-location";
import { useObservedChat } from "@/hooks/use-observed-chats";
import { usePlayedBy } from "@/hooks/use-play";
import { useStage } from "@/hooks/use-stage";
import { usePageName } from "@/hooks/use-wiki";
import { shortName } from "@/lib/format";
import { releaseCharacter } from "@/lib/source/player/http";
import { useSources } from "@/lib/source/provider";
import { useDraftChat } from "@/lib/state/chat-draft";
import { toggleWatch, useWatchlist } from "@/lib/state/preferences-store";
import type { Presence } from "@/ui/avatar";
import { Button, IconButton } from "@/ui/button";
import { toast } from "@/ui/toast";
import { DetailActions, DetailActionsEnd } from "@/ui/detail";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/ui/menu";
import { BrainSheet } from "./brain-sheet";
import { useStopBrain } from "./stop";
import { chatsParsers } from "../chats/search-params";
import { wikiParsers } from "../wiki/search-params";
import { DeleteFriend } from "../chats/friend-gate";
import { conversationParsers } from "../chats/open";
import { timelineParsers, timelinePatch } from "../timeline/search-params";
import { wikiPatch } from "../wiki/open";
import { StageDialog, type StageRequest } from "./stage-dialog";
import { usePresenceText } from "./presence";
import { profilePatch } from "./search-params";
import { FailureCard } from "../shell/status/failure-card";

/**
 * Talk, go, stop, then look: the old inspector's rank, with the rarely used in
 * More, which also opens their profile unless it is the page beside the panel.
 * Play-as is left out on purpose: it lives with the cast, not on everyone.
 */
export function CharacterActions({
  character,
}: {
  character: CharacterSummary;
}) {
  const t = useTranslations("characters.actions");
  const id = character.id;
  const isAgent = character.kind === "agent";
  const status = useCharacterStatus(isAgent ? id : undefined);
  const { canPlay, canManage } = useAccess();
  const playedBy = usePlayedBy()(id);
  const { resolved, watching, operator, world } = useSources();
  const player = usePlayer();
  const position = usePosition(id);
  const standing = position?.kind === "at" ? position.placeId : undefined;
  const there = usePlace(standing);
  const watchlist = useWatchlist();
  const stopper = useStopBrain(id, character.name);
  const stageLive = Boolean(useStage().apply);
  const { available: canObserve } = useObservedChat(null);
  const { chats } = useChats();
  const draft = useDraftChat();
  const [brainOpen, setBrainOpen] = useState(false);
  const isFriend = useFriendship()(id) === "friends";
  const [deleting, setDeleting] = useState(false);
  const [cast, setCast] = useState<StageRequest | null>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const [rowWidth, setRowWidth] = useState(0);
  const [overflowed, setOverflowed] = useState(0);
  const [params, setParams] = useQueryStates({
    view: parseAsString,
    character: parseAsString,
    "chars.look": parseAsString,
    "chats.id": chatsParsers["chats.id"],
    "chats.dm": chatsParsers["chats.dm"],
    "world.talk": conversationParsers["world.talk"],
    "world.with": conversationParsers["world.with"],
    "world.watch": conversationParsers["world.watch"],
    "chats.member": chatsParsers["chats.member"],
    "tl.actors": timelineParsers["tl.actors"],
    "tl.watch": timelineParsers["tl.watch"],
    ...wikiParsers,
  });

  const called = shortName(character);
  const yourself = id === player.id;
  const offstage = status?.onstage === false;
  const starred = watchlist.includes(id);

  const openId =
    params.view === "chats"
      ? params["chats.id"]
      : params.view === "world"
        ? params["world.talk"]
        : null;
  const open = openId
    ? (chats.find((c) => c.id === openId) ??
      (draft?.id === openId ? draft : undefined))
    : undefined;
  const inTheirDm =
    open?.type === "direct" &&
    open.members.includes(id) &&
    open.members.includes(player.id || operator.id);
  const inTheirHuddle = open?.type === "huddle" && open.members.includes(id);

  const canMessage =
    isAgent &&
    resolved.chats === "live" &&
    !yourself &&
    (!watching || id === world?.console?.member);
  const together = standing !== undefined && standing === player.placeId;
  const canTalk = canMessage && together && !inTheirHuddle;
  // Only someone playing can walk anywhere; an observer watches instead.
  const canGo =
    isAgent &&
    there &&
    !together &&
    player.live &&
    !yourself &&
    !watching &&
    canPlay;
  const canWatch =
    isAgent && !yourself && !offstage && resolved.location !== "unavailable";
  const watchingThem = params.view === "world" && params["world.watch"] === id;
  // Their memory is a tab of their profile: one place to read and edit it.
  const openMemory = () =>
    void setParams({ ...profilePatch(id), "wiki.part": "memory" });
  const showBrain = isAgent && resolved.brain === "live";
  const showChats = canMessage && canObserve;
  const canEndPlay = canManage && playedBy !== undefined;
  async function endPlay() {
    try {
      await releaseCharacter(id);
    } catch (error) {
      toast.error(t("endPlayError"), {
        description: error instanceof Error ? error.message : undefined,
      });
    }
  }
  const canStage = isAgent && stageLive && !status?.playedBy;
  const onProfile = params.view === "characters" && params.character === id;

  useEffect(() => {
    const node = actionsRef.current;
    if (!node) return;
    const measure = () => setRowWidth(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Re-evaluate overflow when container width or visible buttons change.
  const layoutKey = `${rowWidth}:${Number(canMessage && !inTheirDm)}:${Number(canTalk)}:${Number(canGo)}:${Number(canWatch)}:${Number(stopper.shown)}:${Number(stopper.stopping)}:${Number(isAgent)}:${Number(showBrain)}`;
  const [settledKey, setSettledKey] = useState(layoutKey);
  const effectiveOverflow = settledKey === layoutKey ? overflowed : 0;

  // Move Memory into More first, then Brain, whenever the row overflows.
  const maxOverflow = (isAgent ? 1 : 0) + (showBrain ? 1 : 0);
  useLayoutEffect(() => {
    const node = actionsRef.current;
    if (!node) return;
    if (settledKey !== layoutKey) {
      setSettledKey(layoutKey);
      setOverflowed(0);
      return;
    }
    if (overflowed < maxOverflow && node.scrollWidth > node.clientWidth + 1) {
      setOverflowed((n) => Math.min(maxOverflow, n + 1));
    }
  }, [layoutKey, settledKey, overflowed, maxOverflow]);

  const memoryInMore = isAgent && effectiveOverflow >= 1;
  const brainInMore = showBrain && effectiveOverflow >= (isAgent ? 2 : 1);

  return (
    <>
      <DetailActions ref={actionsRef} label={t("barLabel", { name: called })}>
        {canMessage && !inTheirDm ? (
          <Button
            tone="primary"
            icon={<MessageCircleIcon aria-hidden />}
            disabled={!canPlay}
            onClick={() => void setParams({ view: "chats", "chats.dm": id })}
          >
            {t("message")}
          </Button>
        ) : null}
        {canTalk ? (
          <Button
            collapse
            title={t("talkInPerson")}
            icon={<SpeechIcon aria-hidden />}
            disabled={!canPlay}
            onClick={() => void setParams({ view: "world", "world.with": id })}
          >
            {t("talkInPerson")}
          </Button>
        ) : canGo ? (
          <Button
            collapse
            title={t("goToPlace", { place: there.name })}
            aria-label={t("goToPlace", { place: there.name })}
            icon={<MapPinIcon aria-hidden />}
            disabled={!player.moveTo}
            onClick={() => player.moveTo?.(there.id)}
          >
            {t("goThere")}
          </Button>
        ) : null}
        {canWatch ? (
          // Stays once pressed, so focus stays on it.
          <Button
            collapse
            title={
              watchingThem
                ? t("watchingName", { name: called })
                : t("watchName", { name: called })
            }
            icon={<EyeIcon aria-hidden />}
            aria-pressed={watchingThem}
            onClick={() => {
              if (watchingThem) return;
              void setParams({
                view: "world",
                "world.talk": null,
                "world.with": null,
                "world.watch": id,
              });
            }}
          >
            {t("watch")}
          </Button>
        ) : null}
        {stopper.shown ? (
          <Button
            collapse
            title={t("stop")}
            icon={<SquareIcon aria-hidden />}
            pending={stopper.stopping}
            onClick={stopper.stop}
          >
            {t("stop")}
          </Button>
        ) : null}

        <DetailActionsEnd>
          {showBrain && !brainInMore ? (
            <IconButton
              label={t("brain")}
              tone="soft"
              size="md"
              onClick={() => setBrainOpen(true)}
            >
              <BrainIcon aria-hidden />
            </IconButton>
          ) : null}
          {isAgent && !memoryInMore ? (
            <IconButton
              label={t("memory")}
              tone="soft"
              size="md"
              onClick={openMemory}
            >
              <NotebookPenIcon aria-hidden />
            </IconButton>
          ) : null}
          <Menu>
            <MenuTrigger
              render={
                <IconButton
                  label={t("moreFor", { name: character.name })}
                  title={t("more")}
                  tone="soft"
                  size="md"
                />
              }
            >
              <EllipsisIcon aria-hidden />
            </MenuTrigger>
            <MenuContent>
              {brainInMore || memoryInMore ? (
                <>
                  {brainInMore ? (
                    <MenuItem
                      icon={<BrainIcon aria-hidden />}
                      onSelect={() => setBrainOpen(true)}
                    >
                      {t("brain")}
                    </MenuItem>
                  ) : null}
                  {memoryInMore ? (
                    <MenuItem
                      icon={<NotebookPenIcon aria-hidden />}
                      onSelect={openMemory}
                    >
                      {t("memory")}
                    </MenuItem>
                  ) : null}
                  <MenuSeparator />
                </>
              ) : null}
              <MenuItem
                icon={
                  <StarIcon aria-hidden data-on={starred ? "" : undefined} />
                }
                onSelect={() => toggleWatch(id)}
              >
                {starred ? t("unfavorite") : t("favorite")}
              </MenuItem>
              {onProfile ? null : (
                <MenuItem
                  icon={<IdCardIcon aria-hidden />}
                  onSelect={() => void setParams(profilePatch(id))}
                >
                  {t("profile")}
                </MenuItem>
              )}
              <MenuItem
                icon={<BookOpenIcon aria-hidden />}
                onSelect={() => void setParams(wikiPatch(id))}
              >
                {t("wikiPage")}
              </MenuItem>
              {showChats ? (
                <MenuItem
                  icon={<MessagesSquareIcon aria-hidden />}
                  onSelect={() =>
                    void setParams({
                      view: "chats",
                      "chats.member": id,
                      "chats.id": null,
                    })
                  }
                >
                  {t("theirChats")}
                </MenuItem>
              ) : null}
              <MenuItem
                icon={<HistoryIcon aria-hidden />}
                onSelect={() => void setParams(timelinePatch([id]))}
              >
                {t("timeline")}
              </MenuItem>
              {(isFriend && canPlay) || canStage || canEndPlay ? (
                <MenuSeparator />
              ) : null}
              {canEndPlay ? (
                <MenuItem
                  icon={<UserXIcon aria-hidden />}
                  onSelect={() => void endPlay()}
                >
                  {t("endPlay", { name: playedBy })}
                </MenuItem>
              ) : null}
              {isFriend && canPlay ? (
                <MenuItem
                  icon={<UserMinusIcon aria-hidden />}
                  onSelect={() => setDeleting(true)}
                >
                  {t("deleteFriend")}
                </MenuItem>
              ) : null}
              {canStage ? (
                <MenuItem
                  icon={<PowerIcon aria-hidden />}
                  onSelect={() =>
                    setCast({
                      label: character.name,
                      cast: [character],
                      intent: offstage ? "onstage" : "offstage",
                    })
                  }
                >
                  {offstage ? t("makeActive") : t("makeInactive")}
                </MenuItem>
              ) : null}
            </MenuContent>
          </Menu>
        </DetailActionsEnd>
      </DetailActions>

      {showBrain ? (
        <BrainSheet
          id={id}
          name={character.name}
          open={brainOpen}
          onOpenChange={setBrainOpen}
        />
      ) : null}
      <DeleteFriend
        id={id}
        called={called}
        name={character.name}
        open={deleting}
        onOpenChange={setDeleting}
      />
      <StageDialog request={cast} onOpenChange={() => setCast(null)} />
    </>
  );
}

/**
 * Thinking, typing or offstage when they are (being awake is the ordinary case,
 * the dot says it), NPC, then who else plays them, else their nearest group or,
 * with `doing`, what they're doing now, their group when nothing.
 */
export function StatusLine({
  character,
  presence,
  doing = false,
}: {
  character: CharacterSummary;
  presence: Presence;
  doing?: boolean;
}) {
  const t = useTranslations("characters.statusLine");
  const presenceText = usePresenceText();
  const pageName = usePageName();
  const playedBy = usePlayedBy()(character.id);
  const activityText = useActivityText();
  const status = useCharacterStatus(
    character.kind === "agent" ? character.id : undefined,
  );
  const group = character.groups?.length ? pageName(character.groups[0]) : null;
  const task =
    doing && status?.onstage !== false && status?.task
      ? activityText(status.task)
      : undefined;
  const text = [
    presence === "idle" ? null : presenceText(presence) || t("notSimulated"),
    character.kind === "npc" ? t("npc") : null,
    playedBy ? t("playedBy", { name: playedBy }) : (task ?? group),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <span
      className="group/status flex min-w-0 items-center gap-1.5"
      data-presence={presence}
    >
      <span
        className="size-2 shrink-0 rounded-full bg-ui-accent group-data-[presence=offstage]/status:bg-ui-soft group-data-[presence=offstage]/status:opacity-50 group-data-[presence=unknown]/status:bg-ui-soft group-data-[presence=unknown]/status:opacity-50 group-data-[presence=composing]/status:motion-safe:animate-ui-blink group-data-[presence=thinking]/status:motion-safe:animate-ui-blink"
        aria-hidden="true"
      />
      <span className="truncate">{text}</span>
    </span>
  );
}

/**
 * Why their last turn failed, in a player's words, whole; the host's own text
 * opens on demand, since it can run to a paragraph of paths and hints.
 */
export function FailureLine({
  failure,
}: {
  failure: NonNullable<CharacterStatus["failure"]>;
}) {
  const t = useTranslations("characters.actions");
  return (
    <FailureCard title={t("latestTurnFailed")} failure={failure} details />
  );
}
