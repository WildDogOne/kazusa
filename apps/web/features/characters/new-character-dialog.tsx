"use client";

import { useState } from "react";
import { useTranslations } from "use-intl";
import { toast } from "@/ui/toast";
import { useCastChange } from "@/hooks/use-characters";
import { useSaveWikiPage } from "@/hooks/use-wiki";
import { createCharacter } from "@/lib/source/characters/http";
import { idProblemCode, pageId } from "@/lib/wiki/page-id";
import { Button } from "@/ui/button";
import { Dialog, DialogClose, DialogFoot, DialogPanel } from "@/ui/dialog";
import { TextField } from "@/ui/field";
import { SwitchRow } from "@/ui/switch";
import { useIdPast } from "./id-past";

/**
 * Someone new, by name. Simulated, they join the cast at once, offstage, and
 * their profile opens; otherwise they are only a page in the World Wiki, opened
 * there to be written. The id follows the name until Customize, since links and
 * files keep it for good.
 */
export function NewCharacterDialog({
  open,
  onOpenChange,
  existing,
  onCharacter,
  onPage,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Every id a page or a character already has. */
  existing: ReadonlySet<string>;
  /** A simulated character, made. */
  onCharacter: (id: string) => void;
  /** A person's page, made, not simulated. */
  onPage: (page: { id: string; name: string }) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || !busy) onOpenChange(next);
      }}
    >
      {open ? (
        <NewCharacterForm
          existing={existing}
          busy={busy}
          setBusy={setBusy}
          onDone={() => onOpenChange(false)}
          onCharacter={onCharacter}
          onPage={onPage}
        />
      ) : null}
    </Dialog>
  );
}

function NewCharacterForm({
  existing,
  busy,
  setBusy,
  onDone,
  onCharacter,
  onPage,
}: {
  existing: ReadonlySet<string>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onDone: () => void;
  onCharacter: (id: string) => void;
  onPage: (page: { id: string; name: string }) => void;
}) {
  const t = useTranslations("characters.newDialog");
  const change = useCastChange();
  const savePage = useSaveWikiPage();
  const [name, setName] = useState("");
  const [simulated, setSimulated] = useState(true);
  const [typedId, setTypedId] = useState<string | undefined>();
  const [idEdited, setIdEdited] = useState(false);
  const named = name.trim();
  const auto = named
    ? pageId(named, existing, {
        separator: "-",
        fallback: simulated ? "character" : "person",
      })
    : "";
  const id = typedId ?? auto;
  const { warning, mayTake } = useIdPast(id);
  const problemCode =
    (typedId === undefined || (!idEdited && !id)) && !named
      ? undefined
      : idProblemCode(id, existing, { character: simulated });
  const problem = !problemCode
    ? undefined
    : problemCode.code === "tooLong"
      ? t("idProblem.tooLong", { max: problemCode.max })
      : t(`idProblem.${problemCode.code}`);

  async function submit() {
    if (busy || !named || problem) return;
    setBusy(true);
    try {
      if (simulated) {
        if (!(await mayTake())) return;
        await change(() => createCharacter({ id, name: named }));
        toast.success(t("createdTitle", { name: named }), {
          description: t("createdDescription"),
        });
        onDone();
        onCharacter(id);
        return;
      }
      // Made now, so it is there to find, open and delete even left empty.
      await savePage({
        id,
        kind: "person",
        base: null,
        text: `---\nname: ${JSON.stringify(named)}\n---\n\n# ${named}\n`,
      });
      onDone();
      onPage({ id, name: named });
    } catch (failure) {
      toast.error(
        simulated ? t("createCharacterError") : t("createPageError"),
        {
          description:
            failure instanceof Error ? failure.message : String(failure),
        },
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <DialogPanel title={t("title")}>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <TextField
          label={t("nameLabel")}
          value={name}
          autoFocus
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
        />
        <TextField
          label={t("idLabel")}
          mono
          value={id}
          disabled={typedId === undefined}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          onChange={(event) => {
            setIdEdited(true);
            setTypedId(event.target.value.toLowerCase());
          }}
          error={problem}
          description={t("idDescription")}
          action={
            <Button
              type="button"
              tone="link"
              size="sm"
              className="text-xs"
              onClick={() => {
                setIdEdited(false);
                setTypedId(typedId === undefined ? auto : undefined);
              }}
            >
              {typedId === undefined ? t("customizeId") : t("useNameId")}
            </Button>
          }
        />
        {simulated ? warning : null}
        <SwitchRow
          label={t("simulatedLabel")}
          hint={simulated ? t("simulatedHint") : t("wikiOnlyHint")}
          checked={simulated}
          onCheckedChange={setSimulated}
        />
        <DialogFoot>
          <DialogClose render={<Button tone="ghost" disabled={busy} />}>
            {t("cancel")}
          </DialogClose>
          <Button
            type="submit"
            tone="primary"
            disabled={!named || Boolean(problem)}
            pending={busy}
          >
            {t("confirm")}
          </Button>
        </DialogFoot>
      </form>
    </DialogPanel>
  );
}
