import pagesEn from "@kazusa/pages/messages/en.json";
import pagesEs from "@kazusa/pages/messages/es.json";
import pagesJa from "@kazusa/pages/messages/ja.json";
import pagesKo from "@kazusa/pages/messages/ko.json";
import pagesZhCN from "@kazusa/pages/messages/zh-CN.json";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import ja from "../../messages/ja.json";
import ko from "../../messages/ko.json";
import zhCN from "../../messages/zh-CN.json";
import type { Locale } from "./locales";

/**
 * Every message in English, the shared pages' under `pages`. The English files
 * are the lists others follow.
 */
const ENGLISH = { ...en, pages: pagesEn };

export type Messages = typeof ENGLISH;

interface MessageTree {
  readonly [key: string]: string | MessageTree;
}

const TRANSLATIONS: Record<Locale, MessageTree> = {
  en: ENGLISH,
  "zh-CN": { ...zhCN, pages: pagesZhCN },
  es: { ...es, pages: pagesEs },
  ja: { ...ja, pages: pagesJa },
  ko: { ...ko, pages: pagesKo },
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
  return translated(ENGLISH, TRANSLATIONS[locale]);
}

declare module "use-intl" {
  interface AppConfig {
    Locale: Locale;
    Messages: Messages;
  }
}
