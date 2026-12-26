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

/** Greetings a name can follow when someone is called: "Hey Master!" */
const CALLS = "hey|oi|yo|hi|hello|morning|night|bye|thanks|thank you|sorry";
/** Endings Japanese names take when called: "Chinatsu-chan," */
const HONORIFIC = "-(?:san|chan|kun|senpai|sensei|sama|tan)";

/**
 * Whether a line calls out to someone by one of their names: the name opens a
 * sentence, follows a comma or a greeting, and is closed by punctuation or the
 * line's end — "Master, your pile's tall", "a trap, Master, don't", "Master?!",
 * "Hey Chinatsu-chan!". Talking about them doesn't ("Master's pile", "Here,
 * Master gets the neat one"); neither do actions or faces.
 */
export function callsOut(line: string, names: readonly string[]): boolean {
  const said = line.replace(/\*[^*]*\*|\[[^\]]*\]/gu, "\n");
  const escape = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wanted = names
    .map((name) => name.trim())
    .filter((name) => name.length >= 2)
    .map((name) => `${escape(name.slice(0, -1))}${escape(name.slice(-1))}+`);
  if (!wanted.length) return false;
  return new RegExp(
    `(?:^\\s*|[,;:.!?…~—–(]\\s*|(?<![\\p{L}\\p{N}])(?:${CALLS})\\s+)(?:${wanted.join("|")})(?:${HONORIFIC})?\\s*(?:[,;.!?…~—–)]|$)`,
    "imu",
  ).test(said);
}
