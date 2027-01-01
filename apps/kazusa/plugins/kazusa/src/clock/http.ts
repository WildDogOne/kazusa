import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import {
  ClockActionPayloadSchema,
  VisitorNoteSchema,
  type Capability,
  type ClockResponse,
  type ClockState,
  type Domain,
  type WorldMeta,
  type WorldResponse,
  hasPermission,
} from "@kazusa/client";
import type { Clock } from "./clock.ts";
import { availableUpdate, worldCredit } from "../world/package.ts";
import {
  createRouteRegistrar,
  readJsonBody,
  sendJson,
  watchesOnly,
} from "../http/helpers.ts";
import { operatorOf } from "../identity.ts";
import type { Players } from "../player.ts";
import { z } from "zod";

const WorldConfigSchema = z.object({
  title: z.string().optional(),
  summary: z.string().optional(),
  accent: z.string().optional(),
  visitorNote: VisitorNoteSchema.optional().catch(undefined),
});

/** How `config.world` names the world; a malformed note is left out, not fatal. */
export function worldConfigOf(
  config: unknown,
): z.infer<typeof WorldConfigSchema> {
  const parsed = WorldConfigSchema.safeParse(config ?? {});
  return parsed.success ? parsed.data : {};
}

/** Domains every Kazusa world serves; others depend on the world's data. */
export const DEFAULT_CAPABILITIES: Readonly<
  Partial<Record<Domain, Capability>>
> = {
  clock: "live",
  chats: "live",
  observe: "live",
  characters: "live",
  status: "live",
  timeline: "live",
  desires: "live",
  stats: "live",
  stage: "live",
  models: "live",
  context: "live",
  simulation: "live",
  general: "live",
  wiki: "live",
  brain: "live",
  usage: "live",
  scene: "live",
};

export function toClockState(clock: Clock): ClockState {
  const snapshot = clock.now();
  return {
    simTime: snapshot.simTime,
    speed: snapshot.speed,
    updatedAt: Date.now(),
    ...(snapshot.hold ? { hold: snapshot.hold } : {}),
  };
}

export function registerClockHttp(
  api: OpenClawPluginApi,
  clock: Clock,
  options?: {
    readonly getCapabilities?: () => Partial<Record<Domain, Capability>>;
    readonly getWorldMeta?: () => Promise<WorldMeta> | WorldMeta;
    /** Where the world's `package.json` is: the Gateway's working directory. */
    readonly worldDir?: string;
    /** Everyone who plays, and whom; else nobody's played. */
    readonly players?: Players;
    /** The kinds of activity this world has. */
    readonly activities?: () => string[];
    /** The system agent: who it is in its chat, and its own agent. */
    readonly console?: () => WorldMeta["console"];
    /** Someone set the clock running from the client: pressed play. */
    readonly onPlay?: () => Promise<void>;
  },
): void {
  const operator = options?.players?.operator ?? operatorOf(api);
  const route = createRouteRegistrar(api);

  route("world", "GET", async (_req, res, viewer) => {
    await clock.init();
    const clockState = toClockState(clock);
    const named = worldConfigOf(api.pluginConfig?.world);
    // Read on each request, so editing the file needs no restart.
    const credit = worldCredit(options?.worldDir ?? process.cwd());
    const worldMeta: WorldMeta = options?.getWorldMeta
      ? await options.getWorldMeta()
      : {
          title: named.title ?? credit?.name ?? "Kazusa",
          summary: named.summary ?? "Kazusa multi-agent roleplay society",
          accent: named.accent,
          visitorNote: named.visitorNote,
          package: credit,
          update: availableUpdate(options?.worldDir ?? process.cwd()),
          activities: options?.activities?.(),
        };

    const capabilities: Partial<Record<Domain, Capability>> =
      options?.getCapabilities
        ? options.getCapabilities()
        : DEFAULT_CAPABILITIES;

    const console = options?.console?.();
    const player = watchesOnly(viewer)
      ? undefined
      : options?.players?.of(viewer);
    // Why the world paused itself is for whoever manages its providers.
    if (!hasPermission(viewer.role, "manage")) delete clockState.hold;
    sendJson(res, 200, {
      operator: player?.person ?? operator,
      player: (await player?.playing()) ?? null,
      // Who plays whom is for those who play.
      ...(player ? { players: (await options?.players?.all()) ?? [] } : {}),
      serverNow: Date.now(),
      clock: clockState,
      capabilities,
      world: {
        ...worldMeta,
        ...(console && viewer.role === "owner" ? { console } : {}),
        // Nobody plays who the console wears.
        ...(player && console && console.member !== console.agent
          ? { consoleFace: console.member }
          : {}),
      },
    } satisfies WorldResponse);
  });

  route("clock", "POST", async (req, res) => {
    await clock.init();
    const body = ClockActionPayloadSchema.parse(await readJsonBody(req));
    if (body.action === "set_speed") {
      await clock.setSpeed(body.speed);
      if (body.speed > 0) await options?.onPlay?.();
    } else if (body.action === "advance") {
      await clock.advance(body.minutes);
    }
    sendJson(res, 200, {
      clock: toClockState(clock),
    } satisfies ClockResponse);
  });
}
