"use client";

import { LockIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { cx } from "./cx";
import { isOwnSection, leadAfterSummary, RAIL, type Layer } from "./layers";
import { RichText } from "./links";
import type { PageSection, PageText } from "./page";
import { Prose } from "./prose";

/**
 * One layer of a page, with a rail at the inline start that says who reads it
 * when hovered.
 */
export function Layered({
  layer,
  label,
  rail = true,
  className,
  children,
}: {
  layer: Layer;
  label?: string | undefined;
  rail?: boolean | undefined;
  className?: string;
  children: ReactNode;
}) {
  const t = useTranslations("pages");
  return (
    <div
      data-layer={layer}
      className={cx("relative", rail && "ps-5", className)}
    >
      {rail ? (
        <span
          aria-hidden
          className="group/rail absolute inset-y-0 -inset-s-2 w-5 cursor-default"
        >
          <span
            className={cx(
              "absolute inset-y-1 start-2 w-[3px] rounded-full transition-[width,inset] duration-200 ease-out group-hover/rail:start-[0.4375rem] group-hover/rail:w-[5px] motion-reduce:transition-none",
              RAIL[layer],
            )}
          />
          {label ? (
            <span className="pointer-events-none absolute inset-s-5 top-0 z-10 translate-y-[-calc(100%+0.25rem)] scale-95 rounded-full bg-ui-ink px-2.5 py-1 text-xs font-bold whitespace-nowrap text-ui-ground opacity-0 shadow-ui transition-[opacity,scale] duration-150 group-hover/rail:scale-100 group-hover/rail:opacity-100 motion-reduce:transition-none">
              {t("layers.railLabel", {
                layer: t(`layers.${layer}`),
                readers: label,
              })}
            </span>
          ) : null}
        </span>
      ) : null}
      {children}
    </div>
  );
}

function SectionBody({ section }: { section: PageSection }) {
  return (
    <section aria-label={section.title} className="flex flex-col gap-2">
      <h2 className="text-[1.0625rem] leading-snug font-extrabold text-balance">
        {section.title}
      </h2>
      <Prose text={section.text} />
    </section>
  );
}

function OwnMark({ subject }: { subject: string }) {
  const t = useTranslations("pages");
  return (
    <span className="inline-flex items-center gap-1 self-start rounded-full bg-ui-accent-tint px-2 py-0.5 text-xs font-bold text-ui-accent-ink [&_svg]:size-3">
      <LockIcon aria-hidden />
      {t("layers.onlySubject", { subject })}
    </span>
  );
}

/** Who reads a layer, in words, where that is known. */
type LayerReaders = (layer: Layer) => string;

/** A page's summary, in bold. */
export function PageSummary({
  summary,
  readers,
  rail = true,
  wrap = (content) => content,
}: {
  summary: string;
  readers?: LayerReaders | undefined;
  /** Off where who reads a page means nothing to its reader. */
  rail?: boolean | undefined;
  /** Draws the text, to keep it back from someone who doesn't know it. */
  wrap?: (content: ReactNode) => ReactNode;
}) {
  return (
    <Layered layer="summary" label={readers?.("summary")} rail={rail}>
      {wrap(
        <p className="text-[1.0625rem] leading-[1.6] font-bold text-pretty">
          <RichText text={summary.trim()} />
        </p>,
      )}
    </Layered>
  );
}

/**
 * A World Wiki page below its title, in the order its readers reach it: the
 * summary in bold, the rest of the opening, the sections those close to it get,
 * what only its subject knows, then what happened. Each layer has a rail at its
 * start.
 */
export function PageArticle({
  page,
  subject,
  subjectName = page.name,
  readers,
  withSummary = true,
  rail = true,
  wrap = (_, content) => content,
}: {
  page: PageText;
  /** Whose page it is, when it is someone's: their own sections are marked. */
  subject?: string | undefined;
  subjectName?: string | undefined;
  readers?: LayerReaders | undefined;
  /** Off where a `PageSummary` stands before the page. */
  withSummary?: boolean | undefined;
  /** Off where who reads a page means nothing to its reader. */
  rail?: boolean | undefined;
  /** Draws a layer's text, to keep back what someone doesn't know. */
  wrap?: (layer: Layer, content: ReactNode) => ReactNode;
}) {
  const t = useTranslations("pages");
  const lead = leadAfterSummary(page);
  const close = page.sections.filter((s) => !isOwnSection(s, subject));
  const own = page.sections.filter((s) => isOwnSection(s, subject));
  const layer = (which: Layer, content: ReactNode) => (
    <Layered
      layer={which}
      label={
        readers?.(which) ??
        (which === "self"
          ? t("layers.onlySubject", { subject: subjectName })
          : undefined)
      }
      rail={rail}
    >
      {wrap(which, content)}
    </Layered>
  );
  // A page may use a title twice.
  const sections = (list: readonly PageSection[]) =>
    list.map((section, at) => (
      <SectionBody key={`${at}:${section.title}`} section={section} />
    ));

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {withSummary && page.summary.trim() ? (
        <PageSummary
          summary={page.summary}
          readers={readers}
          rail={rail}
          wrap={(content) => wrap("summary", content)}
        />
      ) : null}
      {lead ? layer("opening", <Prose text={lead} />) : null}
      {close.length
        ? layer(
            "close",
            <div className="flex flex-col gap-6">{sections(close)}</div>,
          )
        : null}
      {own.length
        ? layer(
            "self",
            <div className="flex flex-col gap-6">
              <OwnMark subject={subjectName} />
              {sections(own)}
            </div>,
          )
        : null}
      {page.history.length ? <History entries={page.history} /> : null}
    </div>
  );
}

function History({ entries }: { entries: PageText["history"] }) {
  const t = useTranslations("pages");
  return (
    <section
      aria-label={t("history")}
      className="flex flex-col gap-3 border-t border-ui-line pt-5"
    >
      <h2 className="text-[1.0625rem] font-extrabold">{t("history")}</h2>
      <ol className="flex flex-col gap-3">
        {entries.map((entry, at) => (
          <li
            key={`${at}:${entry.date}`}
            className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3 text-[0.9375rem] leading-relaxed max-sm:grid-cols-1 max-sm:gap-0.5"
          >
            <span className="pt-0.5 text-xs font-bold text-ui-soft tabular-nums">
              {entry.date}
            </span>
            <span>
              <RichText text={entry.text} />
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
