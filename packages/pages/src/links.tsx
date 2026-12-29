"use client";

import { createContext, use, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import type { PageItem } from "./page";

export type LinkedPage = Pick<PageItem, "id" | "kind" | "name">;

/** Where a page opens. */
export interface PageTarget {
  readonly href: string;
  /** Opens it in place, for a press that asks for nothing else. */
  readonly open?: (() => void) | undefined;
}

export interface PageLinks {
  /** The page a link names, by its id or a name it goes by. */
  readonly lookup: (ref: string) => LinkedPage | undefined;
  readonly target: (page: LinkedPage) => PageTarget;
}

const Links = createContext<PageLinks>({
  lookup: () => undefined,
  target: ({ id }) => ({ href: `#${encodeURIComponent(id)}` }),
});

/** Whose pages the links inside lead to. */
export function PageLinksProvider({
  value,
  children,
}: {
  value: PageLinks;
  children: ReactNode;
}) {
  return <Links value={value}>{children}</Links>;
}

export function usePageLinks(): PageLinks {
  return use(Links);
}

/** A press meant for the page itself, not for a new tab or a download. */
export function isPlainPress(event: {
  readonly button: number;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/**
 * A `[[id]]` or `[[id|words]]` link. A real link, so it wraps with the words
 * around it and opens in a new tab; a page that doesn't exist reads as words.
 */
export function WikiLink({
  id,
  words,
}: {
  id: string;
  words?: string | undefined;
}) {
  const t = useTranslations("pages");
  const { lookup, target } = usePageLinks();
  const page = lookup(id);
  const label = words?.trim() || page?.name || id;
  if (!page)
    return (
      <span
        className="text-ui-soft underline decoration-ui-line decoration-dotted underline-offset-3"
        title={t("missingPage", { id })}
      >
        {label}
      </span>
    );
  const { href, open } = target(page);
  return (
    <a
      href={href}
      className="rounded-[0.3rem] font-semibold text-ui-primary underline decoration-[color-mix(in_oklch,var(--ui-primary)_30%,transparent)] decoration-[0.08em] underline-offset-3 transition-[text-decoration-color] duration-150 hover:decoration-ui-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary"
      onClick={(event) => {
        if (!open || !isPlainPress(event)) return;
        event.preventDefault();
        open();
      }}
    >
      {label}
    </a>
  );
}

/*
  A link's parts never hold a bracket: a text of unclosed ones would otherwise
  be searched to its end from each of them.
*/
const LINK = /\[\[([^[\]|]+)(?:\|([^[\]]*))?\]\]/g;
const INLINE = /(\[\[[^[\]]+\]\]|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)/g;

/** `**strong**`, `*emphasis*`, `code` and `[[links]]` inside a line. */
export function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, index) => {
    const link = /^\[\[([^[\]|]+)(?:\|([^[\]]*))?\]\]$/.exec(part);
    if (link)
      return <WikiLink key={index} id={link[1].trim()} words={link[2]} />;
    if (/^\*\*[^*]+\*\*$/.test(part))
      return <strong key={index}>{inline(part.slice(2, -2))}</strong>;
    if (/^\*[^*]+\*$/.test(part))
      return <em key={index}>{inline(part.slice(1, -1))}</em>;
    if (/^`[^`]+`$/.test(part))
      return (
        <code
          key={index}
          className="rounded-md bg-ui-tint px-1 font-[ui-monospace,monospace] text-[0.8125em]"
        >
          {part.slice(1, -1)}
        </code>
      );
    return part;
  });
}

/** A line of page text with its links live. */
export function RichText({ text }: { text: string }) {
  return <>{inline(text)}</>;
}

/** Page text as plain words, each link read as what it links to. */
export function plainText(
  text: string,
  lookup: (ref: string) => { readonly name: string } | undefined,
): string {
  return text.replace(LINK, (_, id: string, words?: string) => {
    const ref = id.trim();
    return words?.trim() || lookup(ref)?.name || ref;
  });
}

/** `plainText` with these pages, for a row that is itself a button. */
export function usePlainText(): (text: string) => string {
  const { lookup } = usePageLinks();
  return (text) => plainText(text, lookup);
}
