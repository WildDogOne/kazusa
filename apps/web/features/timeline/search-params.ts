import { TIMELINE_KINDS } from "@kazusa/client";
import {
  createParser,
  parseAsArrayOf,
  parseAsString,
  parseAsStringLiteral,
} from "nuqs/server";

// Retain existing ?tl.watch=1 bookmarks while exposing boolean state.
const watchParser = createParser({
  parse: (value) => value === "1",
  serialize: (value: boolean) => (value ? "1" : "0"),
}).withDefault(false);

export const timelineParsers = {
  "tl.actors": parseAsArrayOf(parseAsString).withDefault([]),
  "tl.kinds": parseAsArrayOf(parseAsStringLiteral(TIMELINE_KINDS)).withDefault(
    [],
  ),
  "tl.watch": watchParser,
};

export const timelineFilterParsers = {
  ...timelineParsers,
  "tl.q": parseAsString.withDefault(""),
};

/** Opens Timeline filtered to `actors`. */
export function timelinePatch(actors: readonly string[]): {
  view: "timeline";
  "tl.actors": string[];
  "tl.watch": null;
} {
  return {
    view: "timeline",
    "tl.actors": [...actors],
    "tl.watch": null,
  };
}
