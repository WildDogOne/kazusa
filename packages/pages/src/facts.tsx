"use client";

import type { MouseEvent, ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Infobox, InfoboxRow, type InfoboxPicture } from "./infobox";
import { RichText, WikiLink } from "./links";

const ANCHOR_LINK =
  "rounded-[0.3rem] font-semibold text-ui-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary";

/** Another page, and a few words on how this one stands to it. */
export interface RelatedPage {
  readonly id: string;
  readonly note?: string | undefined;
}

/** A list under the page that a count in the box leads to. */
export type DetailId = "places-inside" | "ways-to" | "members";

/**
 * The box beside a page, for small at-a-glance facts only: picture, other
 * names, where it sits, groups, who knows it, and counts linking to the full
 * lists in the main page.
 */
export function PageFacts({
  name,
  person,
  picture,
  caption,
  overPicture,
  underPicture,
  actions,
  aliases = [],
  home,
  inside,
  plane,
  counts = {},
  groups = [],
  everyone,
  knownBy = [],
  onJump,
  className,
}: {
  name: string;
  /** Someone's page: their initials stand in for a missing picture. */
  person: boolean;
  picture?: InfoboxPicture | undefined;
  caption?: ReactNode;
  overPicture?: ReactNode;
  underPicture?: ReactNode;
  actions?: ReactNode;
  aliases?: readonly string[] | undefined;
  /** Where a person lives. */
  home?: string | undefined;
  /** The place a place is in. */
  inside?: RelatedPage | undefined;
  plane?: string | undefined;
  /** How long each list of `PageDetails` is. */
  counts?: Readonly<Partial<Record<DetailId, number>>>;
  groups?: readonly RelatedPage[] | undefined;
  /** How well everyone knows it, when everyone does. */
  everyone?: string | undefined;
  /** The groups whose members know it. */
  knownBy?: readonly RelatedPage[] | undefined;
  /** Follows a count to its list, where the list isn't on the page yet. */
  onJump?: (event: MouseEvent<HTMLAnchorElement>, to: DetailId) => void;
  className?: string | undefined;
}) {
  const t = useTranslations("pages");
  const others = aliases
    .map((alias) => alias.trim())
    .filter((alias) => Boolean(alias) && alias !== name);
  const count = (id: DetailId, term: string, words: string) =>
    counts[id] ? (
      <InfoboxRow term={term}>
        <a
          href={`#${id}`}
          onClick={(event) => onJump?.(event, id)}
          className={ANCHOR_LINK}
        >
          {words}
        </a>
      </InfoboxRow>
    ) : null;
  return (
    <Infobox
      label={t("facts.label", { name })}
      picture={picture}
      initials={person ? name : undefined}
      caption={caption}
      overPicture={overPicture}
      underPicture={underPicture}
      actions={actions}
      className={className}
    >
      {others.length ? (
        <InfoboxRow term={t("facts.aliases")}>{others.join(", ")}</InfoboxRow>
      ) : null}
      {home ? (
        <InfoboxRow term={t("facts.home")}>
          <WikiLink id={home} />
        </InfoboxRow>
      ) : null}
      {inside ? (
        <InfoboxRow term={t("facts.inside")}>
          <Related page={inside} />
        </InfoboxRow>
      ) : null}
      {plane ? (
        <InfoboxRow term={t("facts.plane")}>
          <span className="capitalize">{plane}</span>
        </InfoboxRow>
      ) : null}
      {count(
        "places-inside",
        t("facts.placesInside"),
        t("facts.placeCount", { count: counts["places-inside"] ?? 0 }),
      )}
      {count(
        "ways-to",
        t("facts.gettingAround"),
        t("facts.routeCount", { count: counts["ways-to"] ?? 0 }),
      )}
      {groups.length ? (
        <InfoboxRow term={t("facts.groups")}>
          <ul className="flex flex-col gap-1.5">
            {groups.map((group) => (
              <li key={group.id}>
                <Related page={group} />
              </li>
            ))}
          </ul>
        </InfoboxRow>
      ) : null}
      {count(
        "members",
        t("facts.members"),
        t("facts.memberCount", { count: counts.members ?? 0 }),
      )}
      {everyone || knownBy.length ? (
        <InfoboxRow term={t("facts.knownBy")}>
          <ul className="flex flex-col gap-1.5">
            {everyone ? (
              <li>
                <span className="font-semibold">{t("facts.everyone")}</span>
                <Note words={everyone} />
              </li>
            ) : null}
            {knownBy.map((group) => (
              <li key={group.id}>
                <Related page={group} />
              </li>
            ))}
          </ul>
        </InfoboxRow>
      ) : null}
    </Infobox>
  );
}

