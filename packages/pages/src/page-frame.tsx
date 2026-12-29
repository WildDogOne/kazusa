"use client";

import { ChevronRightIcon } from "lucide-react";
import { Fragment, type CSSProperties, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { cx } from "./cx";
import { shelvesOf } from "./index-tree";
import { WikiLink } from "./links";
import type { PageItem } from "./page";
import { SHELF_ICON } from "./shelf-icon";

/**
 * Above a title, what it is: a place's areas, outermost first, each a link, and
 * every other kind it also is. A place that is a group says both.
 */
export function Eyebrow({
  page,
  areas = [],
  lead,
}: {
  page: Pick<PageItem, "kind" | "place" | "group">;
  /** The areas a place is in, by id, outermost first. */
  areas?: readonly string[];
  /** Words before it, like whose wiki this is. */
  lead?: ReactNode;
}) {
  const t = useTranslations("pages");
  const kinds = shelvesOf(page).filter(
    (shelf) => shelf !== "places" || !areas.length,
  );
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[0.8125rem] font-bold text-ui-soft max-sm:flex-nowrap max-sm:overflow-hidden max-sm:whitespace-nowrap">
      {lead}
      {areas.length ? (
        <span className="inline-flex shrink-0 items-center text-ui-primary [&_svg]:size-3.5">
          {SHELF_ICON.places}
        </span>
      ) : null}
      {areas.map((area, at) => {
        // On a phone a long chain keeps its ends on one line: the outermost
        // area, an ellipsis, then the place just around this one.
        const middle = at > 0 && at < areas.length - 1;
        return (
          <Fragment key={area}>
            {at ? (
              <ChevronRightIcon
                aria-hidden
                className={cx(
                  "size-3 shrink-0 opacity-60 rtl:-scale-x-100",
                  middle && "max-sm:hidden",
                )}
              />
            ) : null}
            {at === 1 && areas.length > 2 ? (
              <span aria-hidden className="hidden max-sm:inline">
                …
              </span>
            ) : null}
            <span
              className={cx(
                middle && "max-sm:hidden",
                at > 0 && at === areas.length - 1
                  ? "min-w-0 max-sm:truncate"
                  : "shrink-0",
              )}
            >
              <WikiLink id={area} />
            </span>
          </Fragment>
        );
      })}
      {kinds.map((shelf, at) => (
        <Fragment key={shelf}>
          {at || areas.length ? <span aria-hidden>·</span> : null}
          <span className="inline-flex items-center gap-1.5 text-ui-primary [&_svg]:size-3.5">
            {SHELF_ICON[shelf]}
            {t(`kind.${shelf}`)}
          </span>
        </Fragment>
      ))}
    </div>
  );
}

/**
 * A page's head: what it is, its name, and a line under it (how far it
 * reaches). `actions` sit at the far end.
 */
export function PageHead({
  back,
  eyebrow,
  title,
  titleStyle,
  actions,
  under,
  className,
}: {
  /** The way back to a list this page covers, on a narrow screen. */
  back?: ReactNode;
  eyebrow?: ReactNode;
  title: ReactNode;
  titleStyle?: CSSProperties;
  actions?: ReactNode;
  under?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cx("flex flex-col gap-2", className)}>
      <div className="flex items-start gap-3">
        {back}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {eyebrow}
          <h1
            style={titleStyle}
            className="text-[1.75rem] leading-tight font-extrabold text-balance wrap-anywhere"
          >
            {title}
          </h1>
        </div>
        {actions ? (
          <div className="flex shrink-0 items-center gap-1 pt-0.5">
            {actions}
          </div>
        ) : null}
      </div>
      {under}
    </header>
  );
}

/** The sheet a page is drawn on, a page's width at most. */
export function PageSheet({
  label,
  wide = false,
  className,
  children,
}: {
  label: string;
  /** Room for two columns side by side. */
  wide?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <article
      aria-label={label}
      className={cx(
        "@container mx-auto flex w-full min-w-0 flex-col gap-6 px-8 pt-6 pb-12 lg:motion-safe:animate-ui-enter max-lg:px-6 max-md:px-4 max-md:pt-4",
        wide ? "max-w-6xl" : "max-w-5xl",
        className,
      )}
    >
      {children}
    </article>
  );
}

/**
 * A page's text with the box of facts beside it. In one column the box heads
 * the page itself, under its summary, and no other tab.
 */
export function PageColumns({
  summary,
  facts,
  reading,
  style,
  className,
  children,
}: {
  /** The page's summary, which its text then leaves out. */
  summary?: ReactNode;
  /** The box, given the classes that place it. */
  facts?: ((className: string) => ReactNode) | undefined;
  /** The page itself is shown, not another tab. */
  reading: boolean;
  style?: CSSProperties;
  className?: string | undefined;
  children: ReactNode;
}) {
  const heads = reading && Boolean(summary);
  return (
    <div
      style={style}
      className={cx(
        "grid items-start gap-6 pt-6 lg:motion-safe:animate-ui-enter @min-[34rem]:grid-cols-[minmax(0,1fr)_14rem] @min-[48rem]:grid-cols-[minmax(0,40rem)_16rem] @min-[48rem]:gap-x-10",
        heads && "@min-[34rem]:grid-rows-[auto_minmax(0,1fr)]",
        className,
      )}
    >
      {heads ? <div className="min-w-0">{summary}</div> : null}
      <div
        className={cx(
          "min-w-0",
          reading && facts ? "order-2 @min-[34rem]:order-1" : "order-1",
          heads && "@min-[34rem]:col-start-1 @min-[34rem]:row-start-2",
        )}
      >
        {children}
      </div>
      {facts?.(
        cx(
          "@max-[34rem]:max-w-sm @min-[34rem]:sticky @min-[34rem]:top-4",
          reading
            ? "order-1 @min-[34rem]:order-2"
            : "order-2 @max-[34rem]:hidden",
          heads &&
            "@min-[34rem]:col-start-2 @min-[34rem]:row-span-2 @min-[34rem]:row-start-1",
        ),
      )}
    </div>
  );
}
