import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../../app/status/route";
import { setupProgress } from "./progress";

const world = vi.hoisted(() => ({ configured: false, env: "" }));

vi.mock("./setup", () => ({
  setup: {
    configured: () => world.configured,
    files: {
      get env() {
        return world.env;
      },
    },
  },
}));

const TOKEN = "owner-token-0123456789abcdef0123456789abcdef";

world.env = path.join(
  mkdtempSync(path.join(tmpdir(), "kazusa-status-")),
  ".state/.env",
);

const ask = (authorization?: string) =>
  GET(
    new Request("http://127.0.0.1:3000/status", {
      headers: authorization ? { Authorization: authorization } : {},
    }),
  );

/** A Gateway that answers each route with `answers[route]`, or not at all. */
function gateway(answers: Record<string, unknown>) {
  return vi.fn(async (url: string | URL, init?: RequestInit) => {
    const route = String(url).replace(/^.*\/kazusa\//, "");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer ${TOKEN}`,
    );
    if (!(route in answers)) throw new TypeError("fetch failed");
    return Response.json(answers[route]);
  });
}

beforeEach(() => {
  vi.stubEnv("OPENCLAW_GATEWAY_TOKEN", TOKEN);
  world.configured = false;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("GET /status", () => {
  it("tells nothing without the owner's token, in every mode", async () => {
    const fetch = gateway({});
    vi.stubGlobal("fetch", fetch);
    for (const mode of ["local", "public", "trusted-proxy"]) {
      vi.stubEnv("KAZUSA_AUTH_MODE", mode);
      for (const authorization of [
        undefined,
        "Bearer wrong",
        `Basic ${TOKEN}`,
        `Bearer ${TOKEN}x`,
      ]) {
        const response = await ask(authorization);
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: "Unauthorized." });
      }
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("tells nothing when the world has no token at all", async () => {
    vi.stubEnv("OPENCLAW_GATEWAY_TOKEN", "");
    expect((await ask("Bearer ")).status).toBe(401);
    expect((await ask("Bearer x")).status).toBe(401);
  });

  it("says where setup is while the Gateway isn't up", async () => {
    vi.stubGlobal("fetch", gateway({}));
    await setupProgress().reach("world", new Date("2026-12-20T10:00:00.000Z"));
    await setupProgress().reach("cast", new Date("2026-12-20T10:05:00.000Z"));

    const response = await ask(`Bearer ${TOKEN}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      version: null,
      setup: {
        configured: false,
        step: "cast",
        steps: {
          world: "2026-12-20T10:00:00.000Z",
          cast: "2026-12-20T10:05:00.000Z",
        },
      },
      gateway: { ready: false },
      clock: null,
      milestones: null,
    });
  });

  it("reads the clock and milestones from a running world", async () => {
    world.configured = true;
    const milestones = {
      welcome: "2026-12-20T10:10:00.000Z",
      firstPlay: null,
      firstTurn: null,
      firstOwnerMessage: null,
    };
    vi.stubGlobal(
      "fetch",
      gateway({
        world: {
          clock: {
            simTime: 1,
            speed: 0,
            updatedAt: 2,
            hold: { provider: "openrp", problem: "credit", at: 3 },
          },
          // What else the world says stays in the world.
          operator: { id: "user:someone", name: "Someone" },
        },
        milestones,
      }),
    );

    const body = (await (await ask(`bearer  ${TOKEN}`)).json()) as Record<
      string,
      unknown
    >;
    expect(body.setup).toMatchObject({ configured: true, step: null });
    expect(body.gateway).toEqual({ ready: true });
    expect(body.clock).toEqual({ speed: 0, held: true });
    expect(body.milestones).toEqual(milestones);
    expect(JSON.stringify(body)).not.toContain("Someone");
  });
});
