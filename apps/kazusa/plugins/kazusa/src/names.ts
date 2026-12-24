/**
 * Whether a line calls someone by name: their id, or its first part as people
 * call them (`momoi-saiba` is "Momoi"), as a whole word. The last letter may be
 * drawn out, as a name is when called: "Planaaa", "Momoiii".
 */
export function calledIn(agentId: string): RegExp {
  const escape = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stretched = (name: string) =>
    `${escape(name.slice(0, -1))}${escape(name.slice(-1))}+`;
  const first = agentId.split(/[-_]/)[0] ?? "";
  const names = [
    escape(agentId),
    ...(first.length >= 3 ? [stretched(first)] : []),
  ];
  return new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${names.join("|")})(?![\\p{L}\\p{N}])`,
    "iu",
  );
}
