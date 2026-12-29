import type { Permission } from "@kazusa/client";
import {
  AudioLinesIcon,
  BoxesIcon,
  ChartColumnIcon,
  CircleArrowUpIcon,
  GaugeIcon,
  HistoryIcon,
  MessagesSquareIcon,
  PaletteIcon,
  PlugIcon,
  GlobeIcon,
  Share2Icon,
  SlidersHorizontalIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import type { ComponentType } from "react";
import type { Messages } from "@/lib/i18n/messages";
import { AccessSettings } from "./access-settings";
import { AppearanceSettings } from "./appearance-settings";
import { ChatAppsSettings } from "./chat-apps-settings";
import { ConnectionSettings } from "./connection-settings";
import { ContextSettings } from "./context-settings";
import { GeneralSettings } from "./general-settings";
import { ModelSettings } from "./model-settings";
import { PublishingSettings } from "./publishing-settings";
import { SimulationSettings } from "./simulation-settings";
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
  /** Its description for someone invited, who finds less on it. */
  readonly invitedDescription?: "invited.chat-apps";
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
    id: "access",
    group: "world",
    icon: UsersIcon,
    requiresPermission: "manage",
    component: AccessSettings,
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
    id: "simulation",
    group: "world",
    icon: GaugeIcon,
    requiresPermission: "manage",
    component: SimulationSettings,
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
    invitedDescription: "invited.chat-apps",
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
    component: UpdateSettings,
  },
  {
    id: "publishing",
    group: "system",
    icon: Share2Icon,
    requiresPermission: "manage",
    component: PublishingSettings,
  },
];

export const DEFAULT_SETTINGS_TAB = "connection";

export function filterAllowedCategories(
  hasPermission: (permission: Permission) => boolean,
): SettingsCategoryItem[] {
  return SETTINGS_ITEMS.filter(
    (item) =>
      !item.requiresPermission || hasPermission(item.requiresPermission),
  );
}
