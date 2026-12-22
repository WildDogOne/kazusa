import { Socket } from "node:net";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { EmbeddingModelsResponseSchema, MODEL_OFF } from "@kazusa/client";
import { MODELS_CONFIG } from "../models/config.ts";
import {
  configuredChoice,
  type EmbeddingChoice,
  EMBEDDING_MODELS,
  registerEmbeddingModels,
} from "./embedding-models.ts";
import {
  createModelSelection,
  type ModelSelection,
} from "../models/selection.ts";
import type { customModels } from "../providers/custom.ts";
import { MemoryIndex } from "./index.ts";

type Handler = (req: unknown, res: unknown) => Promise<boolean>;

const OPENROUTER_SMALL = configuredChoice({
  baseUrl: "https://openrouter.ai/api/v1",
  provider: "openrouter",
  model: "openai/text-embedding-3-small",
});

function setup(
  keys: readonly string[],
  configured: EmbeddingChoice = OPENROUTER_SMALL,
  custom: ReturnType<typeof customModels> = [],
) {
  const routes: Record<string, Handler> = {};
  const rows = new Map<string, ModelSelection>();
  const api = {
    config: { gateway: { auth: { token: "test-service-token" } } },
    registerHttpRoute: (opts: { path: string; handler: Handler }) => {
      routes[opts.path] = opts.handler;
    },
    runtime: {
      config: { current: () => ({}) },
      modelAuth: {
        isProviderApiKeyConfigured: ({ provider }: { provider: string }) =>
          keys.includes(provider),
      },
    },
  } as unknown as OpenClawPluginApi;
  const deps = {
    selection: createModelSelection({
      lookup: async (key: string) => rows.get(key),
      register: async (key: string, value: ModelSelection) => {
        rows.set(key, value);
      },
      entries: async () => [],
    }),
    configured,
    config: MODELS_CONFIG.parse({}),
    useVectors: vi.fn(),
    progress: () => ({ embedded: 3, total: 4 }),
    fillIn: vi.fn(),
    keyConfigured: (provider: string) => keys.includes(provider),
    custom: () => custom,
  };
  const models = registerEmbeddingModels(api, deps);
  return { routes, deps, models };
}

async function call(
  handler: Handler | undefined,
  method: string,
  body?: unknown,
) {
  const req = Object.assign(
    Readable.from(
      body === undefined ? [] : [Buffer.from(JSON.stringify(body))],
    ),
    {
      method,
      url: "/",
      headers: { authorization: "Bearer test-service-token" },
      socket: new Socket(),
    },
  );
  let status = 0;
  let json = "";
  const res = {
    headersSent: false,
    setHeader: vi.fn(),
    writeHead: (s: number) => {
      status = s;
    },
    end: (data?: string) => {
      json = data ?? "";
    },
  };
  await handler?.(req, res);
  return { status, body: JSON.parse(json || "{}") as unknown };
}

