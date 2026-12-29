import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import path from "node:path";
import { rmSync } from "node:fs";
import { writePerson } from "@kazusa/client";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerWikiEditor } from "../editor/register.ts";
import { materialize, WORLDS } from "./fixtures/worlds.ts";
import { registerMemory } from "./register.ts";

type Route = Parameters<OpenClawPluginApi["registerHttpRoute"]>[0];

const FRIEND = {
  "x-kazusa-role": "collaborator",
  "x-kazusa-person": writePerson({ id: "user:mina", name: "Mina" }),
};
let root: string;
let routes: Map<string, Route>;

beforeEach(() => {
  vi.stubEnv("KAZUSA_AUTH_MODE", "local");
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("kazusa.memory")];
  root = materialize(WORLDS.saltmere);
  routes = new Map();
  const wikiDir = path.join(root, "world");
  const config = {
    agents: {
      defaults: { systemAgent: { agentId: "mara-vell" } },
      entries: { "mara-vell": {}, "hope-marrow": {} },
    },
  };
  const api = {
    id: "kazusa",
    rootDir: root,
    config: { gateway: { auth: { token: "token" } } },
    pluginConfig: {
      location: { wikiDir },
      memory: { wikiDir, embedding: { provider: "kazusa-no-key", model: "m" } },
    },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    registerHttpRoute: (route: Route) => routes.set(route.path, route),
    registerTool: () => {},
    runtime: {
      agent: {
        resolveAgentIdentity: () => undefined,
        resolveAgentWorkspaceDir: (_config: unknown, id: string) =>
          path.join(root, "agents", id),
      },
      state: {
        openKeyedStore: () => ({
          lookup: async () => undefined,
          register: async () => {},
          entries: async () => [],
        }),
      },
      config: { current: () => config },
      modelAuth: { isProviderApiKeyConfigured: () => false },
    },
  } as unknown as OpenClawPluginApi;
  registerMemory(api, { clock: { time: () => Date.now() } });
  registerWikiEditor(api, { places: () => undefined });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

async function ask(url: string, headers = {}): Promise<number> {
  const route = routes.get(`/kazusa/${url.split("?")[0]}`);
  if (!route) throw new Error(`No route: ${url}`);
  const req = new IncomingMessage(new Socket());
  req.method = "GET";
  req.url = `/kazusa/${url}`;
  req.headers = { authorization: "Bearer token", ...headers };
  const res = new ServerResponse(req);
  res.end = (() => res) as typeof res.end;
  await route.handler(req, res);
  return res.statusCode;
}

it.each([
  "wiki?agent=",
  "wiki/page?id=ilse-dray&agent=",
  "wiki/source?id=ilse-dray&agent=",
  "wiki/character?id=",
])(
  "keeps what the system agent remembers to the owner: %s",
  async (question) => {
    expect(await ask(`${question}mara-vell`)).toBe(200);
    expect(await ask(`${question}hope-marrow`, FRIEND)).toBe(200);
    for (const headers of [FRIEND, { "x-kazusa-role": "visitor" }])
      expect(await ask(`${question}mara-vell`, headers)).toBe(403);
  },
);

it("keeps the system agent's nights to the owner", async () => {
  expect(await ask("memory/runs?agent=mara-vell", FRIEND)).toBe(403);
});
