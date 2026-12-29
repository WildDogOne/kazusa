"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useTranslations } from "use-intl";
import type { ChatMessage } from "@kazusa/client";
import {
  applySceneEvent,
  useSceneOpen,
  useSceneStore,
} from "@/lib/live/scene-state";
import { typedFraction } from "@/lib/scene/director";
import {
  REPLAY_END_MS,
  REPLAY_ENTER_MS,
  REPLAY_GAP_MS,
  replayHoldMs,
  replaySteps,
  type ReplayStep,
} from "@/lib/scene/replay";
import type { ChatInfo } from "@/lib/source/chats/types";
import { fetchObservedMessages } from "@/lib/source/observe/http";
import { useSources } from "@/lib/source/provider";
import { speakLine } from "@/lib/source/voice/http";
import { playVoice, stopVoice } from "@/lib/voice/player";
import { toast } from "@/ui/toast";
import { useVoiceCast } from "./use-voice";

/**
 * The scene a replay is drawn in: one of its own, so the chat list, the history
 * reads and the live stream that keep the chat's scene current never reach it.
 */
export const replaySceneId = (chatId: string): string => `${chatId}#replay`;

/** Every message of a watched conversation, a page at a time. */
async function wholeTranscript(
  chatId: string,
  signal: AbortSignal,
): Promise<ChatMessage[]> {
  const messages: ChatMessage[] = [];
  let before: number | undefined;
  for (;;) {
    const page = await fetchObservedMessages({ chatId, before });
    messages.push(...page.messages);
    if (signal.aborted || !page.hasMore || page.nextCursor === undefined)
      return messages;
    before = page.nextCursor;
  }
}

const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id, index) => id === b[index]);

export interface SceneReplay {
  /** A replay is being read or played. */
  readonly on: boolean;
  /** The scene to draw while it is on (`replaySceneId`). */
  readonly sceneId: string;
  /** Sim time of the line on screen: the place is shown as it was then. */
  readonly time: number | undefined;
  /** From its first line, or from the line with this message id. */
  readonly start: (from?: string) => void;
  readonly stop: () => void;
  /** The viewer asks for more: the line whole, then the next one. */
  readonly next: () => void;
}

/**
 * Plays a conversation that has ended again as a scene, from its first line or
 * a line asked for: people walk in and leave as they did (`replaySteps`), and
 * each line is typed out and, for whoever the viewer can hear, said aloud. A
 * line's voice is made before the line shows, so they start together, and the
 * next one's while it is heard. A line stays until it has been heard and typed
 * out (`replayHoldMs`), or the viewer asks for the next. It ends after the last
 * line, when stopped, and when the calling view goes away.
 */
export function useSceneReplay(
  chat: Pick<ChatInfo, "id" | "placeId">,
): SceneReplay {
  const t = useTranslations("hooks.sceneReplay");
  const { player } = useSources();
  const cast = useVoiceCast();
  const sceneId = replaySceneId(chat.id);
  // `null` while its lines are being read; `undefined` off.
  const [steps, setSteps] = useState<readonly ReplayStep[] | null | undefined>(
    undefined,
  );
  const [time, setTime] = useState<number | undefined>(undefined);
  const open = useSceneOpen(sceneId);
  const reading = useRef<AbortController | undefined>(undefined);
  /** Ends the wait on the line on screen. */
  const asked = useRef<(() => void) | undefined>(undefined);

  const stop = useCallback(() => {
    reading.current?.abort();
    reading.current = undefined;
    setSteps(undefined);
    setTime(undefined);
  }, []);

  const start = useCallback(
    (from?: string) => {
      reading.current?.abort();
      const controller = new AbortController();
      reading.current = controller;
      setSteps(null);
      setTime(undefined);
      wholeTranscript(chat.id, controller.signal).then(
        (messages) => {
          if (controller.signal.aborted) return;
          const all = replaySteps(messages, player.id);
          const first = from
            ? all.findIndex((step) => step.message.id === from)
            : 0;
          setSteps(all.slice(Math.max(0, first)));
        },
        (failure: unknown) => {
          if (controller.signal.aborted) return;
          setSteps(undefined);
          toast.error(t("replayError"), {
            description:
              failure instanceof Error ? failure.message : String(failure),
          });
        },
      );
    },
    [chat.id, player.id, t],
  );

  // Another conversation, or the view gone: nothing is left reading.
  useEffect(() => () => reading.current?.abort(), [chat.id]);

  /** Whether a line is said aloud: speech, by someone this viewer can hear. */
  const heard = useEffectEvent(
    (message: ChatMessage): boolean =>
      (message.type === undefined || message.type === "speech") &&
      message.senderId !== player.id &&
      message.text.trim() !== "" &&
      cast.ids.has(message.senderId),
  );

  const placeId = chat.placeId;
  useEffect(() => {
    if (!steps || !open) return;
    const controller = new AbortController();
    const { signal } = controller;
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, ms);
        signal.addEventListener("abort", done, { once: true });
      });
    const voiceOf = (step: ReplayStep | undefined) =>
      step && heard(step.message)
        ? speakLine(
            {
              id: step.message.senderId,
              text: step.message.text,
              ...(step.message.face ? { face: step.message.face.name } : {}),
            },
            signal,
          ).catch(() => undefined)
        : Promise.resolve(undefined);

    void (async () => {
      // Every line waits to be asked for: this is what asks.
      applySceneEvent(sceneId, { type: "reading", on: true, at: Date.now() });
      let members: readonly string[] = [];
      let voice = voiceOf(steps[0]);
      for (const [index, step] of steps.entries()) {
        // Its voice first: nobody walks in to stand waiting for one.
        const clip = await voice;
        voice = voiceOf(steps[index + 1]);
        if (signal.aborted) return;
        if (!same(members, step.members)) {
          const arrives = step.members.some((id) => !members.includes(id));
          members = step.members;
          applySceneEvent(sceneId, { type: "members", members, placeId });
          if (arrives && index > 0) await wait(REPLAY_ENTER_MS);
          if (signal.aborted) return;
        }
        const at = Date.now();
        setTime(step.message.timestamp);
        applySceneEvent(sceneId, {
          type: "message",
          message: step.message,
          at,
        });
        applySceneEvent(sceneId, { type: "show-next", at });
        const said = clip ? playVoice(clip) : Promise.resolve();
        const skipped = new Promise<void>((resolve) => {
          asked.current = resolve;
        });
        await Promise.race([
          Promise.all([
            said,
            wait(replayHoldMs(step.message, clip !== undefined)),
          ]),
          skipped,
        ]);
        asked.current = undefined;
        if (signal.aborted) return;
        // Asked for the next while this one was still heard.
        stopVoice();
        await wait(index < steps.length - 1 ? REPLAY_GAP_MS : REPLAY_END_MS);
      }
      if (signal.aborted) return;
      setSteps(undefined);
      setTime(undefined);
    })();

    return () => {
      controller.abort();
      asked.current = undefined;
      stopVoice();
    };
  }, [steps, open, sceneId, placeId]);

  const next = useCallback(() => {
    const line = useSceneStore.getState().scenes[sceneId]?.line;
    const now = Date.now();
    // Still being typed out: the whole line first, as in reading mode.
    if (line && typedFraction(line, now) < 1)
      applySceneEvent(sceneId, { type: "show-next", at: now });
    else asked.current?.();
  }, [sceneId]);

  return { on: steps !== undefined, sceneId, time, start, stop, next };
}
