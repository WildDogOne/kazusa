"use client";

import { CopyIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import useSWR from "swr";
import { useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import {
  changeWorldAccess,
  fetchWorldAccess,
  type WorldAccess,
} from "@/lib/source/access/http";
import { Button, buttonClass } from "@/ui/button";
import {
  AlertDialog,
  AlertDialogTrigger,
  AlertPanel,
  Dialog,
  DialogClose,
  DialogPanel,
  DialogTrigger,
} from "@/ui/dialog";
import { TextField } from "@/ui/field";
import { Note } from "@/ui/note";
import {
  Callout,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  SettingsSection,
} from "@/ui/settings";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/ui/select";
import { Segmented, SegmentedItem } from "@/ui/segmented";
import { SwitchRow } from "@/ui/switch";
import { toast } from "@/ui/toast";

type Member = WorldAccess["members"][number];
type Role = Member["role"];
type Change = (
  ...change: Parameters<typeof changeWorldAccess>
) => Promise<void>;

const ROLES: readonly Role[] = ["play", "view"];

/** How long someone just added stays marked. */
const FRESH_MS = 1600;

/** An address only the computer running Kazusa can open. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

function failed(what: string, error: unknown) {
  toast.error(what, {
    description: error instanceof Error ? error.message : String(error),
  });
}

function MemberRow({
  member,
  fresh,
  onChange,
}: {
  member: Member;
  fresh: boolean;
  onChange: Change;
}) {
  const t = useTranslations("settingsPages.access");
  const { id, name, role, code } = member;
  const [marked, setMarked] = useState(fresh);
  const [copied, setCopied] = useState(!fresh);
  useEffect(() => {
    if (!marked) return;
    const timer = setTimeout(() => setMarked(false), FRESH_MS);
    return () => clearTimeout(timer);
  }, [marked]);

  const change: Change = (sent) =>
    onChange(sent).catch((error: unknown) => failed(t("failedToast"), error));

  async function copy() {
    try {
      await navigator.clipboard.writeText(
        `${window.location.origin}/#code=${code}`,
      );
      setCopied(true);
      toast.success(t("people.copiedToast", { name }));
    } catch (error) {
      failed(t("people.copyFailedToast"), error);
    }
  }

  return (
    <SettingsRow
      fresh={marked}
      title={name}
      action={
        <>
          <Select<Role>
            items={ROLES.map((one) => ({
              value: one,
              label: t(`people.roles.${one}`),
            }))}
            value={role}
            onValueChange={(next) => {
              if (next && next !== role)
                void change({ member: id, role: next });
            }}
          >
            <SelectTrigger
              aria-label={t("people.roleAria", { name })}
              className="h-8 min-w-33 px-3"
            />
            <SelectContent>
              {ROLES.map((one) => (
                <SelectItem key={one} value={one}>
                  {t(`people.roles.${one}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            tone={copied ? "soft" : "primary"}
            size="sm"
            data-new-link={fresh ? "" : undefined}
            icon={<CopyIcon aria-hidden />}
            aria-label={t("people.copyLinkAria", { name })}
            onClick={() => void copy()}
          >
            {t("people.copyLink")}
          </Button>
          <AlertDialog>
            <AlertDialogTrigger
              aria-label={t("people.removeAria", { name })}
              className={buttonClass({
                tone: "ghost",
                size: "sm",
                className: "w-8 px-0 hover:text-ui-danger",
              })}
            >
              <Trash2Icon aria-hidden />
            </AlertDialogTrigger>
            <AlertPanel
              danger
              agentConfirm={t("people.removeAgentConfirm", { name })}
              title={t("people.removeTitle", { name })}
              description={
                role === "play"
                  ? t("people.removePlayer")
                  : t("people.removeViewer")
              }
              onConfirm={() => void change({ remove: id })}
            />
          </AlertDialog>
        </>
      }
    />
  );
}

function AddPerson({ onChange }: { onChange: Change }) {
  const t = useTranslations("settingsPages.access.people");
  const ui = useTranslations("ui");
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("play");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function submit() {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await onChange({ add: name.trim(), role });
      setDone(true);
      setOpen(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (next) {
          setName("");
          setRole("play");
          setError(undefined);
          setDone(false);
        }
        setOpen(next);
      }}
    >
      <DialogTrigger className={buttonClass({ tone: "primary", size: "sm" })}>
        <PlusIcon aria-hidden />
        {t("addPerson")}
      </DialogTrigger>
      <DialogPanel
        size="sm"
        title={t("addPerson")}
        description={t("addDescription")}
        finalFocus={done ? "[data-new-link]" : undefined}
        footer={
          <>
            <DialogClose
              render={<Button type="button" tone="soft" disabled={busy} />}
            >
              {ui("cancel")}
            </DialogClose>
            <Button
              type="submit"
              form={formId}
              tone="primary"
              pending={busy}
              disabled={!name.trim()}
            >
              {ui("confirm")}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <TextField
            label={t("nameLabel")}
            maxLength={100}
            autoComplete="off"
            autoFocus
            value={name}
            disabled={busy}
            error={error}
            onValueChange={(next) => {
              setName(next);
              setError(undefined);
            }}
          />
          <Segmented<Role>
            aria-label={t("roleLabel")}
            stretch
            value={role}
            onValueChange={(next) => next && setRole(next)}
          >
            {ROLES.map((one) => (
              <SegmentedItem key={one} value={one}>
                {t(`roles.${one}`)}
              </SegmentedItem>
            ))}
          </Segmented>
        </form>
      </DialogPanel>
    </Dialog>
  );
}

/** Who may enter this world: anyone, or the people its owner adds. */
export function AccessSettings() {
  const t = useTranslations("settingsPages.access");
  const { access } = useAccess();
  const { data, error, mutate } = useSWR<WorldAccess, Error>(
    access.signIn ? "kazusa/world-access" : null,
    fetchWorldAccess,
  );
  const [added, setAdded] = useState<string>();

  if (!access.signIn)
    return (
      <SettingsPage title={t("title")}>
        <Callout title={t("local.title")}>
          {t.rich("local.description", {
            command: "npm run public",
            code: (chunks) => (
              <code className="font-[ui-monospace,monospace] text-ui-ink">
                {chunks}
              </code>
            ),
          })}
        </Callout>
      </SettingsPage>
    );

  const change: Change = async (sent) => {
    const next = await changeWorldAccess(sent);
    if ("add" in sent) setAdded(next.members.at(-1)?.id);
    await mutate(next, { revalidate: false });
  };

  return (
    <SettingsPage title={t("title")} description={t("description")}>
      {error && !data ? (
        <Callout
          tone="danger"
          title={t("loadErrorTitle")}
          action={
            <Button size="sm" onClick={() => void mutate()}>
              {t("tryAgain")}
            </Button>
          }
        >
          {error.message}
        </Callout>
      ) : null}
      {data ? (
        <>
          <SwitchRow
            label={t("public.label")}
            hint={data.public ? t("public.on") : t("public.off")}
            checked={data.public}
            onCheckedChange={(next) => {
              change({ public: next }).catch((failure: unknown) =>
                failed(t("failedToast"), failure),
              );
            }}
          />
          <SettingsSection
            title={t("people.title")}
            action={<AddPerson onChange={change} />}
          >
            {LOOPBACK.has(window.location.hostname) ? (
              <Callout title={t("loopback.title")}>
                {t("loopback.description")}
              </Callout>
            ) : null}
            {data.members.length ? (
              <SettingsGroup>
                {data.members.map((member) => (
                  <MemberRow
                    key={member.id}
                    member={member}
                    fresh={added === member.id}
                    onChange={change}
                  />
                ))}
              </SettingsGroup>
            ) : (
              <div className="rounded-2xl border border-dashed border-ui-line p-4">
                <Note>{t("people.empty")}</Note>
              </div>
            )}
          </SettingsSection>
        </>
      ) : null}
    </SettingsPage>
  );
}
