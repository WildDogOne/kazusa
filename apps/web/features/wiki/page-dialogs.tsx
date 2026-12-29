"use client";

import type { WikiEditResult, WikiListItem } from "@kazusa/client";
import { PowerOffIcon, UsersIcon } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { useTranslations } from "use-intl";
import { toast } from "@/ui/toast";
import { isCast, useCharacters } from "@/hooks/use-characters";
import { useOffstage, useStage } from "@/hooks/use-stage";
import {
  useDeleteCharacter,
  useDeleteWikiPage,
  useSaveWikiPage,
} from "@/hooks/use-wiki";
import { shortName } from "@/lib/format";
import { useFormatters } from "@/lib/i18n/format";
import { fetchCharacterPast } from "@/lib/source/characters/http";
import { useSources } from "@/lib/source/provider";
import { fetchWikiSource } from "@/lib/source/wiki/http";
import { closeInspectorTab, useUiStore } from "@/lib/state/ui-store";
import { pageId } from "@/lib/wiki/page-id";
import { duplicateSource } from "@/lib/wiki/text";
import { Button } from "@/ui/button";
import {
  AlertDialog,
  AlertPanel,
  Dialog,
  DialogClose,
  DialogFoot,
  DialogPanel,
} from "@/ui/dialog";
import { TextField } from "@/ui/field";
import { Callout } from "@/ui/settings";
import { failureText } from "./failure";
import { useIdProblem } from "./new-page-dialog";
import { useRefreshWiki } from "./refresh";

/** "Moved Airi to School · updated 3 other pages", or nothing worth saying. */
export function describeResult(
  result: WikiEditResult,
  format: {
    relocated: (id: string, to: string) => string;
    updatedPages: (count: number) => string;
  },
): string | undefined {
  const parts = [
    ...result.relocated.map(({ id, to }) => format.relocated(id, to)),
    ...(result.changed.length
      ? [format.updatedPages(result.changed.length)]
      : []),
  ];
  return parts.length ? parts.join(" · ") : undefined;
}

/** How many of those who know a character are named. */
const NAMED = 3;

/**
 * Who in the world knows a character, less the player: they'll go on
 * remembering someone they can't reach.
 */
function useKnownBy(id: string | undefined) {
  const t = useTranslations("wiki.dialogs.delete");
  const format = useFormatters();
  const { player } = useSources();
  const { byId } = useCharacters();
  const { data, isLoading } = useSWR(
    id ? ["kazusa/character/past", id] : null,
    ([, who]) => fetchCharacterPast(who),
    // The question waits for this, and is asked without it if it fails.
    { shouldRetryOnError: false, revalidateOnFocus: false },
  );
  const names = (data?.knownBy ?? [])
    .filter((one) => one !== player.id)
    .map((one) => byId.get(one)?.name ?? one);
  // "2 others" takes the place of one name, never "1 other".
  const shown = names.length > NAMED + 1 ? names.slice(0, NAMED) : names;
  const others = names.length - shown.length;
  return {
    isLoading,
    count: names.length,
    names: format.list(
      others ? [...shown, t("others", { count: others })] : shown,
    ),
  };
}

/**
 * Asks, then deletes a page for good. A place takes its map links along; a
 * character's page in the world's wiki takes the character. Once others know
 * them, it offers to make them inactive instead.
 */
export function DeletePageDialog({
  page,
  agent,
  onOpenChange,
  onDeleted,
}: {
  /** The page to delete; none while closed. */
  page: Pick<WikiListItem, "id" | "name" | "place"> | undefined;
  agent?: string | undefined;
  onOpenChange: (open: boolean) => void;
  onDeleted: (id: string) => void;
}) {
  const t = useTranslations("wiki");
  const removePage = useDeleteWikiPage();
  const removeCharacter = useDeleteCharacter();
  const { byId, isLoading } = useCharacters();
  const character = !agent && page && isCast(byId.get(page.id));
  const known = useKnownBy(character ? page.id : undefined);
  const { apply } = useStage();
  const offstage = useOffstage();
  const called = page ? shortName(byId.get(page.id) ?? page) : "";
  const canRest = page && known.count > 0 && !offstage.has(page.id) && apply;

  async function remove({ id, name }: Pick<WikiListItem, "id" | "name">) {
    try {
      const result = character
        ? await removeCharacter(id)
        : await removePage({ id, ...(agent ? { agent } : {}) });
      toast.success(t("dialogs.delete.success", { name }), {
        description: describeResult(result, {
          relocated: (id, to) => t("dialogs.delete.relocated", { id, to }),
          updatedPages: (count) => t("dialogs.delete.updatedPages", { count }),
        }),
      });
      // The side panel keeps the last character shown, even unselected.
      if (character && useUiStore.getState().inspectorTabs.character === id)
        closeInspectorTab("character");
      onDeleted(id);
    } catch (failure) {
      toast.error(t("dialogs.delete.error", { name }), {
        description: failureText(failure),
      });
    }
  }

  return (
    <AlertDialog
      open={page !== undefined && !isLoading && !known.isLoading}
      onOpenChange={onOpenChange}
    >
      {page ? (
        <AlertPanel
          danger
          size={known.count ? "md" : "sm"}
          title={t("dialogs.delete.title", { name: page.name })}
          description={
            character
              ? t("dialogs.delete.characterDescription")
              : page.place && !agent
                ? t("dialogs.delete.placeDescription")
                : t("dialogs.delete.description")
          }
          agentConfirm={t("dialogs.delete.agentConfirm", { name: page.name })}
          onConfirm={() => remove(page)}
          aside={
            canRest ? (
              <Button
                tone="ghost"
                icon={<PowerOffIcon aria-hidden />}
                onClick={async () => {
                  if (!(await canRest([page.id], false))) return;
                  toast.success(
                    t("dialogs.delete.madeInactive", { name: page.name }),
                  );
                  onOpenChange(false);
                }}
              >
                {t("dialogs.delete.makeInactive")}
              </Button>
            ) : null
          }
        >
          {known.count ? (
            <Callout
              icon={<UsersIcon />}
              title={t("dialogs.delete.knownBy", {
                names: known.names,
                count: known.count,
              })}
            >
              {t(
                canRest
                  ? "dialogs.delete.orInactive"
                  : "dialogs.delete.stillRemembered",
                { name: called },
              )}
            </Callout>
          ) : null}
        </AlertPanel>
      ) : null}
    </AlertDialog>
  );
}

