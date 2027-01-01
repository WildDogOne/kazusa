import { existsSync, readFileSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { loadCharacterData, registerCharactersHttp } from "./http.ts";
import { KazusaRealtimeBroadcaster } from "../realtime.ts";
import { fakePlayer } from "../player-fake.ts";
import type { Players } from "../player.ts";
import type { StageRecord } from "../stage/stage.ts";

const watching = fakePlayer();
import {
  ACTIVITY_MAX_CHARS,
  CharactersResponseSchema,
  CharacterDetailResponseSchema,
  PlayedActivityResponseSchema,
} from "@kazusa/client";

describe("loadCharacterData", () => {
  it("reads the short name from the card unless an identity overrides its name", async () => {
    const wiki = await mkdtemp(path.join(tmpdir(), "kazusa-name-"));
    await mkdir(path.join(wiki, "characters"));
    await writeFile(
      path.join(wiki, "characters/miyako.md"),
      "---\nname: Tsukiyuki Miyako\nshort_name: Miyako\naliases: [Miyako Tsukiyuki]\n---\n\n# Tsukiyuki Miyako\n",
    );
    const resolveAgentIdentity = vi.fn<() => { name: string } | undefined>();
    const api = {
      config: {},
      pluginConfig: { memory: { wikiDir: wiki } },
      runtime: {
        agent: { resolveAgentIdentity, resolveAgentWorkspaceDir: () => wiki },
      },
    } as unknown as OpenClawPluginApi;
    const card = await loadCharacterData(api, "miyako");
    expect(card).toMatchObject({
      name: "Tsukiyuki Miyako",
      shortName: "Miyako",
      aliases: ["Miyako Tsukiyuki"],
    });
    resolveAgentIdentity.mockReturnValue({ name: "Rabbit One" });
    expect(await loadCharacterData(api, "miyako")).not.toHaveProperty(
      "shortName",
    );
  });

  it("gives the default portrait's URL beside the avatar, when there is one", async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), "kazusa-character-"));
    const api = {
      config: {},
      runtime: {
        agent: {
          resolveAgentIdentity: vi.fn(() => undefined),
          resolveAgentWorkspaceDir: vi.fn(() => workspace),
        },
      },
    } as unknown as OpenClawPluginApi;
    expect(await loadCharacterData(api, "aris")).not.toHaveProperty(
      "portraitUrl",
    );
    await mkdir(path.join(workspace, "portraits"));
    for (const file of ["angry.webp", "neutral.webp"])
      await writeFile(path.join(workspace, "portraits", file), file);
    expect((await loadCharacterData(api, "aris")).portraitUrl).toMatch(
      /^\/kazusa\/portrait\?id=aris&name=neutral&v=\w+$/,
    );
  });
});

