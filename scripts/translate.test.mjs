import { describe, expect, it } from "vitest";
import { flatten, hash, languages, leftIn, problemWith } from "./translate.mjs";

describe("flatten", () => {
  it("names each message by its path", () => {
    expect(flatten({ a: { b: "x", c: { d: "y" } }, e: "z" })).toEqual({
      "a.b": "x",
      "a.c.d": "y",
      e: "z",
    });
  });
});

describe("problemWith", () => {
  it("takes a translation that uses the same values, in any order", () => {
    expect(
      problemWith(
        "{who} in <b>{place}</b>",
        "<b>{place}</b>里的{who}",
        "zh-CN",
      ),
    ).toBe(undefined);
    expect(
      problemWith(
        "{count, plural, one {# chat} other {# chats}}",
        "{count, plural, other {# 个聊天}}",
        "zh-CN",
      ),
    ).toBe(undefined);
  });

  it("refuses one that is empty, broken, or drops or invents a value", () => {
    expect(problemWith("Save", " ", "zh-CN")).toBe("is empty");
    expect(problemWith("{name} left", "离开了", "zh-CN")).toBe(
      "differs in {name}",
    );
    expect(problemWith("Left", "{name}离开了", "zh-CN")).toBe(
      "differs in {name}",
    );
    expect(problemWith("{name} left", "<name>离开了</name>", "zh-CN")).toBe(
      "differs in {name}, <name>",
    );
    expect(problemWith("{name} left", "{name", "zh-CN")).toContain(
      "can't be read",
    );
  });
});

describe("leftIn", () => {
  const english = { save: "Save", open: "Open it" };
  const record = { save: hash("Save"), open: hash("Open") };

  it("lists what is missing, made from older English, or no longer there", () => {
    expect(
      leftIn({
        english: { ...english, close: "Close" },
        translations: { save: "保存", open: "打开", gone: "旧" },
        record,
        locale: "zh-CN",
      }),
    ).toEqual([
      'open: its English is new: "Open it"',
      'close: not translated: "Close"',
      "gone: no longer in the English",
    ]);
  });
});

describe("the app's messages", () => {
  it.each(languages())("are all translated into $locale", (language) => {
    // Something here? `npm run translate` says what to do.
    expect(leftIn(language)).toEqual([]);
  });
});
