import type { Knowledge, WikiReachResponse } from "@kazusa/client";
import { LAYERS, type Layer } from "@kazusa/pages";

/** The furthest layer each depth of knowing reaches. */
const DEEPEST: Readonly<Record<Knowledge["depth"], number>> = {
  none: -1,
  "heard of": 0,
  familiar: 1,
  intimate: 2,
};

/**
 * Whether someone who knows a page this well reads a layer. Only its subject
 * reads the last one, whatever their depth.
 */
export function reads(
  depth: Knowledge["depth"],
  layer: Layer,
  isSubject = false,
): boolean {
  if (layer === "self") return isSubject;
  return LAYERS.indexOf(layer) <= DEEPEST[depth];
}

/** Who in the cast reads a layer, as the page now stands. */
export function readersOf(
  layer: Layer,
  reach: WikiReachResponse,
): WikiReachResponse["well"] {
  switch (layer) {
    case "summary":
      return [...reach.well, ...reach.knows, ...reach.heard];
    case "opening":
      return [...reach.well, ...reach.knows];
    case "close":
      return reach.well;
    case "self":
      return [];
  }
}

/**
 * Readers whose deepest level is `layer`, so higher-level readers aren't
 * repeated.
 */
export function exclusiveReadersOf(
  layer: Layer,
  reach: WikiReachResponse,
): WikiReachResponse["well"] {
  switch (layer) {
    case "summary":
      return reach.heard;
    case "opening":
      return reach.knows;
    case "close":
      return reach.well;
    case "self":
      return [];
  }
}

export interface ReaderWordsLabels {
  readonly onlySubject: (subject: string) => string;
  readonly none: string;
  readonly count: (count: number) => string;
}

/** How a layer's readers are counted, in words. */
export function readerWords(
  layer: Layer,
  count: number,
  subject: string,
  labels: ReaderWordsLabels,
): string {
  if (layer === "self") return labels.onlySubject(subject);
  if (count === 0) return labels.none;
  return labels.count(count);
}
