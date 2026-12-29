"use client";

import type {
  WikiKind,
  WikiListItem,
  WikiSourceResponse,
} from "@kazusa/client";
import {
  isOwnSection,
  PageColumns,
  PageSummary,
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
} from "@kazusa/pages";
import { PencilIcon, StarIcon } from "lucide-react";
import { parseAsString, useQueryStates } from "nuqs";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import { useMediaQuery } from "@/hooks/use-media-query";
import { toggleWatch, useWatchlist } from "@/lib/state/preferences-store";
import { isCast, useCharacters } from "@/hooks/use-characters";
import { useSelection } from "@/hooks/use-selection";
import { useWikiReach } from "@/hooks/use-wiki-editor";
import { usePageLookup, useWikiList, useWikiPage } from "@/hooks/use-wiki";
import { readersOf } from "@/lib/wiki/layers";
import { serializeEntityRef } from "@/lib/state/entity-ref";
import { markQuietSelection, requestInspector } from "@/lib/state/ui-store";
import { Button, IconButton } from "@/ui/button";
import { Note } from "@/ui/note";
import { LooksTab } from "../characters/looks-tab";
import { MemoryTab } from "../characters/memory-tab";
import { PeopleTab } from "../characters/people-tab";
import { VoiceTab } from "../characters/voice-tab";
import { PageArticle, useReaderWords } from "./article";
import { BackdropPanel } from "./backdrop";
import { NewPageDialog } from "./new-page-dialog";
import { PageEditor } from "./page-editor";
import { PageDetails, PageFacts } from "./page-facts";
import { Eyebrow, PageHead, PageProblems, Sheet } from "./page-header";
import { PageMenu } from "./page-menu";
import { withTransition, BODY_TRANSITION } from "./motion";
import { wikiPatch } from "./open";
import { ReachLine } from "./reach";
import { useRefreshWiki } from "./refresh";
import { wikiParsers, type PagePart } from "./search-params";
import { CastNotes, WhoKnows } from "./who-knows";

/**
 * A World Wiki page, read or written in place. Reading, it is an article with
 * the box of facts beside it, under a line of tabs that also holds what can be
 * done to it; a character of the cast also shows their Relationships, Looks and
 * Memory, and a place has its backdrop. Writing, the same page becomes its
 * form. The head comes from the index at once, so opening a page never flashes
 * a loading line.
 */
