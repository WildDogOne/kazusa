import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerMessagingHttp } from "./http.ts";
import type { Messaging } from "./messaging.ts";

type Route = Parameters<OpenClawPluginApi["registerHttpRoute"]>[0];

beforeEach(() => vi.stubEnv("KAZUSA_AUTH_MODE", "local"));
afterEach(() => vi.unstubAllEnvs());

function setup(playing: { id: string; name: string } | undefined) {
  const routes = new Map<string, Route>();
  const friendsOf = vi.fn(async () => ({
    friends: new Set(["ako"]),
    incoming: new Set(["iori"]),
    outgoing: new Set<string>(),
    starting: new Set(["ako"]),
    settled: new Set(["iori"]),
    ended: new Set<string>(),
  }));
  const manageFriend = vi.fn<Messaging["manageFriend"]>(async () => "asked");
  const setStartingFriends = vi.fn<Messaging["setStartingFriends"]>();
  registerMessagingHttp(
    {
      config: { gateway: { auth: { token: "token" } } },
      runtime: {
        config: {
          current: () => ({
            agents: {
              defaults: { systemAgent: { agentId: "arona" } },
              list: ["hina", "ako", "iori", "arona"].map((id) => ({ id })),
            },
          }),
        },
      },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      registerHttpRoute: (route: Route) => routes.set(route.path, route),
    } as unknown as OpenClawPluginApi,
    { friendsOf, manageFriend, setStartingFriends } as unknown as Messaging,
    vi.fn(),
    {
      operator: { id: "operator", name: "Sensei" },
      of: () => ({ playing: async () => playing }),
    } as never,
    {},
  );
  const call = async (path: string, method: string, body?: unknown) => {
    const route = routes.get(path.split("?")[0] ?? "");
    if (!route) throw new Error("No route.");
    const req = new IncomingMessage(new Socket());
    req.url = path;
    req.method = method;
    req.headers = {
      authorization: "Bearer token",
      "x-kazusa-role": "owner",
      "content-type": "application/json",
    };
    if (body) req.push(JSON.stringify(body));
    req.push(null);
    const res = new ServerResponse(req);
    let sent = "";
    res.end = ((chunk?: unknown) => {
      sent = typeof chunk === "string" ? chunk : "";
      return res;
    }) as typeof res.end;
    await route.handler(req, res);
    return { status: res.statusCode, body: JSON.parse(sent) as unknown };
  };
  return { call, friendsOf, manageFriend, setStartingFriends };
}

describe("friends routes", () => {
  it("lists a character's friends and open requests", async () => {
    const h = setup(undefined);
    expect(await h.call("/kazusa/friends?character=hina", "GET")).toEqual({
      status: 200,
      body: {
        friends: ["ako"],
        incoming: ["iori"],
        outgoing: [],
        starting: ["ako"],
        settled: ["iori"],
        ended: [],
      },
    });
    expect(h.friendsOf).toHaveBeenCalledWith("hina", ["hina", "ako", "iori"]);
  });

  it("looks nobody up for a name that isn't in the cast", async () => {
    const h = setup(undefined);
    await h.call("/kazusa/friends?character=..%2F..%2Fsomewhere", "GET");
    expect(h.friendsOf).toHaveBeenCalledWith("../../somewhere", []);
  });

  it("asks as whoever is played", async () => {
    const h = setup({ id: "hina", name: "Hina" });
    const payload = { action: "add", who: "iori", message: "It's Hina." };
    expect(await h.call("/kazusa/friends/manage", "POST", payload)).toEqual({
      status: 200,
      body: { change: "asked" },
    });
    // Among the cast: the console is on nobody's list.
    expect(h.manageFriend).toHaveBeenCalledWith(
      "hina",
      payload,
      undefined,
      expect.any(Function),
    );
    expect(h.manageFriend.mock.lastCall?.[3]?.()).toEqual(
      new Set(["hina", "ako", "iori"]),
    );
  });

  it("changes nobody's friends while only watching", async () => {
    const h = setup(undefined);
    const { status } = await h.call("/kazusa/friends/manage", "POST", {
      action: "delete",
      who: "iori",
    });
    expect(status).toBe(409);
    expect(h.manageFriend).not.toHaveBeenCalled();
  });

  it("lets the owner say how a pair starts while only watching, among the cast", async () => {
    const h = setup(undefined);
    const set = (pair: string[]) =>
      h.call("/kazusa/friends/start", "POST", { pair, friends: false });
    expect((await set(["hina", "iori"])).status).toBe(200);
    expect(h.setStartingFriends).toHaveBeenCalledWith("hina", "iori", false);
    for (const pair of [["hina", "arona"], ["hina", "hina"], ["hina"]])
      expect((await set(pair)).status).toBeGreaterThanOrEqual(400);
    expect(h.setStartingFriends).toHaveBeenCalledTimes(1);
  });
});
