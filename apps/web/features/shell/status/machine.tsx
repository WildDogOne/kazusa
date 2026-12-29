"use client";

import type { MachineResource } from "@kazusa/client";
import { ChevronUpIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useShortages } from "@/hooks/use-machine";
import { useMediaQuery } from "@/hooks/use-media-query";
import { openCastDialog, requestThinkingLimit } from "@/lib/state/ui-store";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";
import {
  Popover,
  PopoverContent,
  PopoverText,
  PopoverTitle,
  PopoverTrigger,
} from "@/ui/popover";
import { toast } from "@/ui/toast";
import { useOpenSettings } from "../../settings/search-params";
import { STATUS_WARNING } from "./look";

type Resource = MachineResource["resource"];

const GB = 2 ** 30;

/** How short it is, and what that does to the world. */
function useDescription() {
  const t = useTranslations("shell.status.machine");
  return ({ resource, used, limit }: MachineResource) =>
    t(`description.${resource}`, { used: used / GB, limit: limit / GB });
}

/**
 * What eases these, once for all: what helps the processor helps memory too.
 * Nothing here empties a disk.
 */
export function Remedies({
  shortages,
  onOpen,
  align = "end",
}: {
  shortages: readonly MachineResource[];
  /** Closes what these are in, before one opens. */
  onOpen?: () => void;
  align?: "start" | "end";
}) {
  const t = useTranslations("shell.status.machine.help");
  const tStage = useTranslations("characters.stageDialog");
  const tContext = useTranslations("settingsPages.context.fields");
  const openSettings = useOpenSettings();
  const isShortOf = (wanted: Resource) =>
    shortages.some(({ resource }) => resource === wanted);
  const isBusy = isShortOf("processor");
  if (!isBusy && !isShortOf("memory")) return null;
  return (
    <>
      <PopoverText>{t(isBusy ? "processor" : "memory")}</PopoverText>
      <div
        className={cx("flex flex-wrap gap-2", align === "end" && "justify-end")}
      >
        <Button
          size="sm"
          tone="soft"
          onClick={() => {
            onOpen?.();
            openCastDialog();
          }}
        >
          {tStage("title")}
        </Button>
        {isBusy ? (
          <Button
            size="sm"
            tone="soft"
            onClick={() => {
              onOpen?.();
              requestThinkingLimit();
              openSettings("context");
            }}
          >
            {tContext("maxConcurrentBrains.label")}
          </Button>
        ) : null}
      </div>
    </>
  );
}

/** One shortage, as the phone's sheet has it under its title. */
export function ShortageNotice({
  shortage,
  onOpen,
}: {
  shortage: MachineResource;
  onOpen: () => void;
}) {
  const describe = useDescription();
  return (
    <>
      <PopoverText>{describe(shortage)}</PopoverText>
      <Remedies shortages={[shortage]} onOpen={onOpen} />
    </>
  );
}

/** When the owner last closed the notice about each, kept across reloads. */
const useDismissedShortages = create<{
  readonly at: Partial<Record<Resource, number>>;
  readonly dismiss: (resource: Resource) => void;
}>()(
  persist(
    (set) => ({
      at: {},
      dismiss: (resource) =>
        set(({ at }) => ({ at: { ...at, [resource]: Date.now() } })),
    }),
    { name: "kazusa:dismissed-shortages" },
  ),
);

/** A world can stay short for weeks: once closed, a notice waits this long. */
const REMIND_MS = 7 * 24 * 60 * 60_000;

/**
 * A notice that stays until it's dismissed or there's enough again, for the
 * worst shortage the owner hasn't closed: they may be looking anywhere.
 */
function useShortageToast(shortages: readonly MachineResource[]) {
  const t = useTranslations("shell.status.machine");
  const desktop = useMediaQuery("(min-width: 768px)");
  const tStage = useTranslations("characters.stageDialog");
  const describe = useDescription();
  const { at, dismiss } = useDismissedShortages();
  const shortage = shortages.find(
    ({ resource }) => Date.now() - (at[resource] ?? 0) > REMIND_MS,
  );
  const resource = desktop ? shortage?.resource : undefined;
  const text =
    shortage &&
    (shortage.resource === "storage"
      ? describe(shortage)
      : `${describe(shortage)} ${t(`help.${shortage.resource}`)}`);
  const show = useRef(() => {});
  show.current = () => {
    if (!shortage) return;
    toast.warning(t(`title.${shortage.resource}`), {
      id: `shortage:${shortage.resource}`,
      description: text,
      duration: Infinity,
      ...(shortage.resource !== "storage"
        ? { action: { label: tStage("title"), onAction: openCastDialog } }
        : {}),
      onDismiss: ({ reason }) => {
        // Ours, below: the owner didn't close it.
        if (reason !== "imperative") dismiss(shortage.resource);
      },
    });
  };

  useEffect(() => {
    if (!resource) return;
    return () => toast.dismiss(`shortage:${resource}`);
  }, [resource]);
  // Shown again in place when what it says changes.
  useEffect(() => {
    if (resource) show.current();
  }, [resource, text]);
}

/** What the world's machine runs short of, for its owner, while it does. */
export function MachineItem() {
  const t = useTranslations("shell.status.machine");
  const shortages = useShortages();
  const describe = useDescription();
  const [open, setOpen] = useState(false);
  useShortageToast(shortages);
  if (shortages.length === 0) return null;
  const eased = shortages.filter(({ resource }) => resource !== "storage");
  const storage = shortages.filter(({ resource }) => resource === "storage");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={STATUS_WARNING}>
        <TriangleAlertIcon aria-hidden />
        {shortages.length > 1
          ? t("badge.several")
          : t(`badge.${shortages[0].resource}`)}
        <ChevronUpIcon aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        className="w-[min(22rem,calc(100vw-2rem))]"
      >
        {[...eased, ...storage].map((shortage) => (
          <div
            key={shortage.resource}
            className={cx(
              "flex flex-col gap-1.5 not-first:pt-3",
              // What helps the others is one advice, so no line parts them.
              shortage.resource === "storage" &&
                "not-first:border-t not-first:border-ui-line",
            )}
          >
            <PopoverTitle>{t(`title.${shortage.resource}`)}</PopoverTitle>
            <PopoverText>{describe(shortage)}</PopoverText>
            {shortage === eased.at(-1) ? (
              <Remedies shortages={eased} onOpen={() => setOpen(false)} />
            ) : null}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}
