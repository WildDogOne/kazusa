import type { WikiReachResponse } from "@kazusa/client";
import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import { exclusiveReadersOf, readersOf, readerWords, reads } from "./layers";

const person = (id: string) => ({ id, name: id });
const reach: WikiReachResponse = {
  well: [person("hina")],
  knows: [person("ako"), person("iori")],
  heard: [person("aru")],
  none: 4,
  members: [],
};

describe("who reads a layer", () => {
  it("reaches as deep as someone knows the page, and no deeper", () => {
    expect(reads("none", "summary")).toBe(false);
    expect(reads("heard of", "summary")).toBe(true);
    expect(reads("heard of", "opening")).toBe(false);
    expect(reads("familiar", "opening")).toBe(true);
    expect(reads("familiar", "close")).toBe(false);
    expect(reads("intimate", "close")).toBe(true);
  });

  it("keeps a page's inner voice for its subject alone", () => {
    expect(reads("intimate", "self")).toBe(false);
    expect(reads("intimate", "self", true)).toBe(true);
  });

  it("counts everyone who reaches a layer, the closer ones included", () => {
    expect(readersOf("summary", reach).map((p) => p.id)).toEqual([
      "hina",
      "ako",
      "iori",
      "aru",
    ]);
    expect(readersOf("opening", reach)).toHaveLength(3);
    expect(readersOf("close", reach)).toHaveLength(1);
    expect(readersOf("self", reach)).toHaveLength(0);
  });

  it("lists only readers whose deepest level is that layer", () => {
    expect(exclusiveReadersOf("summary", reach).map((p) => p.id)).toEqual([
      "aru",
    ]);
    expect(exclusiveReadersOf("opening", reach).map((p) => p.id)).toEqual([
      "ako",
      "iori",
    ]);
    expect(exclusiveReadersOf("close", reach).map((p) => p.id)).toEqual([
      "hina",
    ]);
    expect(exclusiveReadersOf("self", reach)).toEqual([]);
  });

  it("says the count concisely", () => {
    const tReaders = createTranslator({
      locale: "en",
      messages: en,
      namespace: "wiki.layers.readers",
    });
    const labels = {
      onlySubject: (subject: string) => `Only ${subject}`,
      none: tReaders("none"),
      count: (count: number) => tReaders("count", { count }),
    };
    expect(readerWords("summary", 4, "Hina", labels)).toBe("4 readers");
    expect(readerWords("summary", 1, "Gehenna", labels)).toBe("1 reader");
    expect(readerWords("opening", 0, "Hina", labels)).toBe("No readers");
    expect(readerWords("close", 3, "Hina", labels)).toBe("3 readers");
    expect(readerWords("self", 0, "Hina", labels)).toBe("Only Hina");
  });
});
