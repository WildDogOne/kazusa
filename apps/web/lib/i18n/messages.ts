import en from "../../messages/en.json";
import es from "../../messages/es.json";
import ja from "../../messages/ja.json";
import ko from "../../messages/ko.json";
import zhCN from "../../messages/zh-CN.json";
import type { Locale } from "./locales";

/** Every message in English. `messages/en.json` is the list others follow. */
export type Messages = typeof en;

interface MessageTree {
  readonly [key: string]: string | MessageTree;
}

const TRANSLATIONS: Record<Locale, MessageTree> = {
  en,
  "zh-CN": zhCN,
  es,
  ja,
  ko,
};

/**
 * `source` in its translation's words. What has no translation keeps its own,
 * so a new message needs only its English.
 */
export function translated<T extends MessageTree>(
  source: T,
  translation: MessageTree | undefined,
): T {
  return Object.fromEntries(
    Object.entries(source).map(([key, value]) => {
      const own = translation?.[key];
      return [
        key,
        typeof value === "string"
          ? typeof own === "string"
            ? own
            : value
          : translated(value, typeof own === "object" ? own : undefined),
      ];
    }),
  ) as T;
}

export function messagesFor(locale: Locale): Messages {
  return translated(en, TRANSLATIONS[locale]);
}

declare module "use-intl" {
  interface AppConfig {
    Locale: Locale;
    Messages: Messages;
  }
}
