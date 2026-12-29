"use client";

import type { CharacterSummary } from "@kazusa/client";
import { usePlainText } from "@kazusa/pages";
import { useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { usePageName } from "@/hooks/use-wiki";
import { Avatar } from "@/ui/avatar";
import { ChooseList } from "@/ui/choose-list";
import type { PickGroup } from "@/ui/pick-list";
import { CharacterAvatar } from "./character-avatar";

/** The choice of nobody; no character id starts with a colon. */
export const NOBODY = ":nobody";

/** A dashed ring around an icon: the choice of nobody, beside the faces. */
export function NobodyMark({
  icon,
  large = false,
}: {
  icon: ReactNode;
  large?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={
        large
          ? "grid size-17 shrink-0 place-items-center rounded-full border-2 border-dashed border-ui-line text-ui-soft [&_svg]:size-6"
          : "grid size-7 shrink-0 place-items-center rounded-full border-2 border-dashed border-ui-line text-ui-soft [&_svg]:size-3.5"
      }
    >
      {icon}
    </span>
  );
}

/** What picking nobody is called and means. */
export interface Nobody {
  /** The list's heading over it. */
  readonly group: string;
  readonly label: string;
  readonly sub: string;
  /** Shown beside the list while it is picked. */
  readonly summary: string;
  readonly icon: ReactNode;
}

/**
 * One of the cast, or nobody: the list chooses, the side says who that is and
 * what picking them does. Play as and Settings → General share it.
 */
export function CharacterChooser({
  label,
  group,
  nobody,
  cast,
  value,
  onValueChange,
  you,
  rowOf,
  outcome,
}: {
  /** The list's name, for screen readers and agents. */
  label: string;
  /** The heading over the cast. */
  group: string;
  nobody: Nobody;
  cast: readonly CharacterSummary[];
  value: string;
  onValueChange: (value: string) => void;
  /** Who the person plays now, marked You. */
  you?: string | undefined;
  /** A row's line under the name, and whether it can be picked. */
  rowOf?: (one: CharacterSummary) => {
    readonly sub?: string | undefined;
    readonly disabled?: boolean;
  };
  /** What picking them, or nobody, does. */
  outcome: (chosen: CharacterSummary | undefined) => string;
}) {
  const t = useTranslations("characters.chooser");
  const pageName = usePageName();
  // Links read as words: following one would leave the choice half made.
  const plain = usePlainText();
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null);

  const groups = useMemo<PickGroup[]>(
    () => [
      {
        label: nobody.group,
        items: [
          {
            value: NOBODY,
            label: nobody.label,
            sub: nobody.sub,
            keywords: [nobody.label, t("nobodyKeyword")],
            media: <NobodyMark icon={nobody.icon} />,
          },
        ],
      },
      {
        label: group,
        items: cast.map((one) => {
          const row = rowOf?.(one);
          return {
            value: one.id,
            label: one.name,
            keywords: one.aliases,
            sub:
              row?.sub ??
              (one.groups?.[0] ? pageName(one.groups[0]) : undefined),
            disabled: Boolean(row?.disabled),
            ...(one.id === you ? { tag: t("you") } : {}),
            media: (
              <CharacterAvatar
                id={one.id}
                name={one.name}
                avatarUrl={one.avatarUrl}
                kind={one.kind}
                size="sm"
                decorative
              />
            ),
          };
        }),
      },
    ],
    [cast, group, nobody, pageName, rowOf, t, you],
  );

  const chosen = cast.find((one) => one.id === value);
  const summary = chosen ? plain(chosen.summary ?? "").trim() : nobody.summary;

  return (
    <div className="grid min-h-0 flex-1 gap-4 max-sm:grid-rows-[16rem_minmax(0,1fr)] sm:grid-cols-[16rem_minmax(0,1fr)]">
      <ChooseList
        label={label}
        groups={groups}
        value={value}
        onValueChange={onValueChange}
        placeholder={t("searchPlaceholder", { count: cast.length })}
        autoFocus
        className="max-sm:h-64"
      />
      <section
        aria-live="polite"
        className="flex min-h-0 flex-col gap-3 overflow-y-auto rounded-[1.25rem] bg-ui-ground p-4"
      >
        <div className="flex items-center gap-3">
          {chosen ? (
            chosen.avatarUrl && failedAvatar !== chosen.avatarUrl ? (
              <img
                src={chosen.avatarUrl}
                alt=""
                onError={() => setFailedAvatar(chosen.avatarUrl ?? null)}
                className="size-17 shrink-0 rounded-2xl object-cover"
              />
            ) : (
              <Avatar name={chosen.name} size="lg" decorative />
            )
          ) : (
            <NobodyMark icon={nobody.icon} large />
          )}
          <div className="flex min-w-0 flex-col">
            <p className="truncate text-[1.0625rem] font-extrabold">
              {chosen ? chosen.name : nobody.label}
            </p>
            {chosen?.groups?.[0] ? (
              <p className="truncate text-[0.8125rem] text-ui-soft">
                {pageName(chosen.groups[0])}
              </p>
            ) : null}
          </div>
        </div>
        {summary ? (
          <p className="text-[0.9375rem] leading-relaxed text-pretty">
            {summary}
          </p>
        ) : null}
        <p className="mt-auto text-[0.8125rem] leading-normal text-pretty text-ui-soft">
          {outcome(chosen)}
        </p>
      </section>
    </div>
  );
}
