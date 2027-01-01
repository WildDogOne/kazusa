"use client";

import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { cx } from "./cx";
import { RichText, usePlainText } from "./links";
import { Prose } from "./prose";

/** A list of people under its heading and how many there are. */
export function PeopleSection({
  title,
  count,
  children,
}: {
  title: string;
  count?: number | undefined;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <h3 className="flex items-baseline gap-2 text-[0.9375rem] font-extrabold">
        {title}
        {count ? (
          <span className="text-xs font-bold text-ui-soft tabular-nums">
            {count}
          </span>
        ) : null}
      </h3>
      {children}
    </section>
  );
}

/** For the list of `AcquaintanceCard`s. */
export const ACQUAINTANCES =
  "grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3";

/**
 * Someone a character knows, and what they make of them in their own words.
 * Opening it shows `children`: `Opinions`, for how each sees the other.
 */
export function AcquaintanceCard({
  name,
  face,
  under,
  take,
  empty,
  open,
  onToggle,
  children,
}: {
  name: string;
  face: ReactNode;
  /** Under the name, like how they stand to each other. */
  under?: ReactNode;
  /** What the character makes of them. */
  take?: string | undefined;
  /** Said when there is no take. */
  empty?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  const t = useTranslations("pages");
  const plain = usePlainText();
  return (
    <div
      className={cx(
        "flex h-full flex-col rounded-[1.25rem] bg-ui-ground transition-shadow",
        open && "inset-ring-2 inset-ring-ui-primary",
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="group/who flex size-full flex-col gap-2.5 rounded-[1.25rem] p-3.5 text-start transition-colors not-aria-expanded:hover:bg-ui-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary"
      >
        <span className="flex min-w-0 items-center gap-2.5 self-stretch">
          {face}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[0.9375rem] font-bold">{name}</span>
            {under}
          </span>
          <ChevronDownIcon
            aria-hidden
            className="size-4 shrink-0 text-ui-soft transition-transform duration-200 group-aria-expanded/who:rotate-180 motion-reduce:transition-none"
          />
        </span>
        {take ? (
          <span
            className={cx(
              "text-[0.875rem] leading-relaxed text-ui-ink italic",
              !open && "line-clamp-3",
            )}
          >
            {t("quote", { text: plain(take) })}
          </span>
        ) : empty ? (
          <span className="text-[0.8125rem] text-ui-soft">{empty}</span>
        ) : null}
      </button>
      {open ? children : null}
    </div>
  );
}

/** Two `Opinion`s side by side, what the two are, and where to go from them. */
export function Opinions({
  start,
  children,
  end,
}: {
  start?: ReactNode;
  children: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 px-3.5 pb-3.5 motion-safe:animate-ui-enter">
      {start}
      <div className="grid gap-3 md:grid-cols-2">{children}</div>
      {end}
    </div>
  );
}

/** What a character has written about another. */
export interface OpinionText {
  /** What they are to them, in a word or two. */
  relation?: string | undefined;
  summary: string;
  lead: string;
  /** What they guess the other thinks of them. */
  theyThinkOfMe?: string | undefined;
  openThreads: readonly string[];
}

/** How one character sees another, from their own page on them. */
export function Opinion({
  by,
  about,
  face,
  opinion,
  children,
}: {
  by: string;
  about: string;
  /** The face of who it's by. */
  face: ReactNode;
  opinion: OpinionText | undefined;
  /** Said when there is none. */
  children?: ReactNode;
}) {
  const t = useTranslations("pages.people");
  return (
    <figure className="flex flex-col gap-3 rounded-2xl bg-ui-surface p-3.5 inset-ring inset-ring-ui-line">
      <figcaption className="flex min-w-0 flex-col items-start gap-1.5 text-[0.8125rem] font-extrabold">
        <span className="flex max-w-full items-center gap-2">
          {face}
          <span className="truncate">{t("byOnAbout", { by, about })}</span>
        </span>
        {opinion?.relation ? (
          <span className="max-w-full truncate rounded-full bg-ui-tint px-2 py-0.5 text-xs font-bold text-ui-soft">
            {opinion.relation}
          </span>
        ) : null}
      </figcaption>
      {opinion ? (
        <>
          {opinion.lead.trim() ? (
            <Prose text={opinion.lead} className="text-[0.875rem]" />
          ) : opinion.summary ? (
            <p className="text-[0.875rem] italic">
              <RichText text={opinion.summary} />
            </p>
          ) : null}
          {opinion.theyThinkOfMe ? (
            <div className="flex flex-col gap-1 rounded-xl bg-ui-accent-tint px-3 py-2">
              <span className="text-xs font-extrabold text-ui-accent-ink">
                {t("guessesThinks", { by, about })}
              </span>
              <span className="text-[0.875rem] leading-relaxed italic">
                <RichText text={opinion.theyThinkOfMe} />
              </span>
            </div>
          ) : null}
          {opinion.openThreads.length ? (
            <div className="flex flex-col gap-1">
              <span className="text-xs font-extrabold text-ui-soft">
                {t("openThreads")}
              </span>
              <ul className="flex list-disc flex-col gap-0.5 ps-5 text-[0.875rem] marker:text-ui-soft">
                {opinion.openThreads.map((thread) => (
                  <li key={thread}>
                    <RichText text={thread} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : (
        children
      )}
    </figure>
  );
}
