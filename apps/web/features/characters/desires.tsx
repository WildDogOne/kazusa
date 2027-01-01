"use client";

import type {
  DesireDefinition,
  DesireRecord,
  DesiresConfig,
} from "@kazusa/client";
import { ArrowDownIcon, ArrowUpIcon, PauseIcon } from "lucide-react";
import type { CSSProperties } from "react";
import { useTranslations } from "use-intl";
import { useSimNow } from "@/hooks/use-clock";
import { useDesireConfig, useDesireRecord } from "@/hooks/use-desires";
import { useFormatters } from "@/lib/i18n/format";
import { setSectionOpen, useSectionOpen } from "@/lib/state/preferences-store";
import {
  desireLabel,
  dropOf,
  isNotable,
  levelAt,
  stateIndex,
  trendOf,
} from "@/lib/time/desires";
import { formatSimTime } from "@/lib/time/sim";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";
import { DetailSection } from "@/ui/detail";
import { Gauge } from "@/ui/meter";
import { Tooltip } from "@/ui/tooltip";
import { usePresence } from "./presence";

const QUIET_TILES = 4;
const SHOW_ALL = "character.desires.all";
const GRID = "grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2";

const DEFAULT_DESIRES = new Set([
  "energy",
  "satiety",
  "social",
  "stimulation",
  "composure",
  "purpose",
  "expression",
] as const);

const DEFAULT_LEVELS = new Set(["depleted", "low", "fine", "full"] as const);

type DefaultDesire =
  | "energy"
  | "satiety"
  | "social"
  | "stimulation"
  | "composure"
  | "purpose"
  | "expression";

type DefaultLevel = "depleted" | "low" | "fine" | "full";

/**
 * How they feel, as tiles: the ones that stand out (low, or being moved by what
 * they're doing) first, the rest one press away. A tile's tooltip says what the
 * desire is and when it next changes.
 */
export function Desires({ id }: { id: string }) {
  const t = useTranslations("characters.desires");
  const config = useDesireConfig();
  const record = useDesireRecord(id);
  const { status } = usePresence({ id, kind: "agent" });
  const now = useSimNow();
  const showAll = useSectionOpen(SHOW_ALL, false);
  const offstage = status?.onstage === false;

  if (!config || now === 0) {
    return (
      <DetailSection title={t("title")}>
        <ul className={GRID} aria-busy="true">
          {[0, 1].map((n) => (
            <li
              key={n}
              aria-hidden="true"
              className="h-13 rounded-[0.875rem] bg-ui-tint motion-safe:animate-ui-pulse"
            />
          ))}
        </ul>
      </DetailSection>
    );
  }

  // Offstage, their body waits: levels stand where they were when they left.
  const at = Math.max(
    offstage ? (status.offstageSince ?? now) : now,
    record?.anchorAt ?? -Infinity,
  );
  const notable = config.catalog.filter((d) =>
    isNotable(config, record, d, at, offstage),
  );
  const lead = notable.length
    ? notable
    : config.catalog
        .toSorted(
          (a, b) =>
            levelAt(config, record, a, at) - levelAt(config, record, b, at),
        )
        .slice(0, QUIET_TILES);
  const shown = showAll ? config.catalog : lead;
  const hidden = config.catalog.length - lead.length;

  return (
    <DetailSection
      title={t("title")}
      meta={
        offstage ? (
          <Tooltip label={t("pausedHint")}>
            <span
              tabIndex={0}
              className="inline-flex items-center gap-1 rounded-full bg-ui-tint px-2 py-px font-bold outline-none focus-visible:outline-2 focus-visible:outline-ui-primary"
            >
              <PauseIcon aria-hidden className="size-3" />
              {t("paused")}
            </span>
          </Tooltip>
        ) : undefined
      }
      action={
        hidden > 0 ? (
          <Button
            tone="link"
            size="sm"
            aria-expanded={showAll}
            onClick={() => setSectionOpen(SHOW_ALL, !showAll)}
          >
            {showAll
              ? t("fewer")
              : t("allCount", { count: config.catalog.length })}
          </Button>
        ) : undefined
      }
    >
      <ul className={GRID}>
        {shown.map((desire, index) => (
          <DesireTile
            key={desire.name}
            config={config}
            record={record}
            desire={desire}
            at={at}
            paused={offstage}
            order={index}
          />
        ))}
      </ul>
    </DetailSection>
  );
}

