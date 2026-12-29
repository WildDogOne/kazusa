import type { VoiceModelOption, VoiceModelsResponse } from "@kazusa/client";
import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import {
  capabilities,
  heardOn,
  translateOptions,
  spokenLanguages,
  startCommand,
  switchWarning,
} from "./voice-settings";

const t = createTranslator({
  locale: "en",
  messages: en,
  namespace: "settingsPages.voice",
});

const formatWarning = (silent: number, total: number, name: string) =>
  t("switchWarning", { silent, total, name });

const spokenFormat = {
  one: (language: string) => t("spokenLanguages.one", { language }),
  few: (languages: string) => t("spokenLanguages.few", { languages }),
  many: (count: number) => t("spokenLanguages.many", { count }),
};

const heardFormat = {
  none: t("heardOn.none"),
  count: (covered: number, total: number) =>
    t("heardOn.count", { covered, total }),
};

const capabilityLabels = {
  presets: t("capabilities.presets"),
  clone: t("capabilities.clone"),
  describe: t("capabilities.describe"),
};

const option = (patch: Partial<VoiceModelOption> = {}): VoiceModelOption => ({
  ref: "openai/tts-1",
  provider: "openai",
  name: "tts-1",
  available: true,
  presets: true,
  clone: false,
  describe: false,
  ...patch,
});

const models = (
  voiced: Record<string, number>,
  withVoice: number,
): VoiceModelsResponse => ({ options: [], voiced, withVoice });

describe("switching voice models", () => {
  it("warns how many fall silent, since a voice belongs to one model", () => {
    const warning = switchWarning(
      models({ "openai/tts-1": 1 }, 4),
      option(),
      formatWarning,
    );
    expect(warning).toBe(
      "3 of 4 characters with a voice have none on tts-1 and go silent. Their voices are kept for switching back.",
    );
  });

  it("switches quietly when everyone is heard there, or nobody has a voice", () => {
    expect(
      switchWarning(models({ "openai/tts-1": 2 }, 2), option(), formatWarning),
    ).toBe(undefined);
    expect(switchWarning(models({}, 0), option(), formatWarning)).toBe(
      undefined,
    );
  });
});

describe("spokenLanguages", () => {
  it("names what the model says it speaks", () => {
    expect(
      spokenLanguages(option({ languages: ["ja"] }), "en", spokenFormat),
    ).toBe("Speaks Japanese only.");
    expect(
      spokenLanguages(
        option({ languages: ["ja", "en", "zh"] }),
        "en",
        spokenFormat,
      ),
    ).toBe("Speaks Japanese, English, and Chinese.");
    expect(spokenLanguages(option(), "en", spokenFormat)).toBe(undefined);
    expect(
      spokenLanguages(
        option({ languages: ["ja", "en", "zh", "ko", "fr", "de"] }),
        "en",
        spokenFormat,
      ),
    ).toBe("Speaks 6 languages.");
  });
});

describe("speech.cpp", () => {
  it("says how to start it again with the picked model where it runs", () => {
    expect(startCommand("irodori-tts-v5-mf", "http://127.0.0.1:8090")).toBe(
      "speech serve irodori-tts-v5-mf --port 8090",
    );
    expect(startCommand("drama-3", "http://192.168.1.5:8080")).toBe(
      "speech serve drama-3 --port 8080 --host 192.168.1.5",
    );
    expect(startCommand("drama-3")).toBe("speech serve drama-3");
  });
});

describe("heardOn", () => {
  it("says how many with a voice are heard on the model in force", () => {
    expect(heardOn(2, 3, heardFormat)).toBe(
      "2 of 3 characters with a voice are heard.",
    );
    expect(heardOn(0, 0, heardFormat)).toBe("No character has a voice yet.");
  });
});

describe("translateOptions", () => {
  it("offers the languages with a name, by name", () => {
    expect(translateOptions(["ja", "zzz", "en", "en"], "en")).toEqual([
      { value: "en", label: "English" },
      { value: "ja", label: "Japanese" },
    ]);
    expect(translateOptions([], "en").length).toBeGreaterThan(3);
  });
});

describe("capabilities", () => {
  it("says what a voice model takes as a voice", () => {
    expect(capabilities(option(), capabilityLabels)).toBe("Voices");
    expect(
      capabilities(
        option({ presets: false, clone: true, describe: true }),
        capabilityLabels,
      ),
    ).toBe("Clones · Designs");
    expect(capabilities(option({ presets: false }), capabilityLabels)).toBe(
      undefined,
    );
  });
});
