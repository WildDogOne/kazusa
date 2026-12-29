"use client";

import type { WikiListItem } from "@kazusa/client";
import { buildIndex, PageTree, type Shelf } from "@kazusa/pages";
import {
  ChevronDownIcon,
  CopyIcon,
  CopyPlusIcon,
  FilePlusIcon,
  GlobeIcon,
  MapPinPlusIcon,
  MoonIcon,
  Trash2Icon,
} from "lucide-react";
import { useQueryStates } from "nuqs";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import { useCharacters } from "@/hooks/use-characters";
import { useSelection } from "@/hooks/use-selection";
import { usePageName, useWikiList } from "@/hooks/use-wiki";
import { shortName } from "@/lib/format";
import type { SectionSidebarProps } from "../shell/sections";
import { Avatar } from "@/ui/avatar";
import { IconButton } from "@/ui/button";
import {
  Combobox,
  ComboboxOption,
  ComboboxPopup,
  ComboboxTrigger,
} from "@/ui/combobox";
import { ContextMenu, type ContextAction } from "@/ui/context-menu";
import { cx } from "@/ui/cx";
import { SearchInput } from "@/ui/input";
import { ListPane, ListRow } from "@/ui/list";
import { Note } from "@/ui/note";
import { CharacterAvatar } from "../characters/character-avatar";
import { usePageTarget } from "./links";
import {
  NewPageDialog,
  type NewKind,
  type NewPagePreset,
} from "./new-page-dialog";
import { wikiPatch } from "./open";
import { DeletePageDialog, DuplicatePageDialog } from "./page-dialogs";
import { useCopyMarkdown } from "./page-menu";
import { wikiParsers } from "./search-params";

const WORLD = "";

const SHELF_KIND: Readonly<Partial<Record<Shelf, NewKind>>> = {
  places: "place",
  people: "person",
  groups: "group",
  concepts: "concept",
};

/**
 * The index of one wiki: the World Wiki's, or one character's own while reading
 * as them. Pages stand on shelves, places inside their areas; a search lays the
 * matches out flat. Each night's changes sit at the foot in a character's
 * wiki.
 */
export function WikiSidebar({ onNavigated }: SectionSidebarProps) {
  const t = useTranslations("wiki");
  const [params, setParams] = useQueryStates(wikiParsers);
  const agent = params["wiki.agent"] ?? undefined;
  const { canManage } = useAccess();
  const list = useWikiList(agent);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState<NewPagePreset>();
  useEffect(() => {
    setCreating(undefined);
  }, [agent]);
  const { byId } = useCharacters();
  const pageName = usePageName();
  const viewer = agent ? byId.get(agent) : undefined;
  const pages = useMemo(() => list.data?.pages ?? [], [list.data]);
  const index = useMemo(() => buildIndex(pages, query), [pages, query]);
  const searching = query.trim() !== "";

  const go = (patch: ReturnType<typeof wikiPatch>) => {
    void setParams(patch);
    onNavigated?.();
  };

  return (
    <ListPane
      head={
        <>
          <SearchInput
            aria-label={t("sidebar.searchLabel")}
            placeholder={
              pages.length
                ? t("sidebar.searchPlaceholderCount", { count: pages.length })
                : t("sidebar.searchPlaceholder")
            }
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <IconButton
            label={t("sidebar.newPage")}
            disabled={!canManage}
            onClick={() => setCreating({})}
          >
            <FilePlusIcon aria-hidden />
          </IconButton>
        </>
      }
    >
      <WhoseWiki
        agent={agent}
        onChange={(next) => {
          setQuery("");
          void setParams(
            wikiPatch(params["wiki.page"], { agent: next ?? null }),
          );
          if (params["wiki.page"]) onNavigated?.();
        }}
      />

      <div className="-mx-1 flex min-h-0 flex-1 flex-col overflow-y-auto px-1 pb-2">
        {list.isLoading ? null : list.error ? (
          <Note inset="list">{t("sidebar.loadError")}</Note>
        ) : index.items.length === 0 ? (
          <Note inset="list">
            {searching
              ? t("sidebar.noMatches", { query: query.trim() })
              : agent
                ? t("sidebar.ownerEmpty", {
                    owner: viewer ? shortName(viewer) : pageName(agent),
                  })
                : t("sidebar.worldEmpty")}
          </Note>
        ) : (
          <IndexTree
            key={`${agent ?? WORLD}:${searching ? "search" : "browse"}`}
            index={index}
            pages={pages}
            agent={agent}
            current={params["wiki.tab"] ? null : params["wiki.page"]}
            searching={searching}
            onOpen={onNavigated}
            onCreate={canManage ? setCreating : undefined}
          />
        )}
      </div>

      {agent ? (
        <div className="flex flex-col border-t border-ui-line pt-2">
          <ListRow
            current={params["wiki.tab"] === "nights"}
            leading={
              <FootIcon>
                <MoonIcon />
              </FootIcon>
            }
            title={t("sidebar.nights")}
            onClick={() => go(wikiPatch(null, { agent, tab: "nights" }))}
          />
        </div>
      ) : null}

      <NewPageDialog
        key={agent ?? ""}
        open={creating !== undefined}
        onOpenChange={(open) => !open && setCreating(undefined)}
        agent={agent}
        ownerName={viewer?.name}
        preset={creating}
        existing={new Set(pages.map((page) => page.id))}
        onCreated={(page) =>
          go(
            wikiPatch(page.id, {
              agent: agent ?? null,
              edit: agent ? "own" : "world",
              kind: page.kind,
              name: page.name,
            }),
          )
        }
      />
    </ListPane>
  );
}

