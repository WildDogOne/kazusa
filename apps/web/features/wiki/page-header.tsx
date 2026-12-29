"use client";

import type { WikiListItem } from "@kazusa/client";
import {
  Eyebrow as PageEyebrow,
  PageHead as Head,
  PageSheet,
} from "@kazusa/pages";
import { parseAsString, useQueryStates } from "nuqs";
import type { ComponentProps, ReactNode } from "react";
import { useTranslations } from "use-intl";
import { usePlaces } from "@/hooks/use-location";
import { useWikiLint } from "@/hooks/use-wiki";
import { ancestors } from "@kazusa/pages/map";
import { cx } from "@/ui/cx";
import { TITLE_TRANSITION } from "./motion";
import { wikiPatch } from "./open";
import { wikiParsers } from "./search-params";
import { PaneBackButton } from "@/ui/pane-nav";

/** `Eyebrow`, with the areas a place is in from this world's map. */
export function Eyebrow({
  page,
  lead,
}: {
  page: Pick<WikiListItem, "id" | "kind" | "place" | "group">;
  /** Words before it, like whose wiki this is. */
  lead?: ReactNode;
}) {
  const places = usePlaces();
  return (
    <PageEyebrow
      page={page}
      areas={page.place && places ? ancestors(places, page.id).reverse() : []}
      lead={lead}
    />
  );
}

/** A Wiki page's head, its title gliding into the editor's. */
export function PageHead(
  props: Omit<ComponentProps<typeof Head>, "back" | "titleStyle">,
) {
  return (
    <Head
      back={<PaneBackButton className="mt-0.5" />}
      titleStyle={TITLE_TRANSITION}
      {...props}
    />
  );
}

/** Outside the CSS build, which can't parse this pseudo-element yet. */
const SHEET_CLIP_CSS =
  "::view-transition-group-children(wiki-sheet){overflow:clip}";

/** The scrolling sheet a Wiki stage draws on, a page's width at most. */
export function Sheet({
  label,
  wide = false,
  children,
}: {
  label: string;
  /** Room for two columns side by side. */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="mt-px flex min-h-0 scrollbar-gutter-stable flex-col overflow-y-auto ui-vt-clip">
      <style href="wiki-sheet-clip" precedence="default">
        {SHEET_CLIP_CSS}
      </style>
      <PageSheet label={label} wide={wide}>
        {children}
      </PageSheet>
    </div>
  );
}

/**
 * Lint problems belonging to the page in view, shown inline where they can be
 * fixed; hidden when the page has none.
 */
export function PageProblems({ pages }: { pages: readonly string[] }) {
  const t = useTranslations("wiki");
  const { data } = useWikiLint();
  const [, setParams] = useQueryStates({ ...wikiParsers, view: parseAsString });
  const hits = (data?.findings ?? []).filter((f) => pages.includes(f.page));
  if (!hits.length) return null;
  return (
    <aside
      aria-label={t("header.problemsLabel")}
      className="flex items-start gap-3 rounded-2xl bg-ui-ground px-3.5 py-2.5"
    >
      <ul className="flex min-w-0 flex-1 flex-col gap-1">
        {hits.map((finding) => (
          <li
            key={`${finding.page}:${finding.message}`}
            className="flex items-start gap-2.5 text-[0.8125rem] leading-snug"
          >
            <span
              aria-label={
                finding.level === "error"
                  ? t("actions.errorLevel")
                  : t("actions.warningLevel")
              }
              className={cx(
                "mt-1.5 size-2 shrink-0 rounded-full",
                finding.level === "error" ? "bg-ui-danger" : "bg-ui-accent",
              )}
            />
            <span className="min-w-0">{finding.message}</span>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => void setParams(wikiPatch(null, { tab: "lint" }))}
        className="shrink-0 rounded-md text-xs font-bold text-ui-soft hover:text-ui-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary"
      >
        {t("header.allProblems")}
      </button>
    </aside>
  );
}
