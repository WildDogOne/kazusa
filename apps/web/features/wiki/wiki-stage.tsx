"use client";

import type { MemoryRunsResponse } from "@kazusa/client";
import { buildIndex, ShelfTiles } from "@kazusa/pages";
import { ChevronRightIcon, TriangleAlertIcon } from "lucide-react";
import { useQueryStates } from "nuqs";
import { useMemo } from "react";
import { useTranslations } from "use-intl";
import { useCharacters } from "@/hooks/use-characters";
import {
  useMemoryRuns,
  usePageName,
  useWikiLint,
  useWikiList,
} from "@/hooks/use-wiki";
import { useFormatters } from "@/lib/i18n/format";
import { useSources } from "@/lib/source/provider";
import { changedOnly, diffLines } from "@/lib/wiki/diff";
import { shortName } from "@/lib/format";
import { cx } from "@/ui/cx";
import { Fold, Folds } from "@/ui/fold";
import { Note } from "@/ui/note";
import { CharacterAvatar } from "../characters/character-avatar";
import { failureText } from "./failure";
import { usePageTarget } from "./links";
import { PageHead, Sheet } from "./page-header";
import { wikiPatch } from "./open";
import { wikiParsers } from "./search-params";
import { TheirPage } from "./their-page";
import { WorldPage } from "./world-page";

/**
 * The Wiki's stage: a page, as the world has it or beside one character's notes
 * on it; the list of problems; what each night changed in a character's wiki;
 * or, with nothing open, the wiki's front page.
 */
export function WikiStage() {
  const t = useTranslations("wiki");
  const { resolved } = useSources();
  const [params] = useQueryStates(wikiParsers);
  const agent = params["wiki.agent"] ?? undefined;
  const page = params["wiki.page"];
  const tab = params["wiki.tab"];
  if (resolved.wiki !== "live")
    return <Note inset="panel">{t("stage.unreachable")}</Note>;
  if (tab === "lint") return <Problems />;
  if (tab === "nights" && agent) return <Nights key={agent} agent={agent} />;
  if (page && agent)
    return <TheirPage key={`${agent}:${page}`} id={page} agent={agent} />;
  if (page) return <WorldPage key={page} id={page} />;
  return <FrontPage key={agent ?? ""} agent={agent} />;
}

/**
 * Where the Wiki opens: how much is written, shelf by shelf, and the latest
 * diary days. In a character's wiki, the same of what they keep.
 */