describe("registerCharactersHttp", () => {
  it("registers GET /kazusa/characters and GET /kazusa/character routes", async () => {
    const routes: Record<
      string,
      (req: unknown, res: unknown) => Promise<boolean>
    > = {};
    const api = {
      config: {
        gateway: { auth: { token: "test-service-token" } },
        agents: {
          defaults: { systemAgent: { agentId: "kazusa" } },
          entries: { kazusa: { workspace: "./workspaces/kazusa" } },
        },
      },
      pluginConfig: {
        user: { id: "user:sensei", name: "Sensei" },
      },
      runtime: {
        agent: {
          resolveAgentIdentity: vi.fn(() => ({ name: "Kazusa" })),
          resolveAgentWorkspaceDir: vi.fn(() => "/tmp/workspace-kazusa"),
        },
      },
      registerHttpRoute: vi.fn((opts) => {
        routes[opts.path] = opts.handler;
      }),
    } as unknown as OpenClawPluginApi;
    Object.assign(api, {
      runtime: { ...api.runtime, config: { current: () => api.config } },
    });

    const taskman = {
      store: { lookup: vi.fn(async () => undefined) },
      onTaskChange: vi.fn(() => () => {}),
    };
    const perception = {
      getBrainState: vi.fn(async () => ({ brain: "idle" as const, queued: 0 })),
      onBrainStateChange: vi.fn(() => () => {}),
    };
    const messaging = {
      getComposingChats: vi.fn(() => []),
      onEvent: vi.fn((_heard: (event: unknown) => void) => () => {}),
    };
    const broadcaster = new KazusaRealtimeBroadcaster();

    let current = api.config;
    Object.assign(api.runtime, { config: { current: () => current } });
    registerCharactersHttp(api, {
      taskman: taskman as never,
      perception: perception as never,
      messaging: messaging as never,
      broadcaster,
      stage: {
        isOnstage: vi.fn(async () => true),
        lookup: vi.fn(async () => undefined),
      },
      setOnstage: vi.fn(async () => {}),
      stopTurn: vi.fn(),
      removePage: vi.fn(() => []),
      hasPageOn: vi.fn(() => false),
      forget: vi.fn(async () => {}),
      players: watching,
      absence: { expect: vi.fn() },
      play: vi.fn(async () => {}),
    });

    // A character writing shows in their status; a person writing doesn't.
    const broadcast = vi.spyOn(broadcaster, "broadcast");
    const [heard] = messaging.onEvent.mock.calls[0];
    for (const senderId of ["user:sensei", "kazusa"])
      heard({ type: "typing", typing: { senderId } });
    await vi.waitFor(() => expect(broadcast).toHaveBeenCalled());
    expect(broadcast.mock.calls.map(([event]) => event)).toMatchObject([
      { type: "status", characterId: "kazusa" },
    ]);

    expect(api.registerHttpRoute).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/kazusa/characters", match: "exact" }),
    );
    expect(api.registerHttpRoute).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/kazusa/character", match: "exact" }),
    );

    // Test GET /kazusa/characters
    let charactersStatus = 0;
    let charactersJson: string | undefined;
    const charactersRes = {
      writeHead: (s: number) => {
        charactersStatus = s;
      },
      setHeader: vi.fn(),
      end: (data?: string) => {
        charactersJson = data;
      },
    };

    await routes["/kazusa/characters"]?.(
      {
        method: "GET",
        headers: { authorization: "Bearer test-service-token" },
        url: "/kazusa/characters",
      },
      charactersRes,
    );
    expect(charactersStatus).toBe(200);
    const parsed = JSON.parse(charactersJson ?? "{}");
    // The system agent is the console: nobody in the world.
    expect(CharactersResponseSchema.parse(parsed).characters).toEqual([]);
    // The person at the keyboard is nobody in the world: not on the roster.
    expect(
      parsed.characters.some((c: { id: string }) => c.id.startsWith("user:")),
    ).toBe(false);

    // Native roster updates replace the runtime snapshot; the registered API
    // object still carries its original configuration.
    const updated = {
      agents: {
        defaults: { systemAgent: { agentId: "console" } },
        entries: {
          arona: { workspace: "/tmp/new-arona-workspace" },
          console: {},
        },
      },
    };
    current = updated;
    await routes["/kazusa/characters"]?.(
      {
        method: "GET",
        headers: { authorization: "Bearer test-service-token" },
        url: "/kazusa/characters",
      },
      charactersRes,
    );
    expect(
      JSON.parse(charactersJson ?? "{}").characters.map(
        (c: { id: string }) => c.id,
      ),
    ).toEqual(["arona"]);
    await routes["/kazusa/character"]?.(
      {
        method: "GET",
        headers: { authorization: "Bearer test-service-token" },
        url: "/kazusa/character?id=arona",
      },
      charactersRes,
    );
    expect(charactersStatus).toBe(200);
    expect(
      CharacterDetailResponseSchema.parse(JSON.parse(charactersJson ?? "{}"))
        .character.id,
    ).toBe("arona");
    expect(api.runtime.agent.resolveAgentWorkspaceDir).toHaveBeenCalledWith(
      updated,
      "arona",
    );
    current = { agents: { entries: updated.agents.entries } };
    await routes["/kazusa/characters"]?.(
      {
        method: "GET",
        headers: { authorization: "Bearer test-service-token" },
        url: "/kazusa/characters",
      },
      charactersRes,
    );
    expect(
      CharactersResponseSchema.parse(
        JSON.parse(charactersJson ?? "{}"),
      ).characters.map(({ id }) => id),
    ).toContain("arona");
    await routes["/kazusa/character"]?.(
      {
        method: "GET",
        headers: { authorization: "Bearer test-service-token" },
        url: "/kazusa/character?id=kazusa",
      },
      charactersRes,
    );
    expect(charactersStatus).toBe(404);
  });

  it("won't play or delete the character the console wears", async () => {
    const world = await mkdtemp(path.join(tmpdir(), "kazusa-face-"));
    await writeFile(
      path.join(world, "package.json"),
      JSON.stringify({ name: "w", kazusa: { systemAgent: "arona" } }),
    );
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(world);
    const routes = new Map<
      string,
      (req: IncomingMessage, res: ServerResponse) => Promise<boolean>
    >();
    const api = {
      config: {
        gateway: { auth: { token: "test-service-token" } },
        agents: {
          defaults: { systemAgent: { agentId: "console" } },
          entries: { console: {}, arona: {}, airi: {} },
        },
      },
      pluginConfig: {},
      registerHttpRoute: vi.fn((opts) => routes.set(opts.path, opts.handler)),
    } as unknown as OpenClawPluginApi;
    Object.assign(api, {
      runtime: { ...api.runtime, config: { current: () => api.config } },
    });
    const play = vi.fn(async () => {});
    const setOnstage = vi.fn(async () => {});
    registerCharactersHttp(api, {
      taskman: {
        store: { lookup: vi.fn(async () => undefined) },
        onTaskChange: vi.fn(() => () => {}),
      } as never,
      perception: {
        getBrainState: vi.fn(async () => ({ brain: "idle", queued: 0 })),
        onBrainStateChange: vi.fn(() => () => {}),
      } as never,
      messaging: {
        getComposingChats: vi.fn(() => []),
        onEvent: vi.fn(() => () => {}),
      } as never,
      broadcaster: new KazusaRealtimeBroadcaster(),
      stage: {
        isOnstage: async () => true,
        lookup: async () => undefined,
      },
      setOnstage,
      stopTurn: vi.fn(),
      removePage: vi.fn(() => []),
      hasPageOn: vi.fn(() => false),
      forget: vi.fn(async () => {}),
      players: watching,
      absence: { expect: vi.fn() },
      play,
    });
    const post = async (
      characterId: string,
      route = "/kazusa/player",
      body: object = { characterId },
    ) => {
      const req = Object.assign(
        Readable.from([Buffer.from(JSON.stringify(body))]),
        {
          method: "POST",
          url: route,
          headers: { authorization: "Bearer test-service-token" },
          socket: new Socket(),
        },
      );
      const res = {
        statusCode: 0,
        writeHead(status: number) {
          this.statusCode = status;
        },
        setHeader: vi.fn(),
        end() {},
      };
      await routes.get(route)!(
        req as unknown as IncomingMessage,
        res as unknown as ServerResponse,
      );
      return res.statusCode;
    };
    try {
      expect(
        await post("arona", "/kazusa/character/delete", { id: "arona" }),
      ).toBe(400);
      expect(setOnstage).not.toHaveBeenCalled();
      expect(await post("arona")).toBe(400);
      expect(await post("console")).toBe(404);
      expect(play).not.toHaveBeenCalled();
      expect(await post("airi")).toBe(200);
      expect(play).toHaveBeenCalledWith(
        { id: "user:sensei", name: "Sensei" },
        "airi",
      );
    } finally {
      cwd.mockRestore();
    }
  });

  it("says what the character they play is doing through POST /kazusa/player/activity", async () => {
    const routes = new Map<
      string,
      (req: IncomingMessage, res: ServerResponse) => Promise<boolean>
    >();
    const api = {
      config: {
        gateway: { auth: { token: "test-service-token" } },
        agents: { entries: { airi: {} } },
      },
      pluginConfig: {},
      registerHttpRoute: vi.fn((opts) => routes.set(opts.path, opts.handler)),
    } as unknown as OpenClawPluginApi;
    Object.assign(api, {
      runtime: { ...api.runtime, config: { current: () => api.config } },
    });
    let record: StageRecord = {
      onstage: true,
      since: 1,
      playedBy: "user:sensei",
    };
    const setPlayed = vi.fn(
      async (
        _id: string,
        activity?: { type: string; description?: string },
      ) => {
        const { activity: _before, ...rest } = record;
        record = activity
          ? { ...rest, activity: { id: "a1", startedAt: 5, ...activity } }
          : rest;
      },
    );
    const register = (players: Players) =>
      registerCharactersHttp(api, {
        taskman: {
          // What the model had them doing before: never shown while played.
          store: { lookup: vi.fn(async () => ({ id: "old", type: "gaming" })) },
          onTaskChange: vi.fn(() => () => {}),
          setPlayed,
        } as never,
        perception: {
          getBrainState: vi.fn(async () => ({ brain: "idle", queued: 0 })),
          onBrainStateChange: vi.fn(() => () => {}),
        } as never,
        messaging: {
          getComposingChats: vi.fn(() => []),
          onEvent: vi.fn(() => () => {}),
        } as never,
        broadcaster: new KazusaRealtimeBroadcaster(),
        stage: { isOnstage: async () => true, lookup: async () => record },
        setOnstage: vi.fn(async () => {}),
        stopTurn: vi.fn(),
        removePage: vi.fn(() => []),
        hasPageOn: vi.fn(() => false),
        forget: vi.fn(async () => {}),
        players,
        absence: { expect: vi.fn() },
        play: vi.fn(async () => {}),
      });
    const post = async (body: unknown) => {
      const req = Object.assign(
        Readable.from([Buffer.from(JSON.stringify(body))]),
        {
          method: "POST",
          url: "/kazusa/player/activity",
          headers: { authorization: "Bearer test-service-token" },
          socket: new Socket(),
        },
      );
      let status = 0;
      let json = "";
      await routes.get("/kazusa/player/activity")!(
        req as unknown as IncomingMessage,
        {
          writeHead: (code: number) => (status = code),
          setHeader: vi.fn(),
          end: (data: string) => (json = data),
        } as unknown as ServerResponse,
      );
      return { status, json: JSON.parse(json) };
    };

    register(fakePlayer("airi"));
    const set = await post({
      activity: { type: "eating", description: "  Strawberry\n cake " },
    });
    expect(setPlayed).toHaveBeenLastCalledWith("airi", {
      type: "eating",
      description: "Strawberry cake",
    });
    expect(set.status).toBe(200);
    expect(PlayedActivityResponseSchema.parse(set.json).status.task).toEqual({
      id: "a1",
      type: "eating",
      description: "Strawberry cake",
      startedAt: 5,
    });
    // The words are optional, and so is doing anything.
    await post({ activity: { type: "sleeping", description: " " } });
    expect(record.activity).toEqual({
      id: "a1",
      type: "sleeping",
      startedAt: 5,
    });
    const cleared = await post({ activity: null });
    expect(setPlayed).toHaveBeenLastCalledWith("airi", undefined);
    expect(cleared.json.status).not.toHaveProperty("task");
    const tooLong = "x".repeat(ACTIVITY_MAX_CHARS + 1);
    expect(
      (await post({ activity: { type: "eating", description: tooLong } }))
        .status,
    ).toBe(400);

    setPlayed.mockClear();
    register(watching);
    expect((await post({ activity: { type: "eating" } })).status).toBe(409);
    expect(setPlayed).not.toHaveBeenCalled();
  });

  it("sends a character offstage through POST /kazusa/character/stage", async () => {
    const routes = new Map<
      string,
      (req: IncomingMessage, res: ServerResponse) => Promise<boolean>
    >();
    const api = {
      config: {
        gateway: { auth: { token: "test-service-token" } },
        agents: { entries: { kazusa: {}, airi: {} } },
      },
      pluginConfig: {},
      registerHttpRoute: vi.fn((opts) => routes.set(opts.path, opts.handler)),
    } as unknown as OpenClawPluginApi;
    Object.assign(api, {
      runtime: { ...api.runtime, config: { current: () => api.config } },
    });
    const onstage = new Map<string, boolean>();
    const setOnstage = vi.fn(async (id: string, value: boolean) => {
      onstage.set(id, value);
    });
    const broadcaster = new KazusaRealtimeBroadcaster();
    const pushed: unknown[] = [];
    broadcaster.subscribe((event) => pushed.push(event));
    registerCharactersHttp(api, {
      taskman: {
        store: { lookup: vi.fn(async () => undefined) },
        onTaskChange: vi.fn(() => () => {}),
      } as never,
      perception: {
        getBrainState: vi.fn(async () => ({ brain: "idle", queued: 2 })),
        onBrainStateChange: vi.fn(() => () => {}),
      } as never,
      messaging: {
        getComposingChats: vi.fn(() => []),
        onEvent: vi.fn(() => () => {}),
      } as never,
      broadcaster,
      stage: {
        isOnstage: async (id) => onstage.get(id) ?? true,
        lookup: async (id) =>
          id === "airi"
            ? { onstage: true, since: 1, playedBy: "user:sensei" }
            : onstage.has(id)
              ? { onstage: onstage.get(id)!, since: 7 }
              : undefined,
      },
      setOnstage,
      stopTurn: vi.fn(),
      removePage: vi.fn(() => []),
      hasPageOn: vi.fn(() => false),
      forget: vi.fn(async () => {}),
      players: watching,
      absence: { expect: vi.fn() },
      play: vi.fn(async () => {}),
    });

    const post = async (body: unknown) => {
      const req = Object.assign(
        Readable.from([Buffer.from(JSON.stringify(body))]),
        {
          method: "POST",
          url: "/kazusa/character/stage",
          headers: { authorization: "Bearer test-service-token" },
          socket: new Socket(),
        },
      );
      const res = {
        statusCode: 0,
        body: "",
        writeHead(status: number) {
          this.statusCode = status;
        },
        setHeader: vi.fn(),
        end(data: string) {
          this.body = data;
        },
      };
      await routes.get("/kazusa/character/stage")!(
        req as unknown as IncomingMessage,
        res as unknown as ServerResponse,
      );
      return { status: res.statusCode, json: JSON.parse(res.body) };
    };

    const sent = await post({ ids: ["kazusa", "kazusa"], onstage: false });
    expect(setOnstage).toHaveBeenCalledWith("kazusa", false, ["kazusa"]);
    expect(sent).toMatchObject({
      status: 200,
      json: {
        statuses: { kazusa: { onstage: false, queued: 2, offstageSince: 7 } },
      },
    });
    expect(pushed).toContainEqual(
      expect.objectContaining({
        type: "status",
        characterId: "kazusa",
        status: expect.objectContaining({ onstage: false }),
      }),
    );
    expect(
      (await post({ ids: ["kazusa", "nobody"], onstage: true })).status,
    ).toBe(404);
    expect(setOnstage).toHaveBeenCalledTimes(1);
    // The one being played stays on while the rest go off.
    const group = await post({ ids: ["airi", "kazusa"], onstage: false });
    expect(group.status).toBe(200);
    expect(setOnstage).toHaveBeenLastCalledWith("kazusa", false, ["kazusa"]);
    expect(setOnstage).not.toHaveBeenCalledWith(
      "airi",
      expect.anything(),
      expect.anything(),
    );
  });
});

