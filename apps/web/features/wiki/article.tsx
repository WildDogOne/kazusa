"use client";

import type { Knowledge, WikiPage, WikiReachResponse } from "@kazusa/client";
import { PageArticle as Article, type Layer } from "@kazusa/pages";
import { EyeIcon } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { readerWords, readersOf, reads } from "@/lib/wiki/layers";
import { Button } from "@/ui/button";

/** Localized reader-count formatter for a layer. */
export function useReaderWords() {
  const t = useTranslations("wiki");
  const tPages = useTranslations("pages");
  return useCallback(
    (layer: Layer, count: number, subject: string) =>
      readerWords(layer, count, subject, {
        onlySubject: (name) => tPages("layers.onlySubject", { subject: name }),
        none: t("layers.readers.none"),
        count: (n) => t("layers.readers.count", { count: n }),
      }),
    [t, tPages],
  );
}

/**
 * Text someone doesn't know, kept in its place but out of focus: there is
 * something here, not what. "Show anyway" brings it into focus.
 */
function Veil({ why, children }: { why: string; children: ReactNode }) {
  const t = useTranslations("wiki");
  const [shown, setShown] = useState(false);
  if (shown)
    return <div className="motion-safe:animate-ui-step-in">{children}</div>;
  return (
    <div className="relative min-h-24">
      <div
        aria-hidden
        inert
        className="max-h-32 overflow-hidden mask-[linear-gradient(to_bottom,black_30%,transparent)] opacity-55 blur-[5px] select-none"
      >
        {children}
      </div>
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
        <p className="max-w-80 text-[0.8125rem] font-bold text-balance text-ui-ink">
          {why}
        </p>
        <Button
          tone="soft"
          size="sm"
          icon={<EyeIcon aria-hidden />}
          onClick={() => setShown(true)}
        >
          {t("article.veil.showAnyway")}
        </Button>
      </div>
    </div>
  );
}

/** Someone reading the page as one character knows it. */
export interface Reader {
  readonly id: string;
  readonly name: string;
  readonly depth: Knowledge["depth"];
}

/**
 * A World Wiki page below its title, with who in this world reads each layer;
 * with a `reader`, what they don't know is out of focus.
 */
export function PageArticle({
  page,
  subject,
  subjectName,
  reach,
  reader,
  withSummary,
}: {
  page: WikiPage;
  /** Whose page it is, when it is someone's: their own sections are marked. */
  subject?: string | undefined;
  subjectName?: string | undefined;
  reach?: WikiReachResponse | undefined;
  reader?: Reader | undefined;
  /** Off where the summary stands before the page. */
  withSummary?: boolean | undefined;
}) {
  const t = useTranslations("wiki");
  const formatReaders = useReaderWords();
  const person = page.kind === "person";
  const name = subjectName ?? page.name;
  const veilWords = (which: Layer, who: Reader): string => {
    if (which === "self")
      return t("article.veil.onlySubject", { subject: name });
    if (who.depth === "none")
      return person
        ? t("article.veil.neverHeardPerson", {
            reader: who.name,
            subject: name,
          })
        : t("article.veil.neverHeardThing", { reader: who.name });
    if (which === "close")
      return person
        ? t("article.veil.notClosePerson", { reader: who.name, subject: name })
        : t("article.veil.notCloseThing", { reader: who.name });
    return person
      ? t("article.veil.onlyHeardPerson", { reader: who.name, subject: name })
      : t("article.veil.onlyHeardThing", { reader: who.name });
  };
  return (
    <Article
      page={page}
      subject={subject}
      subjectName={name}
      withSummary={withSummary}
      readers={
        reach
          ? (layer) =>
              formatReaders(layer, readersOf(layer, reach).length, name)
          : undefined
      }
      wrap={(layer, content) =>
        reader && !reads(reader.depth, layer, reader.id === subject) ? (
          <Veil why={veilWords(layer, reader)}>{content}</Veil>
        ) : (
          content
        )
      }
    />
  );
}
