"use client";

import type {
  WikiGroup,
  WikiLevel,
  WikiPage,
  WikiReachResponse,
} from "@kazusa/client";
import { type Layer, RAIL, WikiLink } from "@kazusa/pages";
import { ChevronDownIcon } from "lucide-react";
import { useCallback } from "react";
import { useTranslations } from "use-intl";
import { exclusiveReadersOf, readersOf } from "@/lib/wiki/layers";
import { cx } from "@/ui/cx";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/ui/popover";
import { useReaderWords } from "./article";

export function useLevelWord() {
  const t = useTranslations("pages");
  return useCallback(
    (level: WikiLevel) =>
      level === "heard of" ? t("knowing.heardOf") : t(`knowing.${level}`),
    [t],
  );
}

export function useMembershipWord() {
  const t = useTranslations("pages");
  return useCallback(
    (level: WikiLevel) =>
      level === "heard of" ? t("membership.heardOf") : t(`membership.${level}`),
    [t],
  );
}

/** A few people as links, then how many more. */
export function Names({
  people,
  max = 6,
}: {
  people: readonly { id: string; name: string }[];
  max?: number;
}) {
  const t = useTranslations("wiki");
  const shown = people.slice(0, max);
  const rest = people.length - shown.length;
  if (shown.length === 0) return null;
  if (rest > 0) {
    return (
      <>
        {t.rich("reach.namesAndOthers", {
          count: rest,
          names: () =>
            shown.map(({ id }, at) => (
              <span key={id}>
                {at ? ", " : ""}
                <WikiLink id={id} />
              </span>
            )),
          others: (chunks) => <span className="text-ui-soft">{chunks}</span>,
        })}
      </>
    );
  }
  if (shown.length === 1) return <WikiLink id={shown[0].id} />;
  const initial = shown.slice(0, -1);
  const last = shown[shown.length - 1];
  return (
    <>
      {t.rich("reach.namesPair", {
        initial: () =>
          initial.map(({ id }, at) => (
            <span key={id}>
              {at ? ", " : ""}
              <WikiLink id={id} />
            </span>
          )),
        last: () => <WikiLink id={last.id} />,
      })}
    </>
  );
}

/** Every group that knows a page, Everyone first. */
export function knownThrough(page: WikiPage): WikiGroup[] {
  const groups = page.known ?? [];
  return [
    ...(page.everyone ? [{ ref: "everyone", level: page.everyone }] : []),
    ...groups.filter((g) => g.ref.toLowerCase() !== "everyone"),
  ];
}

/**
 * How far a page reaches in the cast, in one line under its title: a bar of who
 * knows it how well, and the count. Pressing it says which part each of them
 * reads, and through which groups.
 */
export function ReachLine({
  page,
  reach,
  hasOwn,
}: {
  page: WikiPage;
  reach: WikiReachResponse;
  /** The page has a part only its subject reads. */
  hasOwn: boolean;
}) {
  const t = useTranslations("wiki");
  const tPages = useTranslations("pages");
  const formatReaders = useReaderWords();
  const person = page.kind === "person";
  const knowing = reach.well.length + reach.knows.length;
  const heard = reach.heard.length;
  const total = knowing + heard + reach.none;
  const segments = [
    { key: "well", count: reach.well.length, tone: RAIL.close },
    { key: "knows", count: reach.knows.length, tone: RAIL.opening },
    {
      key: "heard",
      count: heard,
      tone: "bg-[color-mix(in_oklch,var(--ui-soft)_45%,var(--ui-line))]",
    },
  ];
  const line = knowing
    ? heard
      ? person
        ? t("reach.summaryKnowingAndHeardPerson", { knowing, heard })
        : t("reach.summaryKnowingAndHeardThing", { knowing, heard })
      : person
        ? t("reach.summaryKnowingPerson", { knowing })
        : t("reach.summaryKnowingThing", { knowing })
    : heard
      ? person
        ? t("reach.summaryHeardPerson", { heard })
        : t("reach.summaryHeardThing", { heard })
      : person
        ? t("reach.summaryNonePerson")
        : t("reach.summaryNoneThing");
  const layers: Layer[] = [
    "summary",
    "opening",
    "close",
    ...(hasOwn ? (["self"] as const) : []),
  ];

  return (
    <Popover>
      <PopoverTrigger className="group/reach -ms-2 flex max-w-full min-w-0 items-center gap-2.5 self-start rounded-full px-2 py-1 text-[0.8125rem] font-semibold text-ui-soft transition-colors hover:bg-ui-tint hover:text-ui-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary data-open:bg-ui-tint data-open:text-ui-ink">
        <span
          aria-hidden
          className="flex h-1.5 w-16 shrink-0 gap-px overflow-hidden rounded-full bg-ui-tint"
        >
          {segments.map(({ key, count, tone }, index) =>
            count ? (
              <span
                key={key}
                style={{ flexGrow: count / Math.max(total, 1) }}
                className={cx(
                  "h-full basis-0 origin-left transition-[scale] duration-700 ease-[cubic-bezier(0.2,0.8,0.2,1)] starting:scale-x-0 motion-reduce:transition-none",
                  tone,
                  index === 1 && "delay-75",
                  index === 2 && "delay-150",
                )}
              />
            ) : null,
          )}
          <span
            style={{ flexGrow: reach.none / Math.max(total, 1) }}
            className="basis-0"
          />
        </span>
        <span className="min-w-0 truncate">{line}</span>
        <ChevronDownIcon
          aria-hidden
          className="size-3.5 shrink-0 transition-transform duration-200 group-data-open/reach:rotate-180"
        />
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        className="w-[min(24rem,calc(100vw-2rem))] gap-4"
      >
        <PopoverTitle>{t("reach.popoverTitle")}</PopoverTitle>
        <ul className="flex flex-col gap-2.5">
          {layers.map((layer) => {
            const readers = readersOf(layer, reach);
            const names = exclusiveReadersOf(layer, reach);
            return (
              <li
                key={layer}
                className="grid grid-cols-[3px_minmax(0,1fr)] gap-x-3"
              >
                <span
                  aria-hidden
                  className={cx("row-span-2 rounded-full", RAIL[layer])}
                />
                <span className="flex items-baseline justify-between gap-3 text-sm font-bold">
                  {tPages(`layers.${layer}`)}
                  <span className="text-xs font-semibold text-ui-soft">
                    {formatReaders(layer, readers.length, page.name)}
                  </span>
                </span>
                {layer !== "self" && names.length ? (
                  <span className="text-[0.8125rem] leading-normal text-ui-soft">
                    <Names people={names} max={layer === "close" ? 8 : 5} />
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
