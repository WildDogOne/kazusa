import {
  VIEWER_PERSON_HEADER,
  VIEWER_ROLE_HEADER,
  writePerson,
  type Member,
  type WorldAccess,
} from "@kazusa/client";
import { accessError, requireMaintainer } from "../../lib/auth/access";
import { recheckStreams } from "../../lib/auth/open-streams";
import {
  AccessChangeSchema,
  changeAccess,
  personOf,
  readWorldAccess,
  type AccessChange,
} from "../../lib/auth/world-access";
import { readSmallJson } from "../../lib/read-capped";

const GATEWAY_TIMEOUT_MS = 3_000;

const answer = (access: WorldAccess): Response =>
  Response.json(access, { headers: { "Cache-Control": "no-store" } });

/** Who may enter this world, access codes included: only its owner's to see. */
export function GET(request: Request): Response {
  return requireMaintainer(request) ?? answer(readWorldAccess());
}

export async function POST(request: Request): Promise<Response> {
  const denied = requireMaintainer(request);
  if (denied) return denied;
  const { data } = AccessChangeSchema.safeParse(await readSmallJson(request));
  if (!data) return accessError(400, "That change isn't valid.");
  try {
    return answer(await apply(data));
  } catch (error) {
    console.error("access not changed", error);
    return accessError(500, "The access settings couldn't be saved.");
  }
}

async function apply(change: AccessChange): Promise<WorldAccess> {
  const before = readWorldAccess().members;
  const access = changeAccess(change);
  recheckStreams();
  const players = new Set(
    access.members.filter(({ role }) => role === "play").map(({ id }) => id),
  );
  await Promise.all(
    before
      .filter(({ id, role }) => role === "play" && !players.has(id))
      .map(stopPlaying),
  );
  return access;
}

/**
 * Hands back the character they played. A Gateway that doesn't answer does it
 * by itself once they have been away a while (`stage/absence.ts`).
 */
async function stopPlaying(member: Member): Promise<void> {
  const base = (
    process.env.KAZUSA_GATEWAY_URL ?? "http://127.0.0.1:18789"
  ).replace(/\/+$/, "");
  await fetch(`${base}/kazusa/player`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENCLAW_GATEWAY_TOKEN?.trim() ?? ""}`,
      "Content-Type": "application/json",
      [VIEWER_ROLE_HEADER]: "collaborator",
      [VIEWER_PERSON_HEADER]: writePerson(personOf(member)),
    },
    body: JSON.stringify({ characterId: null }),
    signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
  }).catch(() => undefined);
}
