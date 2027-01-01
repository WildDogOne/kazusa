import { writePerson } from "@kazusa/client";
import { fakePlayers } from "../player-fake.ts";
import { Socket } from "node:net";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { registerClockHttp, worldConfigOf } from "./http.ts";
import { Clock } from "./clock.ts";

function createMockStore() {
  const data = new Map<string, unknown>();
  return {
    lookup: vi.fn(async (key: string) => data.get(key)),
    register: vi.fn(async (key: string, value: unknown) => {
      data.set(key, value);
    }),
  };
}

describe("worldConfigOf", () => {
  it("passes this install's note to visitors through", () => {
    const note = {
      title: "Talk to them",
      text: "On Discord you can text one student at a time.",
      link: { label: "Join the Discord", href: "https://discord.gg/abc" },
    };
    expect(worldConfigOf({ title: "Kivotos", visitorNote: note })).toEqual({
      title: "Kivotos",
      visitorNote: note,
    });
  });

  it("leaves out a malformed note and keeps the rest", () => {
    expect(
      worldConfigOf({
        title: "Kivotos",
        visitorNote: { link: { label: "x", href: "javascript:alert(1)" } },
      }),
    ).toEqual({ title: "Kivotos" });
    expect(worldConfigOf(undefined)).toEqual({});
  });
});

