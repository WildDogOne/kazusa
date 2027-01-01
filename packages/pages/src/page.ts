/** What the index and the links know of a page. */
export interface PageItem {
  readonly id: string;
  readonly kind: "concept" | "person" | "day" | "story";
  readonly name: string;
  /** Other names it goes by, so a search finds it by any of them. */
  readonly aliases: readonly string[];
  readonly summary: string;
  /** The place or group it is part of. */
  readonly parent?: string | undefined;
  /** On the map. */
  readonly place?: boolean | undefined;
  /** Something people are in. */
  readonly group?: boolean | undefined;
}

export interface PageSection {
  readonly title: string;
  readonly text: string;
  /** Who alone knows it, by id; empty when everyone close to the page does. */
  readonly knownBy: readonly string[];
}

/** A page's text, in the little Markdown `Prose` reads. */
export interface PageText {
  readonly name: string;
  readonly summary: string;
  readonly lead: string;
  readonly sections: readonly PageSection[];
  readonly history: readonly {
    readonly date: string;
    readonly text: string;
  }[];
}
