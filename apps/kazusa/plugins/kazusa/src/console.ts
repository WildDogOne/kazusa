import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { listAgentIds } from "openclaw/plugin-sdk/agent-scope-runtime";
import type {
  OpenClawConfig,
  OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import { WorldPackageSchema } from "@kazusa/client";
import { systemAgentOf } from "./characters/card.ts";
import { currentConfig } from "./current-config.ts";
import { isUser } from "./identity.ts";
import { WORLD_PACKAGE } from "./world/package.ts";

/**
 * The console: the world's system agent, OpenClaw's
 * `agents.defaults.systemAgent.agentId`. It is a brain of its own, outside the
 * world, with the admin tools, and it talks only with the operator, in one
 * chat. In that chat it wears a character of the cast, the one the world's
 * `package.json` names (`kazusa.systemAgent`), or nobody:
 *
 * - The chat's member is the character it wears, so their memories (recall,
 *   nights) hold what was said there, as they hold every chat of theirs.
 * - What reaches that character in that chat goes to the console's brain;
 *   everything else they hear goes to their own (`brainFor`).
 * - Its turns read and act as them (`speaksAs`), in that chat only.
 *
 * Wearing nobody, the console is its own member, and remembers only its chat.
 */
export interface SystemConsole {
  /** The console's own agent id, when the world has one. */
  readonly agent: () => string | undefined;
  /** The cast character it wears, or `undefined` for nobody. */
  readonly face: () => string | undefined;
  /** Who it is in its chat: the character it wears, or itself. */
  readonly member: () => string | undefined;
  /**
   * Whose memories and words an agent's turns are: the console's are its
   * member's.
   */
  readonly speaksAs: (agentId: string) => string;
  /** The brain a line reaching `member` in their ledger `sessionKey` goes to. */
  readonly brainFor: (member: string, sessionKey: string) => string;
  /** Whether these are the members of the console's chat. */
  readonly isChat: (members: readonly string[]) => boolean;
  /**
   * Whether only the operator may act in a chat with these members: the
   * console's agent is among them, or a person from outside the world.
   */
  readonly isOperators: (members: readonly string[]) => boolean;
}

/** The ids `brainFor`, `speaksAs` and `isChat` go by, read once per call. */
export interface ConsoleIds {
  readonly agent?: string;
  readonly member?: string;
}

/**
 * The brain a line reaching `member` goes to. The console's when `member` is
 * who the console is and the ledger is their direct chat with a person: a
 * person talks with nobody else, so that chat is the console's alone, and no
 * character's or guest's line can be in it.
 */
export function brainFor(
  ids: ConsoleIds,
  member: string,
  sessionKey: string,
): string {
  if (!ids.agent || member !== ids.member) return member;
  const match = /^agent:[^:]+:chat:direct:(.+)$/.exec(sessionKey);
  return match && isUser(match[1]) ? ids.agent : member;
}

export function speaksAs(ids: ConsoleIds, agentId: string): string {
  return ids.agent && agentId === ids.agent && ids.member
    ? ids.member
    : agentId;
}

export function isConsoleChat(
  ids: ConsoleIds,
  members: readonly string[],
): boolean {
  return (
    ids.member !== undefined &&
    members.length === 2 &&
    members.includes(ids.member) &&
    members.some(isUser)
  );
}

/** The world's cast: every configured agent but the console. */
export function castOf(config: OpenClawConfig): string[] {
  const console = systemAgentOf(config);
  return [...new Set(listAgentIds(config))].filter((id) => id !== console);
}

/**
 * `kazusa.systemAgent` in the world's `package.json`, kept until the file
 * changes: routing asks for every line.
 */
export function readFace(dir: string): string | undefined {
  const file = path.join(dir, WORLD_PACKAGE);
  let signature: string;
  try {
    const stat = statSync(file);
    signature = `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return undefined;
  }
  const kept = faces().get(file);
  if (kept?.signature === signature) return kept.face;
  let face: string | undefined;
  try {
    face =
      WorldPackageSchema.safeParse(JSON.parse(readFileSync(file, "utf8"))).data
        ?.kazusa.systemAgent ?? undefined;
  } catch {
    face = undefined;
  }
  faces().set(file, { signature, face });
  return face;
}

const KEPT = Symbol.for("kazusa.console.face");

/** One per process: OpenClaw can load the plugin more than once. */
function faces(): Map<string, { signature: string; face?: string }> {
  const scope = globalThis as {
    [KEPT]?: Map<string, { signature: string; face?: string }>;
  };
  return (scope[KEPT] ??= new Map<
    string,
    { signature: string; face?: string }
  >());
}

export function createConsole(
  api: OpenClawPluginApi,
  /** Where the world's `package.json` is; the Gateway's cwd, read each time. */
  worldDir?: string,
): SystemConsole {
  const getConfig = () => currentConfig(api);
  const ids = (): ConsoleIds => {
    const config = getConfig();
    const agent = systemAgentOf(config);
    if (!agent) return {};
    const named = readFace(worldDir ?? process.cwd());
    const face = named && castOf(config).includes(named) ? named : undefined;
    return { agent, member: face ?? agent };
  };
  return {
    agent: () => ids().agent,
    face: () => {
      const { agent, member } = ids();
      return member === agent ? undefined : member;
    },
    member: () => ids().member,
    speaksAs: (agentId) => speaksAs(ids(), agentId),
    brainFor: (member, sessionKey) => brainFor(ids(), member, sessionKey),
    isChat: (members) => isConsoleChat(ids(), members),
    isOperators: (members) => {
      const { agent } = ids();
      return members.some((id) => id === agent || isUser(id));
    },
  };
}
