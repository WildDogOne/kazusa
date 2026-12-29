"use client";

import { UserPlusIcon } from "lucide-react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useAccess } from "@/hooks/use-access";
import { useManageFriend, type Friendship } from "@/hooks/use-friends";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";
import { AlertDialog, AlertPanel } from "@/ui/dialog";
import { BareInput } from "@/ui/input";
import { toast } from "@/ui/toast";

/** The reply box's own surface, since it stands in its place. */
const CARD =
  "mx-auto w-full max-w-3xl rounded-[1.5rem] bg-ui-surface shadow-ui inset-ring inset-ring-ui-line motion-safe:animate-ui-enter";

/** A change to your friends; a failure is said once, in a toast. */
function useFriendAction(id: string, onDone?: () => void) {
  const t = useTranslations("chats.friends");
  const manage = useManageFriend();
  return async (action: "add" | "delete", message?: string) => {
    try {
      await manage({ action, who: id, ...(message ? { message } : {}) });
    } catch (error) {
      toast.error(t("failed"), {
        description: error instanceof Error ? error.message : undefined,
      });
      return;
    }
    onDone?.();
  };
}

/** Yes or no to someone who asked to be friends. */
export function FriendAnswer({
  id,
  name,
  size = "md",
  className,
}: {
  id: string;
  name: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const t = useTranslations("chats.friends");
  const act = useFriendAction(id);
  const { canPlay } = useAccess();
  return (
    <div className={cx("flex shrink-0 gap-1.5", className)}>
      <Button
        size={size}
        className={className ? "max-sm:flex-1" : undefined}
        disabled={!canPlay}
        aria-label={t("declineName", { name })}
        onClick={() => act("delete")}
      >
        {t("decline")}
      </Button>
      <Button
        tone="primary"
        size={size}
        className={className ? "max-sm:flex-1" : undefined}
        disabled={!canPlay}
        aria-label={t("acceptName", { name })}
        onClick={() => act("add")}
      >
        {t("accept")}
      </Button>
    </div>
  );
}

/** What not being friends yet means, in the chat or over the form. */
export function useStrangersCopy(): (name: string) => {
  title: string;
  body: string;
} {
  const t = useTranslations("chats.friends");
  return (name) => ({
    title: t("noneTitle", { name }),
    body: t("noneBody", { name }),
  });
}

/**
 * Stands where the reply box would, for someone you aren't friends with: ask
 * them, wait for them, or answer them. `onAsked` runs once a request is in the
 * chat, which makes a draft real. `bare` leaves the words out, where the empty
 * chat over it says them.
 */
export function FriendGate({
  id,
  name,
  called,
  friendship,
  bare = false,
  onAsked,
}: {
  id: string;
  name: string;
  called: string;
  friendship: Exclude<Friendship, "friends">;
  bare?: boolean;
  onAsked: () => void;
}) {
  const t = useTranslations("chats.friends");
  const act = useFriendAction(id, onAsked);
  const { canPlay } = useAccess();
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const strangers = useStrangersCopy()(called);
  const { title, body } =
    friendship === "none"
      ? strangers
      : friendship === "outgoing"
        ? { title: t("outgoingTitle"), body: strangers.body }
        : {
            title: t("incomingTitle", { name: called }),
            body: t("incomingBody"),
          };
  const words = (
    <div className="flex min-w-48 flex-1 flex-col">
      <p className="text-[0.9375rem] font-extrabold">{title}</p>
      <p className="text-[0.8125rem] text-ui-soft">{body}</p>
    </div>
  );
  if (friendship !== "none")
    return (
      <aside
        aria-label={title}
        className={cx(
          CARD,
          "flex flex-wrap items-center gap-x-4 gap-y-3 px-4.5 py-3",
        )}
      >
        {words}
        {friendship === "incoming" ? (
          <FriendAnswer id={id} name={name} className="max-sm:w-full" />
        ) : (
          <Button
            className="max-sm:w-full"
            disabled={!canPlay}
            onClick={() => act("delete")}
          >
            {t("takeBack")}
          </Button>
        )}
      </aside>
    );
  return (
    <aside
      aria-label={title}
      className={cx(
        CARD,
        "focus-within:inset-ring-2 focus-within:inset-ring-ui-primary",
      )}
    >
      {bare ? null : <div className="px-4.5 py-3">{words}</div>}
      <form
        className={cx(
          "flex min-w-0 items-center gap-1.5 p-1.5 ps-4.5",
          !bare && "border-t border-ui-line",
        )}
        onSubmit={(event) => {
          event.preventDefault();
          if (sending) return;
          setSending(true);
          void act("add", message.trim()).finally(() => setSending(false));
        }}
      >
        <BareInput
          aria-label={t("messageLabel")}
          placeholder={t("messagePlaceholder")}
          value={message}
          maxLength={200}
          disabled={!canPlay}
          className="flex-1"
          onChange={(event) => setMessage(event.target.value)}
        />
        <Button
          type="submit"
          tone="primary"
          icon={<UserPlusIcon aria-hidden />}
          disabled={!canPlay}
          pending={sending}
        >
          {t("add")}
        </Button>
      </form>
    </aside>
  );
}

/** Stands where the reply box would, for someone deleted from the world. */
export function GoneNote({ name }: { name: string }) {
  const t = useTranslations("chats.gone");
  return (
    <aside
      aria-label={t("title", { name })}
      className={cx(CARD, "px-4.5 py-3")}
    >
      <p className="text-[0.9375rem] font-extrabold">{t("title", { name })}</p>
    </aside>
  );
}

/** Ends a friendship, which the other isn't told. */
export function DeleteFriend({
  id,
  name,
  called,
  open,
  onOpenChange,
}: {
  id: string;
  name: string;
  called: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("chats.friends");
  const act = useFriendAction(id, () =>
    toast.success(t("deleted", { name: called })),
  );
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertPanel
        title={t("deleteTitle", { name: called })}
        description={t("deleteBody", { name: called })}
        danger
        agentConfirm={t("deleteAgentConfirm", { name })}
        onConfirm={() => void act("delete")}
      />
    </AlertDialog>
  );
}