function FootIcon({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-xl bg-ui-tint text-ui-soft [&_svg]:size-4"
    >
      {children}
    </span>
  );
}

/**
 * Which wiki the index shows: the world's, or one character's own, which opens
 * each page beside what they make of it. A button with the wiki's name; its
 * list opens with a search at the top.
 */
function WhoseWiki({
  agent,
  onChange,
}: {
  agent: string | undefined;
  onChange: (agent: string | undefined) => void;
}) {
  const t = useTranslations("wiki");
  const { characters, byId } = useCharacters();
  const pageName = usePageName();
  const [query, setQuery] = useState("");
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const worldLabel = t("actions.worldWiki");
  const items = useMemo(
    () => [
      { value: WORLD, label: worldLabel },
      ...characters
        .filter((c) => c.kind === "agent")
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((c) => ({ value: c.id, label: c.name })),
    ],
    [characters, worldLabel],
  );
  const viewer = agent ? byId.get(agent) : undefined;
  const label = agent
    ? t("actions.ownerWiki", {
        owner: shortName(viewer ?? pageName(agent)),
      })
    : worldLabel;
  return (
    <Combobox<string>
      items={items}
      value={agent ?? WORLD}
      query={query}
      onQueryChange={setQuery}
      onOpenChange={(open) => open && setQuery("")}
      onOpenChangeComplete={(open) => !open && anchor?.focus()}
      onValueChange={(next) => {
        if (next === null) return;
        onChange(next === WORLD ? undefined : next);
      }}
      autoHighlight="always"
    >
      <ComboboxTrigger
        ref={setAnchor}
        aria-label={t("sidebar.whoseWikiLabel", { label })}
        className={cx(
          "mb-3 flex h-11 shrink-0 items-center gap-2.5 rounded-[1rem] ps-2 pe-3 text-start text-sm font-extrabold transition-colors duration-200 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary data-open:inset-ring-2 data-open:inset-ring-ui-primary",
          agent
            ? "bg-ui-accent-tint text-ui-accent-ink"
            : "bg-ui-surface inset-ring inset-ring-ui-line hover:bg-ui-tint",
        )}
      >
        {viewer ? (
          <CharacterAvatar
            id={viewer.id}
            name={viewer.name}
            avatarUrl={viewer.avatarUrl}
            kind={viewer.kind}
            size="sm"
            decorative
          />
        ) : (
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-ui-tint text-ui-primary [&_svg]:size-4">
            <GlobeIcon aria-hidden />
          </span>
        )}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <ChevronDownIcon aria-hidden className="size-4 shrink-0 opacity-70" />
      </ComboboxTrigger>
      <ComboboxPopup
        anchor={anchor}
        search={t("sidebar.readAsPlaceholder")}
        emptyText={t("sidebar.nobodyByThatName")}
        className="max-h-[min(26rem,var(--available-height))]"
      >
        {(state) =>
          (state.items as readonly { value: string; label: string }[]).map(
            (item) => {
              const who = item.value ? byId.get(item.value) : undefined;
              return (
                <ComboboxOption
                  key={item.value || "world"}
                  value={item.value}
                  label={item.label}
                  className="min-h-10 data-selected:text-ui-primary"
                >
                  {who ? (
                    <CharacterAvatar
                      id={who.id}
                      name={who.name}
                      avatarUrl={who.avatarUrl}
                      kind={who.kind}
                      size="xs"
                      decorative
                    />
                  ) : (
                    <GlobeIcon aria-hidden className="size-5 text-ui-primary" />
                  )}
                  <span className="min-w-0 truncate">{item.label}</span>
                </ComboboxOption>
              );
            },
          )
        }
      </ComboboxPopup>
    </Combobox>
  );
}

/** What a right click or a long press landed on: a page's row, or a shelf. */
type Pressed =
  | { page: WikiListItem; shelf: Shelf | undefined }
  | { shelf: Shelf }
  | undefined;

/**
 * The pages' tree, where a right click (Shift+F10) opens a small menu of what
 * can be done there; on a touch screen, a long press opens the same as a
 * sheet.
 */
