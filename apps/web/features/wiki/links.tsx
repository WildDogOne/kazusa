"use client";

import type { WikiListItem } from "@kazusa/client";
import { PageLinksProvider } from "@kazusa/pages";
import { parseAsString, useQueryStates } from "nuqs";
import { useCallback, useMemo, type ReactNode } from "react";
import { isCast, useCharacters } from "@/hooks/use-characters";
import { usePageLookup } from "@/hooks/use-wiki";
import { charactersParsers, profilePatch } from "../characters/search-params";
import { wikiPatch } from "./open";
import { wikiParsers } from "./search-params";

const TARGET_PARSERS = {
  ...wikiParsers,
  ...charactersParsers,
  view: parseAsString,
};

/**
 * Where a page opens. In the Wiki, every page stays in the Wiki, read as the
 * same character; anywhere else, one of the cast opens in their profile.
 */
export function usePageTarget() {
  const { byId } = useCharacters();
  const [params, setParams] = useQueryStates(TARGET_PARSERS);
  const inWiki = params.view === "wiki";
  const agent = inWiki ? params["wiki.agent"] : null;
  return useCallback(
    (page: Pick<WikiListItem, "id" | "kind">) => {
      const profile =
        !inWiki && page.kind === "person" && isCast(byId.get(page.id));
      const id = encodeURIComponent(page.id);
      return {
        href: profile
          ? `?view=characters&character=${id}`
          : `?view=wiki${agent ? `&wiki.agent=${encodeURIComponent(agent)}` : ""}&wiki.page=${id}`,
        open: () =>
          void setParams(
            profile
              ? { ...wikiPatch(null), ...profilePatch(page.id) }
              : wikiPatch(page.id, { agent }),
          ),
      };
    },
    [byId, inWiki, agent, setParams],
  );
}

/** Links in page text lead to this world's pages, inside the app. */
export function WorldPageLinks({ children }: { children: ReactNode }) {
  const lookup = usePageLookup();
  const target = usePageTarget();
  const links = useMemo(() => ({ lookup, target }), [lookup, target]);
  return <PageLinksProvider value={links}>{children}</PageLinksProvider>;
}
