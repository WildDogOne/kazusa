"use client";

import { sayingOf } from "@kazusa/client";
import { useMemo, useState, type ComponentProps } from "react";
import { useTranslations } from "use-intl";
import { useCanHear } from "@/hooks/use-voice";
import { useVoiceMessage } from "@/hooks/use-voice-message";
import type { DisplayMessage } from "@/lib/source/chats/runs";
import {
  keepLook,
  openVoice,
  useOpenedVoices,
} from "@/lib/state/opened-voices";
import { expectedLook } from "@/lib/voice/marks";
import { VoiceMessage } from "@/ui/voice-message";

/**
 * A voice message in a chat, for this viewer: played where they can hear its
 * sender, its words where they can't.
 */
export function VoiceMessageLine({
  message,
  ...props
}: { message: DisplayMessage } & Pick<
  ComponentProps<typeof VoiceMessage>,
  "side" | "tone" | "position" | "enter" | "actions"
>) {
  const t = useTranslations("chats.voiceMessage");
  const { text } = message;
  const sound = message.voice?.sound;
  const canHear = useCanHear(message.senderId);
  const opened = useOpenedVoices(({ ids }) => ids.includes(message.id));
  const expected = useMemo(() => expectedLook(text), [text]);
  const heard = useOpenedVoices(({ looks }) => looks[message.id]);
  const voice = useVoiceMessage({
    speakerId: message.senderId,
    text,
    bars: expected.bars.length,
    onLook: (look) => keepLook(message.id, look),
    ...(sound ? { sound } : {}),
  });
  /** Heard for the first time: its words come out as they are said. */
  const [first, setFirst] = useState(false);
  const hidden = !opened && canHear !== false;
  const said =
    first && voice.phase === "playing"
      ? sayingOf(text, voice.reached)
      : hidden
        ? undefined
        : text;
  const opens = (heard: boolean) => {
    // Failed too: nobody is left without its words.
    if (heard) openVoice(message.id);
  };
  return (
    <VoiceMessage
      {...props}
      text={text}
      said={said}
      bars={(heard ?? expected).bars}
      seconds={heard?.seconds ?? voice.seconds ?? expected.seconds}
      {...(sound ? { sound } : {})}
      phase={voice.phase}
      progress={voice.progress}
      fresh={!opened}
      {...(canHear === false
        ? {}
        : {
            onPlay: () => {
              if (voice.phase === "idle") setFirst(!opened);
              void voice.toggle().then(opens);
            },
            onSeek: voice.seek,
            onSeekEnd: (meant) => {
              if (voice.phase === "idle") setFirst(false);
              void voice.settle(meant).then(opens);
            },
            onShowWords: () => openVoice(message.id),
          })}
      labels={{
        play: t("play"),
        making: t("making"),
        stop: t("stop"),
        showWords: t("showWords"),
        position: t("position"),
      }}
    />
  );
}