function FrontPage({ agent }: { agent: string | undefined }) {
  const t = useTranslations("wiki");
  const { data } = useWikiList(agent);
  const { data: lint } = useWikiLint();
  const { byId } = useCharacters();
  const viewer = agent ? byId.get(agent) : undefined;
  const target = usePageTarget();
  const [, setParams] = useQueryStates(wikiParsers);
  const index = useMemo(() => buildIndex(data?.pages ?? []), [data]);
  const recent = useMemo(
    () =>
      (data?.pages ?? [])
        .filter((page) => page.kind === "day")
        .sort((a, b) => b.id.localeCompare(a.id))
        .slice(0, 3),
    [data],
  );
  const called = viewer ? shortName(viewer) : undefined;
  const findings = (lint?.findings ?? []).filter((f) =>
    agent ? f.agent === agent : true,
  );
  const errors = findings.filter((f) => f.level === "error").length;
  const warnings = findings.length - errors;
  const summary = [
    errors ? t("stage.errorCount", { count: errors }) : "",
    warnings ? t("stage.warningCount", { count: warnings }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const wikiTitle = called
    ? t("actions.ownerWiki", { owner: called })
    : t("actions.worldWiki");
  return (
    <Sheet label={wikiTitle}>
      <PageHead
        eyebrow={
          viewer ? (
            <span className="flex items-center gap-2 text-[0.8125rem] font-bold text-ui-accent-ink">
              <CharacterAvatar
                id={viewer.id}
                name={viewer.name}
                avatarUrl={viewer.avatarUrl}
                kind={viewer.kind}
                size="xs"
                decorative
              />
              {t("stage.theirOwnWiki")}
            </span>
          ) : (
            <span className="text-[0.8125rem] font-bold text-ui-primary">
              {t("stage.worldAsItIs")}
            </span>
          )
        }
        title={wikiTitle}
        under={
          findings.length ? (
            <button
              type="button"
              onClick={() => void setParams(wikiPatch(null, { tab: "lint" }))}
              className="-ms-2 inline-flex items-center gap-1.5 self-start rounded-full px-2 py-0.5 text-[0.8125rem] font-bold text-ui-soft transition-colors hover:bg-ui-tint hover:text-ui-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary"
            >
              <TriangleAlertIcon
                aria-hidden
                className={cx(
                  "size-3.5",
                  errors ? "text-ui-danger" : "text-ui-accent",
                )}
              />
              <span>{summary}</span>
            </button>
          ) : null
        }
      />
      <ShelfTiles counts={index.counts} />
      {recent.length ? (
        <section
          aria-label={t("stage.latestDiaryAria")}
          className="flex flex-col gap-2"
        >
          <h2 className="text-[0.9375rem] font-extrabold">
            {t("stage.latestDiaryHeading")}
          </h2>
          <ul className="flex flex-col">
            {recent.map((page) => (
              <li key={page.id}>
                <button
                  type="button"
                  onClick={() =>
                    agent
                      ? void setParams(wikiPatch(page.id, { agent }))
                      : target(page).open()
                  }
                  className="group/day flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-start transition-colors hover:bg-ui-tint focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ui-primary"
                >
                  <span className="text-xs font-bold text-ui-soft tabular-nums">
                    {page.id}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm">
                    {page.summary || page.name}
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className="size-4 text-ui-soft transition-transform group-hover/day:translate-x-0.5 rtl:-scale-x-100"
                  />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </Sheet>
  );
}

/**
 * What's wrong in every wiki, the World Wiki's first, then each character's
 * own; each problem opens its page.
 */
function Problems() {
  const t = useTranslations("wiki");
  const lint = useWikiLint();
  const nameOf = usePageName();
  const { byId } = useCharacters();
  const target = usePageTarget();
  const [, setParams] = useQueryStates(wikiParsers);
  const groups = useMemo(() => {
    const byWiki = Map.groupBy(
      lint.data?.findings ?? [],
      (finding) => finding.agent ?? "",
    );
    return [...byWiki.entries()].sort(([a], [b]) =>
      !a
        ? -1
        : !b
          ? 1
          : (byId.get(a)?.name ?? a).localeCompare(byId.get(b)?.name ?? b),
    );
  }, [lint.data, byId]);
  const count = lint.data?.findings.length ?? 0;
  return (
    <Sheet label={t("stage.problems.title")}>
      <PageHead
        eyebrow={
          <span className="inline-flex items-center gap-1.5 text-[0.8125rem] font-bold text-ui-primary [&_svg]:size-3.5">
            <TriangleAlertIcon aria-hidden />
            {t("stage.problems.eyebrow")}
          </span>
        }
        title={t("stage.problems.title")}
        under={
          <p className="text-[0.9375rem] text-ui-soft">
            {lint.isLoading
              ? ""
              : lint.error && !lint.data
                ? t("stage.problems.loadError")
                : count
                  ? t("stage.problems.countFound", { count })
                  : t("stage.problems.none")}
          </p>
        }
      />
      {lint.error && !lint.data ? <Note>{failureText(lint.error)}</Note> : null}
      {groups.map(([agent, findings]) => {
        const groupTitle = agent
          ? t("actions.ownerWiki", { owner: byId.get(agent)?.name ?? agent })
          : t("actions.worldWiki");
        return (
          <section
            key={agent}
            aria-label={groupTitle}
            className="flex flex-col gap-1"
          >
            <h2 className="flex items-baseline gap-2 px-3 text-sm font-extrabold">
              {groupTitle}
              <span className="text-xs font-bold text-ui-soft tabular-nums">
                {findings.length}
              </span>
            </h2>
            <ul className="flex flex-col">
              {findings
                .toSorted((a, b) => a.level.localeCompare(b.level))
                .map((finding, at) => {
                  const id = finding.page.split("/").slice(1).join("/");
                  return (
                    <li
                      key={`${finding.page}${finding.message}`}
                      style={{ animationDelay: `${Math.min(at, 12) * 30}ms` }}
                      className="motion-safe:animate-ui-rise"
                    >
                      <button
                        type="button"
                        disabled={!id}
                        onClick={() =>
                          agent
                            ? void setParams(wikiPatch(id, { agent }))
                            : target({ id, kind: "concept" }).open()
                        }
                        className="flex w-full items-start gap-3 rounded-2xl px-3 py-2.5 text-start transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ui-primary enabled:hover:bg-ui-tint"
                      >
                        <span
                          aria-label={
                            finding.level === "error"
                              ? t("actions.errorLevel")
                              : t("actions.warningLevel")
                          }
                          className={cx(
                            "mt-1.5 size-2 shrink-0 rounded-full",
                            finding.level === "error"
                              ? "bg-ui-danger"
                              : "bg-ui-accent",
                          )}
                        />
                        <span className="flex min-w-0 flex-col">
                          <span className="text-sm font-bold">
                            {id ? nameOf(id) : t("stage.problems.theWorld")}
                          </span>
                          <span className="text-[0.8125rem] text-ui-soft">
                            {finding.message}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
            </ul>
          </section>
        );
      })}
    </Sheet>
  );
}

type Run = MemoryRunsResponse["runs"][number];

/** One file of one night: only the lines that changed, added and taken out. */
function FileChange({ file }: { file: Run["files"][number] }) {
  const lines = changedOnly(diffLines(file.before ?? "", file.after ?? ""));
  const added = lines.filter((line) => line.kind === "added").length;
  const removed = lines.filter((line) => line.kind === "removed").length;
  return (
    <Fold
      value={file.path}
      title={file.path.replace(/^wiki\//, "").replace(/\.md$/, "")}
      summary={
        <span className="tabular-nums">
          <span className="text-ui-ok">{`+${added}`}</span>{" "}
          <span className="text-ui-danger">{`−${removed}`}</span>
        </span>
      }
    >
      <pre className="overflow-x-auto rounded-[0.875rem] bg-ui-ground p-3 font-[ui-monospace,monospace] text-xs leading-relaxed whitespace-pre-wrap">
        {lines.map((line, index) => (
          <div
            key={index}
            className={cx(
              "-mx-1.5 rounded-[0.375rem] px-1.5",
              line.kind === "added" &&
                "bg-[color-mix(in_oklch,var(--ui-ok)_14%,transparent)]",
              line.kind === "removed" &&
                "text-ui-soft line-through decoration-ui-danger/60",
            )}
          >
            {line.kind === "added"
              ? "+ "
              : line.kind === "removed"
                ? "− "
                : "  "}
            {line.text}
          </div>
        ))}
      </pre>
    </Fold>
  );
}

/** Each night's sleep in a character's wiki, newest first, file by file. */
function Nights({ agent }: { agent: string }) {
  const t = useTranslations("wiki");
  const format = useFormatters();
  const runs = useMemoryRuns(agent);
  const { byId } = useCharacters();
  const called = shortName(byId.get(agent) ?? agent);
  return (
    <Sheet label={t("stage.nights.sheetLabel", { name: called })}>
      <PageHead
        eyebrow={
          <span className="text-[0.8125rem] font-bold text-ui-accent-ink">
            {t("actions.ownerWiki", { owner: called })}
          </span>
        }
        title={t("stage.nights.title")}
        under={
          <p className="max-w-prose text-[0.9375rem] text-ui-soft">
            {t("stage.nights.description")}
          </p>
        }
      />
      {runs.isLoading ? null : runs.error && !runs.data ? (
        <Note>{failureText(runs.error)}</Note>
      ) : !runs.data?.runs.length ? (
        <Note>{t("stage.nights.empty", { name: called })}</Note>
      ) : (
        runs.data.runs.map((run, at) => {
          const atLabel = format.time(run.at);
          return (
            <section
              key={run.id}
              aria-label={atLabel}
              style={{ animationDelay: `${Math.min(at, 6) * 50}ms` }}
              className="flex flex-col gap-2 motion-safe:animate-ui-rise"
            >
              <h2 className="flex items-baseline gap-2 text-[0.9375rem] font-extrabold">
                {atLabel}
                <span className="text-xs font-bold text-ui-soft">
                  {t("stage.nights.fileCount", { count: run.files.length })}
                </span>
              </h2>
              <Folds>
                {run.files.map((file) => (
                  <FileChange key={file.path} file={file} />
                ))}
              </Folds>
            </section>
          );
        })
      )}
    </Sheet>
  );
}
