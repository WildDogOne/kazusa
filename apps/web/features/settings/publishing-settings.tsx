"use client";

import {
  ArrowUpRightIcon,
  CopyIcon,
  ImagePlusIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { parseAsString, useQueryState } from "nuqs";
import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { useFormatter, useTranslations } from "use-intl";
import {
  compareVersions,
  WORLD_VERSION,
} from "../../../kazusa/plugins/kazusa/src/world/versions.ts";
import { useGeneral } from "@/hooks/use-general";
import {
  cancelPublish,
  fetchPublish,
  fetchPublishCheck,
  PUBLISH_CHECK_KEY,
  PUBLISH_KEY,
  sendCode,
  startPublish,
  type PublishAnswer,
  type PublishCheck,
  type PublishFailure,
  type PublishState,
} from "@/lib/publish/publish";
import { worldPictureUrl } from "@/lib/source/general/http";
import {
  setMovedPlayers,
  useMovedPlayers,
} from "@/lib/state/preferences-store";
import { Button } from "@/ui/button";
import { ClampText } from "@/ui/clamp-text";
import { cx } from "@/ui/cx";
import { AlertDialog, AlertPanel } from "@/ui/dialog";
import { TextField } from "@/ui/field";
import { Note } from "@/ui/note";
import { ProgressBar } from "@/ui/progress";
import {
  Callout,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
} from "@/ui/settings";
import { SwitchRow } from "@/ui/switch";
import { toast } from "@/ui/toast";
import { DropTile } from "../wiki/pictures";
import { WORLD_PICTURES } from "./general-settings";
import { useOpenSettings } from "./search-params";

const POLL_MS = 1000;
const ONCE = { revalidateOnFocus: false, shouldRetryOnError: false } as const;

const CODE = "font-[ui-monospace,monospace] text-xs text-ui-ink";
const FACE =
  "grid size-20 place-items-center overflow-hidden rounded-2xl bg-ui-surface sm:size-24";

/**
 * The top of the world's page: its cover, with its picture over it. Changing it
 * leads elsewhere, so it's `fixed` while the world is being published.
 */
function Cover({ name, fixed }: { name: string; fixed: boolean }) {
  const t = useTranslations("settingsPages.publishing");
  const { data, setPicture } = useGeneral();
  const openSettings = useOpenSettings();
  const cover = data?.pictures.cover;
  const avatar = data?.pictures.avatar;
  const face = avatar ? (
    <img
      src={worldPictureUrl("avatar", avatar)}
      alt=""
      className="size-full object-cover"
    />
  ) : (
    <span
      aria-hidden
      className="text-3xl font-extrabold text-ui-primary uppercase"
    >
      {[...name][0]}
    </span>
  );
  if (!cover)
    return (
      <div className="flex items-start gap-3 px-4 pt-4 sm:px-5 sm:pt-5">
        <div className={cx(FACE, "shrink-0")}>{face}</div>
        {data && !fixed ? (
          <div className="h-20 min-w-0 flex-1 sm:h-24">
            <DropTile
              label={t("addCover")}
              aspect="h-20 sm:h-24"
              limits={WORLD_PICTURES}
              onFile={(file) => setPicture("cover", file)}
            />
          </div>
        ) : null}
      </div>
    );
  return (
    <div className="relative mb-6">
      <div className="aspect-3/1 overflow-hidden border-b border-ui-line bg-ui-tint">
        <img
          src={worldPictureUrl("cover", cover)}
          alt=""
          className="size-full object-cover"
        />
      </div>
      {fixed ? null : (
        <Button
          size="sm"
          className="absolute inset-e-3 top-3"
          onClick={() => openSettings("general")}
        >
          <ImagePlusIcon aria-hidden />
          {t("changeCover")}
        </Button>
      )}
      <div
        className={cx(
          FACE,
          "absolute start-4 -bottom-6 ring-4 ring-ui-ground sm:start-5",
        )}
      >
        {face}
      </div>
    </div>
  );
}

function Counts({ check }: { check: PublishCheck }) {
  const t = useTranslations("settingsPages.publishing.counts");
  const format = useFormatter();
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-3">
      {(["characters", "pages", "pictures", "voices"] as const)
        .filter((what) => check[what] > 0)
        .map((what) => (
          <div key={what} className="flex flex-col-reverse">
            <dt className="text-xs text-ui-soft">
              {t(what, { count: check[what] })}
            </dt>
            <dd className="text-lg font-extrabold text-ui-ink tabular-nums">
              {format.number(check[what])}
            </dd>
          </div>
        ))}
    </dl>
  );
}

