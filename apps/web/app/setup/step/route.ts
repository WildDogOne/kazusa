import { z } from "zod";
import { requireMaintainer } from "../../../lib/auth/access";
import { setupProgress } from "../../../lib/setup/progress";

const StepSchema = z.object({
  step: z.enum(["world", "cast", "play", "time", "keys"]),
});

/**
 * The setup guide moved to a step: kept, so whoever hosts the world can see
 * where a new owner waits (`/status`). The owner only, like `/setup`.
 */
export async function POST(request: Request): Promise<Response> {
  const denied = requireMaintainer(request);
  if (denied) return denied;
  const parsed = StepSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return Response.json({ error: "Which step?" }, { status: 400 });
  await setupProgress().reach(parsed.data.step);
  return Response.json({ ok: true });
}
