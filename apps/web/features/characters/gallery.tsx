"use client";

import type { CharacterSummary } from "@kazusa/client";
import {
  CAST_TILE,
  CastTile,
  GroupHead,
  headingSpan,
  PackedGroup,
  PackedTile,
  usePlainText,
  Yearbook,
} from "@kazusa/pages";
import {
  ArrowLeftRightIcon,
  EllipsisIcon,
  PowerIcon,
  PowerOffIcon,
  StarIcon,
  UserRoundPlusIcon,
} from "lucide-react";
import { parseAsString, useQueryStates } from "nuqs";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslations } from "use-intl";
import { toast } from "@/ui/toast";
import { useAccess } from "@/hooks/use-access";
import { useCharacters } from "@/hooks/use-characters";
import { useOffstage, useStage } from "@/hooks/use-stage";
import { usePageLookup, usePageName, useWikiList } from "@/hooks/use-wiki";
import { NO_GROUP, nearestGroup } from "@/lib/state/grouping";
import { useWatchlist } from "@/lib/state/preferences-store";
import { openCastDialog, openPlayDialog } from "@/lib/state/ui-store";
import { IconButton, TextButton } from "@/ui/button";
import { SearchInput } from "@/ui/input";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/ui/menu";
import { EmptySeats } from "@/ui/empty-seats";
import { Note } from "@/ui/note";
import { Segmented, SegmentedItem } from "@/ui/segmented";
import { wikiParsers } from "../wiki/search-params";
import { wikiPatch } from "../wiki/open";
import { useNoFavorites } from "./favorites";
import { NewCharacterDialog } from "./new-character-dialog";
import {
  clearGalleryFocus,
  peekGalleryFocus,
  rememberGalleryFocus,
  useCastBook,
} from "./cast";
import { StageDialog, type StageRequest } from "./stage-dialog";
import { usePresence, usePresenceText } from "./presence";
import {
  charactersParsers,
  profilePatch,
  type CastArrangement,
  type CastShow,
} from "./search-params";

type Show = "all" | CastShow;

/**
 * Everyone in the world, face first, like a yearbook: by group or by name. A
 * card opens their profile; going back puts you on the card you left from.
 */
