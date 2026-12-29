import { accessError } from "../../../lib/auth/access";
import { createOwnerCode } from "../../../lib/auth/owner-code";
import {
  ownerSessionIssued,
  signInRefused,
} from "../../../lib/auth/owner-session";

/**
 * A code that signs the owner in once, within a minute (`owner-code`), for
 * whoever hosts this world to open it with: `/#code=<code>`. Its server signs
 * in at `/owner` first, so the Gateway token is never in a browser's address.
 */
export function POST(request: Request): Response {
  const denied = signInRefused(request);
  if (denied) return denied;
  const issued = ownerSessionIssued(request.headers.get("cookie"));
  if (issued === undefined)
    return accessError(401, "Only the owner may ask for a code.");
  // A browser names the page behind every POST. No page may read a code: it
  // would take the owner's session out of a cookie that none can read.
  if (request.headers.has("origin"))
    return accessError(403, "Only a server may ask for a code.");
  return Response.json(
    { code: createOwnerCode(issued) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
