"use client";

import { ChevronUpIcon, CircleAlertIcon } from "lucide-react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useShallow } from "zustand/react/shallow";
import { useCharacters } from "@/hooks/use-characters";
import { useSelection } from "@/hooks/use-selection";
import { useLiveStore } from "@/lib/live/state";
import { Button } from "@/ui/button";
import { ListRow, ListRows } from "@/ui/list";
import {
  Popover,
  PopoverContent,
  PopoverText,
  PopoverTitle,
  PopoverTrigger,
} from "@/ui/popover";
import { cx } from "@/ui/cx";
import { FailureReason, failureTone } from "./failure-card";
import {
  groupFailures,
  useDecisionFailureText,
  useFailureText,
} from "./failure-text";
import { STATUS_DANGER, STATUS_LINK } from "./look";

const LISTED = 20;
const DECISION = "decision:";

/**
 * Failures the viewer cleared, as the failure timestamp per character, their
 * turns' and decisions' apart (`decision:<id>`). Only that exact failure stays
 * hidden; a later one for the same character shows.
 */
const useDismissed = create<{
  readonly at: Readonly<Record<string, number>>;
  readonly dismiss: (failures: Readonly<Record<string, number>>) => void;
}>()(
  persist(
    (set) => ({
      at: {},
      dismiss: (failures) =>
        set((state) => ({ at: { ...state.at, ...failures } })),
    }),
    { name: "kazusa:dismissed-failures" },
  ),
);

/** Whose latest turn or decision failed and wasn't cleared, with why. */
export function useFailures() {
  const dismissed = useDismissed((state) => state.at);
  const dismiss = useDismissed((state) => state.dismiss);
  const failures = useLiveStore(
    useShallow(
      (state) =>
        new Map(
          [...state.statuses].flatMap(([id, status]) => [
            ...(status.failure && status.brain !== "thinking"
              ? [[id, status.failure] as const]
              : []),
            ...(status.decisionFailure
              ? [[`${DECISION}${id}`, status.decisionFailure] as const]
              : []),
          ]),
        ),
    ),
  );
  const describeTurn = useFailureText();
  const describeDecision = useDecisionFailureText();
  const failing = [...failures]
    .filter(([key, failure]) => (dismissed[key] ?? -Infinity) < failure.at)
    .map(([key, failure]) =>
      key.startsWith(DECISION)
        ? {
            key,
            id: key.slice(DECISION.length),
            at: failure.at,
            text: describeDecision(failure),
          }
        : { key, id: key, at: failure.at, text: describeTurn(failure) },
    );
  return {
    failing,
    // Red only when someone has to act; a passing outage stays quiet.
    urgent: failing.some(({ text }) => text.fix !== undefined),
    clear: () =>
      dismiss(Object.fromEntries(failing.map(({ key, at }) => [key, at]))),
  };
}

export function FailureList({ onPicked }: { onPicked?: () => void }) {
  const t = useTranslations("shell.status.failures");
  const { failing, clear } = useFailures();
  const { byId } = useCharacters();
  const [, select] = useSelection();
  const groups = groupFailures(failing, LISTED);
  const more = groups.reduce(
    (left, { ids }) => left - ids.length,
    failing.length,
  );
  return (
    <>
      {groups.map(({ text, ids }) => (
        <section
          key={text.cause}
          className="flex flex-col not-first-of-type:mt-2 not-first-of-type:border-t not-first-of-type:border-ui-line not-first-of-type:pt-3"
        >
          <p className="flex gap-2 text-[0.8125rem] leading-[1.45] text-ui-soft">
            <CircleAlertIcon
              aria-hidden
              className={cx("mt-0.5 size-4 shrink-0", failureTone(text).ink)}
            />
            <span className="min-w-0 text-pretty">
              <FailureReason text={text} onOpen={onPicked} />
            </span>
          </p>
          {/* Names line up under the cause they share. */}
          <div className="ms-3 -me-2">
            <ListRows>
              {ids.map((id) => (
                <li key={id}>
                  <ListRow
                    title={byId.get(id)?.name ?? id}
                    onClick={() => {
                      void select({ kind: "character", id });
                      onPicked?.();
                    }}
                  />
                </li>
              ))}
            </ListRows>
          </div>
        </section>
      ))}
      {more > 0 ? (
        <PopoverText>{t("more", { count: more })}</PopoverText>
      ) : null}
      <Button tone="soft" size="sm" className="self-end" onClick={clear}>
        {t("clearAll")}
      </Button>
    </>
  );
}

/**
 * Who is stuck on a failed run, since a world-wide cause fails everyone at
 * once.
 */
export function FailuresItem() {
  const t = useTranslations("shell.status.failures");
  const { failing, urgent } = useFailures();
  const [open, setOpen] = useState(false);
  if (failing.length === 0) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={urgent ? STATUS_DANGER : STATUS_LINK}>
        <CircleAlertIcon aria-hidden />
        {t("count", { count: failing.length })}
        <ChevronUpIcon aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        className="max-h-[min(32rem,70dvh)] w-[min(24rem,calc(100vw-2rem))] overflow-y-auto"
      >
        <PopoverTitle>{t("title")}</PopoverTitle>
        <FailureList onPicked={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
