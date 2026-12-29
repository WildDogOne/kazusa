"use client";

import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { useTranslations } from "use-intl";
import {
  fetchVoiceCast,
  speakLine,
  VOICE_CAST_KEY,
  type VoiceCast,
} from "@/lib/source/voice/http";
import { allowVoice, playVoice } from "@/lib/voice/player";
import { toast } from "@/ui/toast";

const NOBODY: VoiceCast = { ids: new Set(), auto: false };

const useCast = () => useSWR([VOICE_CAST_KEY] as const, () => fetchVoiceCast());

/** Whether this viewer can hear someone; undefined until the server says. */
export function useCanHear(id: string): boolean | undefined {
  const cast = useCast();
  if (cast.data) return cast.data.ids.has(id);
  return cast.error === undefined ? undefined : false;
}

/**
 * Who this viewer can hear on the voice model in force, and whether new lines
 * are heard unasked: the server says, by the voice setting and their access.
 * Read again when the window comes back, as voices change elsewhere.
 */
export function useVoiceCast(): VoiceCast {
  return useCast().data ?? NOBODY;
}

export interface HeardLine {
  readonly speakerId: string;
  readonly text: string;
  readonly face?: string;
}

/**
 * Hears a line again on request: its clip if it was kept, else one made now.
 * `hearing` is the key of the line being made or played.
 */
export function useHearLine(): {
  readonly cast: VoiceCast;
  readonly hearing: string | undefined;
  readonly hear: (key: string, line: HeardLine) => Promise<void>;
} {
  const t = useTranslations("hooks.voice");
  const cast = useVoiceCast();
  const [hearing, setHearing] = useState<string | undefined>(undefined);
  // Only the last line asked for plays: one made sooner never cuts it off.
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current++;
    },
    [],
  );
  const hear = async (key: string, line: HeardLine) => {
    const asked = ++latest.current;
    setHearing(key);
    allowVoice();
    try {
      const clip = await speakLine({
        id: line.speakerId,
        text: line.text,
        ...(line.face ? { face: line.face } : {}),
      });
      if (asked !== latest.current) return;
      if (clip) await playVoice(clip);
      else toast.error(t("noVoice"));
    } catch (failure) {
      if (asked !== latest.current) return;
      toast.error(t("playError"), {
        description:
          failure instanceof Error ? failure.message : String(failure),
      });
    } finally {
      setHearing((now) => (now === key ? undefined : now));
    }
  };
  return { cast, hearing, hear };
}
