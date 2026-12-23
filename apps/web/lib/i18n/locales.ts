/** The languages the app's own text comes in, each named in itself. */
export const LOCALES = {
  en: "English",
  "zh-CN": "简体中文",
  es: "Español",
  ja: "日本語",
  ko: "한국어",
} as const;

export type Locale = keyof typeof LOCALES;

/** What the app is written in, and what untranslated text shows in. */
export const SOURCE_LOCALE: Locale = "en";

/** The language picked, in a cookie: the server draws the first page with it. */
export const LOCALE_COOKIE = "kazusa-locale";

const languageOf = (tag: string): string =>
  tag.trim().toLowerCase().split("-")[0];

/** The app's language nearest to `tag`: `es-MX` reads `es`, `zh-TW` `zh-CN`. */
function nearest(tag: string): Locale | undefined {
  return (Object.keys(LOCALES) as Locale[]).find(
    (locale) => languageOf(locale) === languageOf(tag),
  );
}

/**
 * The language to show: the one `picked` in this browser, else the first the
 * browser asks for (`Accept-Language`) that the app has, else English.
 */
export function localeFor(
  picked: string | undefined,
  accepted?: string | null,
): Locale {
  if (picked !== undefined && Object.hasOwn(LOCALES, picked))
    return picked as Locale;
  const asked = (accepted ?? "")
    .split(",")
    .map((entry) => {
      const [tag, ...params] = entry.split(";");
      const weight = params.find((param) => param.trim().startsWith("q="));
      return { tag, weight: weight ? Number(weight.trim().slice(2)) : 1 };
    })
    .filter(({ weight }) => weight > 0)
    .sort((a, b) => b.weight - a.weight);
  for (const { tag } of asked) {
    const locale = nearest(tag);
    if (locale) return locale;
  }
  return SOURCE_LOCALE;
}
