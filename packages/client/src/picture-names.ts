/**
 * Splits `<prefix>-<rest>` when the name starts with a declared prefix (an
 * outfit, a place's state) and something follows it; otherwise the whole name
 * is the rest. A prefix may have dashes of its own (`school-uniform`): the
 * longest declared one that fits wins. `rest` keeps its dashes.
 */
export function splitPictureName(
  name: string,
  declared: { keys(): Iterable<string> },
): { readonly prefix?: string; readonly rest: string } {
  let prefix: string | undefined;
  for (const word of declared.keys())
    if (
      word &&
      name.startsWith(`${word}-`) &&
      name.length > word.length + 1 &&
      word.length > (prefix?.length ?? 0)
    )
      prefix = word;
  return prefix === undefined
    ? { rest: name }
    : { prefix, rest: name.slice(prefix.length + 1) };
}

/**
 * The first of these pictures that would become `word`'s if it were declared an
 * outfit, by its name alone: adding the outfit would move it there.
 */
export function takenByOutfit(
  word: string,
  outfits: Iterable<string>,
  names: Iterable<string>,
): string | undefined {
  const declared = new Set([...outfits, word]);
  for (const name of names)
    if (splitPictureName(name, declared).prefix === word) return name;
  return undefined;
}
