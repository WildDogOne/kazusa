import { readdirSync } from "node:fs";
import path from "node:path";
import { KAZUSA_ROUTES } from "@kazusa/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Were a route to forget its guard, nothing real may run here.
vi.mock("../setup/setup", async () => {
  const { z } = await import("zod");
  return {
    SetupRequestSchema: z.object({}),
    setup: { files: { env: "/nowhere/.env" }, configured: () => true },
  };
});
vi.mock("../setup/reveal", () => ({ revealCommand: vi.fn() }));
vi.mock("../update/run", () => ({ runUpdater: vi.fn() }));

const APP = path.resolve(import.meta.dirname, "../../app");
const ORIGIN = "https://kazusa.example";
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;

type Handler = (
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) => Response | Promise<Response>;

/**
 * What a stranger may ask of a private world: to enter a code, or sign out. Add
 * a route here only if anyone at all should reach it. `owner` is the host's.
 */
const OPEN: Readonly<Record<string, number>> = {
  "POST sign-in": 401,
  "DELETE sign-in": 204,
  "POST owner": 401,
};

const upstream = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("KAZUSA_AUTH_MODE", "public");
  vi.stubEnv("KAZUSA_OWNER_SIGN_IN", "1");
  vi.stubEnv("OPENCLAW_GATEWAY_TOKEN", "a".repeat(64));
  vi.stubEnv("KAZUSA_WORLD_DIR", "/nowhere");
  vi.stubGlobal("fetch", upstream);
  upstream.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("a private world", () => {
  it("answers a stranger on no route but the ones that let people in", async () => {
    const routes = readdirSync(APP, { recursive: true, encoding: "utf8" })
      .filter((file) => path.basename(file) === "route.ts")
      .map((file) => path.dirname(file).split(path.sep).join("/"));
    expect(routes.length).toBeGreaterThan(10);
    const answers: Record<string, number> = {};
    for (const route of routes) {
      const handlers = (await import(
        /* @vite-ignore */ path.join(APP, route, "route.ts")
      )) as Partial<Record<string, Handler>>;
      const paths =
        route === "kazusa/[...path]"
          ? ["access", ...KAZUSA_ROUTES.keys(), "made-up"].map(
              (name) => `kazusa/${name}`,
            )
          : [route];
      for (const method of METHODS)
        for (const at of handlers[method] ? paths : []) {
          const response = await handlers[method]!(
            new Request(`${ORIGIN}/${at}`, {
              method,
              headers: {
                Origin: ORIGIN,
                Host: "kazusa.example",
                "x-kazusa-role": "owner",
                "x-kazusa-player": "forged",
                "x-forwarded-for": "127.0.0.1",
              },
              ...(method === "GET" || method === "HEAD" ? {} : { body: "{}" }),
            }),
            {
              params: Promise.resolve({
                path: at.split("/").slice(1),
              }),
            },
          );
          answers[`${method} ${at}`] = response.status;
        }
    }
    const reached = Object.fromEntries(
      Object.entries(answers).filter(([, status]) => status !== 401),
    );
    const open = Object.fromEntries(
      Object.entries(OPEN).filter(([, status]) => status !== 401),
    );
    expect(reached).toEqual(open);
    expect(upstream).not.toHaveBeenCalled();
  });
});