describe("embedding models", () => {
  it("lists every choice with whether its provider has a key", async () => {
    const { routes } = setup(["openrouter"]);
    const { body } = await call(routes["/kazusa/models/embedding"], "GET");
    const state = EmbeddingModelsResponseSchema.parse(body);
    expect(state.current).toBe("openrouter/openai/text-embedding-3-small");
    expect(state.progress).toEqual({ embedded: 3, total: 4 });
    expect(state.options).toHaveLength(EMBEDDING_MODELS.length);
    expect(
      state.options.filter((option) => option.available).map(({ ref }) => ref),
    ).toEqual([
      "openrouter/openai/text-embedding-3-small",
      "openrouter/openai/text-embedding-3-large",
    ]);
  });

  it("shares vectors between providers of one model", async () => {
    const { routes, deps, models } = setup(["openrouter", "openai"]);
    const { status } = await call(
      routes["/kazusa/models/embedding/select"],
      "POST",
      { ref: "openai/text-embedding-3-small" },
    );
    expect(status).toBe(200);
    expect((await models.current())?.provider).toBe("openai");
    expect(deps.useVectors).toHaveBeenLastCalledWith(OPENROUTER_SMALL.vectors);
    expect(deps.fillIn).toHaveBeenCalled();
  });

  it("unloads every model's vectors when turned off, so a background embed stops", async () => {
    const { routes, deps, models } = setup(["openrouter"]);
    const { status } = await call(
      routes["/kazusa/models/embedding/select"],
      "POST",
      { ref: MODEL_OFF },
    );
    expect(status).toBe(200);
    expect(await models.current()).toBeUndefined();
    expect(deps.useVectors).toHaveBeenLastCalledWith("");
  });

  it("refuses a model whose provider has no key", async () => {
    const { routes } = setup(["openrouter"]);
    const { status } = await call(
      routes["/kazusa/models/embedding/select"],
      "POST",
      { ref: "mistral/mistral-embed" },
    );
    expect(status).toBe(409);
  });

  it("runs the first listed model a provider with a key serves", async () => {
    const ref = async (keys: readonly string[], picked?: string) => {
      const { deps, models } = setup(keys);
      if (picked) await deps.selection.update({ embedding: picked });
      const choice = await models.current();
      return choice ? `${choice.provider}/${choice.model}` : "none";
    };
    expect(await ref(["openrouter", "openai"])).toBe(
      "openrouter/openai/text-embedding-3-small",
    );
    expect(await ref(["openai", "google"])).toBe(
      "openai/text-embedding-3-small",
    );
    // Not listed: no key for a listed model means keywords, not Gemini.
    expect(await ref(["google"])).toBe(
      "openrouter/openai/text-embedding-3-small",
    );
    // A pick whose key is gone gives way; with no key at all it stays.
    expect(await ref(["openai"], "google/gemini-embedding-001")).toBe(
      "openai/text-embedding-3-small",
    );
    expect(await ref([], "google/gemini-embedding-001")).toBe(
      "google/gemini-embedding-001",
    );
  });

  it("runs a hand-configured endpoint first while its key works", async () => {
    const custom = configuredChoice({
      baseUrl: "http://localhost:4000/v1",
      provider: "openai",
      model: "my-embed",
    });
    expect((await setup(["openai"], custom).models.current())?.model).toBe(
      "my-embed",
    );
    expect((await setup(["openrouter"], custom).models.current())?.model).toBe(
      "openai/text-embedding-3-small",
    );
  });

  it("offers a player's own model, and runs it when nothing listed can", async () => {
    const own = {
      id: "bge-m3",
      name: "bge-m3",
      use: "memory" as const,
      provider: "custom-1",
      address: "http://127.0.0.1:8000/v1",
    };
    const alone = setup(["custom-1"], OPENROUTER_SMALL, [own]);
    expect(await alone.models.current()).toEqual({
      provider: "custom-1",
      model: "bge-m3",
      name: "bge-m3",
      baseUrl: "http://127.0.0.1:8000/v1",
      vectors: "bge-m3@http://127.0.0.1:8000/v1",
    });
    const beside = setup(["custom-1", "openrouter"], OPENROUTER_SMALL, [own]);
    expect((await beside.models.current())?.provider).toBe("openrouter");
    const { status } = await call(
      beside.routes["/kazusa/models/embedding/select"],
      "POST",
      { ref: "custom-1/bge-m3" },
    );
    expect(status).toBe(200);
    expect((await beside.models.current())?.provider).toBe("custom-1");
  });

  it("goes back to the default by clearing the pick", async () => {
    const { routes, deps } = setup(["openrouter", "openai"]);
    const select = routes["/kazusa/models/embedding/select"];
    await call(select, "POST", { ref: "openai/text-embedding-3-small" });
    const { status, body: raw } = await call(select, "POST", { ref: null });
    expect(status).toBe(200);
    const body = EmbeddingModelsResponseSchema.parse(raw);
    expect(body.current).toBe("openrouter/openai/text-embedding-3-small");
    expect(body.configured).toBe("openrouter/openai/text-embedding-3-small");
    expect((await deps.selection.read()).embedding).toBeUndefined();
  });

  it("can pick none, so memories are found by keywords", async () => {
    const { routes, deps, models } = setup(["openrouter", "openai"]);
    const select = routes["/kazusa/models/embedding/select"];
    const { status, body: raw } = await call(select, "POST", { ref: "off" });
    expect(status).toBe(200);
    expect(EmbeddingModelsResponseSchema.parse(raw).current).toBeUndefined();
    expect(await models.current()).toBeUndefined();
    expect((await deps.selection.read()).embedding).toBe("off");
  });

  it("keeps a hand-configured endpoint as its own choice", () => {
    const custom = configuredChoice({
      baseUrl: "http://localhost:1234/v1",
      provider: "lmstudio",
      model: "nomic-embed",
    });
    expect(custom).toMatchObject({
      name: "nomic-embed",
      vectors: "nomic-embed",
    });
  });
});

