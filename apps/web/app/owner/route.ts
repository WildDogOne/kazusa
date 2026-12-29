import { z } from "zod";
import { accessError } from "../../lib/auth/access";
import {
  checkOwnerToken,
  ownerCookie,
  signInRefused,
} from "../../lib/auth/owner-session";
import { readSmallJson } from "../../lib/read-capped";

const TokenSchema = z.object({ token: z.string() });

/**
 * How a host's own server signs in to a world it runs, to read its name and
 * pictures: Kazusa Cloud calls this on worlds of every version, so its address
 * and shape stay. People enter through `/sign-in`.
 */
export async function POST(request: Request): Promise<Response> {
  const denied = signInRefused(request);
  if (denied) return denied;
  const { data } = TokenSchema.safeParse(await readSmallJson(request));
  if (!data || !checkOwnerToken(data.token))
    return accessError(401, "That isn't this server's token.");
  return new Response(null, {
    status: 204,
    headers: {
      "Set-Cookie": ownerCookie(request),
      "Cache-Control": "no-store",
    },
  });
}
