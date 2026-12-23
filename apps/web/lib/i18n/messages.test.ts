import { describe, expect, it } from "vitest";
import { localeFor } from "./locales";
import { translated } from "./messages";

describe("translated", () => {
  it("shows what has no translation yet in English", () => {
    expect(
      translated(
        {
          save: "Save",
          tabs: { chats: "Chats", wiki: "Wiki" },
          new: { a: "A" },
        },
        { save: "保存", tabs: { chats: "聊天" }, gone: "旧" },
      ),
    ).toEqual({
      save: "保存",
      tabs: { chats: "聊天", wiki: "Wiki" },
      new: { a: "A" },
    });
  });
});

describe("localeFor", () => {
  it("keeps the language picked, whatever the browser asks for", () => {
    expect(localeFor("ja", "es-ES,es;q=0.9")).toBe("ja");
    expect(localeFor("en", "zh-CN,zh;q=0.9")).toBe("en");
  });

  it("follows the browser until one is picked: the first it asks for that the app has", () => {
    expect(localeFor(undefined, "zh-CN,zh;q=0.9,en;q=0.8")).toBe("zh-CN");
    expect(localeFor(undefined, "es-MX")).toBe("es");
    expect(localeFor(undefined, "zh-TW")).toBe("zh-CN");
    expect(localeFor(undefined, "fr-FR,fr;q=0.9,ko;q=0.8,en;q=0.7")).toBe("ko");
    expect(localeFor(undefined, "en;q=0.5,ja;q=0.9")).toBe("ja");
    expect(localeFor(undefined, "ja;q=0,en")).toBe("en");
  });

  it("falls back to English", () => {
    expect(localeFor(undefined)).toBe("en");
    expect(localeFor("toString", "fr,*;q=0.5")).toBe("en");
  });
});
