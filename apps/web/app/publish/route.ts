import { PassThrough } from "node:stream";
import { WORLD_VERSION } from "../../../kazusa/plugins/kazusa/src/world/versions.ts";
import { requireMaintainer } from "../../lib/auth/access";
import type { PublishState } from "../../lib/publish/publish";
import { runScript } from "../../lib/run-script";

/**
 * The publish under way, how to stop it, the codes given to it, and how the
 * last one ended.
 */
let controller: AbortController | undefined;
let codes: PassThrough | undefined;
let progress: PublishState["publishing"] = null;
let last: PublishState["last"] = null;

/**
 * How publishing the world is going (`scripts/world.mjs publish`), or with
 * `?check=1` what it would send. The owner only, like `/update`.
 */
export async function GET(request: Request): Promise<Response> {
  const denied = requireMaintainer(request);
  if (denied) return denied;
  const { searchParams } = new URL(request.url);
  if (searchParams.has("check")) {
    const result = await runScript("world.mjs", ["publish-check"], 60_000);
    return result.ok
      ? Response.json(result.value)
      : Response.json({ error: result.error }, { status: 500 });
  }
  return Response.json({ publishing: progress, last } satisfies PublishState);
}

/**
 * Starts publishing, as `version` if its creator typed one, and on top of
 * `over` if it's a version the world is behind and they chose to go without.
 * With `current`, characters go with what they know now. Answers at once; `GET`
 * says how it's going.
 */
export async function POST(request: Request): Promise<Response> {
  const denied = requireMaintainer(request);
  if (denied) return denied;
  const {
    over = "",
    version = "",
    current: isCurrent,
  } = (await request.json().catch(() => ({}))) as {
    over?: unknown;
    version?: unknown;
    current?: unknown;
  };
  if (
    typeof over !== "string" ||
    !/^([0-9a-f]{40})?$/.test(over) ||
    typeof version !== "string" ||
    (version && !WORLD_VERSION.test(version))
  )
    return Response.json({ error: "That isn't a version." }, { status: 400 });
  if (controller)
    return Response.json(
      { error: "This world is being published already." },
      { status: 409 },
    );
  const current = new AbortController();
  controller = current;
  codes = new PassThrough();
  last = null;
  progress = { stage: "starting", percent: 0 };
  void runScript(
    "world.mjs",
    ["publish", version, over, isCurrent === true ? "current" : ""],
    0,
    (value) => {
      progress = value as PublishState["publishing"];
    },
    current.signal,
    codes,
  ).then((result) => {
    controller = undefined;
    codes = undefined;
    progress = null;
    if (current.signal.aborted) return;
    last = result.ok
      ? {
          ok: true,
          version: String(result.value.version),
          listed: result.value.listed === true,
          page: String(result.value.page),
        }
      : { ok: false, error: result.error, about: result.about };
  });
  return Response.json({ started: true }, { status: 202 });
}

/** The code the registry gave its creator. `GET` says whether it was right. */
export async function PUT(request: Request): Promise<Response> {
  const denied = requireMaintainer(request);
  if (denied) return denied;
  const { code } = (await request.json().catch(() => ({}))) as {
    code?: unknown;
  };
  if (typeof code !== "string" || !/^\w{1,20}$/.test(code))
    return Response.json({ error: "That isn't a code." }, { status: 400 });
  if (!codes || progress?.stage !== "confirming")
    return Response.json(
      { error: "Nothing is waiting for a code." },
      { status: 409 },
    );
  progress = { stage: "starting", percent: 0 };
  codes.write(`${code}\n`);
  return Response.json({});
}

/**
 * Stops it, or once it's over forgets how it ended. Not while the registry
 * takes it, since nobody could say then whether it's out.
 */
export function DELETE(request: Request): Response {
  const denied = requireMaintainer(request);
  if (denied) return denied;
  if (progress?.stage !== "checking") controller?.abort();
  last = null;
  return Response.json({});
}
