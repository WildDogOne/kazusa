"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";
import { useTypewriter } from "@/hooks/use-typewriter";
import { AsciiCat } from "./ascii-cat";
import { STORY_TITLE, TITLE_TRANSITION } from "./world-picker";

const HOLD_MS = 2200;

/**
 * Before the guide: the cat, and three lines typed one after another, each in
 * place of the last. A click moves on a line; the last one becomes the world
 * picker's heading (`onDone`).
 */
export function Intro({ onDone }: { onDone: () => void }) {
  const t = useTranslations("setup");
  const lines = [
    t("intro.welcome"),
    t("intro.tagline"),
    t("worldPicker.headingDefault"),
  ];
  const [beat, setBeat] = useState(0);
  const { shown, done } = useTypewriter(lines[beat]);
  const last = beat === lines.length - 1;
  const next = last ? onDone : () => setBeat(beat + 1);
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(next, last ? HOLD_MS / 2 : HOLD_MS);
    return () => window.clearTimeout(timer);
  });

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-ui-ground px-6 py-10 text-ui-ink">
      <AsciiCat className="size-[min(72vw,22rem)]" />
      <button
        type="button"
        onClick={next}
        style={last ? TITLE_TRANSITION : undefined}
        className={cx(
          STORY_TITLE,
          "min-h-[3lh] max-w-3xl cursor-pointer rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ui-primary",
        )}
      >
        <span className="sr-only" aria-live="polite">
          {lines[beat]}
        </span>
        <span aria-hidden>
          {shown}
          <span className="text-ui-primary motion-safe:animate-ui-blink">
            _
          </span>
        </span>
      </button>
      <Button tone="ghost" size="sm" onClick={onDone}>
        {t("intro.skip")}
      </Button>
    </main>
  );
}
