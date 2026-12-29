import { createReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { timingSafeEqual } from "node:crypto";
import {
  deploymentRole,
  hasPermission,
  KAZUSA_ROUTES,
  parseAuthMode,
  readPerson,
  RoleSchema,
  VIEWER_PERSON_HEADER,
  VIEWER_ROLE_HEADER,
  type Person,
  type Role,
} from "@kazusa/client";
import type {
  OpenClawConfig,
  OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import { prettifyError, ZodError } from "zod";
import { readJsonBodyWithLimit } from "openclaw/plugin-sdk/webhook-request-guards";

/**
 * Room for a whole text a person writes (a page, MEMORY.md): its length is
 * lint's to weigh in tokens, not a save's to refuse.
 */
export const TEXT_BODY_BYTES = 8_000_000;

export async function readJsonBody(
  req: IncomingMessage,
  maxBytes = 256_000,
): Promise<unknown> {
  const result = await readJsonBodyWithLimit(req, {
    maxBytes,
    timeoutMs: 10_000,
    destroyOnLimit: false,
  });
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

/** A request's whole body as bytes; a `RangeError` past `limit`. */
export async function readBytes(
  req: IncomingMessage,
  limit: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += piece.length;
    if (size > limit) throw new RangeError("too large");
    chunks.push(piece);
  }
  return Buffer.concat(chunks);
}

/**
 * A file into a response whose head is written. One closed early stops the read
 * and frees the file, which `.pipe` alone leaves open.
 */
export function sendFile(res: ServerResponse, file: string): Promise<void> {
  return pipeline(createReadStream(file), res);
}

export function sendJson(
  res: ServerResponse,
  status: number,
  data: unknown,
): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

export function resolveAuthToken(api: OpenClawPluginApi): string | undefined {
  const auth = (
    api.config as {
      gateway?: {
        auth?: {
          token?: string;
        };
      };
    }
  )?.gateway?.auth;
  if (typeof auth?.token === "string" && auth.token.trim().length > 0) {
    return auth.token.trim();
  }
  return process.env.OPENCLAW_GATEWAY_TOKEN?.trim() || undefined;
}

/** Server-to-server only: the Bearer header, never a URL a browser could leak. */
export function checkAuth(
  req: IncomingMessage,
  expectedToken?: string,
): boolean {
  if (!expectedToken) return false;
  const match = /^Bearer\s+(.+)$/i.exec(
    req.headers.authorization?.trim() ?? "",
  );
  if (!match) return false;
  const actual = Buffer.from(match[1]);
  const expected = Buffer.from(expectedToken);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Who a request is from, by the server's word and never the request's own: the
 * owner (the operator), someone they invited to play, or a visitor, who is
 * nobody.
 */
export type Viewer =
  | { readonly role: "owner" }
  | { readonly role: "collaborator"; readonly person: Person }
  | { readonly role: "visitor" };

/**
 * Whether a viewer only watches. Without `play` they are nobody in the world,
 * whoever others play: no chat is theirs.
 */
export function watchesOnly(
  viewer: Viewer,
): viewer is { readonly role: "visitor" } {
  return !hasPermission(viewer.role, "play");
}

/** For the owner alone: answered 403. */
export class OwnerOnlyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OwnerOnlyError";
  }
}

/**
 * The system agent talks only with the owner, so what it thinks and remembers
 * is only theirs to read.
 */
export function refuseSystemAgent(
  config: OpenClawConfig,
  viewer: Viewer,
  agentId: string | null | undefined,
): void {
  if (
    agentId &&
    agentId === config.agents?.defaults?.systemAgent?.agentId &&
    !hasPermission(viewer.role, "manage")
  )
    throw new OwnerOnlyError(
      "Only the owner can read the system agent's thoughts and memory.",
    );
}

export type RouteRegistrar = (
  path: string,
  method: "GET" | "POST",
  handler: (
    req: IncomingMessage,
    res: ServerResponse,
    viewer: Viewer,
  ) => Promise<void>,
) => void;

/** A collaborator is always someone: without a person, they are refused. */
function viewerOf(role: Role, header: unknown): Viewer | undefined {
  if (role !== "collaborator") return { role };
  const person = readPerson(header);
  return person && { role, person };
}

/** By name: OpenClaw can load the plugin more than once. */
const ERROR_STATUS: Readonly<Record<string, number>> = {
  OwnerOnlyError: 403,
  // Watching, there is nobody of theirs to act as: a conflict with how things
  // stand, not a bad request.
  WatchingError: 409,
};

/**
 * `gateway` routes are authenticated by the Gateway itself, which is what lets
 * a handler dispatch Gateway methods as its caller (`gateway-method-runtime`).
 */
export function createRouteRegistrar(
  api: OpenClawPluginApi,
  options?: { readonly auth?: "gateway" | "plugin" },
): RouteRegistrar {
  const auth = options?.auth ?? "plugin";
  const expectedToken = resolveAuthToken(api);
  const mode = parseAuthMode(process.env.KAZUSA_AUTH_MODE);
  return (path, method, handler): void => {
    const policy = KAZUSA_ROUTES.get(path);
    if (!policy || policy.method !== method) {
      throw new Error(
        `Missing Kazusa route policy for ${method} /kazusa/${path}.`,
      );
    }
    api.registerHttpRoute({
      path: `/kazusa/${path}`,
      auth,
      match: "exact",
      handler: async (req, res) => {
        // Gateway-auth routes already passed native authentication. A delegated
        // role additionally requires the private proxy's service credential.
        const delegated = req.headers[VIEWER_ROLE_HEADER];
        if (
          (auth === "plugin" || delegated !== undefined) &&
          !checkAuth(req, expectedToken)
        ) {
          sendJson(res, 401, {
            error: "Unauthorized: Invalid or missing gateway token.",
          });
          return true;
        }
        if (req.method !== method) {
          res.setHeader("Allow", method);
          sendJson(res, 405, { error: `Use ${method}.` });
          return true;
        }
        if (
          Array.isArray(delegated) ||
          (typeof delegated === "string" && delegated.includes(","))
        ) {
          sendJson(res, 401, {
            error: "Invalid or unsupported viewer identity.",
          });
          return true;
        }
        const effective =
          typeof delegated === "string"
            ? delegated.trim()
            : deploymentRole(mode);
        const parsed = RoleSchema.safeParse(effective);
        const viewer = parsed.success
          ? viewerOf(
              mode === "public" ? "visitor" : parsed.data,
              req.headers[VIEWER_PERSON_HEADER],
            )
          : undefined;
        if (!viewer) {
          sendJson(res, 401, {
            error: "Invalid or unsupported viewer identity.",
          });
          return true;
        }
        if (!hasPermission(viewer.role, policy.permission)) {
          sendJson(res, 403, {
            error: "Your access does not allow this action.",
          });
          return true;
        }
        try {
          // Resource-specific checks use this authenticated, mode-clamped viewer.
          await handler(req, res, viewer);
        } catch (error) {
          if (res.headersSent) res.end();
          else
            sendJson(
              res,
              ERROR_STATUS[error instanceof Error ? error.name : ""] ?? 400,
              {
                error:
                  error instanceof ZodError
                    ? prettifyError(error)
                    : error instanceof Error
                      ? error.message
                      : String(error),
              },
            );
        }
        return true;
      },
    });
  };
}
