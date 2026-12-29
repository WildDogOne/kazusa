import { readFileSync } from "node:fs";
import path from "node:path";
import {
  invitedId,
  WORLD_ACCESS_FILE,
  WorldAccessSchema,
} from "@kazusa/client";

/**
 * Whether the world's owner lets this person (`user:invited-…`) play, by the
 * list the app keeps in the world (`apps/web/lib/auth/world-access.ts`). Nobody
 * when it can't be read.
 */
export function mayPlay(world: string, person: string): boolean {
  try {
    const { members } = WorldAccessSchema.parse(
      JSON.parse(readFileSync(path.join(world, WORLD_ACCESS_FILE), "utf8")),
    );
    return members.some(
      ({ id, role }) => role === "play" && invitedId(id) === person,
    );
  } catch {
    return false;
  }
}
