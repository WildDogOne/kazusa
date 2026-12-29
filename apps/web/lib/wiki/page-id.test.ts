import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import { WikiIdSchema } from "@kazusa/client";
import en from "@/messages/en.json";
import { idProblemCode, pageId } from "./page-id";

const tProblem = createTranslator({
  locale: "en",
  messages: en,
  namespace: "wiki.idProblem",
});

function problemMessage(
  id: string,
  taken: ReadonlySet<string>,
  options?: { character?: boolean },
): string | undefined {
  const code = idProblemCode(id, taken, options);
  if (!code) return undefined;
  return code.code === "tooLong"
    ? tProblem("tooLong", { max: code.max })
    : tProblem(code.code);
}

const none = new Set<string>();

describe("pageId", () => {
  it("spells Latin names as they read", () => {
    expect(pageId("Airi Kurimura", none, { separator: "-" })).toBe(
      "airi-kurimura",
    );
    expect(pageId("Ōta Hina's Café", none)).toBe("ota_hina_s_cafe");
  });
  it("gives names without Latin letters a stable hashed id", () => {
    const id = pageId("过热", none, { separator: "-", fallback: "character" });
    expect(id).toMatch(/^character-[0-9a-z]{6}$/);
    expect(
      pageId("过热", none, { separator: "-", fallback: "character" }),
    ).toBe(id);
    expect(
      pageId("過熱", none, { separator: "-", fallback: "character" }),
    ).not.toBe(id);
  });
  it("keeps the Latin part of a mixed name and marks what was dropped", () => {
    expect(pageId("过热the", none)).toMatch(/^the_[0-9a-z]{6}$/);
  });
  it("never repeats an id already taken", () => {
    expect(pageId("Archive", new Set(["archive", "archive_2"]))).toBe(
      "archive_3",
    );
  });
  it("always makes a valid id", () => {
    for (const name of ["过热the", "  ", "---", "Ü", "x".repeat(200), "🍰"])
      expect(WikiIdSchema.safeParse(pageId(name, none)).success).toBe(true);
  });
});

describe("idProblemCode", () => {
  it("asks for an id, a free one, in the id alphabet", () => {
    expect(problemMessage("", none)).toBe("Enter an id.");
    expect(problemMessage("airi", new Set(["airi"]))).toMatch(/already uses/);
    expect(problemMessage("Airi", none)).toMatch(/lowercase/);
    expect(problemMessage("airi-kurimura", none)).toBeUndefined();
  });

  it("keeps a character's id short enough for an agent", () => {
    const long = "a".repeat(65);
    expect(problemMessage(long, none)).toBeUndefined();
    expect(problemMessage(long, none, { character: true })).toMatch(/64/);
  });

  it("reports the 128-character limit on long page ids", () => {
    expect(problemMessage("a".repeat(128), none)).toBeUndefined();
    expect(problemMessage("a".repeat(129), none)).toMatch(/128/);
  });
});
