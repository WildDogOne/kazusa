import type { Permission } from "@kazusa/client";
import {
  AudioLinesIcon,
  BoxesIcon,
  ChartColumnIcon,
  CircleArrowUpIcon,
  HistoryIcon,
  MessagesSquareIcon,
  PaletteIcon,
  PlugIcon,
  GlobeIcon,
  SlidersHorizontalIcon,
  type LucideIcon,
} from "lucide-react";
import type { ComponentType } from "react";
import type { Messages } from "@/lib/i18n/messages";
import { AppearanceSettings } from "./appearance-settings";
import { ChatAppsSettings } from "./chat-apps-settings";
import { ConnectionSettings } from "./connection-settings";
import { ContextSettings } from "./context-settings";
import { GeneralSettings } from "./general-settings";
import { ModelSettings } from "./model-settings";
import { StateSettings } from "./state-settings";
import { UpdateSettings } from "./update-settings";
import { UsageSettings } from "./usage-settings";
import { VoiceSettings } from "./voice-settings";

export type SettingsGroupId = "app" | "world" | "system";

/** One page of Settings, named by the `settings.tabs` messages. */
export interface SettingsCategoryItem {
  readonly id: keyof Messages["settings"]["tabs"];
  readonly group: SettingsGroupId;
  readonly icon: LucideIcon;
  readonly component: ComponentType;
  readonly requiresPermission?: Permission;
  readonly requiresMaintain?: boolean;
}

export const SETTINGS_GROUP_ORDER: readonly SettingsGroupId[] = [
  "app",
  "world",
  "system",
];

export const SETTINGS_ITEMS: readonly SettingsCategoryItem[] = [
  {
    id: "connection",
    group: "app",
    icon: PlugIcon,
    component: ConnectionSettings,
  },
  {
    id: "appearance",
    group: "app",
    icon: PaletteIcon,
    component: AppearanceSettings,
  },
  {
    id: "general",
    group: "world",
    icon: GlobeIcon,
    requiresPermission: "manage",
    component: GeneralSettings,
  },
  {
    id: "models",
    group: "world",
    icon: BoxesIcon,
    requiresPermission: "manage",
    component: ModelSettings,
  },
  {
    id: "voice",
    group: "world",
    icon: AudioLinesIcon,
    requiresPermission: "manage",
    component: VoiceSettings,
  },
  {
    id: "context",
    group: "world",
    icon: HistoryIcon,
    requiresPermission: "manage",
    component: ContextSettings,
  },
  {
    id: "states",
    group: "world",
    icon: SlidersHorizontalIcon,
    requiresPermission: "manage",
    component: StateSettings,
  },
  {
    id: "chat-apps",
    group: "world",
    icon: MessagesSquareIcon,
    requiresPermission: "play",
    component: ChatAppsSettings,
  },
  {
    id: "usage",
    group: "system",
    icon: ChartColumnIcon,
    requiresPermission: "manage",
    component: UsageSettings,
  },
  {
    id: "updates",
    group: "system",
    icon: CircleArrowUpIcon,
    requiresPermission: "manage",
    requiresMaintain: true,
    component: UpdateSettings,
  },
];

export const DEFAULT_SETTINGS_TAB = "connection";

export function filterAllowedCategories(
  hasPermission: (permission: Permission) => boolean,
  canMaintain: boolean,
): SettingsCategoryItem[] {
  return SETTINGS_ITEMS.filter(
    (item) =>
      (!item.requiresPermission || hasPermission(item.requiresPermission)) &&
      (!item.requiresMaintain || canMaintain),
  );
}
