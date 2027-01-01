"use client";

import { useMemo, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { UiLabelsProvider, type UiLabels } from "../../ui/labels";

/** Feeds the generic `ui/` components from the app's active language. */
export function TranslatedUiLabels({ children }: { children: ReactNode }) {
  const t = useTranslations("ui");
  const value = useMemo<UiLabels>(
    () => ({
      cancel: t("cancel"),
      confirm: t("confirm"),
      close: t("close"),
      closeNamed: (name) => t("closeNamed", { name }),
      dismiss: t("dismiss"),
      notifications: t("notifications"),
      actions: t("actions"),
      backTo: (label) => t("backTo", { label }),
      saveChanges: t("saveChanges"),
      discard: t("discard"),
      unsavedChanges: t("unsavedChanges"),
      jumpToLatest: t("jumpToLatest"),
      searchByName: t("searchByName"),
      picked: t("picked"),
      removeItem: (name) => t("removeItem", { name }),
      nobodyByThatName: t("nobodyByThatName"),
      nothingByThatName: t("nothingByThatName"),
      nothingByThatNameYet: t("nothingByThatNameYet"),
      typeToAddOne: t("typeToAddOne"),
      newItem: (query) => t("newItem", { query }),
      clearField: (label) => t("clearField", { label }),
      messageActions: t("messageActions"),
      showAll: t("showAll"),
      showLess: t("showLess"),
      moreCount: (count) => t("moreCount", { count }),
      looking: t("looking"),
      showField: (label) => t("showField", { label }),
      decreaseField: (label) => t("decreaseField", { label }),
      increaseField: (label) => t("increaseField", { label }),
      previousMonth: t("previousMonth"),
      nextMonth: t("nextMonth"),
    }),
    [t],
  );
  return <UiLabelsProvider value={value}>{children}</UiLabelsProvider>;
}
