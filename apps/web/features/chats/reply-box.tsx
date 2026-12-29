"use client";

import { PlusIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { SENT_PICTURE_MAX_BYTES } from "@kazusa/client";
import { useComposer, type ComposerProps } from "@/hooks/use-composer";
import { SENT_PICTURE_TYPES } from "@/lib/source/chats/pictures";
import { ComposerBox } from "@/ui/composer";
import { FileDrop, FileDropTrigger } from "@/ui/file-drop";
import { toast } from "@/ui/toast";

const ACCEPT = [...SENT_PICTURE_TYPES];

/**
 * The reply box of a conversation: the chat's own draft (shared by a talk's
 * scene and its transcript), typing signals while there's text, and, face to
 * face, a line wrapped in asterisks sent as something done, set in italics as
 * you write it. `flat` draws it on a scene's panel. With `onSendPicture`, a
 * picture can go too, chosen, dropped or pasted, with the words written beside
 * it sent after it.
 */
export function ReplyBox({
  flat = false,
  morph,
  className,
  onSendPicture,
  ...props
}: ComposerProps & {
  flat?: boolean;
  /** A view transition name, to morph into what stands in for it elsewhere. */
  morph?: string;
  className?: string;
  onSendPicture?: (file: File, caption: string) => void;
}) {
  const t = useTranslations("chats.replyBox");
  const composing = useComposer(props);
  const [picture, setPicture] = useState<{ file: File; url: string }>();
  useEffect(
    () => () => {
      if (picture) URL.revokeObjectURL(picture.url);
    },
    [picture],
  );
  const attach = (file: File) =>
    setPicture({ file, url: URL.createObjectURL(file) });
  const withPicture = Boolean(picture && onSendPicture);
  const placeholder = withPicture
    ? t("pictureCaptionPlaceholder")
    : props.canAct
      ? t("actPlaceholder")
      : (props.placeholder ?? t("messagePlaceholder"));

  const box = (dragging: boolean) => (
    <ComposerBox
      value={composing.text}
      onValueChange={composing.change}
      onSubmit={() => {
        if (!picture || !onSendPicture) {
          composing.submit();
          return;
        }
        if (composing.disabled) return;
        onSendPicture(picture.file, composing.text);
        composing.change("");
        setPicture(undefined);
      }}
      onBlur={composing.stopTyping}
      label={t("label")}
      sendLabel={
        withPicture
          ? t("sendPicture")
          : composing.acting
            ? t("sendAction")
            : t("sendMessage")
      }
      placeholder={placeholder}
      canSend={withPicture ? !composing.disabled : composing.canSend}
      disabled={composing.disabled}
      emphasis={composing.acting && !withPicture}
      flat={flat}
      closes={props.canAct ? "*" : undefined}
      morph={morph}
      dragging={dragging}
      before={
        onSendPicture ? (
          <FileDropTrigger
            aria-label={t("attachPicture")}
            disabled={composing.disabled}
            className="grid size-9 shrink-0 place-items-center self-end rounded-full text-ui-soft transition-colors duration-150 hover:bg-ui-tint hover:text-ui-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary data-disabled:opacity-50 [&_svg]:size-5"
          >
            <PlusIcon aria-hidden strokeWidth={2.25} />
          </FileDropTrigger>
        ) : undefined
      }
      attachment={
        picture && onSendPicture ? (
          <div className="relative mt-1.5 mb-1 w-fit">
            <img
              src={picture.url}
              alt={t("picturePreviewAlt")}
              className="block max-h-24 max-w-40 rounded-xl object-contain inset-ring inset-ring-ui-line"
            />
            <button
              type="button"
              aria-label={t("removePicture")}
              onClick={() => setPicture(undefined)}
              className="absolute -inset-e-1.5 -top-1.5 grid size-6 place-items-center rounded-full bg-ui-ink text-ui-surface shadow-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary [&_svg]:size-3.5"
            >
              <XIcon aria-hidden strokeWidth={2.5} />
            </button>
          </div>
        ) : undefined
      }
      className={className}
    />
  );

  if (!onSendPicture) return box(false);
  return (
    <FileDrop
      accept={ACCEPT}
      maxSize={SENT_PICTURE_MAX_BYTES}
      disabled={composing.disabled}
      onFile={attach}
      onReject={() =>
        toast.error(t("pictureRejectedTitle"), {
          description: t("pictureRejectedDescription"),
        })
      }
    >
      {({ dragging }) => box(dragging)}
    </FileDrop>
  );
}
