"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { isRunning } from "@kazusa/client";
import { useShallow } from "zustand/react/shallow";
import { readSimNow, useClockActions } from "@/hooks/use-clock";
import { useSaves } from "@/hooks/use-saves";
import { useClockStore } from "@/lib/live/clock-state";
import {
  applySceneEvent,
  useSceneBehind,
  useSceneOpen,
  useSceneStore,
} from "@/lib/live/scene-state";
import { useLiveStore } from "@/lib/live/state";
import { sayingOnScreen } from "@/lib/scene/director";
import {
  READING_OFF,
  stepReadingClock,
  type ReadingClockEvent,
} from "@/lib/scene/reading";
import { executeClockAction } from "@/lib/source/clock/http";

/**
 * How long a speed it set may still come back as the clock's news: a pause and
 * the resume right after it (a quick advance) can arrive in either order, and
 * the late one is not someone else changing the speed.
 */
const ECHO_WINDOW_MS = 3_000;
/** How long after a speed it could not set it tries again. */
const RETRY_MS = 2_000;

/** The clock as reading mode sees it: its speed, and a way to set it. */
export interface ReadingClockSource {
  /** Sim speed now; `undefined` until the clock is known. */
  readonly speed: number | undefined;
  /**
   * Resolves whether the clock took the speed. `leaving`: the page is going
   * away; the call must outlive it, and nobody waits for it.
   */
  readonly setSpeed: (speed: number, leaving?: boolean) => Promise<boolean>;
}

/**
 * Reading mode's clock (`stepReadingClock`) bound to a clock: while `on`, it
 * follows the lines `waiting`, trying again a little later when a speed it set
 * fails. It lets go (`onTakenBack`) when someone else sets the speed, when a
 * save is being loaded (`loadingSave`; the loaded game stays paused), and when
 * the page comes back from the back-forward cache, the speed already put back
 * as it was left. Turned off, unmounted or the page left, it puts back the
 * speed it found.
 */
export function useReadingClock({
  on,
  waiting,
  loadingSave,
  clock,
  onTakenBack,
}: {
  on: boolean;
  waiting: number;
  loadingSave: boolean;
  clock: ReadingClockSource;
  onTakenBack: () => void;
}): { readonly send: () => () => void } {
  const machine = useRef(READING_OFF);
  const latest = useRef({ waiting, clock, onTakenBack });
  useEffect(() => {
    latest.current = { waiting, clock, onTakenBack };
  });
  const asked = useRef<{ speed: number; at: number }[]>([]);
  // Each time it is turned on: a reply sent before is not this one's to wait
  // for.
  const session = useRef(0);
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const step = useCallback((event: ReadingClockEvent, leaving = false) => {
    const next = stepReadingClock(machine.current, event);
    machine.current = next.state;
    const speed = next.set;
    if (speed !== undefined) {
      const now = Date.now();
      asked.current = [
        ...asked.current.filter((item) => now - item.at < ECHO_WINDOW_MS),
        { speed, at: now },
      ];
      void latest.current.clock.setSpeed(speed, leaving).then((ok) => {
        if (ok || leaving) return;
        // The speed is unknown now: set it again soon, from what waits then.
        step({ type: "failed", speed });
        if (!machine.current.on) return;
        clearTimeout(retry.current);
        retry.current = setTimeout(
          () => step({ type: "waiting", waiting: latest.current.waiting }),
          RETRY_MS,
        );
      });
    }
    if (next.takenBack) latest.current.onTakenBack();
  }, []);
  const found = useEffectEvent(() => ({
    speed: clock.speed,
    waiting: latest.current.waiting,
  }));

  useEffect(() => {
    if (!on) return;
    session.current += 1;
    step({ type: "enter", ...found() });
    const leave = () => step({ type: "leave" }, true);
    // Restored from the back-forward cache: leaving put the speed back, and
    // the clock is no longer its to hold.
    const back = (event: PageTransitionEvent) => {
      if (event.persisted) latest.current.onTakenBack();
    };
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", back);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", back);
      clearTimeout(retry.current);
      step({ type: "leave" });
    };
  }, [on, step]);

  useEffect(() => {
    if (on) step({ type: "waiting", waiting });
  }, [on, waiting, step]);

  useEffect(() => {
    if (on && loadingSave) step({ type: "load" });
  }, [on, loadingSave, step]);

  // A speed it did not set (and did not just set) is the clock taken back.
  const last = useRef(clock.speed);
  useEffect(() => {
    const before = last.current;
    last.current = clock.speed;
    if (!on || clock.speed === before) return;
    const now = Date.now();
    const ours = asked.current.some(
      (item) => item.speed === clock.speed && now - item.at < ECHO_WINDOW_MS,
    );
    if (!ours) step({ type: "speed", speed: clock.speed });
  }, [on, clock.speed, step]);

  const send = useCallback(() => {
    step({ type: "send" });
    const sentIn = session.current;
    let done = false;
    return () => {
      if (done || sentIn !== session.current) return;
      done = true;
      step({ type: "sent", waiting: latest.current.waiting });
    };
  }, [step]);
  return { send };
}

const NOBODY: readonly string[] = [];

/** What the people here are doing, for reading mode's status. */
export interface HuddleActivity {
  /** Someone saying a line, or composing one, here. */
  readonly speaking?: string;
  /** Someone thinking. */
  readonly thinking?: string;
}

