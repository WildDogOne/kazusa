import { z } from "zod";
import { accessError, resolveViewer } from "../../lib/auth/access";
import { spendOwnerCode } from "../../lib/auth/owner-code";
import {
  checkOwnerToken,
  clearedOwnerCookie,
  ownerCookie,
  signInRefused,
} from "../../lib/auth/owner-session";
import { guestCookie } from "../../lib/auth/world-access";
import { readSmallJson } from "../../lib/read-capped";

const SignInSchema = z.object({ code: z.string() });

/**
 * Lets this browser in by an access code: the owner's is the Gateway token, or
 * one their host made to use once (`owner-code`); anyone else's was made for
 * them (`world-access`).
 */
export async function POST(request: Request): Promise<Response> {
  const denied = signInRefused(request);
  if (denied) return denied;
  const body = await readSmallJson(request);
  if (body === null) return accessError(413, "That's too long.");
  const { data } = SignInSchema.safeParse(body);
  const issued =
    data &&
    (checkOwnerToken(data.code) ? Date.now() : spendOwnerCode(data.code));
  const cookie =
    data &&
    (issued !== undefined
      ? ownerCookie(request, issued)
      : guestCookie(request, data.code));
  if (!cookie) return accessError(401, "That access code doesn't work.");
  const headers = new Headers({ "Cache-Control": "no-store" });
  // The owner trying out someone's link stays the owner.
  if (issued !== undefined || !isOwner(request))
    headers.set("Set-Cookie", cookie);
  return new Response(null, { status: 204, headers });
}

function isOwner(request: Request): boolean {
  try {
    return resolveViewer(request).role === "owner";
  } catch {
    return false;
  }
}

/** Signs this browser out as the owner. Other signed-in devices stay. */
export function DELETE(request: Request): Response {
  return (
    signInRefused(request) ??
    new Response(null, {
      status: 204,
      headers: {
        "Set-Cookie": clearedOwnerCookie(request),
        "Cache-Control": "no-store",
      },
    })
  );
}
