"use client";

import type { BrainTurn } from "@kazusa/client";
import { CircleAlertIcon, MessageSquareQuoteIcon } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useBrainTrace } from "@/hooks/use-brain";
import { useCharacterStatus } from "@/hooks/use-characters";
import { useFollowBottom } from "@/hooks/use-follow-bottom";
import { formatCost, formatTokens } from "@/lib/format";
import { Button } from "@/ui/button";
import { Drawer, DrawerPanel } from "@/ui/drawer";
import { Note } from "@/ui/note";
import { Trace, TraceFold, TraceLine } from "@/ui/trace";
import { CallSteps, RunLine } from "../chats/brain-activity";

const PAGE_TURNS = 20;
const MAX_TURNS = 100;

/** Real time, not sim time: this view is a debug window onto the host. */
function realTime(at: number | undefined, locale: string): string {
  return at === undefined
    ? ""
    : new Date(at).toLocaleTimeString(locale, {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
}

export function TurnCard({ turn }: { turn: BrainTurn }) {
  const t = useTranslations("characters.brain");
  const locale = useLocale();
  const models = new Set(turn.calls.flatMap((call) => call.model ?? []));
  const calls = turn.calls.length;
  const last = turn.calls.at(-1);
  // Its own row says so, and for how long.
  const inTool =
    turn.run?.phase === "working" &&
    last?.steps.some(
      (step) => step.type === "tool" && step.result === undefined,
    );
  const summary =
    calls > 0
      ? t("modelCalls", { count: calls })
      : turn.run
        ? undefined
        : turn.error
          ? t("failed")
          : t("ended");
  return (
    <article className="flex min-w-0 flex-col gap-3 rounded-2xl bg-ui-ground p-3.5 inset-ring inset-ring-ui-line">
      <header className="flex flex-wrap items-baseline gap-x-2 text-xs text-ui-soft tabular-nums">
        <time className="font-bold text-ui-ink">
          {realTime(turn.at, locale)}
        </time>
        {summary ? <span>{summary}</span> : null}
        {turn.usage ? (
          <span>{t("tokens", { count: formatTokens(turn.usage.total) })}</span>
        ) : null}
        {turn.usage?.cost !== undefined ? (
          <span>{formatCost(turn.usage.cost)}</span>
        ) : null}
        {models.size > 1 ? (
          <span>{t("models", { count: models.size })}</span>
        ) : null}
      </header>
      <Trace>
        {turn.prompts.map((prompt, index) => (
          <TraceFold
            key={index}
            line={
              <TraceLine
                icon={<MessageSquareQuoteIcon aria-hidden />}
                title={prompt}
              />
            }
          >
            <p className="whitespace-pre-wrap">{prompt}</p>
          </TraceFold>
        ))}
        {turn.calls.map((call) => (
          <CallSteps
            key={call.id}
            call={call}
            running={Boolean(inTool) && call === last}
            since={turn.run?.since}
          />
        ))}
        {turn.error && !turn.run ? (
          <TraceLine
            icon={<CircleAlertIcon aria-hidden />}
            title={turn.error}
            status="error"
          />
        ) : null}
        {turn.run && !inTool ? <RunLine run={turn.run} /> : null}
      </Trace>
    </article>
  );
}

function Turns({ id, thinking }: { id: string; thinking: boolean }) {
  const t = useTranslations("characters.brain");
  const [limit, setLimit] = useState(PAGE_TURNS);
  const { data, error, isLoading } = useBrainTrace(id, limit, thinking);
  const { scroller, content, onScroll } = useFollowBottom();
  return (
    <div
      ref={scroller}
      onScroll={onScroll}
      className="min-h-0 flex-1 overflow-y-auto p-4"
    >
      <div ref={content} className="flex flex-col gap-3">
        {isLoading && !data ? (
          <Note>{t("loading")}</Note>
        ) : error && !data ? (
          <Note>{t("readError", { message: error.message })}</Note>
        ) : !data?.turns.length ? (
          <Note>{t("empty")}</Note>
        ) : (
          <>
            {data.total > data.turns.length && limit < MAX_TURNS ? (
              <Button
                tone="soft"
                size="sm"
                className="self-center"
                onClick={() => setLimit(limit + PAGE_TURNS)}
              >
                {t("showOlderTurns")}
              </Button>
            ) : null}
            {data.turns.toReversed().map((turn) => (
              <TurnCard key={turn.id} turn={turn} />
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The current brain session's turns, newest at the bottom and followed live
 * while open: what woke them, their thoughts, tools, tokens and model.
 */
export function BrainSheet({
  id,
  name,
  open,
  onOpenChange,
}: {
  id: string;
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("characters.brain");
  const thinking = useCharacterStatus(id)?.brain === "thinking";
  return (
    <Drawer open={open} onOpenChange={onOpenChange} side="right">
      <DrawerPanel title={t("title", { name })} heading size="lg">
        <div className="flex flex-col">
          <p className="border-b border-ui-line px-5 py-2.5 text-xs text-ui-soft">
            {t("subtitle")}
          </p>
          {open ? <Turns id={id} thinking={thinking} /> : null}
        </div>
      </DrawerPanel>
    </Drawer>
  );
}
