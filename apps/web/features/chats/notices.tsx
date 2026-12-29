"use client";

import type { RunFailure } from "@kazusa/client";
import { useTranslations } from "use-intl";
import { useShallow } from "zustand/react/shallow";
import { useCharacters } from "@/hooks/use-characters";
import { shortName } from "@/lib/format";
import { useLiveStore } from "@/lib/live/state";
import type { Chat } from "@/lib/source/chats/types";
import { dismissFailures, useUiStore } from "@/lib/state/ui-store";
import { cx } from "@/ui/cx";
import { EmptySeats } from "@/ui/empty-seats";
import { FailureCard } from "../shell/status/failure-card";
import { useFailureText } from "../shell/status/failure-text";
import { AddPeople, useAloneCopy } from "./chat-controls";

// The failure's time, so the same text failing again shows again.
const keyOf = (id: string, at: number): string => `${id}\n${at}`;

/**
 * Why nobody is answering, for as long as that stays true, until it's closed.
 * `onScene` draws it on a scene's scrim instead of the page. The console isn't
 * a character with a status, so its chat hands in its failure (`own`): who it
 * speaks as, and why its latest run failed.
 */
export function ChatFailure({
  members,
  own,
  onScene = false,
}: {
  members: readonly string[];
  own?: { readonly id: string; readonly failure?: RunFailure };
  onScene?: boolean;
}) {
  const t = useTranslations("chats.notices.failure");
  const closed = useUiStore((state) => state.dismissedFailures);
  const { byId } = useCharacters();
  const statusFailures = useLiveStore(
    useShallow(
      (state) =>
        new Map(
          (own ? [] : members).flatMap((id) => {
            const status = state.statuses.get(id);
            return status?.failure && status.brain !== "thinking"
              ? [[id, status.failure] as const]
              : [];
          }),
        ),
    ),
  );
  const failing = (
    own
      ? own.failure
        ? [[own.id, own.failure] as const]
        : []
      : [...statusFailures]
  ).filter(([id, failure]) => !closed.has(keyOf(id, failure.at)));
  // With several, the one the owner can fix speaks for them.
  const describe = useFailureText();
  const first =
    failing.find(([, failure]) => describe(failure).fix) ?? failing[0];
  if (!first) return null;
  const name = shortName(byId.get(first[0]) ?? first[0]);
  return (
    <FailureCard
      // Named, since the reason under it is theirs.
      title={
        failing.length > 1
          ? t("couldNotRespondMany", { name, others: failing.length - 1 })
          : t("couldNotRespondOne", { name })
      }
      failure={first[1]}
      // The console answers when it's spoken to, not on a turn of its own.
      again={own ? t("consoleRetry") : undefined}
      onDismiss={() =>
        dismissFailures(failing.map(([id, failure]) => keyOf(id, failure.at)))
      }
      className={cx(
        "motion-safe:animate-ui-enter",
        onScene
          ? "bg-ui-surface/88"
          : "mx-auto mb-2 w-[calc(100%-2rem)] max-w-3xl bg-ui-surface",
      )}
    />
  );
}

/**
 * Nobody else in a group or a talk you're in: said once, at the end of the
 * conversation, with the way to bring someone in.
 */
export function ChatAlone({
  chat,
  canAdd,
  placeName,
  onScene = false,
}: {
  chat: Chat;
  canAdd: boolean;
  placeName?: string;
  onScene?: boolean;
}) {
  const t = useTranslations("chats.notices.alone");
  const copy = useAloneCopy(chat, canAdd);
  return (
    <aside
      aria-label={t("label")}
      className={cx(
        "motion-safe:animate-ui-enter",
        onScene
          ? "rounded-[1.125rem] bg-ui-surface/88"
          : "mx-auto mt-2 w-full max-w-md rounded-[1.25rem] bg-ui-tint/60",
      )}
    >
      <EmptySeats
        slim
        title={copy.title}
        action={
          canAdd ? <AddPeople chat={chat} placeName={placeName} /> : undefined
        }
      >
        {copy.body}
      </EmptySeats>
    </aside>
  );
}

/** A talk you're watching that everyone has left. */
export function EmptyRoom({ slim = false }: { slim?: boolean }) {
  const t = useTranslations("chats.notices.emptyRoom");
  return (
    <aside
      aria-label={t("label")}
      className={slim ? "rounded-[1.125rem] bg-ui-surface/88" : "m-auto"}
    >
      <EmptySeats slim={slim} title={t("title")}>
        {t("body")}
      </EmptySeats>
    </aside>
  );
}
