"use client";

import {
  ActivityIcon,
  CircleAlertIcon,
  CirclePauseIcon,
  CircleXIcon,
  EyeIcon,
  MenuIcon,
  PersonStandingIcon,
  SaveIcon,
  SearchIcon,
  SettingsIcon,
  ShareIcon,
  SquarePlusIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useCharacter } from "@/hooks/use-characters";
import { useShortages } from "@/hooks/use-machine";
import { useSaves } from "@/hooks/use-saves";
import { useSelection } from "@/hooks/use-selection";
import { useRealtimeStore } from "@/lib/live/realtime-state";
import { satisfies } from "@/lib/source/capabilities";
import { useSources } from "@/lib/source/provider";
import { openActivityDialog, openSavesDialog } from "@/lib/state/ui-store";
import { useActivityText } from "@/hooks/use-activity-label";
import { useMyActivity } from "@/hooks/use-my-activity";
import { taskIcon } from "@/lib/state/task-icon";
import { Fold, Folds } from "@/ui/fold";
import { Button, buttonClass, TextButton } from "@/ui/button";
import { Dialog, DialogClose, DialogPanel } from "@/ui/dialog";
import { Drawer, DrawerPanel, DrawerTrigger } from "@/ui/drawer";
import { ListRow, ListRows } from "@/ui/list";
import { CharacterAvatar } from "../characters/character-avatar";
import { useOpenSettings } from "../settings/search-params";
import { WorldValuesFold } from "../stats/world-values";
import { useInstall } from "./install";
import { SocialLinks } from "./social-links";
import { ActivityList, useActivity } from "./status/activity";
import { ConnectionDot, useConnectionLabel } from "./status/connection";
import { FailureList, useFailures } from "./status/failures";
import { HoldNotice, useHold, useHoldTitle } from "./status/hold";
import { ShortageNotice } from "./status/machine";
import { useProblems, useProblemsSummary } from "./status/problems";
import { STATUS_LINK } from "./status/look";
import { useYouAre } from "./status/you-are";
import { useStatusAccess } from "./status-bar";

function Icon({ children }: { children: ReactNode }) {
  return (
    <span className="grid size-7 shrink-0 place-items-center text-ui-soft [&_svg]:size-4.5">
      {children}
    </span>
  );
}

/**
 * Everything a phone has no room for, as a sheet: who you are and where, who's
 * busy, what needs looking at, then search, saves, settings and the community.
 * The status bar's signals live here, since a phone has no bar.
 */
