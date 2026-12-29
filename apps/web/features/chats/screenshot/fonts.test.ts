import { describe, expect, it } from "vitest";
import { coversAny, familyNames, parseUnicodeRange } from "./fonts";

describe("parseUnicodeRange", () => {
  it("reads ranges, single points and wildcards", () => {
    expect(parseUnicodeRange("U+0000-00FF, U+0131, U+4??")).toEqual([
      [0x0, 0xff],
      [0x131, 0x131],
      [0x400, 0x4ff],
    ]);
  });
});

describe("coversAny", () => {
  const latin = "U+0000-00FF, U+0131, U+2000-206F";
  const points = (text: string) =>
    new Set(Array.from(text, (char) => char.codePointAt(0) ?? 0));

  it("keeps a face that draws one of the characters", () => {
    expect(coversAny(latin, points("W-Wahhhh!"))).toBe(true);
    expect(coversAny("U+3000-303F, U+3041-3096", points("おはよう"))).toBe(
      true,
    );
  });

  it("drops a face that draws none of them", () => {
    expect(coversAny("U+3000-303F, U+3041-3096", points("W-Wahhhh!"))).toBe(
      false,
    );
  });

  it("keeps a face with no range: it draws everything", () => {
    expect(coversAny("", points("x"))).toBe(true);
  });
});

describe("familyNames", () => {
  it("unquotes each name", () => {
    expect(
      familyNames(
        `"M PLUS Rounded 1c", "M PLUS Rounded 1c Fallback", sans-serif`,
      ),
    ).toEqual([
      "M PLUS Rounded 1c",
      "M PLUS Rounded 1c Fallback",
      "sans-serif",
    ]);
  });
});