export function WorldPage({
  id,
  castNav,
}: {
  id: string;
  /**
   * Navigation back to the cast and between cast members, when opened from
   * Characters.
   */
  castNav?: ReactNode;
}) {
  const t = useTranslations("wiki");
  const tPages = useTranslations("pages");
  const formatReaders = useReaderWords();
  const read = useWikiPage(id);
  const { data: reach } = useWikiReach(id);
  const [params, setParams] = useQueryStates({
    ...wikiParsers,
    character: parseAsString,
    "chars.look": parseAsString,
    view: parseAsString,
  });
  const { canManage } = useAccess();
  const { byId } = useCharacters();
  const lookup = usePageLookup();
  const { data: list } = useWikiList();
  const [, select] = useSelection();
  const refresh = useRefreshWiki();
  const [creating, setCreating] = useState(false);
  const character = byId.get(id);
  const cast = isCast(character) ? character : undefined;
  // Every agent speaks in scenes, the system agent too, so each can have a voice.
  const speaker =
    character?.kind === "agent" && canManage ? character : undefined;
  const listed = lookup(id);
  const page = read.data?.world;
  const paramEditing = canManage && params["wiki.edit"] === "world";
  const paramRaw = params["wiki.raw"] === "1";
  const [pendingEdit, setPendingEdit] = useState<boolean | null>(null);
  const [pendingRaw, setPendingRaw] = useState<boolean | null>(null);
  if (pendingEdit !== null && paramEditing === pendingEdit)
    setPendingEdit(null);
  if (pendingRaw !== null && paramRaw === pendingRaw) setPendingRaw(null);
  const editing = canManage && (pendingEdit ?? paramEditing);
  const wideEnough = useMediaQuery("(min-width: 768px)");
  const watchlist = useWatchlist();
  const raw = pendingRaw ?? paramRaw;
  const name =
    page?.name ?? listed?.name ?? params["wiki.name"] ?? character?.name ?? id;
  const kind: WikiKind | undefined =
    page?.kind ??
    listed?.kind ??
    params["wiki.kind"] ??
    (character ? "person" : undefined);
  const head:
    Pick<WikiListItem, "id" | "kind" | "place" | "group"> | undefined =
    page ?? listed ?? (kind ? { id, kind } : undefined);

  // The details panel follows what the page is about, without opening over it.
  const subject = head?.place ? "place" : character ? "character" : undefined;
  useEffect(() => {
    if (!subject) return;
    const ref = { kind: subject, id } as const;
    markQuietSelection(serializeEntityRef(ref));
    void select(ref, { history: "replace" });
  }, [id, subject, select]);

  const edit = (on: boolean, asRaw = false) =>
    withTransition(() => {
      setPendingEdit(on);
      setPendingRaw(on && asRaw);
      void setParams({
        "wiki.edit": on ? "world" : null,
        "wiki.raw": on && asRaw ? "1" : null,
        ...(on ? {} : { "wiki.kind": null, "wiki.name": null }),
      });
    });
  const done = (saved?: WikiSourceResponse) => {
    if (saved) void refresh();
    if (saved && saved.id !== id) void setParams(wikiPatch(saved.id));
    else edit(false);
  };

  const parts: PagePart[] = [
    "page",
    "people",
    ...(cast
      ? ([
          "looks",
          ...(cast.kind === "agent" ? (["memory"] as const) : []),
        ] as const)
      : []),
    ...(speaker ? (["voice"] as const) : []),
    ...(head?.place ? (["backdrop"] as const) : []),
  ];
  const part: PagePart =
    params["wiki.part"] && parts.includes(params["wiki.part"])
      ? params["wiki.part"]
      : "page";

  if (editing && part === "page")
    return (
      <Sheet label={t("worldPage.editingSheetLabel", { name })}>
        <PageEditor
          key={`${id}:world:${raw ? "raw" : "form"}`}
          id={id}
          kind={kind}
          name={name}
          side="world"
          raw={raw}
          onRaw={(on) =>
            withTransition(() => {
              setPendingRaw(on);
              void setParams({ "wiki.raw": on ? "1" : null });
            })
          }
          onDone={done}
        />
      </Sheet>
    );

  const hasOwn = Boolean(page?.sections.some((s) => isOwnSection(s, id)));
  const phone = !wideEnough;

  // Editing, the way back is at the editor's foot (Cancel, Save, Close).
  const editButton = editing ? null : (
    <Button
      tone="ghost"
      size="sm"
      icon={<PencilIcon aria-hidden />}
      onClick={() => edit(true)}
    >
      {t("actions.edit")}
    </Button>
  );

  const canEdit =
    canManage &&
    !editing &&
    (part === "looks" ||
      part === "memory" ||
      part === "backdrop" ||
      (part === "page" && Boolean(page)));
  // A phone's tab row has no room for the button: Edit goes in More.
  const editInMenu = phone && Boolean(page);

  const starred = cast ? watchlist.includes(cast.id) : false;
  const favorite = cast
    ? { on: starred, toggle: () => toggleWatch(cast.id) }
    : undefined;

  const actions = (
    <>
      {favorite && !editInMenu ? (
        <IconButton
          label={starred ? t("menu.unfavorite") : t("menu.favorite")}
          size="md"
          aria-pressed={starred}
          className="aria-pressed:text-ui-primary [&[aria-pressed=true]_svg]:fill-current"
          onClick={favorite.toggle}
        >
          <StarIcon aria-hidden />
        </IconButton>
      ) : null}
      {canEdit && !editInMenu ? editButton : null}
      {page ? (
        <PageMenu
          onDetails={
            phone && subject
              ? () => {
                  void select({ kind: subject, id });
                  requestInspector();
                }
              : undefined
          }
          onEdit={canEdit && editInMenu ? () => edit(true) : undefined}
          favorite={editInMenu ? favorite : undefined}
          id={id}
          name={name}
          kind={kind}
          place={page.place === true}
          onNewInside={page.place ? () => setCreating(true) : undefined}
          onDeleted={() => {
            void select(null);
            if (params.view === "characters") {
              void setParams({
                character: null,
                "wiki.part": null,
                "wiki.edit": null,
                "wiki.raw": null,
                "chars.look": null,
              });
            } else {
              void setParams(wikiPatch(null));
            }
          }}
        />
      ) : null}
    </>
  );

  const body = read.isLoading ? null : read.error ? (
    <Note>{t("page.loadError")}</Note>
  ) : page ? (
    <PageArticle
      page={page}
      subject={page.kind === "person" ? id : undefined}
      reach={reach}
      withSummary={false}
    />
  ) : (
    <Note
      action={
        canManage ? (
          <Button
            tone="primary"
            size="sm"
            icon={<PencilIcon aria-hidden />}
            onClick={() => edit(true)}
          >
            {t("worldPage.writeIt")}
          </Button>
        ) : undefined
      }
    >
      {t("worldPage.empty")}
    </Note>
  );

  const showFacts = Boolean(page || (cast && !read.isLoading));

  return (
    <Sheet label={name}>
      {castNav}
      <PageHead
        eyebrow={head ? <Eyebrow page={head} /> : null}
        title={name}
        under={
          page && reach ? (
            <ReachLine page={page} reach={reach} hasOwn={hasOwn} />
          ) : page || read.isLoading ? (
            <div className="min-h-7" />
          ) : null
        }
      />
      <Tabs<PagePart>
        value={part}
        className="-mt-4"
        onValueChange={(next) =>
          next &&
          void setParams(
            {
              "wiki.part": next === "page" ? null : next,
              "wiki.edit": null,
              "wiki.raw": null,
            },
            { history: "replace" },
          )
        }
      >
        <TabsList
          label={tPages("partsLabel", { name })}
          end={actions}
          className="sticky top-0 z-10 -mx-8 bg-ui-surface px-8 pt-2 max-lg:-mx-6 max-lg:px-6 max-md:-mx-4 max-md:px-4"
        >
          {parts.map((one) => (
            <TabsTab key={one} value={one}>
              {one === "people" && cast
                ? tPages("parts.relationships")
                : tPages(`parts.${one}`)}
            </TabsTab>
          ))}
        </TabsList>
        <PageColumns
          style={BODY_TRANSITION}
          className={part === "backdrop" ? "hidden" : undefined}
          reading={part === "page"}
          summary={
            page?.summary.trim() ? (
              <PageSummary
                summary={page.summary}
                readers={
                  reach
                    ? (layer) =>
                        formatReaders(
                          layer,
                          readersOf(layer, reach).length,
                          name,
                        )
                    : undefined
                }
              />
            ) : null
          }
          facts={
            showFacts
              ? (className) => (
                  <PageFacts
                    page={page}
                    fallback={{ id, name, kind }}
                    reach={reach}
                    className={className}
                  />
                )
              : undefined
          }
        >
          <TabsPanel value="page">
            <div className="flex flex-col gap-6">
              <PageProblems pages={[`world/${id}`]} />
              {body}
              {page ? <PageDetails page={page} reach={reach} /> : null}
            </div>
          </TabsPanel>
          {cast ? (
            <>
              <TabsPanel value="people">
                <PeopleTab character={cast} />
              </TabsPanel>
              <TabsPanel value="looks">
                <LooksTab
                  character={cast}
                  editing={editing}
                  onClose={() => edit(false)}
                />
              </TabsPanel>
              {cast.kind === "agent" ? (
                <TabsPanel value="memory">
                  <MemoryTab
                    character={cast}
                    editing={editing}
                    onClose={() => edit(false)}
                  />
                </TabsPanel>
              ) : null}
            </>
          ) : (
            <TabsPanel value="people">
              <div className="flex flex-col gap-8">
                <CastNotes id={id} />
                <WhoKnows id={id} />
              </div>
            </TabsPanel>
          )}
          {speaker ? (
            <TabsPanel value="voice">
              <VoiceTab character={speaker} />
            </TabsPanel>
          ) : null}
        </PageColumns>
        {parts.includes("backdrop") ? (
          <TabsPanel value="backdrop" className="pt-6">
            <BackdropPanel
              id={id}
              editing={editing}
              onDone={() => edit(false)}
            />
          </TabsPanel>
        ) : null}
      </Tabs>
      {canManage ? (
        <NewPageDialog
          open={creating}
          onOpenChange={setCreating}
          existing={new Set((list?.pages ?? []).map((one) => one.id))}
          preset={{ kind: "place", parent: id }}
          onCreated={(created) =>
            void setParams(
              wikiPatch(created.id, {
                edit: "world",
                kind: created.kind,
                name: created.name,
              }),
            )
          }
        />
      ) : null}
    </Sheet>
  );
}
