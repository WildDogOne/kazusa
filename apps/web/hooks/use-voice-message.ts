"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { speakLine } from "@/lib/source/voice/http";
import { heardLook, type VoiceLook } from "@/lib/voice/marks";
import {
  allowVoice,
  playVoice,
  resumeVoice,
  seekVoice,
  stopVoice,
} from "@/lib/voice/player";
import { toast } from "@/ui/toast";

/** Hangs up the voice message being made or played, if any, app-wide. */
let hangUp: (() => void) | undefined;

/**
 * Plays one voice message. Its audio is made on the first play, by whoever
 * presses first, and kept by the server from then on.
 */
export function useVoiceMessage(line: {
  readonly speakerId: string;
  readonly text: string;
  readonly sound?: string;
  /** How many bars it is drawn with. */
  readonly bars: number;
  /** What its voice looks like, as soon as it is here. */
  readonly onLook: (look: VoiceLook) => void;
}): {
  readonly phase: "idle" | "making" | "playing";
  /** How far it has played, 0 to 1. */
  readonly progress: number;
  /** The furthest it got since it was last started, 0 to 1. */
  readonly reached: number;
  /** Its length by the player, for when its look can't be read. */
  readonly seconds: number | undefined;
  /** Plays it, or stops it. True once it was heard, or couldn't be. */
  readonly toggle: () => Promise<boolean>;
  /** Moves it to 0 to 1, silent until `settle`. */
  readonly seek: (fraction: number) => void;
  /**
   * Goes on from there, playing it if it wasn't; not `meant`, it goes on as if
   * it was never moved. True as in `toggle`.
   */
  readonly settle: (meant: boolean) => Promise<boolean>;
} {
  const t = useTranslations("hooks.voice");
  const [phase, setPhase] = useState<"idle" | "making" | "playing">("idle");
  const [progress, setProgress] = useState(0);
  const [reached, setReached] = useState(0);
  /** Where it starts once its audio is here. */
  const from = useRef(0);
  /** Where it was when it was first moved, until it settles. */
  const before = useRef<number | undefined>(undefined);
  /** Lets audio that came while it was being moved go on. */
  const settled = useRef<(() => void) | undefined>(undefined);
  const [seconds, setSeconds] = useState<number | undefined>(undefined);
  /** Hangs up this one, while it is the one being made or played. */
  const mine = useRef<(() => void) | undefined>(undefined);
  // Leaving the chat hangs up.
  useEffect(() => () => mine.current?.(), []);

  const moveTo = (fraction: number) => {
    setProgress(fraction);
    setReached((furthest) => Math.max(furthest, fraction));
  };

  const start = async (at: number) => {
    hangUp?.();
    stopVoice();
    allowVoice();
    const request = new AbortController();
    const { signal } = request;
    let sounding = false;
    const over = () => {
      hangUp = undefined;
      mine.current = undefined;
      setPhase("idle");
      setProgress(0);
    };
    hangUp = mine.current = () => {
      request.abort();
      settled.current?.();
      if (sounding) stopVoice();
      over();
    };
    from.current = at;
    setPhase("making");
    setProgress(at);
    setReached(at);
    try {
      const clip = await speakLine(
        {
          id: line.speakerId,
          text: line.text.slice(0, 2_000),
          ...(line.sound ? { mood: line.sound } : {}),
          message: true,
        },
        signal,
      );
      if (signal.aborted) return false;
      if (!clip) {
        toast.error(t("noVoice"));
        return true;
      }
      const look = await heardLook(clip, line.bars);
      if (signal.aborted) return false;
      if (look) line.onLook(look);
      if (before.current !== undefined) {
        await new Promise<void>((resolve) => (settled.current = resolve));
        settled.current = undefined;
        if (signal.aborted) return false;
      }
      sounding = true;
      setPhase("playing");
      let heard = false;
      const ended = await playVoice(
        clip,
        (fraction, length) => {
          heard = true;
          moveTo(fraction);
          setSeconds(length);
        },
        from.current,
      );
      if (!heard && !ended && !signal.aborted) toast.error(t("playError"));
      return !signal.aborted;
    } catch (failure) {
      if (signal.aborted) return false;
      toast.error(t("playError"), {
        description:
          failure instanceof Error ? failure.message : String(failure),
      });
      return true;
    } finally {
      if (!signal.aborted) over();
    }
  };

  const toggle = async () => {
    if (!mine.current) return start(0);
    mine.current();
    return false;
  };
  const seek = (fraction: number) => {
    before.current ??= progress;
    from.current = fraction;
    // Its words wait: it may be a touch on its way to scrolling the page.
    setProgress(fraction);
    if (phase === "playing") seekVoice(fraction);
  };
  const settle = async (meant: boolean) => {
    const moved = before.current !== undefined;
    if (!meant && moved) seek(before.current!);
    before.current = undefined;
    if (!mine.current) return meant ? start(moved ? from.current : 0) : false;
    if (!moved) return false;
    moveTo(from.current);
    settled.current?.();
    if (phase === "playing") resumeVoice();
    return false;
  };
  return { phase, progress, reached, seconds, toggle, seek, settle };
}