describe("making and deleting a character", () => {
  it("writes their page and workspace offstage, joins the cast, and leaves it for good", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "kazusa-cast-"));
    const wiki = path.join(root, "shared", "wiki");
    await mkdir(path.join(wiki, "characters"), { recursive: true });
    await mkdir(path.join(wiki, "concepts"), { recursive: true });
    await writeFile(path.join(wiki, "concepts", "choir.md"), "# Choir\n");
    const workspaceOf = (id: string) => path.join(root, "workspaces", id);
    await mkdir(workspaceOf("bea"), { recursive: true });
    let config = {
      gateway: { auth: { token: "test-service-token" } },
      agents: {
        defaults: { systemAgent: { agentId: "amy" } },
        entries: {
          amy: { workspace: "./workspaces/amy" },
          bea: { workspace: "./workspaces/bea", tools: { deny: ["exec"] } },
        } as Record<string, unknown>,
      },
    };
    const routes = new Map<
      string,
      (req: IncomingMessage, res: ServerResponse) => Promise<boolean>
    >();
    const api = {
      config,
      pluginConfig: { memory: { wikiDir: wiki } },
      registerHttpRoute: vi.fn((opts) => routes.set(opts.path, opts.handler)),
      runtime: {
        agent: {
          resolveAgentWorkspaceDir: vi.fn((_: unknown, id: string) =>
            workspaceOf(id),
          ),
        },
        config: {
          // The Gateway reloads `openclaw.json` when it changes.
          current: () => {
            const file = process.env.OPENCLAW_CONFIG_PATH;
            if (!file || !existsSync(file)) return config;
            const onDisk = JSON.parse(readFileSync(file, "utf8")) as {
              agents: { entries: Record<string, unknown> };
            };
            return {
              ...config,
              agents: { ...config.agents, entries: onDisk.agents.entries },
            };
          },
          mutateConfigFile: vi.fn(
            async ({ mutate }: { mutate: (draft: typeof config) => void }) => {
              const draft = structuredClone(config);
              mutate(draft);
              config = draft;
            },
          ),
        },
      },
    } as unknown as OpenClawPluginApi;
    const setOnstage = vi.fn(async () => {});
    const stopTurn = vi.fn();
    const settle = vi.fn(async () => {});
    const leaveGroups = vi.fn(async () => settle);
    const forget = vi.fn(async () => {});
    const pageOf = (id: string) => path.join(wiki, "characters", `${id}.md`);
    const linked = "shared/wiki/concepts/choir.md";
    const removePage = vi.fn((id: string) => {
      rmSync(pageOf(id));
      return [linked];
    });
    let playedBy: string | undefined;
    const play = vi.fn(async () => {});
    registerCharactersHttp(api, {
      taskman: {
        store: { lookup: vi.fn(async () => undefined) },
        onTaskChange: vi.fn(() => () => {}),
      } as never,
      perception: { onBrainStateChange: vi.fn(() => () => {}) } as never,
      messaging: {
        onEvent: vi.fn(() => () => {}),
        leaveGroups,
        // Bea heard them, and so did someone who is gone too.
        everMet: async (id: string) =>
          id === "cleo-day" ? ["bea", "dan"] : id === "bea" ? ["cleo-day"] : [],
        lastName: async (id: string) => (id === "eve" ? "Eve" : undefined),
      } as never,
      broadcaster: new KazusaRealtimeBroadcaster(),
      stage: {
        isOnstage: async () => true,
        lookup: async () => ({
          onstage: playedBy !== undefined,
          since: 0,
          ...(playedBy ? { playedBy } : {}),
        }),
      },
      setOnstage,
      stopTurn,
      removePage,
      hasPageOn: (agentId, other) => agentId === "bea" && other === "fay",
      forget,
      players: watching,
      absence: { expect: vi.fn() },
      play,
    });
    const call = async (method: string, url: string, body?: unknown) => {
      const req = Object.assign(
        Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []),
        {
          method,
          url,
          headers: { authorization: "Bearer test-service-token" },
          socket: new Socket(),
        },
      );
      const res = {
        statusCode: 0,
        body: "",
        writeHead(status: number) {
          this.statusCode = status;
        },
        setHeader: vi.fn(),
        end(data: string) {
          this.body = data;
        },
      };
      await routes.get(url.split("?")[0])!(
        req as unknown as IncomingMessage,
        res as unknown as ServerResponse,
      );
      return { status: res.statusCode, json: JSON.parse(res.body) as unknown };
    };
    const post = (url: string, body: unknown) => call("POST", url, body);
    const past = async (id: string) =>
      (await call("GET", `/kazusa/character/past?id=${id}`)).json;
    const previous = process.env.OPENCLAW_STATE_DIR;
    const previousConfig = process.env.OPENCLAW_CONFIG_PATH;
    process.env.OPENCLAW_STATE_DIR = path.join(root, ".state");
    // As written: the system agent's entry holds an `$include`.
    const configFile = path.join(root, "openclaw.json");
    await writeFile(
      configFile,
      JSON.stringify({
        agents: {
          entries: {
            amy: { $include: "./.state/system-agent.json" },
            bea: { workspace: "./workspaces/bea", tools: { deny: ["exec"] } },
          },
        },
      }),
    );
    process.env.OPENCLAW_CONFIG_PATH = configFile;
    const written = async () =>
      (
        JSON.parse(await readFile(configFile, "utf8")) as {
          agents: { entries: Record<string, unknown> };
        }
      ).agents.entries;
    const cwd = process.cwd();
    process.chdir(root);
    try {
      const { access } = await import("node:fs/promises");
      // An id another page has is taken.
      expect(
        (await post("/kazusa/character/create", { id: "choir", name: "Choir" }))
          .status,
      ).toBe(409);
      expect(
        await post("/kazusa/character/create", {
          id: "cleo-day",
          name: "Cleo Day",
        }),
      ).toEqual({ status: 200, json: { id: "cleo-day" } });
      expect(
        await readFile(path.join(wiki, "characters", "cleo-day.md"), "utf8"),
      ).toBe('---\nname: "Cleo Day"\n---\n\n# Cleo Day\n');
      expect(
        await readFile(path.join(workspaceOf("cleo-day"), "MEMORY.md"), "utf8"),
      ).toBe("# Cleo Day\n");
      expect(setOnstage).toHaveBeenCalledWith("cleo-day", false, ["cleo-day"]);
      expect((await written())["cleo-day"]).toEqual({
        workspace: "./workspaces/cleo-day",
        tools: { deny: ["exec"] },
      });
      expect((await written()).amy).toEqual({
        $include: "./.state/system-agent.json",
      });

      // The console isn't in the cast to delete.
      expect(
        (await post("/kazusa/character/delete", { id: "amy" })).status,
      ).toBe(404);
      const remove = () => post("/kazusa/character/delete", { id: "cleo-day" });
      const untouched = async () => {
        expect((await written())["cleo-day"]).toBeDefined();
        await access(pageOf("cleo-day"));
        await access(path.join(workspaceOf("cleo-day"), "MEMORY.md"));
        expect(forget).not.toHaveBeenCalled();
      };
      // Nor is someone a person plays.
      playedBy = "user:sensei";
      expect((await remove()).status).toBe(400);
      expect(stopTurn).not.toHaveBeenCalled();
      await untouched();
      playedBy = undefined;
      // One that fails deletes nothing, and can be tried again.
      leaveGroups.mockRejectedValueOnce(new Error("shut down"));
      expect((await remove()).status).toBe(400);
      await untouched();
      removePage.mockImplementationOnce(() => {
        throw new Error("disk full");
      });
      expect((await remove()).status).toBe(400);
      expect(settle).toHaveBeenCalledExactlyOnceWith(false);
      await untouched();

      expect(await past("cleo-day")).toEqual({ knownBy: ["bea"], used: true });
      // Asked twice at once, it is done once, and nobody can play them.
      const [first, second, claim] = await Promise.all([
        remove(),
        remove(),
        post("/kazusa/player", { characterId: "cleo-day" }),
      ]);
      expect(first).toEqual({
        status: 200,
        json: { id: "cleo-day", changed: [linked], relocated: [] },
      });
      expect(second.status).toBe(404);
      expect(claim.status).toBe(404);
      expect(play).not.toHaveBeenCalled();
      expect(stopTurn).toHaveBeenCalledWith("cleo-day");
      expect(leaveGroups).toHaveBeenCalledWith("cleo-day");
      expect(settle).toHaveBeenLastCalledWith(true);
      expect(forget).toHaveBeenCalledExactlyOnceWith("cleo-day");
      expect((await written())["cleo-day"]).toBeUndefined();
      await expect(access(pageOf("cleo-day"))).rejects.toThrow();
      await expect(access(workspaceOf("cleo-day"))).rejects.toThrow();

      // Their id says so, and can be taken all the same.
      expect(await past("cleo-day")).toEqual({ knownBy: ["bea"], used: true });
      expect(await past("eve")).toEqual({
        knownBy: [],
        used: true,
        name: "Eve",
      });
      expect(await past("fay")).toEqual({ knownBy: ["bea"], used: true });
      expect(await past("new")).toEqual({ knownBy: [], used: false });
      expect(
        (await post("/kazusa/character/create", { id: "cleo-day", name: "C" }))
          .status,
      ).toBe(200);
      expect(await readFile(pageOf("cleo-day"), "utf8")).toContain("# C\n");
    } finally {
      process.chdir(cwd);
      if (previous === undefined) delete process.env.OPENCLAW_STATE_DIR;
      else process.env.OPENCLAW_STATE_DIR = previous;
      if (previousConfig === undefined) delete process.env.OPENCLAW_CONFIG_PATH;
      else process.env.OPENCLAW_CONFIG_PATH = previousConfig;
    }
  });
});