/** Where its creator confirms it, and the code they bring back. */
function EnterCode({
  url,
  wrong,
  onSent,
  onCancel,
}: {
  url: string | undefined;
  wrong: boolean;
  onSent: () => Promise<unknown>;
  onCancel: () => void;
}) {
  const t = useTranslations("settingsPages.publishing");
  const ui = useTranslations("ui");
  const [code, setCode] = useState("");
  const [failed, setFailed] = useState<string>();
  const [sending, setSending] = useState(false);

  async function send() {
    setFailed(undefined);
    setSending(true);
    try {
      await sendCode(code.trim());
      setCode("");
      await onSent();
    } catch (caught) {
      setFailed(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSending(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-pretty text-ui-ink">{t("confirm")}</p>
        <Button
          tone={code ? "soft" : "primary"}
          render={<a href={url} target="_blank" rel="noreferrer" />}
        >
          {t("open")}
          <ArrowUpRightIcon aria-hidden />
        </Button>
      </div>
      <TextField
        label={t("code")}
        mono
        className="max-w-48"
        autoComplete="off"
        autoCapitalize="characters"
        maxLength={8}
        value={code}
        error={failed ?? (wrong && !code ? t("codeWrong") : undefined)}
        onChange={(event) => setCode(event.target.value)}
      />
      <div className="flex gap-2">
        <Button
          tone={code ? "primary" : "soft"}
          type="submit"
          pending={sending}
          disabled={!code.trim()}
        >
          {ui("confirm")}
        </Button>
        <Button tone="ghost" onClick={onCancel}>
          {ui("cancel")}
        </Button>
      </div>
    </form>
  );
}

/** How a creator has players of the repository it was in follow it here. */
function MovePlayers({ from, page }: { from: string; page: string }) {
  const t = useTranslations("settingsPages.publishing");
  const line = `"movedTo": ${JSON.stringify(page)}`;
  const { hostname, pathname } = new URL(from);
  const isGitHub = hostname === "github.com";

  async function copy() {
    try {
      await navigator.clipboard.writeText(line);
      toast.success(t("copied"));
    } catch {
      toast.error(t("copyFailed"));
    }
  }

  return (
    <SettingsGroup>
      <SettingsRow
        title={t("move", { place: isGitHub ? "GitHub" : hostname })}
        detail={t.rich("moveDetail", {
          repository: () => (
            <a
              className="inline-block max-w-full font-semibold wrap-anywhere text-ui-primary underline underline-offset-2"
              href={from}
              target="_blank"
              rel="noreferrer"
            >
              {pathname.slice(1)}
            </a>
          ),
          code: (chunks) => <code className={CODE}>{chunks}</code>,
        })}
      >
        <div className="flex items-center gap-2">
          <code
            className={cx(
              CODE,
              "min-w-0 flex-1 truncate rounded-lg bg-ui-tint px-3 py-2 select-all",
            )}
          >
            {line}
          </code>
          <Button
            size="sm"
            icon={<CopyIcon aria-hidden />}
            onClick={() => void copy()}
          >
            {t("copy")}
          </Button>
          <Button size="sm" tone="ghost" onClick={() => setMovedPlayers(page)}>
            {t("moved")}
          </Button>
        </div>
      </SettingsRow>
    </SettingsGroup>
  );
}

/** The world as others will find it, over what to do next about it. */
function PublishWorld({ check }: { check: PublishCheck }) {
  const t = useTranslations("settingsPages.publishing");
  const ui = useTranslations("ui");
  const format = useFormatter();
  const openSettings = useOpenSettings();
  const [, setView] = useQueryState("view", parseAsString);
  const { mutate: refresh } = useSWRConfig();
  const { problem, behind } = check;
  const moved = useMovedPlayers();
  const [failed, setFailed] = useState<string>();
  /** The version its creator typed in place of the one worked out. */
  const [draft, setDraft] = useState<string>();
  const [wrong, setWrong] = useState<string>();
  /** The version just published that they went on from, to the next one. */
  const [after, setAfter] = useState<string>();
  const [isAsking, setIsAsking] = useState(false);
  /** Whether characters go with what they learned by playing. */
  const [isCurrent, setIsCurrent] = useState(false);
  const current = (check.slept && isCurrent) || undefined;
  const { data: state, mutate } = useSWR<PublishState, Error>(
    PUBLISH_KEY,
    fetchPublish,
    {
      refreshInterval: (latest) => (latest?.publishing ? POLL_MS : 0),
      onSuccess: ({ last }) => {
        if (
          last?.ok
            ? !check.version || compareVersions(last.version, check.version) > 0
            : last?.about && (!problem || last.about.version !== check.version)
        )
          void refresh(PUBLISH_CHECK_KEY);
      },
    },
  );
  const publishing = state?.publishing;
  const last = state?.last;
  // Out until a newer version is, from here or from elsewhere.
  const done =
    last?.ok &&
    problem !== "behind" &&
    (!check.version || compareVersions(last.version, check.version) >= 0)
      ? last
      : undefined;
  const justOut = done && done.version !== after ? done.version : undefined;
  // Chosen for that version alone.
  if (justOut && isCurrent) setIsCurrent(false);
  function why({ error, about }: PublishFailure): string {
    if (!about) return error;
    const { problem, version = "", limit } = about;
    if (problem === "behind" || problem === "too-low")
      return t(problem, { version });
    if (problem !== "too-big") return t(`problems.${problem}`);
    if (!limit) return error;
    const { of, unit, most } = limit;
    return t(`tooBig.${of}`, {
      limit:
        unit === "files"
          ? t(of === "page" ? "pageCount" : "fileCount", { count: most })
          : format.number(most / 1024 ** (most < 1024 ** 3 ? 2 : 3), {
              style: "unit",
              unit: most < 1024 ** 3 ? "megabyte" : "gigabyte",
              maximumFractionDigits: 1,
            }),
    });
  }
  // What's said under it, with what to do, isn't said over it too.
  const error =
    failed ??
    (last && !last.ok && !(problem && last.about?.problem === problem)
      ? why(last)
      : undefined);

  async function run(change: () => Promise<unknown>) {
    setFailed(undefined);
    try {
      await change();
      await mutate();
    } catch (caught) {
      setFailed(caught instanceof Error ? caught.message : String(caught));
    }
  }

  async function publish() {
    const version = draft?.trim() || undefined;
    const last = check.version;
    const trouble =
      version && !WORLD_VERSION.test(version)
        ? t("versionForm")
        : version && last && compareVersions(version, last) <= 0
          ? t("too-low", { version: last })
          : undefined;
    setWrong(trouble);
    if (!trouble) await run(() => startPublish({ version, current }));
  }

  async function goOn() {
    // The number after it isn't known until it's looked up again.
    if (check.version !== justOut) await refresh(PUBLISH_CHECK_KEY);
    setDraft(undefined);
    setWrong(undefined);
    setAfter(justOut);
  }

  return (
    <>
      {done ? (
        <Callout
          title={t(done.listed ? "done" : "waiting")}
          action={
            <Button
              size="sm"
              tone="primary"
              render={<a href={done.page} target="_blank" rel="noreferrer" />}
            >
              {t("seePage")}
              <ArrowUpRightIcon aria-hidden />
            </Button>
          }
        >
          {done.listed ? null : t("reviewing")}
        </Callout>
      ) : null}
      <section
        aria-label={check.name}
        className="overflow-hidden rounded-2xl bg-ui-ground inset-ring inset-ring-ui-line"
      >
        <Cover name={check.name} fixed={Boolean(publishing)} />
        <div className="flex flex-col gap-4 p-4 sm:p-5">
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-extrabold text-balance text-ui-ink">
              {check.name}
            </h2>
            {check.description ? (
              <ClampText lines={2} className="text-sm text-ui-soft">
                {check.description}
              </ClampText>
            ) : null}
          </div>
          <Counts check={check} />
          <div className="flex flex-col gap-4 border-t border-ui-line pt-4">
            {error ? (
              <Callout tone="danger" title={t("failed")}>
                {error}
              </Callout>
            ) : null}
            {publishing?.stage === "confirming" ? (
              <EnterCode
                url={publishing.url}
                wrong={publishing.wrong ?? false}
                onSent={() => mutate()}
                onCancel={() => void run(cancelPublish)}
              />
            ) : publishing ? (
              <div className="flex items-end gap-4">
                <div className="flex flex-1 flex-col gap-2">
                  <ProgressBar
                    label={t(`stages.${publishing.stage}`)}
                    value={
                      publishing.stage === "sending" ? publishing.percent : null
                    }
                    statusText={publishing.stage === "sending" ? undefined : ""}
                  />
                  {publishing.stage === "checking" ? (
                    <p className="text-xs text-ui-soft">{t("checkingNote")}</p>
                  ) : null}
                </div>
                {publishing.stage === "checking" ? null : (
                  <Button
                    tone="ghost"
                    size="sm"
                    className="-mb-2.5"
                    onClick={() => run(cancelPublish)}
                  >
                    {ui("cancel")}
                  </Button>
                )}
              </div>
            ) : (
              <form
                className="flex flex-col gap-4"
                // Held on the button before the field, it goes on in the field.
                onKeyDown={(event) => {
                  if (event.key === "Enter" && event.repeat)
                    event.preventDefault();
                }}
                // Enter presses Publish.
                onSubmit={(event) => event.preventDefault()}
              >
                {problem ? (
                  <p
                    role="alert"
                    className="text-sm font-bold text-pretty text-ui-ink"
                  >
                    {why({
                      error: "",
                      about: {
                        problem,
                        version: check.version ?? undefined,
                        limit: check.limit ?? undefined,
                      },
                    })}
                  </p>
                ) : justOut ? null : (
                  <TextField
                    label={t("version")}
                    className="flex-row flex-wrap items-center gap-x-3 [&_input]:w-24"
                    autoFocus={Boolean(after)}
                    autoComplete="off"
                    placeholder={check.next}
                    value={draft ?? check.next}
                    description={
                      check.version
                        ? t("latest", { version: check.version })
                        : undefined
                    }
                    error={wrong}
                    onChange={(event) => {
                      setDraft(event.target.value);
                      setWrong(undefined);
                    }}
                  />
                )}
                {(!problem || behind) && !justOut && check.slept ? (
                  <SwitchRow
                    label={t("current")}
                    hint={t(isCurrent ? "currentOn" : "currentOff")}
                    checked={isCurrent}
                    onCheckedChange={setIsCurrent}
                  />
                ) : null}
                {!problem && !justOut && !check.page && check.from !== null ? (
                  <Callout
                    icon={<TriangleAlertIcon />}
                    title={
                      check.from
                        ? t("yoursFrom", {
                            repository: check.from.replace("https://", ""),
                          })
                        : t("yoursElsewhere")
                    }
                  >
                    {t("yours")}
                  </Callout>
                ) : null}
                {(!problem || behind) &&
                !justOut &&
                !current &&
                check.blank.length ? (
                  <Callout title={t("blank", { count: check.blank.length })}>
                    <ClampText lines={2}>{format.list(check.blank)}</ClampText>
                  </Callout>
                ) : null}
                <div className="flex flex-wrap items-center gap-3 empty:hidden">
                  {problem === "unnamed" ? (
                    <Button onClick={() => openSettings("general")}>
                      {t("nameIt")}
                    </Button>
                  ) : problem === "updating" ? (
                    <Button onClick={() => openSettings("updates")}>
                      {t("openUpdates")}
                    </Button>
                  ) : behind ? (
                    <>
                      <Button
                        tone="primary"
                        onClick={() => openSettings("updates")}
                      >
                        {t("getUpdate")}
                      </Button>
                      <Button
                        disabled={!state}
                        onClick={() => setIsAsking(true)}
                      >
                        {t("anyway")}
                      </Button>
                    </>
                  ) : problem ? null : justOut ? (
                    <>
                      <Button onClick={goOn}>{t("update")}</Button>
                      <span className="text-sm text-ui-soft tabular-nums">
                        {t("published", { version: justOut })}
                      </span>
                    </>
                  ) : (
                    <Button
                      type="submit"
                      tone="primary"
                      disabled={!state}
                      onClick={publish}
                    >
                      {t(check.version ? "update" : "publish")}
                    </Button>
                  )}
                  {check.page && !done && !behind ? (
                    <Button
                      render={
                        <a href={check.page} target="_blank" rel="noreferrer" />
                      }
                    >
                      {t("seePage")}
                      <ArrowUpRightIcon aria-hidden />
                    </Button>
                  ) : null}
                </div>
              </form>
            )}
          </div>
        </div>
      </section>

      <SettingsGroup>
        <SettingsRow
          title={t("public")}
          detail={t(current ? "publicCurrent" : "publicDetail")}
          action={
            <Button size="sm" onClick={() => void setView("wiki")}>
              {t("openWiki")}
            </Button>
          }
        />
        {check.includes.length ? (
          <SettingsRow
            title={t(
              check.includes.length > 1
                ? "codeAndSkills"
                : check.includes[0] === "code"
                  ? "includesCode"
                  : "includesSkills",
            )}
            detail={t("warned")}
          />
        ) : null}
        <SettingsRow
          title={t("private")}
          detail={t(current ? "privateCurrent" : "privateDetail")}
        />
        {check.skipped.length ? (
          <SettingsRow
            title={t("skipped", { count: check.skipped.length })}
            detail={
              <ClampText>
                {t("skippedWhy", { files: format.list(check.skipped) })}
              </ClampText>
            }
          />
        ) : null}
      </SettingsGroup>
      {check.page && check.from && moved !== check.page ? (
        <MovePlayers from={check.from} page={check.page} />
      ) : null}

      <AlertDialog
        open={isAsking && behind !== null}
        onOpenChange={setIsAsking}
      >
        <AlertPanel
          danger
          title={t("anywayTitle", { version: check.version ?? "" })}
          description={
            behind?.changed
              ? t("anywayChanged", { count: behind.changed })
              : t("anywayLost")
          }
          agentConfirm={t("anywayTitle", { version: check.version ?? "" })}
          onConfirm={() =>
            void run(() => startPublish({ over: behind?.commit, current }))
          }
        />
      </AlertDialog>
    </>
  );
}

/** Puts the world on a registry, for others to start their own copy of. */
export function PublishingSettings() {
  const t = useTranslations("settingsPages.publishing");
  const { data: check, error: failed } = useSWR<PublishAnswer, Error>(
    PUBLISH_CHECK_KEY,
    fetchPublishCheck,
    ONCE,
  );
  // The card is another height with a cover, so it waits to know of one.
  const { enabled, data, error } = useGeneral();
  const isReady = !enabled || data || error;
  return (
    <SettingsPage title={t("title")}>
      {check?.problem === "unavailable" ? (
        <Callout>{t("unavailable")}</Callout>
      ) : check && isReady ? (
        <PublishWorld check={check} />
      ) : failed ? (
        <Callout tone="danger">{failed.message}</Callout>
      ) : (
        <Note>{t("loading")}</Note>
      )}
    </SettingsPage>
  );
}
