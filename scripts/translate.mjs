#!/usr/bin/env node
/**
 * Says what is left to translate of the app's own text (`npm run translate`):
 * messages with no translation, those whose English has changed since, and
 * translations that can't stand in for their English. Whoever adds the text
 * translates it, in the `<locale>.json` beside its English; then `--done`
 * records the English each translation was made from.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { IntlMessageFormat } from "intl-messageformat";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** The app's own messages, and those of the pages it shares. */
const FOLDERS = ["apps/web/messages", "packages/pages/messages"];
const SOURCE = "en";
/** The English each translation was made from, by locale and key. */
const RECORD = "translated.json";

/** `{ a: { b: "x" } }` as `{ "a.b": "x" }`. */
export function flatten(tree, prefix = "") {
  return Object.fromEntries(
    Object.entries(tree).flatMap(([key, value]) =>
      typeof value === "string"
        ? [[prefix + key, value]]
        : Object.entries(flatten(value, `${prefix}${key}.`)),
    ),
  );
}

export const hash = (text) =>
  createHash("sha256").update(text).digest("hex").slice(0, 8);

const LITERAL = 0;
const POUND = 7;
const TAG = 8;

/** The `{values}` and `<tags>` a message is given, in whatever order. */
function slots(elements, found = new Set()) {
  for (const element of elements) {
    if (element.type === LITERAL || element.type === POUND) continue;
    found.add(
      element.type === TAG ? `<${element.value}>` : `{${element.value}}`,
    );
    for (const option of Object.values(element.options ?? {}))
      slots(option.value, found);
    if (element.children) slots(element.children, found);
  }
  return found;
}

/** Why a translation can't stand in for its English, if it can't. */
export function problemWith(english, translation, locale) {
  if (!translation.trim()) return "is empty";
  let given;
  try {
    given = slots(new IntlMessageFormat(translation, locale).getAst());
  } catch (error) {
    return `can't be read: ${error.message}`;
  }
  const wanted = slots(new IntlMessageFormat(english, SOURCE).getAst());
  const odd = [...wanted.symmetricDifference(given)];
  return odd.length ? `differs in ${odd.join(", ")}` : undefined;
}

/** What is left to do in one language, a line each. */
export function leftIn({ english, translations, record, locale }) {
  const left = [];
  for (const [key, text] of Object.entries(english)) {
    const translation = translations[key];
    if (translation === undefined) {
      left.push(`${key}: not translated: ${JSON.stringify(text)}`);
      continue;
    }
    const problem = problemWith(text, translation, locale);
    if (problem) left.push(`${key}: ${problem}`);
    else if (record[key] !== hash(text))
      left.push(`${key}: its English is new: ${JSON.stringify(text)}`);
  }
  for (const key of Object.keys(translations))
    if (!(key in english)) left.push(`${key}: no longer in the English`);
  return left;
}

const read = (folder, file) =>
  JSON.parse(readFileSync(path.join(ROOT, folder, file), "utf8"));

/** Every language's messages, and what each was translated from. */
export function languages(folder) {
  if (!folder) return FOLDERS.flatMap((one) => languages(one));
  const english = flatten(read(folder, `${SOURCE}.json`));
  const records = read(folder, RECORD);
  return readdirSync(path.join(ROOT, folder))
    .filter((file) => ![`${SOURCE}.json`, RECORD].includes(file))
    .map((file) => {
      const locale = path.basename(file, ".json");
      return {
        file: `${folder}/${file}`,
        locale,
        english,
        translations: flatten(read(folder, file)),
        record: records[locale] ?? {},
      };
    });
}

function main() {
  const { values } = parseArgs({
    options: { done: { type: "boolean", default: false } },
  });
  if (values.done)
    for (const folder of FOLDERS) {
      const records = Object.fromEntries(
        languages(folder).map(({ locale, english, translations }) => [
          locale,
          Object.fromEntries(
            Object.keys(english)
              .filter((key) => key in translations)
              .map((key) => [key, hash(english[key])]),
          ),
        ]),
      );
      writeFileSync(
        path.join(ROOT, folder, RECORD),
        `${JSON.stringify(records, null, 2)}\n`,
      );
    }
  for (const language of languages()) {
    const left = leftIn(language);
    console.log(
      left.length
        ? `${language.file}: ${left.length} to do`
        : `${language.file}: all translated`,
    );
    for (const line of left) console.log(`  ${line}`);
    if (left.length) process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
