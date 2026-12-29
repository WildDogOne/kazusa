"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "use-intl";
import { taskLabel } from "@/lib/state/task-icon";

const ACTIVITY_KEYS = {
  sleeping: "sleeping",
  traveling: "traveling",
  eating: "eating",
  studying: "studying",
  working: "working",
  socializing: "socializing",
  "having fun": "having_fun",
  miscellaneous: "miscellaneous",
} as const;

/**
 * Translates Kazusa's eight default activity categories and shows any custom
 * world-defined category as written.
 */
export function useActivityLabel() {
  const t = useTranslations("entities.activities");
  const locale = useLocale();
  return useCallback(
    (type: string, capital = false): string => {
      const normalized = type.trim().toLowerCase();
      const key = Object.hasOwn(ACTIVITY_KEYS, normalized)
        ? ACTIVITY_KEYS[normalized as keyof typeof ACTIVITY_KEYS]
        : undefined;
      if (!key) return capital ? taskLabel(type) : type;
      const text = t(key);
      return capital
        ? text.charAt(0).toLocaleUpperCase(locale) + text.slice(1)
        : text;
    },
    [locale, t],
  );
}