export function Gallery({
  onOpen,
}: {
  onOpen?: (id: string, navigate: () => void) => void;
} = {}) {
  const t = useTranslations("characters.gallery");
  const noFavorites = useNoFavorites();
  const { groups, cast, show, query, by } = useCastBook();
  const offstage = useOffstage();
  const [, setParams] = useQueryStates({
    ...charactersParsers,
    view: parseAsString,
    ...wikiParsers,
  });
  const { canManage, canPlay } = useAccess();
  const { apply: canStage } = useStage();
  const { characters } = useCharacters();
  const { data: pages } = useWikiList();
  const plain = usePlainText();
  const [creating, setCreating] = useState(false);
  const [castRequest, setStageRequest] = useState<StageRequest | null>(null);
  const [restoreId, setRestoreId] = useState(() => peekGalleryFocus());
  const clearRestore = useCallback(() => setRestoreId(null), []);
  const scrollRef = useRef<HTMLDivElement>(null);
  const modeRef = useRef({ by, show });

  useEffect(() => {
    clearGalleryFocus();
  }, []);

  useEffect(() => {
    if (modeRef.current.by === by && modeRef.current.show === show) return;
    modeRef.current = { by, show };
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [by, show]);

  const groupPage = usePageLookup();
  const taken = useMemo(
    () =>
      new Set([
        ...(pages?.pages ?? []).map(({ id }) => id),
        ...characters.map(({ id }) => id.replace(/^user:/, "")),
      ]),
    [pages, characters],
  );
  const onstageCount = cast.filter((one) => !offstage.has(one.id)).length;

  const open = (id: string) => {
    rememberGalleryFocus(id);
    const navigate = () => void setParams(profilePatch(id));
    if (onOpen) onOpen(id, navigate);
    else navigate();
  };

  return (
    <div className="flex min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-3 px-6 pt-5 pb-1 max-md:px-4 max-md:pt-4">
        <div className="me-auto flex min-w-0 items-baseline gap-2 max-sm:w-full">
          <h1 className="text-[1.375rem] font-extrabold">{t("title")}</h1>
          <p className="text-sm font-bold text-ui-soft tabular-nums">
            {t("activeCount", { active: onstageCount, total: cast.length })}
          </p>
        </div>
        <SearchInput
          className="w-60 flex-none bg-ui-ground max-sm:w-auto max-sm:min-w-0 max-sm:flex-1"
          aria-label={t("searchLabel")}
          placeholder={t("searchPlaceholder")}
          value={query}
          onChange={(e) => {
            clearRestore();
            void setParams(
              { "chars.q": e.target.value || null },
              { history: "replace" },
            );
          }}
        />
        <Segmented<Show>
          aria-label={t("showLabel")}
          className="max-sm:order-last max-sm:flex max-sm:w-full"
          value={show ?? "all"}
          onValueChange={(next) =>
            next &&
            void setParams(
              { "chars.show": next === "all" ? null : next },
              { history: "replace" },
            )
          }
        >
          <SegmentedItem value="all" className="max-sm:px-2">
            {t("show.all")}
          </SegmentedItem>
          <SegmentedItem value="onstage" className="max-sm:px-2">
            {t("show.onstage")}
          </SegmentedItem>
          <SegmentedItem value="offstage" className="max-sm:px-2">
            {t("show.offstage")}
          </SegmentedItem>
          <SegmentedItem value="favorites" className="max-sm:px-2">
            {t("show.favorites")}
          </SegmentedItem>
        </Segmented>
        <Segmented<CastArrangement>
          aria-label={t("arrangeLabel")}
          value={by}
          onValueChange={(next) =>
            next &&
            void setParams(
              { "chars.by": next === "group" ? null : next },
              { history: "replace" },
            )
          }
        >
          <SegmentedItem value="group" className="max-sm:px-2.5">
            {t("arrange.group")}
          </SegmentedItem>
          <SegmentedItem value="name" className="max-sm:px-2.5">
            {t("arrange.name")}
          </SegmentedItem>
        </Segmented>
        {canManage || canPlay ? (
          <Menu>
            <MenuTrigger
              render={<IconButton label={t("more")} tone="soft" size="md" />}
            >
              <EllipsisIcon aria-hidden />
            </MenuTrigger>
            <MenuContent>
              {canManage ? (
                <MenuItem
                  icon={<UserRoundPlusIcon aria-hidden />}
                  onSelect={() => setCreating(true)}
                >
                  {t("newCharacter")}
                </MenuItem>
              ) : null}
              {canStage ? (
                <MenuItem
                  icon={<PowerIcon aria-hidden />}
                  onSelect={openCastDialog}
                >
                  {t("whosActive")}
                </MenuItem>
              ) : null}
              {canPlay ? (
                <MenuItem
                  icon={<ArrowLeftRightIcon aria-hidden />}
                  onSelect={() => openPlayDialog()}
                >
                  {t("playAs")}
                </MenuItem>
              ) : null}
            </MenuContent>
          </Menu>
        ) : null}
      </header>

      <div
        ref={scrollRef}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-6 max-md:px-4 max-md:pb-4"
      >
        {groups.length === 0 ? (
          <div className="flex flex-1 pt-6">
            {query.trim() ? (
              <Note>{t("empty.noMatch", { query: query.trim() })}</Note>
            ) : show === "favorites" ? (
              <EmptySeats title={t("empty.noFavoritesTitle")}>
                {noFavorites}
              </EmptySeats>
            ) : show === "offstage" ? (
              <EmptySeats title={t("empty.nobodyInactiveTitle")}>
                {t("empty.nobodyInactive")}
              </EmptySeats>
            ) : show === "onstage" ? (
              <EmptySeats title={t("empty.nobodyActiveTitle")}>
                {canStage
                  ? t("empty.nobodyActiveManage")
                  : t("empty.nobodyActive")}
              </EmptySeats>
            ) : (
              <EmptySeats title={t("empty.noCharactersTitle")}>
                {canManage
                  ? t("empty.noCharactersManage")
                  : t("empty.noCharacters")}
              </EmptySeats>
            )}
          </div>
        ) : (
          <Yearbook byName={by === "name"}>
            {groups.map(({ key, label, members }) => {
              const named = by === "group" && key !== NO_GROUP;
              const page = named ? groupPage(key) : undefined;
              // The whole group, whatever the search or Show leaves showing.
              const everyone = named
                ? cast.filter((one) => nearestGroup(one) === key)
                : [];
              return (
                <PackedGroup
                  key={key}
                  label={label}
                  count={members.length}
                  minSpan={headingSpan(label)}
                  head={
                    <GroupHead
                      label={label}
                      letter={by === "name"}
                      summary={page?.summary ? plain(page.summary) : undefined}
                      count={members.length}
                    >
                      {canStage && named ? (
                        <GroupMenu
                          label={label}
                          someOff={everyone.some((one) => offstage.has(one.id))}
                          someOn={everyone.some((one) => !offstage.has(one.id))}
                          onCast={(intent) =>
                            setStageRequest({ label, cast: everyone, intent })
                          }
                        />
                      ) : null}
                    </GroupHead>
                  }
                >
                  {members.map((c) => (
                    <PackedTile key={c.id}>
                      <Card
                        character={c}
                        showGroup={by === "name"}
                        restoreFocus={restoreId === c.id}
                        onRestored={clearRestore}
                        onOpen={open}
                      />
                    </PackedTile>
                  ))}
                </PackedGroup>
              );
            })}
          </Yearbook>
        )}
      </div>

      <NewCharacterDialog
        open={creating}
        onOpenChange={setCreating}
        existing={taken}
        onCharacter={(id) => void setParams(profilePatch(id))}
        onPage={(page) => {
          void setParams({
            ...wikiPatch(page.id, {
              edit: "world",
              kind: "person",
              name: page.name,
            }),
            character: null,
          });
          toast(t("writingWikiPage", { name: page.name }), {
            description: t("writingWikiPageDescription"),
          });
        }}
      />
      <StageDialog
        request={castRequest}
        onOpenChange={(next) => (next ? null : setStageRequest(null))}
      />
    </div>
  );
}

/**
 * For whoever runs the world, a ⋯ beside a group's heading on hover, without
 * getting clipped by long names.
 */
function GroupMenu({
  label,
  someOff,
  someOn,
  onCast,
}: {
  label: string;
  someOff: boolean;
  someOn: boolean;
  onCast: (intent: "onstage" | "offstage") => void;
}) {
  const t = useTranslations("characters.gallery");
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            aria-label={t("activeInGroup", { group: label })}
            className="absolute inset-e-0 top-0 grid size-5 place-items-center rounded-full bg-ui-surface/90 text-ui-soft opacity-0 shadow-ui backdrop-blur-xs transition-opacity group-hover/head:opacity-100 hover:bg-ui-tint hover:text-ui-ink focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ui-primary data-open:bg-ui-tint data-open:opacity-100 pointer-coarse:opacity-100"
          />
        }
      >
        <EllipsisIcon aria-hidden className="size-3.5" />
      </MenuTrigger>
      <MenuContent>
        <MenuItem
          icon={<PowerIcon aria-hidden />}
          disabled={!someOff}
          onSelect={() => onCast("onstage")}
        >
          {t("makeAllActive")}
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon={<PowerOffIcon aria-hidden />}
          disabled={!someOn}
          onSelect={() => onCast("offstage")}
        >
          {t("makeAllInactive")}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

/**
 * Their tile, with what they're doing if it's more than being awake, or by
 * name, their group.
 */
const Card = memo(function Card({
  character,
  showGroup,
  restoreFocus,
  onRestored,
  onOpen,
}: {
  character: CharacterSummary;
  showGroup: boolean;
  restoreFocus: boolean;
  onRestored: () => void;
  onOpen: (id: string) => void;
}) {
  const t = useTranslations("characters.gallery");
  const { presence } = usePresence(character);
  const presenceText = usePresenceText();
  const starred = useWatchlist().includes(character.id);
  const pageName = usePageName();
  const button = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    if (!restoreFocus) return;
    button.current?.focus({ preventScroll: true });
    button.current?.scrollIntoView({ block: "center" });
    onRestored();
  }, [restoreFocus, onRestored]);

  const state = presence === "idle" ? "" : presenceText(presence);
  const group =
    showGroup && character.groups?.[0] ? pageName(character.groups[0]) : "";
  return (
    <TextButton
      ref={button}
      data-presence={presence}
      onClick={() => onOpen(character.id)}
      className={CAST_TILE}
    >
      <CastTile
        name={character.name}
        face={character.avatarUrl}
        presence={presence}
        note={state || group}
        lively={Boolean(state)}
      >
        {starred ? (
          <StarIcon
            aria-label={t("favoriteBadge")}
            className="absolute inset-e-2 top-2 size-4 fill-current text-ui-primary drop-shadow-sm"
          />
        ) : null}
      </CastTile>
    </TextButton>
  );
});
