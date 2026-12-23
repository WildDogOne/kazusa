import { readWorldPackage } from "./package.ts";

const LANGUAGES = new Intl.DisplayNames(["en"], { type: "language" });

/**
 * What characters speak (`kazusa.language`), by name: `zh-Hans` is "Simplified
 * Chinese".
 */
export function spokenByCharacters(
  dir: string = process.cwd(),
): string | undefined {
  const code = readWorldPackage(dir)?.kazusa.language;
  if (!code) return undefined;
  try {
    return LANGUAGES.of(code) ?? code;
  } catch {
    // Not a code: a creator wrote the language's name.
    return code;
  }
}
