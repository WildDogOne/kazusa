import { z } from "zod";
import { WIKI_MAX_PICTURE_BYTES } from "./wiki-editor.ts";

export const RoleSchema = z.enum(["owner", "collaborator", "visitor"]);
export type Role = z.infer<typeof RoleSchema>;

export const PermissionSchema = z.enum(["observe", "play", "manage"]);
export type Permission = z.infer<typeof PermissionSchema>;

/** Viewer access is deliberately separate from world snapshots and player IDs. */
export const AccessSchema = z.object({
  role: RoleSchema,
  permissions: z.array(PermissionSchema),
  local: z.boolean().optional(),
  /** This server lets its owner sign in from elsewhere (`--public`). */
  signIn: z.boolean().optional(),
});
export type Access = z.infer<typeof AccessSchema>;

const PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  owner: ["observe", "play", "manage"],
  collaborator: ["observe", "play"],
  visitor: ["observe"],
};

export function accessForRole(
  role: Role,
  options?: { readonly local?: boolean },
): Access {
  return {
    role,
    permissions: [...PERMISSIONS[role]],
    ...(options?.local !== undefined ? { local: options.local } : {}),
  };
}

export function hasPermission(role: Role, permission: Permission): boolean {
  return PERMISSIONS[role].includes(permission);
}

/** Deployment authentication modes. Unknown modes must fail closed. */
export const AuthModeSchema = z.enum(["local", "public", "trusted-proxy"]);
export type AuthMode = z.infer<typeof AuthModeSchema>;

export function parseAuthMode(value: string | undefined): AuthMode {
  return AuthModeSchema.parse(value === undefined ? "local" : value);
}

export function deploymentRole(mode: AuthMode): "owner" | "visitor" {
  return mode === "local" ? "owner" : "visitor";
}

/**
 * Only the authenticated Next-to-Gateway hop or trusted wrapper may supply
 * these headers.
 */
export const VIEWER_ROLE_HEADER = "x-kazusa-role";
export const PROXY_SECRET_HEADER = "x-kazusa-proxy-secret";
export const WORLD_ID_HEADER = "x-kazusa-world-id";

export interface RoutePolicy {
  readonly method: "GET" | "POST";
  readonly permission: Permission;
  /** Whether the browser's Next proxy exposes this plugin route. */
  readonly proxy: boolean;
  /**
   * The body is a picture's bytes, at most this many, sent on with its own
   * `Content-Type`.
   */
  readonly upload?: number;
}

function policy(
  method: RoutePolicy["method"],
  permission: Permission,
  proxy = true,
): RoutePolicy {
  return { method, permission, proxy };
}

/** The most bytes a picture sent into a chat may have. */
export const SENT_PICTURE_MAX_BYTES = 10_000_000;

/**
 * The most bytes a world's cover or display picture may have: setup shows a
 * world's cover before it is downloaded, and skips a larger one.
 */
export const WORLD_MAX_PICTURE_BYTES = 1024 * 1024;

/** The types a world's cover or display picture may be: what setup can show. */
export const WORLD_PICTURE_TYPES = [
  "image/webp",
  "image/png",
  "image/jpeg",
  "image/avif",
] as const;

/** The most bytes a voice's recording may have: a minute of 48 kHz WAVE. */
export const VOICE_MAX_BYTES = 12_000_000;

const upload = (permission: Permission, maxBytes: number): RoutePolicy => ({
  ...policy("POST", permission),
  upload: maxBytes,
});