export function MoreMenu({
  onOpenCommand,
  onOpenDetails,
}: {
  onOpenCommand: () => void;
  onOpenDetails: () => void;
}) {
  const t = useTranslations("shell.more");
  const tStatus = useTranslations("shell.status");
  const tSaves = useTranslations("shell.saves");
  const tSections = useTranslations("sections");
  const tTime = useTranslations("time");
  const tUi = useTranslations("ui");
  const [open, setOpen] = useState(false);
  const { resolved } = useSources();
  const show = useStatusAccess();
  const you = useYouAre();
  const activity = useActivity();
  const { failing, urgent } = useFailures();
  const held = useHold();
  const hold = show.hold ? held : undefined;
  const holdTitle = useHoldTitle(hold);
  const shortages = useShortages();
  const problems = useProblems();
  const problemsSummary = useProblemsSummary(
    problems.errors,
    problems.warnings,
  );
  const saves = useSaves();
  const openSettings = useOpenSettings();
  const status = useRealtimeStore((state) => state.status);
  const connectionLabel = useConnectionLabel(status);
  const install = useInstall();
  const [iosSteps, setIosSteps] = useState(false);
  const attention =
    hold !== undefined ||
    shortages.length > 0 ||
    (show.failures && urgent) ||
    status === "error";
  const then = (act: () => void) => () => {
    setOpen(false);
    act();
  };

  return (
    <>
      <IosInstallSteps open={iosSteps} onOpenChange={setIosSteps} />
      <Drawer open={open} onOpenChange={setOpen} side="bottom">
        <DrawerTrigger
          aria-label={attention ? t("triggerAttention") : t("trigger")}
          className="relative grid size-10 place-items-center rounded-full text-ui-soft hover:bg-ui-tint hover:text-ui-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary data-open:bg-ui-tint [&_svg]:size-5"
        >
          <MenuIcon aria-hidden />
          {attention ? (
            <span
              aria-hidden
              className="absolute top-2 right-2 size-2 rounded-full bg-ui-danger ring-2 ring-ui-ground"
            />
          ) : null}
        </DrawerTrigger>
        <DrawerPanel title={t("title")} handle={tUi("close")} fit>
          <div className="flex flex-col gap-1 overflow-y-auto px-3 pt-2 pb-1">
            {you.shown ? (
              <YouRow
                onDone={() => setOpen(false)}
                onOpenDetails={onOpenDetails}
              />
            ) : null}
            <MyActivityRow onDone={() => setOpen(false)} />

            <div className="px-1">
              <Folds>
                {hold ? (
                  <Fold
                    value="hold"
                    title={holdTitle}
                    summary={tTime("paused")}
                    icon={<CirclePauseIcon className="text-ui-danger" />}
                  >
                    <div className="flex flex-col gap-2">
                      <HoldNotice hold={hold} onOpen={() => setOpen(false)} />
                    </div>
                  </Fold>
                ) : null}
                {shortages.map((shortage) => (
                  <Fold
                    key={shortage.resource}
                    value={`short:${shortage.resource}`}
                    title={tStatus(`machine.title.${shortage.resource}`)}
                    icon={<TriangleAlertIcon className="text-ui-accent-ink" />}
                  >
                    <div className="flex flex-col gap-2">
                      <ShortageNotice
                        shortage={shortage}
                        onOpen={() => setOpen(false)}
                      />
                    </div>
                  </Fold>
                ))}
                {show.activity ? (
                  <Fold
                    value="busy"
                    title={tStatus("activity.title")}
                    summary={String(activity.total)}
                    icon={<ActivityIcon />}
                  >
                    <ActivityList onPicked={() => setOpen(false)} />
                  </Fold>
                ) : null}
                {show.failures && failing.length > 0 ? (
                  <Fold
                    value="failed"
                    title={tStatus("failures.foldTitle")}
                    summary={tStatus("failures.count", {
                      count: failing.length,
                    })}
                    icon={
                      <CircleAlertIcon
                        className={urgent ? "text-ui-danger" : "text-ui-soft"}
                      />
                    }
                  >
                    <div className="flex flex-col gap-2">
                      <FailureList onPicked={() => setOpen(false)} />
                    </div>
                  </Fold>
                ) : null}
                {satisfies(resolved, ["stats"]) ? <WorldValuesFold /> : null}
              </Folds>
            </div>

            <div className="border-t border-ui-line pt-2">
              <ListRows>
                {show.problems && problems.errors + problems.warnings > 0 ? (
                  <li>
                    <ListRow
                      leading={
                        <Icon>
                          {problems.errors ? (
                            <CircleXIcon aria-hidden />
                          ) : (
                            <TriangleAlertIcon aria-hidden />
                          )}
                        </Icon>
                      }
                      title={tStatus("problems.title")}
                      sub={problemsSummary}
                      onClick={then(problems.open)}
                    />
                  </li>
                ) : null}
                <li>
                  <ListRow
                    leading={
                      <Icon>
                        <SearchIcon aria-hidden />
                      </Icon>
                    }
                    title={t("search")}
                    onClick={then(onOpenCommand)}
                  />
                </li>
                {saves.enabled ? (
                  <li>
                    <ListRow
                      leading={
                        <Icon>
                          <SaveIcon aria-hidden />
                        </Icon>
                      }
                      title={tSaves("button")}
                      onClick={then(() => {
                        openSavesDialog();
                        void saves.refresh();
                      })}
                    />
                  </li>
                ) : null}
                <li>
                  <ListRow
                    leading={
                      <Icon>
                        <SettingsIcon aria-hidden />
                      </Icon>
                    }
                    title={tSections("settings.label")}
                    onClick={then(() => openSettings())}
                  />
                </li>
                {install.way === "prompt" || install.way === "ios" ? (
                  <li>
                    <ListRow
                      leading={
                        <Icon>
                          <SquarePlusIcon aria-hidden />
                        </Icon>
                      }
                      title={t("addToHomeScreen")}
                      onClick={then(() =>
                        install.way === "prompt"
                          ? void install.install()
                          : setIosSteps(true),
                      )}
                    />
                  </li>
                ) : null}
              </ListRows>
            </div>

            <div className="mt-1 flex items-center justify-between gap-3 border-t border-ui-line px-2 pt-3 text-xs text-ui-soft">
              <span className="inline-flex items-center gap-1.5">
                <ConnectionDot status={status} />
                {connectionLabel}
              </span>
              <SocialLinks />
            </div>
          </div>
        </DrawerPanel>
      </Drawer>
    </>
  );
}

