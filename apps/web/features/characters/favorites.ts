"use client";

import { useTranslations } from "use-intl";

/** Translated empty-favorites message, shared across features. */
export function useNoFavorites(): string {
  const t = useTranslations("characters.favorites");
  return t("empty");
}