/** Every plugin HTTP route needs an explicit policy, including private routes. */
export const KAZUSA_ROUTES: ReadonlyMap<string, RoutePolicy> = new Map([
  ["world", policy("GET", "observe")],
  ["clock", policy("POST", "manage")],
  // When the world first did things: its owner's, like its usage.
  ["milestones", policy("GET", "manage")],
  ["characters", policy("GET", "observe")],
  ["character", policy("GET", "observe")],
  ["agents", policy("GET", "observe")],
  ["chats", policy("GET", "observe")],
  ["messages", policy("GET", "observe")],
  ["observe/chats", policy("GET", "observe")],
  ["observe/messages", policy("GET", "observe")],
  ["events", policy("GET", "observe")],
  ["send", policy("POST", "play")],
  ["sent-picture/upload", upload("play", SENT_PICTURE_MAX_BYTES)],
  ["sent-picture/send", policy("POST", "play")],
  ["sent-picture", policy("GET", "observe")],
  ["chats/manage", policy("POST", "play")],
  ["chats/settings", policy("POST", "manage")],
  ["chats/open", policy("POST", "play")],
  ["bridges", policy("GET", "manage")],
  ["bridges/token", policy("POST", "manage")],
  ["bridges/link", policy("POST", "manage")],
  ["bridges/account", policy("GET", "play")],
  ["bridges/account/code", policy("POST", "play")],
  ["bridges/account/unlink", policy("POST", "play")],
  ["typing", policy("POST", "play")],
  ["timeline", policy("GET", "observe")],
  ["desires", policy("GET", "observe")],
  ["stats", policy("GET", "observe")],
  ["stats/catalog", policy("POST", "manage")],
  ["stats/set", policy("POST", "manage")],
  ["places", policy("GET", "observe")],
  ["places/edit", policy("POST", "manage")],
  ["locations", policy("GET", "observe")],
  ["move", policy("POST", "play")],
  ["player", policy("POST", "play")],
  ["character/stage", policy("POST", "manage")],
  ["character/create", policy("POST", "manage")],
  ["character/delete", policy("POST", "manage")],
  ["avatar", policy("GET", "observe")],
  ["sticker", policy("GET", "observe")],
  ["portraits", policy("GET", "observe")],
  ["portrait", policy("GET", "observe")],
  ["backdrop", policy("GET", "observe")],
  // What the system agent knows of the person: hers, so the owner's.
  ["general", policy("GET", "manage")],
  ["general/save", policy("POST", "manage")],
  ["general/picture", policy("GET", "manage")],
  ["general/picture/upload", upload("manage", WORLD_MAX_PICTURE_BYTES)],
  ["general/picture/remove", policy("POST", "manage")],
  ["context/settings", policy("GET", "manage")],
  ["context/settings/save", policy("POST", "manage")],
  ["models", policy("GET", "manage")],
  ["model", policy("POST", "manage")],
  ["thinking", policy("POST", "manage")],
  ["models/decision", policy("GET", "manage")],
  ["models/decision/select", policy("POST", "manage")],
  ["models/night", policy("GET", "manage")],
  ["models/night/select", policy("POST", "manage")],
  ["models/embedding", policy("GET", "manage")],
  ["models/embedding/select", policy("POST", "manage")],
  ["models/picture", policy("GET", "manage")],
  ["models/picture/select", policy("POST", "manage")],
  ["models/voice", policy("GET", "manage")],
  ["models/voice/select", policy("POST", "manage")],
  ["voice", policy("GET", "manage")],
  ["voice/record", upload("manage", VOICE_MAX_BYTES)],
  ["voice/pick", policy("POST", "manage")],
  ["voice/describe", policy("POST", "manage")],
  ["voice/style", policy("POST", "manage")],
  ["voice/delete", policy("POST", "manage")],
  ["voice/settings", policy("GET", "manage")],
  ["voice/settings/save", policy("POST", "manage")],
  // Lines are spoken for whoever plays, never for visitors.
  ["voice/speak", policy("POST", "observe")],
  ["voice/cast", policy("GET", "observe")],
  ["providers", policy("GET", "manage")],
  ["providers/key", policy("POST", "manage")],
  ["providers/custom", policy("POST", "manage")],
  ["providers/custom/models", policy("POST", "manage")],
  ["providers/remove", policy("POST", "manage")],
  ["providers/pause", policy("POST", "manage")],
  ["brain/abort", policy("POST", "manage")],
  ["brain/trace", policy("GET", "observe")],
  ["usage", policy("GET", "manage")],
  ["wiki", policy("GET", "observe")],
  ["wiki/page", policy("GET", "observe")],
  ["wiki/lint", policy("GET", "observe")],
  ["wiki/source", policy("GET", "observe")],
  ["wiki/save", policy("POST", "manage")],
  ["wiki/delete", policy("POST", "manage")],
  ["memory/runs", policy("GET", "observe")],
  ["wiki/form", policy("GET", "manage")],
  // Who knows a page how well: shown on the page itself, to anyone reading it.
  ["wiki/reach", policy("GET", "observe")],
  ["wiki/form/save", policy("POST", "manage")],
  // Memory, looks and stickers: read like the rest of a character's wiki.
  ["wiki/character", policy("GET", "observe")],
  ["wiki/memory/save", policy("POST", "manage")],
  ["wiki/picture", upload("manage", WIKI_MAX_PICTURE_BYTES)],
  ["wiki/picture/remove", policy("POST", "manage")],
  ["wiki/stickers/save", policy("POST", "manage")],
  ["wiki/backdrops", policy("GET", "manage")],
  ["memory/consolidate", policy("POST", "manage", false)],
]);