/** Safari has no install prompt: say where its Add to Home Screen is. */
function IosInstallSteps({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("shell.more.iosInstall");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPanel
        title={t("title")}
        description={t("description")}
        footer={
          <DialogClose className={buttonClass({ tone: "primary" })}>
            {t("gotIt")}
          </DialogClose>
        }
      >
        <ol className="ms-5 flex list-decimal flex-col gap-2 text-sm leading-relaxed">
          <li>
            {t.rich("step1", {
              share: (chunks) => (
                <>
                  {chunks}{" "}
                  <ShareIcon
                    aria-label={t("shareIconLabel")}
                    className="inline size-4 align-[-0.15em] text-ui-primary"
                  />
                </>
              ),
            })}
          </li>
          <li>{t("step2")}</li>
        </ol>
      </DialogPanel>
    </Dialog>
  );
}

/** What who you play is doing; opens the dialog that changes it. */
function MyActivityRow({ onDone }: { onDone: () => void }) {
  const t = useTranslations("characters.activity");
  const { activity, change } = useMyActivity();
  const activityText = useActivityText();
  if (!change) return null;
  const ActivityIcon = activity ? taskIcon(activity.type) : PersonStandingIcon;
  return (
    <ListRow
      leading={
        <Icon>
          <ActivityIcon aria-hidden />
        </Icon>
      }
      title={
        activity ? (
          <span className="line-clamp-2">{activityText(activity)}</span>
        ) : (
          t("set")
        )
      }
      sub={activity ? t("change") : undefined}
      onClick={() => {
        onDone();
        openActivityDialog();
      }}
    />
  );
}

/**
 * Who you are and where: your face and name open your details (or, watching,
 * who you could play); the place is a link of its own, drawn as one.
 */
function YouRow({
  onDone,
  onOpenDetails,
}: {
  onDone: () => void;
  onOpenDetails: () => void;
}) {
  const t = useTranslations("shell.more");
  const you = useYouAre();
  const me = useCharacter(you.id);
  const [, select] = useSelection();
  const then = (act: () => void) => () => {
    onDone();
    act();
  };
  const openSelf = you.watching
    ? (you.switchWho ?? onOpenDetails)
    : onOpenDetails;
  return (
    <div className="flex items-center gap-3 px-3 py-2">
      <TextButton
        aria-label={you.watching ? you.switchLabel : t("yourDetails")}
        className="shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary"
        onClick={then(openSelf)}
      >
        {me ? (
          <CharacterAvatar
            id={me.id}
            name={me.name}
            avatarUrl={me.avatarUrl}
            kind={me.kind}
            size="md"
            decorative
          />
        ) : (
          <span className="grid size-10 place-items-center rounded-full bg-ui-tint text-ui-soft [&_svg]:size-5">
            <EyeIcon aria-hidden />
          </span>
        )}
      </TextButton>
      <div className="flex min-w-0 flex-1 flex-col">
        <TextButton
          className="truncate rounded-md text-start text-[0.9375rem] font-bold focus-visible:outline-2 focus-visible:outline-ui-primary"
          onClick={then(openSelf)}
        >
          {you.watching
            ? t("youWatching")
            : t.rich("youAre", {
                name: you.name,
                highlight: (chunks) => (
                  <span className="text-ui-primary">{chunks}</span>
                ),
              })}
        </TextButton>
        <span className="flex min-w-0 items-center gap-1 text-[0.8125rem] text-ui-soft">
          {you.watching
            ? t("watchingSub")
            : you.place
              ? t.rich("atPlace", {
                  place: you.place.name,
                  placeLink: (chunks) => (
                    <TextButton
                      className={`${STATUS_LINK} min-w-0`}
                      onClick={then(
                        () =>
                          void select({
                            kind: "place",
                            id: you.place?.id ?? "",
                          }),
                      )}
                    >
                      <span className="truncate">{chunks}</span>
                    </TextButton>
                  ),
                })
              : t("somewhere")}
        </span>
      </div>
      {!you.watching && you.switchWho ? (
        <Button tone="ghost" size="sm" onClick={then(you.switchWho)}>
          {t("switch")}
        </Button>
      ) : null}
    </div>
  );
}