/**
 * Who in this huddle is speaking (a speaking event, or composing in this chat,
 * as the header's faces say "Speaking") or thinking (as the presence ring
 * says), from the live stores; the first of each, by member order. Someone
 * whose line is already on screen is not speaking: the reader has it, and what
 * they wait for is what comes after.
 */
export function useHuddleActivity(
  chatId: string,
  members: readonly string[],
): HuddleActivity {
  const shown = useSceneStore(
    useShallow((state) => {
      const scene = state.scenes[chatId];
      return scene ? sayingOnScreen(scene) : NOBODY;
    }),
  );
  const speaker = useSceneStore((state) =>
    state.scenes[chatId]?.speakers.find((id) => !shown.includes(id)),
  );
  const [composing, thinking] = useLiveStore(
    useShallow((state) => {
      let composer: string | undefined;
      let thinker: string | undefined;
      for (const id of members) {
        const status = state.statuses.get(id);
        if (!status) continue;
        if (
          composer === undefined &&
          status.composingIn.includes(chatId) &&
          !shown.includes(id)
        )
          composer = id;
        if (thinker === undefined && status.brain === "thinking") thinker = id;
      }
      return [composer, thinker] as const;
    }),
  );
  const speaking = speaker ?? composing;
  return {
    ...(speaking !== undefined ? { speaking } : {}),
    ...(thinking !== undefined ? { thinking } : {}),
  };
}

/** What the panel's corner says in reading mode. */
export type ReadingStatus =
  | { readonly kind: "ready" }
  | { readonly kind: "speaking"; readonly id: string }
  | { readonly kind: "thinking"; readonly id: string }
  | { readonly kind: "waiting" }
  | { readonly kind: "none" };

/**
 * A line ready: the caret. Asked for with nothing ready: who is speaking or
 * thinking, else only that the reader is waiting (nothing says a line is
 * coming). Otherwise nothing.
 */
export function readingStatus(
  waiting: number,
  wanted: boolean,
  activity: HuddleActivity,
): ReadingStatus {
  if (waiting > 0) return { kind: "ready" };
  if (!wanted) return { kind: "none" };
  if (activity.speaking) return { kind: "speaking", id: activity.speaking };
  if (activity.thinking) return { kind: "thinking", id: activity.thinking };
  return { kind: "waiting" };
}

export interface ReadingMode {
  /** Offered: the viewer may control the clock and the scene shows. */
  readonly available: boolean;
  readonly on: boolean;
  readonly toggle: () => void;
  /**
   * Show the next waiting line, or the next to arrive; a line still being typed
   * out is shown whole first.
   */
  readonly advance: () => void;
  /** Whether an advance would do anything now (the pointer says so). */
  readonly canAdvance: boolean;
  /** Before sending: shows what waited; call the result once it is sent. */
  readonly beforeSend: () => () => void;
  readonly status: ReadingStatus;
}

/**
 * Reading mode for a huddle's scene, a view state (never persisted, never in
 * the link, so opening a chat never pauses the world): new lines wait for the
 * reader (the director's `reading`), and the world runs only while nothing
 * waits (`useReadingClock`). Offered only to a viewer who may control the
 * clock; it ends, showing everything that waited and putting back the speed it
 * found, when turned off, when `allowed` turns false (the transcript, an ended
 * huddle) and when the view or the page goes; when someone else sets the speed,
 * or a save is being loaded, it ends without putting it back.
 */
export function useReadingMode(
  chatId: string,
  allowed: boolean,
  members: readonly string[],
): ReadingMode {
  const { apply, enabled } = useClockActions();
  const available = allowed && enabled;
  const [wantedOn, setWantedOn] = useState(false);
  const on = wantedOn && available;
  if (wantedOn && !available) setWantedOn(false);

  // The scene follows: lines wait while on, and all show when it ends.
  const open = useSceneOpen(chatId);
  useEffect(() => {
    if (open) applySceneEvent(chatId, { type: "reading", on, at: Date.now() });
  }, [chatId, open, on]);

  const waiting = useSceneBehind(chatId);
  const wanted = useSceneStore(
    (state) => state.scenes[chatId]?.wanted ?? false,
  );
  const activity = useHuddleActivity(chatId, members);
  const speed = useClockStore((state) => state.clock?.clock.speed);
  const { request } = useSaves();
  const { send } = useReadingClock({
    on,
    waiting,
    loadingSave: request?.op === "load" && isRunning(request),
    clock: {
      speed,
      setSpeed: (next, leaving) =>
        leaving
          ? executeClockAction(
              { action: "set_speed", speed: next },
              { keepalive: true },
            ).then(
              () => true,
              () => false,
            )
          : apply({ action: "set_speed", speed: next }),
    },
    onTakenBack: () => setWantedOn(false),
  });

  const toggle = useCallback(() => setWantedOn((current) => !current), []);
  const advance = useCallback(
    () =>
      applySceneEvent(chatId, {
        type: "show-next",
        at: Date.now(),
        sim: readSimNow(),
      }),
    [chatId],
  );
  const beforeSend = useCallback(() => {
    if (!on) return () => {};
    const sent = send();
    applySceneEvent(chatId, { type: "jump", at: Date.now() });
    return sent;
  }, [chatId, on, send]);
  return {
    available,
    on,
    toggle,
    advance,
    canAdvance: on && !(wanted && waiting === 0),
    beforeSend,
    status: readingStatus(waiting, wanted, activity),
  };
}
