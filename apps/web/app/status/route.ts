import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  ClockStateSchema,
  MilestonesResponseSchema,
  VIEWER_ROLE_HEADER,
  type MilestonesResponse,
} from "@kazusa/client";
import { z } from "zod";
import { checkGatewayToken } from "../../lib/auth/owner-session";
import { setupProgress } from "../../lib/setup/progress";
import { setup } from "../../lib/setup/setup";

/** The Gateway gets this long to answer; a stuck one reads as not ready. */
const GATEWAY_TIMEOUT_MS = 3_000;

const WorldClockSchema = z.object({ clock: ClockStateSchema });

/** This copy's release, as the image was built with it (`Dockerfile`). */
async function version(): Promise<string | null> {
  try {
    const file = path.resolve(
      /* turbopackIgnore: true */ process.cwd(),
      "../../VERSION",
    );
    return (await readFile(file, "utf8")).trim() || null;
  } catch {
    return null;
  }
}

async function fromGateway<T>(route: string, schema: z.ZodType<T>) {
  const base = (
    process.env.KAZUSA_GATEWAY_URL ?? "http://127.0.0.1:18789"
  ).replace(/\/+$/, "");
  const token = process.env.OPENCLAW_GATEWAY_TOKEN?.trim() ?? "";
  const response = await fetch(`${base}/kazusa/${route}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      [VIEWER_ROLE_HEADER]: "owner",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${route}: ${response.status}`);
  return schema.parse(await response.json());
}

/**
 * Where this world is, for whoever hosts it: how far setup got, whether the
 * Gateway answers, the clock, and when the world first did things. Times, steps
 * and states only: nothing said in the world, and no names. For a server
 * outside the world holding its owner's token, so in every auth mode it asks
 * for that token, and anything else learns nothing.
 */
export async function GET(request: Request): Promise<Response> {
  const bearer = /^Bearer\s+(.+)$/i.exec(
    request.headers.get("authorization")?.trim() ?? "",
  )?.[1];
  if (!bearer || !checkGatewayToken(bearer))
    return Response.json(
      { error: "Unauthorized." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  const configured = setup.configured();
  const [progress, world, milestones, kazusa] = await Promise.all([
    setupProgress().read(),
    fromGateway("world", WorldClockSchema).catch(() => null),
    fromGateway<MilestonesResponse>(
      "milestones",
      MilestonesResponseSchema,
    ).catch(() => null),
    version(),
  ]);
  const ready = world !== null && milestones !== null;
  return Response.json(
    {
      version: kazusa,
      setup: {
        configured,
        step: configured ? null : progress.step,
        steps: progress.steps,
      },
      gateway: { ready },
      clock: ready
        ? { speed: world.clock.speed, held: world.clock.hold !== undefined }
        : null,
      milestones: ready ? milestones : null,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