/**
 * Makes a copy of a page under a new name and id: all its words, its place on
 * the map, who knows it; only its other names stay behind.
 */
export function DuplicatePageDialog({
  page,
  agent,
  existing,
  onOpenChange,
  onDuplicated,
}: {
  page: Pick<WikiListItem, "id" | "name" | "kind"> | undefined;
  agent?: string | undefined;
  existing: ReadonlySet<string>;
  onOpenChange: (open: boolean) => void;
  onDuplicated: (id: string) => void;
}) {
  return (
    <Dialog open={page !== undefined} onOpenChange={onOpenChange}>
      {page ? (
        <DuplicateForm
          key={page.id}
          page={page}
          agent={agent}
          existing={existing}
          onDone={(id) => {
            onOpenChange(false);
            if (id) onDuplicated(id);
          }}
        />
      ) : null}
    </Dialog>
  );
}

function DuplicateForm({
  page,
  agent,
  existing,
  onDone,
}: {
  page: Pick<WikiListItem, "id" | "name" | "kind">;
  agent: string | undefined;
  existing: ReadonlySet<string>;
  onDone: (id?: string) => void;
}) {
  const t = useTranslations("wiki");
  const checkId = useIdProblem();
  const save = useSaveWikiPage();
  const refresh = useRefreshWiki();
  const [name, setName] = useState(() =>
    t("dialogs.duplicate.defaultName", { name: page.name }),
  );
  const [typedId, setTypedId] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const named = name.trim();
  const auto = named
    ? pageId(named, existing, {
        separator: page.kind === "person" ? "-" : "_",
        fallback: "page",
      })
    : "";
  const id = typedId ?? auto;
  const problem = named || typedId ? checkId(id, existing) : undefined;

  const submit = async () => {
    if (busy || !named || problem) return;
    setBusy(true);
    try {
      const source = await fetchWikiSource(page.id, agent);
      await save({
        id,
        kind: page.kind,
        base: null,
        text: duplicateSource(source.text, { ...page, name: named, id }),
        ...(agent ? { agent } : {}),
      });
      await refresh();
      toast.success(t("dialogs.duplicate.success", { name: named }));
      onDone(id);
    } catch (failure) {
      toast.error(t("dialogs.duplicate.error"), {
        description: failureText(failure),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogPanel title={t("dialogs.duplicate.title", { name: page.name })}>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <TextField
          label={t("newPage.nameLabel")}
          value={name}
          autoFocus
          autoComplete="off"
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setName(event.target.value)}
        />
        <TextField
          label={t("newPage.idLabel")}
          mono
          value={id}
          disabled={typedId === undefined}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          onChange={(event) => setTypedId(event.target.value.toLowerCase())}
          error={problem}
          description={t("newPage.idDescription")}
          action={
            <Button
              type="button"
              tone="link"
              size="sm"
              className="text-xs"
              onClick={() =>
                setTypedId(typedId === undefined ? auto : undefined)
              }
            >
              {typedId === undefined
                ? t("newPage.customizeId")
                : t("newPage.useAutoId")}
            </Button>
          }
        />
        <DialogFoot>
          <DialogClose render={<Button tone="ghost" disabled={busy} />}>
            {t("actions.cancel")}
          </DialogClose>
          <Button
            type="submit"
            tone="primary"
            pending={busy}
            disabled={!named || Boolean(problem)}
          >
            {t("actions.duplicate")}
          </Button>
        </DialogFoot>
      </form>
    </DialogPanel>
  );
}
