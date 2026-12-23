"use client";

import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { LOCALES, type Locale } from "@/lib/i18n/locales";
import { useSetLocale } from "@/lib/i18n/provider";
import {
  setPalette,
  setThemeMode,
  usePalettePreference,
  useThemeMode,
  type ThemeMode,
} from "@/lib/state/preferences-store";
import { PaletteSwatch } from "@/ui/palette-swatch";
import { PALETTES, type Palette } from "@/ui/palettes";
import { RadioList, RadioOption } from "@/ui/radio-list";
import { Segmented, SegmentedItem } from "@/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/ui/select";
import { SettingsPage, SettingsSection } from "@/ui/settings";

const MODES: readonly {
  readonly value: ThemeMode;
  readonly icon: typeof MonitorIcon;
}[] = [
  { value: "system", icon: MonitorIcon },
  { value: "light", icon: SunIcon },
  { value: "dark", icon: MoonIcon },
];

const LANGUAGES = (Object.keys(LOCALES) as Locale[]).map((value) => ({
  value,
  label: LOCALES[value],
}));

export function AppearanceSettings() {
  const t = useTranslations("appearance");
  const palettes = useTranslations("palettes");
  const locale = useLocale();
  const setLocale = useSetLocale();
  // Shown at once; the text follows when the server has drawn it.
  const [picked, setPicked] = useState(locale);
  const mode = useThemeMode();
  const palette = usePalettePreference();

  return (
    <SettingsPage title={t("title")} description={t("description")}>
      <SettingsSection
        title={t("language.title")}
        description={t("language.description")}
      >
        <Select<Locale>
          items={LANGUAGES}
          value={picked}
          onValueChange={(next) => {
            if (!next) return;
            setPicked(next);
            setLocale(next);
          }}
        >
          <SelectTrigger aria-label={t("language.title")} />
          <SelectContent>
            {LANGUAGES.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                <span lang={value}>{label}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsSection>

      <SettingsSection
        title={t("mode.title")}
        description={t("mode.description")}
      >
        <Segmented<ThemeMode>
          aria-label={t("mode.title")}
          value={mode}
          onValueChange={(next) => {
            if (next) setThemeMode(next);
          }}
          className="self-start"
        >
          {MODES.map((entry) => {
            const Icon = entry.icon;
            return (
              <SegmentedItem key={entry.value} value={entry.value}>
                <span className="inline-flex items-center gap-1.5">
                  <Icon aria-hidden className="size-3.5" />
                  {t(`mode.${entry.value}`)}
                </span>
              </SegmentedItem>
            );
          })}
        </Segmented>
      </SettingsSection>

      <SettingsSection
        title={t("palette.title")}
        description={t("palette.description")}
      >
        <div className="rounded-2xl bg-ui-ground p-3 inset-ring inset-ring-ui-line">
          <RadioList<Palette>
            label={t("palette.title")}
            value={palette}
            onValueChange={(next) => setPalette(next)}
          >
            {PALETTES.map((entry) => (
              <RadioOption
                key={entry.value}
                value={entry.value}
                label={palettes(`${entry.value}.label`)}
                hint={palettes(`${entry.value}.hint`)}
                leading={<PaletteSwatch palette={entry.value} size="lg" />}
              />
            ))}
          </RadioList>
        </div>
      </SettingsSection>
    </SettingsPage>
  );
}
