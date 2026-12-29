"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { toast } from "@/ui/toast";
import { useAccess } from "@/hooks/use-access";
import { readSimNow } from "@/hooks/use-clock";
import { useChatActions, useMessages } from "@/hooks/use-chats";
import { useSelfIn } from "@/hooks/use-self";
import { setTyping } from "@/lib/source/chats/http";
import type {
  Chat,
  MessageType,
  PendingMessage,
} from "@/lib/source/chats/types";
import { useSources } from "@/lib/source/provider";

export interface ReplyProps {
  readonly chatId: string;
  readonly canAct: boolean;
  readonly onSend: (text: string, type: MessageType) => void;
  /** In a text chat: a picture, and any words written with it. */
  readonly onSendPicture?: (file: File, caption: string) => void;
  readonly onTyping: (isTyping: boolean) => void;
  readonly disabled: boolean;
}

/**
 * One of your own conversations: its history, the lines on their way (kept
 * until the server's copy arrives, by SSE or the send's answer, whichever is
 * first), retries, typing signals, and one reply box's props whichever box
 * draws them. A draft's first send makes it real (`onSent`).
 */
export function useConversation(
  chat: Chat,
  {
    onSent,
    beforeSend,
    onFailed,
  }: {
    onSent: (chat: Chat) => void;
    /** Runs as a line leaves; what it returns, once it has landed or failed. */
    beforeSend?: () => () => void;
    /** A line didn't go: what the failure toast offers beside it. */
    onFailed?: { label: string; run: () => void };
  },
) {
  const t = useTranslations("chats.conversation");
  const { canPlay } = useAccess();
  const { player, send, sendPicture, commitSentMessage, refreshChats } =
    useChatActions();
  const { operator } = useSources();
  const selfOf = useSelfIn();
  const history = useMessages(chat.draft ? null : chat.id);
  const [pending, setPending] = useState<PendingMessage[]>([]);
  // In the console, "you" is the person; elsewhere, who they play.
  const self = selfOf(chat);
  const selfName = self === operator.id ? operator.name : player.name;
  const others = useMemo(
    () => chat.members.filter((id) => id !== self),
    [chat.members, self],
  );

  // A picture on its way: its file, and the words sent with it, which the
  // server says right after it in the same request.
  const pictures = useRef(
    new Map<string, { file: File; caption?: PendingMessage }>(),
  );
  useEffect(() => {
    const kept = pictures.current;
    return () => {
      for (const [id] of kept) URL.revokeObjectURL(id);
    };
  }, []);

  const deliver = useCallback(
    async (message: PendingMessage): Promise<boolean> => {
      if (!canPlay) return false;
      const picture = pictures.current.get(message.id);
      const lines = new Set([message.id]);
      if (picture?.caption) lines.add(picture.caption.id);
      try {
        const sent = picture
          ? await sendPicture(
              chat,
              picture.file,
              message.requestId,
              picture.caption?.text,
            )
          : undefined;
        const response =
          sent ??
          (await send(chat, message.text, message.requestId, message.type));
        commitSentMessage(response.chatId, response.message);
        if (sent?.caption) commitSentMessage(response.chatId, sent.caption);
        if (chat.draft) {
          onSent({
            ...chat,
            id: response.chatId,
            sessionKey: response.sessionKey,
            draft: false,
          });
          void refreshChats();
        }
        setPending((current) => current.filter((m) => !lines.has(m.id)));
        return true;
      } catch (error) {
        setPending((current) =>
          current.map((m) =>
            lines.has(m.id) ? { ...m, status: "failed" } : m,
          ),
        );
        toast.error(picture ? t("pictureNotSent") : t("messageNotDelivered"), {
          description: error instanceof Error ? error.message : undefined,
          ...(onFailed
            ? { action: { label: onFailed.label, onAction: onFailed.run } }
            : {}),
        });
        return false;
      }
    },
    [
      canPlay,
      chat,
      send,
      sendPicture,
      commitSentMessage,
      onSent,
      refreshChats,
      onFailed,
      t,
    ],
  );

  /** Sends a picture and the words with it, letting go of its file once sent. */
  const deliverPicture = async (message: PendingMessage) => {
    if (!(await deliver(message))) return;
    pictures.current.delete(message.id);
    URL.revokeObjectURL(message.id);
  };

  const sendLine = (text: string, type: MessageType) => {
    if (!canPlay) return;
    const requestId = crypto.randomUUID();
    const message: PendingMessage = {
      id: requestId,
      requestId,
      senderId: self,
      senderName: selfName,
      text,
      ...(type === "action" ? { type } : {}),
      timestamp: readSimNow(),
      status: "sending",
    };
    setPending((current) => [...current, message]);
    const landed = beforeSend?.();
    void deliver(message).finally(landed);
  };

  const sendPictureLine = (file: File, caption: string) => {
    if (!canPlay) return;
    const requestId = crypto.randomUUID();
    const url = URL.createObjectURL(file);
    const now = readSimNow();
    const message: PendingMessage = {
      id: url,
      requestId,
      senderId: self,
      senderName: selfName,
      text: "",
      type: "picture",
      picture: { url },
      timestamp: now,
      status: "sending",
    };
    const words = caption.trim();
    const captionId = `${requestId}:caption`;
    const line: PendingMessage | undefined = words
      ? {
          id: captionId,
          requestId: captionId,
          senderId: self,
          senderName: selfName,
          text: words,
          timestamp: now,
          status: "sending",
        }
      : undefined;
    pictures.current.set(url, { file, ...(line ? { caption: line } : {}) });
    setPending((current) => [...current, message, ...(line ? [line] : [])]);
    const landed = beforeSend?.();
    void deliverPicture(message).finally(landed);
  };

  const retry = (line: PendingMessage) => {
    // Never sent as someone else: a line written as another character stays
    // theirs, even when the talk stays open across the switch.
    if (!canPlay || line.senderId !== self) return;
    // The words of a picture that didn't go go again with it, after it.
    const owner = [...pictures.current].find(
      ([, picture]) => picture.caption?.id === line.id,
    )?.[0];
    const message = owner
      ? pending.find((candidate) => candidate.id === owner)
      : line;
    if (!message) return;
    const again = new Set([message.id, line.id]);
    const caption = pictures.current.get(message.id)?.caption;
    if (caption) again.add(caption.id);
    setPending((current) =>
      current.map((m) => (again.has(m.id) ? { ...m, status: "sending" } : m)),
    );
    const retried: PendingMessage = { ...message, status: "sending" };
    const landed = beforeSend?.();
    void (
      pictures.current.has(message.id)
        ? deliverPicture(retried)
        : deliver(retried)
    ).finally(landed);
  };

  const onTyping = useCallback(
    (isTyping: boolean) => {
      if (!canPlay || chat.draft) return;
      void setTyping({ sessionKey: chat.sessionKey, isTyping }).catch(() => {});
    },
    [canPlay, chat.draft, chat.sessionKey],
  );

  // The server may echo our own message over SSE before the POST resolves.
  // A line written as a character played before isn't this one's to retry.
  const visiblePending = pending.filter(
    (candidate) =>
      candidate.senderId === self &&
      !history.messages.some(
        (m) =>
          m.senderId === candidate.senderId &&
          m.requestId === candidate.requestId,
      ),
  );

  const reply: ReplyProps = {
    chatId: chat.id,
    canAct: canPlay && chat.type === "huddle",
    onSend: sendLine,
    ...(chat.type === "huddle" ? {} : { onSendPicture: sendPictureLine }),
    onTyping,
    disabled: !canPlay || (Boolean(chat.draft) && pending.length > 0),
  };

  return {
    history,
    pending: visiblePending,
    retry,
    reply,
    self,
    others,
    canPlay,
  };
}
