"use client";

import type { CharacterSummary } from "@kazusa/client";
import { EyeIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { toast } from "@/ui/toast";
import { useCast, useCharacters } from "@/hooks/use-characters";
import { useAccess } from "@/hooks/use-access";
import { usePlay, usePlayedBy } from "@/hooks/use-play";
import { useSources } from "@/lib/source/provider";
import { shortName } from "@/lib/format";
import {
  closePlayDialog,
  openPlayDialog,
  useUiStore,
} from "@/lib/state/ui-store";
import { Button } from "@/ui/button";
import { Dialog, DialogClose, DialogPanel } from "@/ui/dialog";
import { CharacterChooser, NOBODY, type Nobody } from "./character-chooser";

/**
 * Who the person is in the world: one of the cast, or nobody, watching. The
 * list chooses, the side says who that is and what the switch does to whoever
 * is left, and the button names the act.
 */
export function PlayAsDialog() {
  const { open, pick } = useUiStore((state) => state.playDialog);
  const [switching, setSwitching] = useState(false);
  const { access } = useAccess();
  const { watching } = useSources();
  const invited = access.role === "collaborator";
  const asked = useRef(false);
  // Someone invited came to play: they are asked who, once each time they come.
  useEffect(() => {
    if (!invited || !watching || asked.current) return;
    asked.current = true;
    openPlayDialog();
  }, [invited, watching]);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !switching) closePlayDialog();
      }}
    >
      {open ? (
        <PlayAsForm
          pick={pick}
          switching={switching}
          setSwitching={setSwitching}
        />
      ) : null}
    </Dialog>
  );
}

function PlayAsForm({
  pick,
  switching,
  setSwitching,
}: {
  pick?: string | undefined;
  switching: boolean;
  setSwitching: (switching: boolean) => void;
}) {
  const t = useTranslations("characters.playAs");
  const { byId } = useCharacters();
  const cast = useCast();
  const { player, watching, play } = usePlay();
  const playedBy = usePlayedBy();
  const { isOwner } = useAccess();
  const { world } = useSources();
  const consoleFace = world?.consoleFace;
  const current = watching ? undefined : byId.get(player.id);
  const [chosen, setChosen] = useState(pick ?? current?.id ?? NOBODY);

  const observer = useMemo<Nobody>(
    () => ({
      group: t("observer.group"),
      label: t("observer.label"),
      sub: t("observer.sub"),
      summary: isOwner ? t("observer.summary") : t("observer.summaryInvited"),
      icon: <EyeIcon />,
    }),
    [t, isOwner],
  );

  const next = chosen === NOBODY ? undefined : byId.get(chosen);
  const playedElsewhere = (one: CharacterSummary) =>
    Boolean(one.status?.playedBy) && one.id !== current?.id;
  const elsewhere = Boolean(next && playedElsewhere(next));
  const isConsole = next !== undefined && next.id === consoleFace;
  const unchanged = (next?.id ?? NOBODY) === (current?.id ?? NOBODY);
  const playedByText = (one: CharacterSummary) => {
    const name = playedBy(one.id);
    return name ? t("playedBy", { name }) : t("playedBySomeoneElse");
  };
  const rowOf = (one: CharacterSummary) =>
    playedElsewhere(one) ? { sub: playedByText(one), disabled: true } : {};
  const outcome = (target: CharacterSummary | undefined) => {
    if (target && target.id === consoleFace)
      return t(isOwner ? "outcome.systemAgent" : "outcome.reserved", {
        name: shortName(target),
      });
    if (target && playedElsewhere(target))
      return t("outcome.playedElsewhere", { name: shortName(target) });
    if ((target?.id ?? NOBODY) === (current?.id ?? NOBODY))
      return target
        ? t("outcome.alreadyPlaying", { name: shortName(target) })
        : t("outcome.alreadyWatching");
    if (target && current)
      return t("outcome.takeOverFrom", {
        next: shortName(target),
        current: shortName(current),
      });
    if (target) return t("outcome.takeOver", { name: shortName(target) });
    if (current)
      return t("outcome.stopPlayingFrom", {
        current: shortName(current),
      });
    return t("outcome.stopPlaying");
  };

  async function confirm() {
    if (!play || unchanged || elsewhere || isConsole) return;
    setSwitching(true);
    try {
      await play(next?.id ?? null);
      closePlayDialog();
    } catch (error) {
      toast.error(t("switchError"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSwitching(false);
    }
  }

  return (
    <DialogPanel
      title={t("title")}
      description={t("description")}
      size="lg"
      full
      className="sm:h-[min(34rem,90dvh)]"
      footer={
        <>
          <DialogClose render={<Button tone="ghost" disabled={switching} />}>
            {watching && !isOwner ? t("justWatch") : t("cancel")}
          </DialogClose>
          <Button
            tone="primary"
            disabled={!play || unchanged || elsewhere || isConsole}
            pending={switching}
            onClick={() => void confirm()}
          >
            {t("confirm")}
          </Button>
        </>
      }
    >
      <CharacterChooser
        label={t("chooserLabel")}
        group={t("chooserGroup")}
        nobody={observer}
        cast={cast}
        value={chosen}
        onValueChange={setChosen}
        you={current?.id}
        rowOf={rowOf}
        outcome={outcome}
      />
    </DialogPanel>
  );
}