describe("registerClockHttp", () => {
  it("registers GET /kazusa/world and POST /kazusa/clock routes", async () => {
    const routes: Record<
      string,
      (req: unknown, res: unknown) => Promise<boolean>
    > = {};
    const api = {
      config: { gateway: { auth: { token: "test-service-token" } } },
      pluginConfig: {
        user: { id: "user:test", name: "Tester" },
        world: { title: "Test World" },
      },
      registerHttpRoute: vi.fn((opts) => {
        routes[opts.path] = opts.handler;
      }),
    } as unknown as OpenClawPluginApi;

    const clock = new Clock({
      store: createMockStore() as never,
      initialTime: 100_000,
      defaultSpeed: 1,
    });
    await clock.init();

    registerClockHttp(api, clock, { activities: () => ["night patrol"] });

    expect(api.registerHttpRoute).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/kazusa/world", match: "exact" }),
    );
    expect(api.registerHttpRoute).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/kazusa/clock", match: "exact" }),
    );

    // Test GET /kazusa/world
    let worldStatus = 0;
    let worldJson: string | undefined;
    const worldRes = {
      writeHead: (s: number) => {
        worldStatus = s;
      },
      setHeader: vi.fn(),
      end: (data?: string) => {
        worldJson = data;
      },
    };
    await routes["/kazusa/world"]?.(
      {
        method: "GET",
        url: "/kazusa/world",
        headers: { authorization: "Bearer test-service-token" },
      },
      worldRes,
    );

    expect(worldStatus).toBe(200);
    const parsedWorld = JSON.parse(worldJson ?? "{}");
    expect(parsedWorld.operator.name).toBe("Tester");
    expect(parsedWorld.player).toBeNull();
    expect(parsedWorld.world.title).toBe("Test World");
    expect(parsedWorld.world.activities).toEqual(["night patrol"]);
    expect(parsedWorld.clock.speed).toBe(1);
    expect(parsedWorld.capabilities.clock).toBe("live");
  });

  it("tells who the operator plays to them alone", async () => {
    const routes: Record<
      string,
      (req: unknown, res: unknown) => Promise<boolean>
    > = {};
    const api = {
      config: { gateway: { auth: { token: "test-service-token" } } },
      pluginConfig: { user: { id: "user:test", name: "Tester" } },
      registerHttpRoute: vi.fn((opts) => {
        routes[opts.path] = opts.handler;
      }),
    } as unknown as OpenClawPluginApi;
    const clock = new Clock({
      store: createMockStore() as never,
      initialTime: 100_000,
      defaultSpeed: 1,
    });
    await clock.init();
    const played = { id: "alice", name: "Alice" };
    registerClockHttp(api, clock, {
      players: fakePlayers(
        { "user:test": "alice", "user:friend": "bob" },
        { id: "user:test", name: "Tester" },
      ),
      console: () => ({ member: "face", agent: "console" }),
    });
    const seenBy = async (role?: string): Promise<Record<string, unknown>> => {
      let json: string | undefined;
      await routes["/kazusa/world"]?.(
        {
          method: "GET",
          url: "/kazusa/world",
          headers: {
            authorization: "Bearer test-service-token",
            ...(role ? { "x-kazusa-role": role } : {}),
            ...(role === "collaborator"
              ? {
                  "x-kazusa-person": writePerson({
                    id: "user:friend",
                    name: "Ichika",
                  }),
                }
              : {}),
          },
        },
        {
          writeHead: vi.fn(),
          setHeader: vi.fn(),
          end: (data?: string) => {
            json = data;
          },
        },
      );
      return JSON.parse(json ?? "{}") as Record<string, unknown>;
    };
    const playerSeenBy = async (role?: string) => (await seenBy(role)).player;
    expect(await playerSeenBy()).toEqual(played);
    expect(await playerSeenBy("owner")).toEqual(played);
    // A visitor watches: nobody is "you" to them, nor told who plays whom.
    const visitor = await seenBy("visitor");
    expect(visitor.player).toBeNull();
    expect(visitor).not.toHaveProperty("players");
    expect(visitor.world).not.toHaveProperty("consoleFace");
    // Someone invited is themselves, and the console isn't theirs.
    const friend = await seenBy("collaborator");
    expect(friend.operator).toEqual({ id: "user:friend", name: "Ichika" });
    expect(friend.player).toEqual({ id: "bob", name: "Bob" });
    expect(friend.world).not.toHaveProperty("console");
    expect(friend.world).toMatchObject({ consoleFace: "face" });
    expect((await seenBy()).world).toMatchObject({
      console: { member: "face", agent: "console" },
    });

    // Nor why the world paused itself.
    await clock.hold({ provider: "openrp", problem: "credit", at: 1 });
    const holdSeenBy = async (role?: string): Promise<unknown> => {
      let json: string | undefined;
      await routes["/kazusa/world"]?.(
        {
          method: "GET",
          url: "/kazusa/world",
          headers: {
            authorization: "Bearer test-service-token",
            ...(role ? { "x-kazusa-role": role } : {}),
          },
        },
        {
          writeHead: vi.fn(),
          setHeader: vi.fn(),
          end: (data?: string) => {
            json = data;
          },
        },
      );
      return (JSON.parse(json ?? "{}") as { clock: { hold?: unknown } }).clock
        .hold;
    };
    expect(await holdSeenBy("owner")).toMatchObject({ problem: "credit" });
    expect(await holdSeenBy("visitor")).toBeUndefined();
  });

  it("counts a speed above nothing from the client as pressing play", async () => {
    const routes: Record<
      string,
      (req: unknown, res: unknown) => Promise<boolean>
    > = {};
    const api = {
      config: { gateway: { auth: { token: "test-service-token" } } },
      pluginConfig: { user: { id: "user:test", name: "Tester" } },
      registerHttpRoute: vi.fn((opts) => {
        routes[opts.path] = opts.handler;
      }),
    } as unknown as OpenClawPluginApi;
    const clock = new Clock({
      store: createMockStore() as never,
      initialTime: 100_000,
      defaultSpeed: 0,
    });
    await clock.init();
    const onPlay = vi.fn(async () => {});
    registerClockHttp(api, clock, { onPlay });
    const setSpeed = async (speed: number): Promise<number> => {
      let status = 0;
      await routes["/kazusa/clock"]?.(
        Object.assign(
          Readable.from([
            Buffer.from(JSON.stringify({ action: "set_speed", speed })),
          ]),
          {
            method: "POST",
            url: "/kazusa/clock",
            headers: { authorization: "Bearer test-service-token" },
            socket: new Socket(),
          },
        ),
        {
          writeHead: (code: number) => {
            status = code;
          },
          setHeader: vi.fn(),
          end: vi.fn(),
        },
      );
      return status;
    };

    expect(await setSpeed(0)).toBe(200);
    expect(onPlay).not.toHaveBeenCalled();
    expect(await setSpeed(2)).toBe(200);
    expect(onPlay).toHaveBeenCalledOnce();
  });
});