describe("MemoryIndex.useVectors", () => {
  it("keeps each model's vectors apart, so switching back costs nothing", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "kazusa-vectors-"));
    const vectorsPath = path.join(dir, "vectors.sqlite");
    const index = new MemoryIndex({
      worldDir: dir,
      vectorsPath,
      model: "a",
      workspaceDir: () => undefined,
    });
    index.addVectors([["hello", [1, 0]]]);
    index.useVectors("b");
    index.addVectors([["hello", [0, 1]]]);
    index.useVectors("a");
    const rows = new DatabaseSync(vectorsPath)
      .prepare("SELECT model, COUNT(*) AS n FROM vectors GROUP BY model")
      .all();
    expect(rows).toEqual([
      { model: "a", n: 1 },
      { model: "b", n: 1 },
    ]);
  });

  it("reads the vectors that came with the world beneath its own, and never writes them", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "kazusa-vectors-"));
    const sharedVectorsPath = path.join(dir, "shipped.sqlite");
    // As a template ships it: one table, its rows keyed as the index keys them.
    const shipped = new DatabaseSync(sharedVectorsPath);
    shipped.exec(
      "CREATE TABLE vectors (hash TEXT, model TEXT, vector BLOB, PRIMARY KEY (hash, model))",
    );
    const insert = shipped.prepare("INSERT INTO vectors VALUES (?, ?, ?)");
    const row = (text: string, model: string, values: number[]) =>
      insert.run(
        createHash("sha256").update(text).digest("hex"),
        model,
        new Uint8Array(Float32Array.from(values).buffer),
      );
    row("hello", "a", [1, 0]);
    row("world", "a", [0, 1]);
    row("hello", "b", [0, 1]);
    shipped.close();
    const before = readFileSync(sharedVectorsPath);
    const index = new MemoryIndex({
      worldDir: dir,
      vectorsPath: path.join(dir, "own.sqlite"),
      sharedVectorsPath,
      model: "a",
      workspaceDir: () => undefined,
    });
    expect(index.vectorOf("hello")).toEqual(Float32Array.from([1, 0]));
    // The world's own, once it has one, wins.
    index.addVectors([["world", [1, 0]]]);
    index.useVectors("b");
    index.useVectors("a");
    expect(index.vectorOf("world")).toEqual(Float32Array.from([1, 0]));
    expect(readFileSync(sharedVectorsPath).equals(before)).toBe(true);
    // Another model reads only its own rows.
    index.useVectors("b");
    expect(index.vectorOf("hello")).toEqual(Float32Array.from([0, 1]));
    expect(index.vectorOf("world")).toBeUndefined();
  });

  it("loads the shipped vectors again when a world update replaces them, and ignores a file of mixed sizes", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "kazusa-vectors-"));
    const sharedVectorsPath = path.join(dir, "shipped.sqlite");
    const ship = (rows: Array<[string, number[]]>) => {
      rmSync(sharedVectorsPath, { force: true });
      const db = new DatabaseSync(sharedVectorsPath);
      db.exec(
        "CREATE TABLE vectors (hash TEXT, model TEXT, vector BLOB, PRIMARY KEY (hash, model))",
      );
      const insert = db.prepare("INSERT INTO vectors VALUES (?, 'a', ?)");
      for (const [text, values] of rows)
        insert.run(
          createHash("sha256").update(text).digest("hex"),
          new Uint8Array(Float32Array.from(values).buffer),
        );
      db.close();
    };
    ship([["hello", [1, 0]]]);
    const index = new MemoryIndex({
      worldDir: dir,
      vectorsPath: path.join(dir, "own.sqlite"),
      sharedVectorsPath,
      model: "a",
      workspaceDir: () => undefined,
    });
    expect(index.vectorOf("hello")).toEqual(Float32Array.from([1, 0]));
    ship([
      ["hello", [0, 1]],
      ["world", [1, 0]],
    ]);
    index.useVectors("a");
    expect(index.vectorOf("hello")).toEqual(Float32Array.from([0, 1]));
    ship([
      ["hello", [0, 1]],
      ["world", [1, 0, 0]],
    ]);
    index.useVectors("a");
    expect(index.vectorOf("hello")).toBeUndefined();
    expect(index.vectorOf("world")).toBeUndefined();
  });

  it("embeds as usual when the shipped file isn't a vectors database", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "kazusa-vectors-"));
    const sharedVectorsPath = path.join(dir, "shipped.sqlite");
    writeFileSync(sharedVectorsPath, "not sqlite");
    const index = new MemoryIndex({
      worldDir: dir,
      vectorsPath: path.join(dir, "own.sqlite"),
      sharedVectorsPath,
      model: "a",
      workspaceDir: () => undefined,
    });
    index.addVectors([["hello", [1, 0]]]);
    expect(index.vectorOf("hello")).toEqual(Float32Array.from([1, 0]));
  });

  it("files vectors embedded before a switch under the model that made them", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "kazusa-vectors-"));
    const index = new MemoryIndex({
      worldDir: dir,
      vectorsPath: path.join(dir, "vectors.sqlite"),
      model: "a",
      workspaceDir: () => undefined,
    });
    index.useVectors("b");
    index.addVectors([["hello", [1, 0]]], "a");
    expect(index.vectorOf("hello")).toBeUndefined();
    index.useVectors("a");
    expect(index.vectorOf("hello")).toEqual(Float32Array.from([1, 0]));
  });
});