function IndexTree({
  index,
  pages,
  agent,
  current,
  searching,
  onOpen,
  onCreate,
}: {
  index: ReturnType<typeof buildIndex>;
  pages: readonly WikiListItem[];
  agent: string | undefined;
  current: string | null;
  searching: boolean;
  onOpen?: (() => void) | undefined;
  onCreate?: ((preset: NewPagePreset) => void) | undefined;
}) {
  const t = useTranslations("wiki");
  const tPages = useTranslations("pages");
  const copyMarkdown = useCopyMarkdown();
  const [, setParams] = useQueryStates(wikiParsers);
  const target = usePageTarget();
  const { byId } = useCharacters();
  const byPage = useMemo(
    () => new Map(pages.map((page) => [page.id, page])),
    [pages],
  );
  const [, select] = useSelection();
  const [duplicating, setDuplicating] = useState<WikiListItem>();
  const [deleting, setDeleting] = useState<WikiListItem>();
  const pressedAt = (element: EventTarget | null): Pressed => {
    const row = (element as HTMLElement | null)?.closest<HTMLElement>(
      "[data-page],[data-shelf]",
    );
    const shelf = (row?.dataset.shelf || undefined) as Shelf | undefined;
    const page = row?.dataset.page ? byPage.get(row.dataset.page) : undefined;
    return page ? { page, shelf } : shelf ? { shelf } : undefined;
  };

  /**
   * What can be done from a row: copy it, make a page of its kind or a place
   * inside it, duplicate it, delete it. On a shelf, a new page of the shelf's
   * kind.
   */
  const rowActions = (at: Pressed): ContextAction[] => {
    if (!at) return [];
    const kind = at.shelf ? SHELF_KIND[at.shelf] : undefined;
    const make: ContextAction[] = onCreate
      ? [
          {
            key: "new",
            group: 1,
            label: kind ? t(`sidebar.newKind.${kind}`) : t("sidebar.newPage"),
            icon: <FilePlusIcon aria-hidden />,
            run: () => onCreate(kind ? { kind } : {}),
          },
        ]
      : [];
    if (!("page" in at)) return make;
    const { page } = at;
    return [
      {
        key: "copy",
        group: 0,
        label: t("menu.copyAsMarkdown"),
        icon: <CopyIcon aria-hidden />,
        run: () => void copyMarkdown(page.id, agent),
      },
      ...make,
      ...(onCreate && page.place && !agent
        ? [
            {
              key: "inside",
              group: 1,
              label: t("menu.newPlaceInside"),
              icon: <MapPinPlusIcon aria-hidden />,
              run: () => onCreate({ kind: "place", parent: page.id }),
            },
          ]
        : []),
      ...(onCreate
        ? [
            {
              key: "duplicate",
              group: 1,
              label: t("sidebar.duplicateAction"),
              icon: <CopyPlusIcon aria-hidden />,
              run: () => setDuplicating(page),
            },
            {
              key: "delete",
              group: 2,
              label: t("sidebar.deleteAction"),
              icon: <Trash2Icon aria-hidden />,
              danger: true,
              run: () => setDeleting(page),
            },
          ]
        : []),
    ];
  };
  return (
    <>
      <ContextMenu
        resolve={(element) => {
          const hit = pressedAt(element);
          if (!hit) return undefined;
          return {
            title:
              "page" in hit ? hit.page.name : tPages(`shelves.${hit.shelf}`),
            actions: rowActions(hit),
          };
        }}
      >
        <PageTree
          index={index}
          pages={pages}
          label={agent ? t("sidebar.theirPagesLabel") : tPages("pagesLabel")}
          current={current}
          searching={searching}
          target={(page) =>
            agent
              ? {
                  href: `?view=wiki&wiki.agent=${encodeURIComponent(agent)}&wiki.page=${encodeURIComponent(page.id)}`,
                  open: () => void setParams(wikiPatch(page.id, { agent })),
                }
              : target(page)
          }
          face={(page) => {
            const who = byId.get(page.id);
            return who ? (
              <CharacterAvatar
                id={who.id}
                name={who.name}
                avatarUrl={who.avatarUrl}
                kind={who.kind}
                size="xs"
                decorative
              />
            ) : (
              <Avatar name={page.name} size="xs" decorative />
            );
          }}
          onOpen={onOpen}
        />
      </ContextMenu>
      <DuplicatePageDialog
        page={duplicating}
        agent={agent}
        existing={new Set(pages.map((page) => page.id))}
        onOpenChange={(open) => !open && setDuplicating(undefined)}
        onDuplicated={(id) => {
          void setParams(wikiPatch(id, { agent: agent ?? null }));
          onOpen?.();
        }}
      />
      <DeletePageDialog
        page={deleting}
        agent={agent}
        onOpenChange={(open) => !open && setDeleting(undefined)}
        onDeleted={(id) => {
          if (id !== current) return;
          void select(null);
          void setParams(wikiPatch(null, { agent: agent ?? null }));
        }}
      />
    </>
  );
}