function DesireTile({
  config,
  record,
  desire,
  at,
  paused,
  order,
}: {
  config: DesiresConfig;
  record: DesireRecord | undefined;
  desire: DesireDefinition;
  at: number;
  paused: boolean;
  order: number;
}) {
  const t = useTranslations("characters.desires");
  const fmt = useFormatters();
  const translateName = (name: string) => {
    const key = name.trim().toLowerCase();
    return DEFAULT_DESIRES.has(key as DefaultDesire)
      ? t(`names.${key as DefaultDesire}`)
      : desireLabel(name);
  };
  const translateLevel = (levelName: string) => {
    const key = levelName.trim().toLowerCase();
    return DEFAULT_LEVELS.has(key as DefaultLevel)
      ? t(`levels.${key as DefaultLevel}`)
      : levelName;
  };
  const level = levelAt(config, record, desire, at);
  const index = stateIndex(config, level);
  const state = translateLevel(config.states[index]?.name ?? "");
  const initial = Math.max(
    0,
    config.states.findIndex(({ name }) => name === config.initial),
  );
  const trend = paused ? undefined : trendOf(config, record, desire, at);
  const drop = paused || trend ? undefined : dropOf(config, record, desire, at);
  const tone = index === 0 ? "pressing" : index < initial ? "low" : "fine";
  const trendTarget = trend ? translateLevel(trend.targetState) : "";
  const when = trend
    ? trend.direction === "up"
      ? t("risingTo", {
          state: trendTarget,
          time: formatSimTime(trend.reachesAt),
        })
      : t("fallingTo", {
          state: trendTarget,
          time: formatSimTime(trend.reachesAt),
        })
    : drop
      ? t("turnsIn", {
          state: translateLevel(drop.state),
          duration: fmt.duration(drop.at - at),
        })
      : paused
        ? t("holdingWhileInactive")
        : undefined;
  const readingText = trend
    ? t("movingTo", { state, target: trendTarget })
    : state;
  const displayName = translateName(desire.name);
  const TrendIcon = trend?.direction === "down" ? ArrowDownIcon : ArrowUpIcon;

  return (
    <li
      className="[animation-delay:calc(var(--i)*40ms)] motion-safe:animate-ui-enter"
      style={{ "--i": order } as CSSProperties}
    >
      <Tooltip
        label={
          <span className="flex flex-col gap-0.5">
            <span>{desire.description}</span>
            {when ? (
              <span className="font-semibold opacity-75">{when}</span>
            ) : null}
          </span>
        }
      >
        <div
          tabIndex={0}
          aria-label={t("tileLabel", {
            name: displayName,
            reading: readingText,
          })}
          className={cx(
            "block rounded-[0.875rem] px-2.5 pt-2 pb-2.5 inset-ring inset-ring-ui-line outline-none transition-shadow duration-150 focus-visible:outline-2 focus-visible:outline-ui-primary",
            tone === "pressing"
              ? "bg-ui-accent-tint inset-ring-[color-mix(in_oklch,var(--ui-accent),transparent_55%)] hover:inset-ring-ui-accent-ink"
              : cx(
                  "bg-ui-surface",
                  tone === "low"
                    ? "hover:inset-ring-ui-accent"
                    : "hover:inset-ring-ui-primary",
                ),
          )}
        >
          <Gauge
            label={displayName}
            value={level}
            tone={tone}
            reading={
              <>
                {trend ? <TrendIcon /> : null}
                {state}
              </>
            }
            readingText={readingText}
            notches={config.states.slice(1).map((s) => s.min)}
            heading={
              trend
                ? { to: trend.target, rising: trend.direction === "up" }
                : undefined
            }
          />
        </div>
      </Tooltip>
    </li>
  );
}
