/**
 * The category a `start_task` type means. Gemma writes near misses ("social"
 * for "socializing", "fun" for "having fun"); refused by the schema's enum, it
 * sent the same one again until OpenClaw stopped the turn (live), so the enum
 * is said in prose and the type read here instead. A word that names none of
 * them is the catch-all, when there is one, else the last category.
 */
export function categoryOf(
  type: unknown,
  categories: readonly string[],
): string {
  const fallback = categories.includes("miscellaneous")
    ? "miscellaneous"
    : (categories.at(-1) ?? "miscellaneous");
  if (typeof type !== "string") return fallback;
  const word = type.trim().toLowerCase();
  if (!word) return fallback;
  if (categories.includes(word)) return word;
  const stem = word.slice(0, 4);
  return (
    categories.find((category) => category.startsWith(word)) ??
    categories.find((category) => category.split(" ").includes(word)) ??
    categories.find(
      (category) => stem.length >= 3 && category.startsWith(stem),
    ) ??
    fallback
  );
}
