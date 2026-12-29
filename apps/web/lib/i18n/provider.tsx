"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { LOCALE_COOKIE, type Locale } from "./locales";
import type { Messages } from "./messages";
import { TranslatedUiLabels } from "./ui-labels";

export function I18nProvider({
  locale,
  messages,
  children,
}: {
  locale: Locale;
  messages: Messages;
  children: ReactNode;
}) {
  // The page around this is the same for everyone, so it can't name a language.
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return (
    // Every time on screen is the simulation's, shown in UTC.
    <IntlProvider locale={locale} messages={messages} timeZone="UTC">
      <TranslatedUiLabels>{children}</TranslatedUiLabels>
    </IntlProvider>
  );
}

/** Changes the language in place: what is open stays open. */
export function useSetLocale(): (locale: Locale) => void {
  const router = useRouter();
  return (locale) => {
    document.cookie = `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    router.refresh();
  };
}