function Note({ words }: { words: string }) {
  return <span className="block text-xs text-ui-soft">{words}</span>;
}

function Related({ page }: { page: RelatedPage }) {
  return (
    <>
      <WikiLink id={page.id} />
      {page.note ? <Note words={page.note} /> : null}
    </>
  );
}

/** Another page in a list, with a line about it. */
export interface DetailRow extends RelatedPage {
  readonly text?: string | undefined;
}

/**
 * Lists kept in the main column rather than the box: the places inside an area,
 * the ways out of a place, and a group's members.
 */
export function PageDetails({
  inside = [],
  ways = [],
  members = [],
}: {
  inside?: readonly DetailRow[];
  ways?: readonly DetailRow[];
  members?: readonly (RelatedPage & { readonly face: ReactNode })[];
}) {
  const t = useTranslations("pages");
  if (!inside.length && !ways.length && !members.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-7">
      {inside.length ? (
        <Detail
          id="places-inside"
          title={t("facts.placesInside")}
          count={inside.length}
        >
          <ul className="flex flex-col gap-3">
            {inside.map((place) => (
              <Row key={place.id} row={place} />
            ))}
          </ul>
        </Detail>
      ) : null}
      {ways.length ? (
        <Detail
          id="ways-to"
          title={t("facts.gettingAround")}
          count={ways.length}
        >
          <ul className="flex flex-col gap-3.5">
            {ways.map((way) => (
              <Row key={way.id} row={way} />
            ))}
          </ul>
        </Detail>
      ) : null}
      {members.length ? (
        <Detail id="members" title={t("facts.members")} count={members.length}>
          <ul className="flex flex-wrap gap-2">
            {members.map((member) => (
              <li
                key={member.id}
                className="inline-flex items-center gap-2 rounded-full bg-ui-ground py-1 ps-1.5 pe-3 text-[0.875rem]"
              >
                {member.face}
                <WikiLink id={member.id} />
                {member.note ? (
                  <span className="text-xs font-semibold text-ui-soft">
                    {member.note}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </Detail>
      ) : null}
    </div>
  );
}

function Detail({
  id,
  title,
  count,
  children,
}: {
  id: DetailId;
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-label={title}
      className="flex scroll-mt-16 flex-col gap-3 border-t border-ui-line pt-5"
    >
      <h2 className="flex items-baseline gap-2 text-[1.0625rem] font-extrabold">
        {title}
        <span className="text-xs font-bold text-ui-soft tabular-nums">
          {count}
        </span>
      </h2>
      {children}
    </section>
  );
}

function Row({ row }: { row: DetailRow }) {
  return (
    <li className="flex flex-col gap-0.5">
      <div className="flex flex-wrap items-baseline gap-x-2 text-[0.9375rem]">
        <WikiLink id={row.id} />
        {row.note ? (
          <span className="text-xs font-semibold text-ui-soft">{row.note}</span>
        ) : null}
      </div>
      {row.text ? (
        <p className="text-[0.875rem] leading-relaxed text-ui-soft">
          <RichText text={row.text} />
        </p>
      ) : null}
    </li>
  );
}

/** How long a way takes, in words: on foot, or by what goes there. */
export function useWayWords(): (way: {
  readonly by: string;
  readonly minutes: number;
}) => string {
  const t = useTranslations("pages");
  return ({ by, minutes }) =>
    by === "walk"
      ? t("onFoot", { minutes: Math.round(minutes) })
      : t("byMode", { minutes: Math.round(minutes), mode: by });
}
