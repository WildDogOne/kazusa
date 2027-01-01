import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SYSTEM_AGENT_INCLUDE as SCRIPT_INCLUDE } from "../../../../scripts/system-agent.mjs";
import { execFileSync } from "node:child_process";
import {
  createSetup,
  sdkScript,
  SetupRequestSchema,
  SYSTEM_AGENT_INCLUDE,
  type Catalog,
  type KeyStore,
} from "./setup";

function write(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** Auth profiles by provider, without OpenClaw. */
function memoryStore(
  entries = new Map<string, string>(),
): KeyStore & { entries: Map<string, string> } {
  return {
    entries,
    saved: async () => [...entries.keys()],
    set: async (provider, key) => {
      entries.set(provider, key);
    },
  };
}

const readPackage = (dir: string): unknown =>
  JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));

/**
 * The fixture's world folders as downloaded worlds, and `remote` (`id` to a
 * folder elsewhere) as worlds on offer that a clone copies in, without git.
 */
function folderCatalog(
  app: string,
  remote = new Map<string, string>(),
  hold?: Promise<void>,
): Catalog & { readonly cloned: string[] } {
  const worlds = path.join(app, "worlds");
  const live = path.join(app, "world");
  const sources = () =>
    new Map([
      ...readdirSync(worlds, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() &&
            existsSync(path.join(worlds, entry.name, "package.json")),
        )
        .map(({ name }): [string, string] => [name, path.join(worlds, name)]),
      ...remote,
    ]);
  const cloned: string[] = [];
  let here: string | undefined;
  return {
    cloned,
    list: async () =>
      [...sources()].map(([id, source]) => ({
        id,
        downloaded: here === id,
        package: readPackage(here === id ? live : source),
      })),
    // As `world.mjs clone` does, without git: the picked world copied
    // into `world/`, replacing another pick that wasn't set up.
    download: async (id, onProgress) => {
      if (here === id) return;
      const source = sources().get(id);
      if (!source) throw new Error(`No world ${id} is listed.`);
      if (existsSync(path.join(live, "openclaw.json")))
        throw new Error("A world is set up already.");
      onProgress?.({ stage: "receiving", percent: 40 });
      await hold;
      for (const part of [".git", "package.json", "shared", "workspaces"])
        rmSync(path.join(live, part), { recursive: true, force: true });
      cpSync(source, live, { recursive: true });
      cloned.push(id);
      here = id;
    },
  };
}

/** A repo-shaped folder with a world that has a cast and one that doesn't. */
function fixture(): string {
  const root = mkdtempSync(path.join(tmpdir(), "kazusa-setup-"));
  const app = path.join(root, "apps/kazusa");
  write(
    path.join(app, "base.json"),
    JSON.stringify({
      systemAgent: { skills: ["kazusa"] },
      config: {
        agents: {
          defaults: {
            heartbeat: { every: "0m" },
            models: { "openrouter/z-ai/glm-5.3-flash": {} },
            model: { primary: "openrouter/z-ai/glm-5.3-flash" },
          },
        },
        plugins: {
          entries: {
            kazusa: {
              config: {
                memory: { sleep: { enabled: true } },
                // An unknown id is dropped from the guide.
                models: { providers: ["openrp", "nobody", "openrouter"] },
              },
            },
          },
        },
      },
    }),
  );
  const world = (id: string, agents: string[]) => {
    write(
      path.join(app, "worlds", id, "package.json"),
      JSON.stringify({
        name: id,
        displayName: id,
        version: "1.0.0",
        description: id,
        kazusa: {
          systemAgent: "admin",
          defaultGroup: "crew",
          config: {
            user: { id: "user:me" },
            memory: { sleep: { enabled: true } },
          },
        },
      }),
    );
    write(path.join(app, "worlds", id, "shared/wiki/index.md"), "wiki");
    for (const agent of agents)
      write(
        path.join(app, "worlds", id, "workspaces", agent, "IDENTITY.md"),
        `---\nname: "${agent.toUpperCase()}"\n---\n`,
      );
  };
  world("cast-world", ["admin", "ann", "bo", "cy"]);
  world("starter", ["admin"]);
  const cards = path.join(app, "worlds/cast-world/shared/wiki");
  write(
    path.join(cards, "entities/characters/ann.md"),
    '---\nname: Ann Lee\ngroups: { everyone: heard of, crew: close, "Port": knows }\n---\n',
  );
  write(
    path.join(cards, "entities/characters/bo.md"),
    "---\ngroups:\n  - crew\n  - Port\n---\n",
  );
  write(
    path.join(cards, "entities/characters/cy.md"),
    // The crew has only heard of Cy, so Cy isn't in it.
    "---\ngroups:\n  lone: knows\n  Port: close\n  crew: heard of\n---\n",
  );
  write(path.join(cards, "concepts/crew.md"), '---\nname: "The Crew"\n---\n');
  return app;
}

describe("sdkScript", () => {
  it("imports the SDK by file URL, which Windows needs for a drive path", () => {
    const [, , code] = sdkScript(
      "Z:\\Kazusa\\node_modules\\openclaw\\dist\\plugin-sdk\\provider-auth.js",
      "",
      true,
    );
    expect(code).toContain(
      'import("file:///Z:/Kazusa/node_modules/openclaw/dist/plugin-sdk/provider-auth.js")',
    );
  });

  it("loads OpenClaw's SDK in a child Node process", () => {
    const sdk = path.resolve(
      __dirname,
      "../../../../node_modules/openclaw/dist/plugin-sdk/provider-auth.js",
    );
    const out = execFileSync(
      process.execPath,
      sdkScript(
        sdk,
        "process.stdout.write(typeof sdk.ensureAuthProfileStore);",
      ),
      { encoding: "utf8" },
    );
    expect(out).toBe("function");
  });
});

describe("setup", () => {
  let app: string;
  let store: ReturnType<typeof memoryStore>;
  const createSetupHere = (dir: string, catalog = folderCatalog(dir)) =>
    createSetup(dir, store, catalog);
  beforeEach(() => {
    app = fixture();
    store = memoryStore();
  });
  const config = () =>
    JSON.parse(readFileSync(path.join(app, "world/openclaw.json"), "utf8"));

  it("lists worlds, with the picked one's characters, starting from scratch last", async () => {
    const setup = createSetupHere(app);
    await setup.prepare("cast-world");
    const status = await setup.status();
    expect(status).toMatchObject({
      configured: false,
      savedKey: null,
      preset: null,
    });
    // In config order, labelled and linked from the provider catalog.
    expect(status.providers).toEqual([
      expect.objectContaining({
        id: "openrp",
        label: "OpenRP",
        keysUrl: "https://openrp.ai/settings/api-keys",
      }),
      expect.objectContaining({ id: "openrouter", label: "OpenRouter" }),
    ]);
    expect(status.worlds.map(({ id }) => id)).toEqual([
      "cast-world",
      "starter",
    ]);
    // The system agent's face is in the cast like anyone.
    expect(status.worlds[0]?.characters).toEqual([
      { id: "admin", name: "ADMIN" },
      { id: "ann", name: "Ann Lee", groups: ["crew", "Port"] },
      { id: "bo", name: "bo", groups: ["crew", "Port"] },
      { id: "cy", name: "cy", groups: ["lone", "Port"] },
    ]);
    expect(status.worlds[0]?.groupNames).toEqual({ crew: "The Crew" });
    expect(status.worlds[1]?.characters).toEqual([]);
  });

  it("says which of a world's own files act on their own", async () => {
    const setup = createSetupHere(app);
    const write = (file: string) => {
      const full = path.join(app, "world", file);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, "");
    };
    await setup.prepare("cast-world");
    write("shared/wiki/places/pier.md");
    write("shared/.DS_Store");
    expect((await setup.prepare("cast-world")).includes).toEqual([]);
    write("shared/skills/bake/SKILL.md");
    expect((await setup.prepare("cast-world")).includes).toEqual(["skills"]);
    write("shared/tides/index.mjs");
    expect((await setup.prepare("cast-world")).includes).toEqual([
      "code",
      "skills",
    ]);
  });

  it("lists a world not yet downloaded by its package.json, and downloads it when picked", async () => {
    const elsewhere = mkdtempSync(path.join(tmpdir(), "kazusa-remote-"));
    renameSync(
      path.join(app, "worlds/cast-world"),
      path.join(elsewhere, "cast-world"),
    );
    const catalog = folderCatalog(
      app,
      new Map([["cast-world", path.join(elsewhere, "cast-world")]]),
    );
    const setup = createSetupHere(app, catalog);
    const listed = (await setup.status()).worlds.find(
      ({ id }) => id === "cast-world",
    );
    expect(listed).toMatchObject({ downloaded: false, characters: [] });
    const picked = await setup.prepare("cast-world");
    expect(picked).toMatchObject({
      downloaded: true,
      defaultCast: ["ann", "bo", "admin"],
    });
    expect(picked.characters.map(({ id }) => id)).toEqual([
      "admin",
      "ann",
      "bo",
      "cy",
    ]);
    // Picked again (a reload): already there.
    await setup.prepare("cast-world");
    expect(catalog.cloned).toEqual(["cast-world"]);
  });

  it("says when the world it downloaded was made with a newer Kazusa", async () => {
    const catalog = folderCatalog(app);
    let newerKazusa: string | null = "0.13.0";
    const setup = createSetupHere(app, {
      ...catalog,
      download: async (...picked) => {
        await catalog.download(...picked);
        return { id: "cast-world", newerKazusa };
      },
    });
    await expect(setup.prepare("cast-world")).resolves.toMatchObject({
      newerKazusa: "0.13.0",
    });
    newerKazusa = null;
    await expect(setup.prepare("cast-world")).resolves.toMatchObject({
      newerKazusa: null,
    });
  });

  it("shares one download between requests for the same world", async () => {
    let finish = () => {};
    let downloads = 0;
    const catalog = folderCatalog(app);
    const setup = createSetupHere(app, {
      ...catalog,
      download: async (id, onProgress, signal) => {
        downloads += 1;
        await new Promise<void>((resolve) => (finish = resolve));
        return catalog.download(id, onProgress, signal);
      },
    });
    const first = setup.prepare("cast-world");
    const again = setup.prepare("cast-world");
    finish();
    await expect(again).resolves.toMatchObject({ downloaded: true });
    await first;
    expect(downloads).toBe(1);
  });

  it("downloads a world chosen without picking it first", async () => {
    const elsewhere = mkdtempSync(path.join(tmpdir(), "kazusa-remote-"));
    renameSync(
      path.join(app, "worlds/cast-world"),
      path.join(elsewhere, "cast-world"),
    );
    const catalog = folderCatalog(
      app,
      new Map([["cast-world", path.join(elsewhere, "cast-world")]]),
    );
    await createSetupHere(app, catalog).apply({
      world: "cast-world",
      cast: ["ann"],
    });
    expect(catalog.cloned).toEqual(["cast-world"]);
    expect(existsSync(path.join(app, "world/workspaces/ann"))).toBe(true);
  });

  it("reads groups off the cast's pages, skipping groups of one", async () => {
    const world = await createSetupHere(app).prepare("cast-world");
    expect(world?.groups).toEqual([
      {
        field: "groups",
        groups: [
          { name: "Port", ids: ["ann", "bo", "cy"] },
          { name: "The Crew", ids: ["ann", "bo"] },
        ],
      },
    ]);
    // A page's name wins over the old IDENTITY.md.
    expect(world?.characters.find(({ id }) => id === "ann")?.name).toBe(
      "Ann Lee",
    );
    expect(world?.defaultCast).toEqual(["ann", "bo", "admin"]);
  });

  it("reads character summaries, aliases, workspace avatars, defaultGroup by display name, and defaultUserCharacter", async () => {
    const template = path.join(app, "worlds", "cast-world", "package.json");
    const pkg = JSON.parse(readFileSync(template, "utf8")) as {
      kazusa: Record<string, unknown>;
    };
    pkg.kazusa.defaultGroup = "The Crew";
    pkg.kazusa.defaultUserCharacter = "bo";
    writeFileSync(template, JSON.stringify(pkg));
    write(
      path.join(
        app,
        "worlds/cast-world/shared/wiki/entities/characters/ann.md",
      ),
      [
        "---",
        "name: Ann Lee # full name",
        'short_name: " Annie " # preferred name',
        "aliases: [Annie, A.L.]",
        "summary: First mate of [[crew]] at [[Port]].",
        "in:",
        "  crew: close",
        "  Port: knows",
        "---",
        "",
        "Ann steers the ship.",
      ].join("\n"),
    );
    write(
      path.join(app, "worlds/cast-world/workspaces/ann/avatar.png"),
      "fake-png",
    );

    const setup = createSetupHere(app);
    const world = await setup.prepare("cast-world");
    expect(world.defaultCast).toEqual(["ann", "bo", "admin"]);
    expect(world.defaultUserCharacter).toBe("bo");
    const ann = world.characters.find(({ id }) => id === "ann");
    expect(ann).toMatchObject({
      id: "ann",
      name: "Ann Lee",
      shortName: "Annie",
      summary: "First mate of The Crew at Port.",
      aliases: ["Annie", "A.L."],
      groups: ["crew", "Port"],
    });
    expect(ann?.avatarUrl).toMatch(/^\/setup\/avatar\?id=ann&v=/);
    const avatar = await setup.avatar("ann");
    expect(avatar?.contentType).toBe("image/png");
    expect(await setup.avatar("../escape")).toBeUndefined();
  });

  it.each(['""', "", "{ a: knows, b: invalid }", "42", "[broken"])(
    "preserves the full name and summary when short_name is invalid (%s)",
    async (value) => {
      const card = "worlds/cast-world/shared/wiki/entities/characters/ann.md";
      write(
        path.join(app, card),
        `---\nname: Ann Lee\nshort_name: ${value}\nsummary: First mate.\n---\n`,
      );
      const world = await createSetupHere(app).prepare("cast-world");
      const ann = world.characters.find(({ id }) => id === "ann");
      expect(ann).toMatchObject({ name: "Ann Lee", summary: "First mate." });
      expect(ann).not.toHaveProperty("shortName");
    },
  );

  it("makes a world from the choices, keeping the template untouched", async () => {
    const catalog = folderCatalog(app);
    const setup = createSetupHere(app, catalog);
    await setup.apply({
      world: "cast-world",
      cast: ["ann"],
      startAt: "2027-01-01T06:30",
      key: { provider: "openrouter", value: "sk-test" },
    });
    const made = config();
    expect(Object.keys(made.agents.entries).sort()).toEqual([
      "admin",
      "ann",
      "bo",
      "console",
      "cy",
    ]);
    // The console is the system agent, its entry the include alone; who it
    // wears is a character like the rest.
    expect(made.agents.defaults.systemAgent.agentId).toBe("console");
    expect(made.agents.entries.console).toEqual({
      $include: SYSTEM_AGENT_INCLUDE,
    });
    expect(made.agents.entries.admin).toEqual({
      workspace: "./workspaces/admin",
    });
    expect(
      JSON.parse(
        readFileSync(path.join(app, "world", SYSTEM_AGENT_INCLUDE), "utf8"),
      ),
    ).toEqual({
      workspace: "./.state/kazusa/console",
      identity: { name: "Console" },
      cwd: path.join(app, "world"),
      skills: ["kazusa"],
    });
    expect(SYSTEM_AGENT_INCLUDE).toBe(SCRIPT_INCLUDE);
    const kazusa = made.plugins.entries.kazusa.config;
    expect(kazusa.stage).toEqual({
      defaultOnstage: false,
      cast: ["ann", "admin"],
    });
    expect(kazusa.clock).toEqual({
      startAt: "2027-01-01T06:30:00.000Z",
    });
    expect(kazusa.memory).toEqual({ sleep: { enabled: true } });
    expect(store.entries.get("openrouter")).toBe("sk-test");
    expect(made.agents.defaults.model).toEqual({
      primary: "openrouter/z-ai/glm-5.3-flash",
    });
    expect(existsSync(path.join(app, "world/.state/.env"))).toBe(false);
    // Every start copies the console's skills in; setup links nothing.
    expect(existsSync(path.join(app, "world/workspaces/admin/.agents"))).toBe(
      false,
    );
    expect(catalog.cloned).toEqual(["cast-world"]);
    expect((await setup.status()).configured).toBe(true);
  });

  it("merges a template's plugins into the generated native config", async () => {
    const source = path.join(app, "worlds/cast-world/package.json");
    const manifest = JSON.parse(readFileSync(source, "utf8"));
    manifest.kazusa.plugins = {
      load: { paths: ["./shared/duty", "./shared/duty"] },
      entries: { duty: { enabled: true, config: { daysAhead: 2 } } },
    };
    write(source, JSON.stringify(manifest));
    const basePath = path.join(app, "base.json");
    const base = JSON.parse(readFileSync(basePath, "utf8"));
    base.config.plugins.allow = ["kazusa", "provider"];
    base.config.plugins.load = { paths: ["../plugins/kazusa"], watch: false };
    base.config.plugins.slots = { contextEngine: "kazusa" };
    base.config.plugins.entries.provider = {
      enabled: true,
      config: { keep: true },
    };
    write(basePath, JSON.stringify(base));
    await createSetupHere(app, folderCatalog(app)).apply({
      world: "cast-world",
      cast: ["ann"],
    });
    const made = config();
    expect(made.plugins.allow).toEqual(["kazusa", "provider", "duty"]);
    expect(made.plugins.load).toEqual({
      paths: ["../plugins/kazusa", "./shared/duty"],
      watch: false,
    });
    expect(made.plugins.slots).toEqual({ contextEngine: "kazusa" });
    expect(made.plugins.entries.duty).toEqual({
      enabled: true,
      config: { daysAhead: 2 },
    });
    expect(made.plugins.entries.provider).toEqual(
      base.config.plugins.entries.provider,
    );
    expect(made.plugins.entries.kazusa.config.stage.cast).toEqual([
      "ann",
      "admin",
    ]);
    expect(made.agents.defaults.model).toEqual(
      base.config.agents.defaults.model,
    );
  });

  it("keeps the world's system agent active, even when nobody picked it", async () => {
    const setup = createSetupHere(app);
    await setup.apply({ world: "cast-world", cast: ["ann"] });
    expect(config().plugins.entries.kazusa.config.stage.cast).toEqual([
      "ann",
      "admin",
    ]);
  });

  it("puts whoever is picked to play onstage, played from the first start", async () => {
    await createSetupHere(app, folderCatalog(app)).apply({
      world: "cast-world",
      cast: ["ann"],
      play: "bo",
    });
    const kazusa = config().plugins.entries.kazusa.config;
    expect(kazusa.stage).toEqual({
      defaultOnstage: false,
      cast: ["ann", "bo", "admin"],
    });
    expect(kazusa.user).toMatchObject({ defaultCharacter: "bo" });
  });

  it("plays nobody when nobody is picked, whatever the template's config says", async () => {
    const template = path.join(app, "worlds", "cast-world", "package.json");
    const pkg = JSON.parse(readFileSync(template, "utf8")) as {
      kazusa: { config?: Record<string, unknown> };
    };
    pkg.kazusa.config = {
      ...pkg.kazusa.config,
      user: { id: "user:me", name: "Me", defaultCharacter: "bo" },
    };
    writeFileSync(template, JSON.stringify(pkg));
    await createSetupHere(app, folderCatalog(app)).apply({
      world: "cast-world",
      cast: ["ann"],
    });
    expect(config().plugins.entries.kazusa.config.user).toEqual({
      id: "user:me",
      name: "Me",
    });
  });

  it("leaves a world without a cast running with everyone onstage", async () => {
    await createSetupHere(app).apply({
      world: "starter",
      cast: [],
      startAt: "2027-01-01T06:30",
    });
    const kazusa = config().plugins.entries.kazusa.config;
    expect(kazusa.stage).toBeUndefined();
    expect(kazusa.clock).toEqual({ startAt: "2027-01-01T06:30:00.000Z" });
  });

  it("takes a start only at a minute there is, in any year", () => {
    const takes = (startAt: string) =>
      SetupRequestSchema.safeParse({ world: "starter", startAt }).success;
    expect(["1200-12-24T03:30", "2028-02-29T23:59"].every(takes)).toBe(true);
    expect(
      [
        "2027-13-01T08:30",
        "2027-02-29T08:30",
        "2027-01-01T24:00",
        "2027-01-01T08:30Z",
        "2027-01-01T08:30:00",
      ].some(takes),
    ).toBe(false);
  });

  it("offers the start date a world's creator chose, if it is one", async () => {
    const template = path.join(app, "worlds", "cast-world", "package.json");
    const pkg = JSON.parse(readFileSync(template, "utf8")) as {
      kazusa: { defaultStartDate?: string };
    };
    const offered = async (defaultStartDate: string) => {
      pkg.kazusa.defaultStartDate = defaultStartDate;
      writeFileSync(template, JSON.stringify(pkg));
      const setup = createSetupHere(app, folderCatalog(app));
      return (await setup.prepare("cast-world")).startDate;
    };
    expect(await offered("2031-04-08")).toBe("2031-04-08");
    expect(await offered("2031")).toBe("2031");
    expect(await offered("1200")).toBe("1200");
    // No such year or day, and a time, which is never set.
    expect(await offered("0000")).toBeUndefined();
    expect(await offered("0000-01-01")).toBeUndefined();
    expect(await offered("2031-02-30")).toBeUndefined();
    expect(await offered("2031-04-08T07:30")).toBeUndefined();
  });

  it("saves the key for whichever offered provider was picked", async () => {
    await createSetupHere(app).apply({
      world: "starter",
      cast: [],
      key: { provider: "openrp", value: "sk-rp" },
    });
    expect(store.entries.get("openrp")).toBe("sk-rp");
    expect(store.entries.has("openrouter")).toBe(false);
    // The plugin picks the model from the keys there are; config stays as is.
    expect(config().agents.defaults.model).toEqual({
      primary: "openrouter/z-ai/glm-5.3-flash",
    });
  });

  it("refuses a key for a provider it doesn't offer", async () => {
    await expect(
      createSetupHere(app).apply({
        world: "starter",
        cast: [],
        key: { provider: "nobody", value: "k" },
      }),
    ).rejects.toThrow("Unknown provider");
    expect(store.entries.size).toBe(0);
  });

  it("picks up an unfinished run and keeps what is already there", async () => {
    const setup = createSetupHere(app);
    await setup.prepare("cast-world");
    store.entries.set("openrouter", "first");
    write(
      path.join(app, "world/workspaces/ann/IDENTITY.md"),
      "---\nname: EDITED\n---\n",
    );
    await setup.apply({
      world: "cast-world",
      cast: [],
      key: { provider: "openrp", value: "second" },
    });
    expect(store.entries.get("openrouter")).toBe("first");
    expect(store.entries.has("openrp")).toBe(false);
    expect(
      readFileSync(path.join(app, "world/workspaces/ann/IDENTITY.md"), "utf8"),
    ).toContain("EDITED");

    // Once done, another request changes nothing.
    const before = readFileSync(path.join(app, "world/openclaw.json"), "utf8");
    await setup.apply({ world: "starter", cast: ["bo"] });
    expect(readFileSync(path.join(app, "world/openclaw.json"), "utf8")).toBe(
      before,
    );
  });

  it("opens on the world a container was given, until a world is downloaded", async () => {
    vi.stubEnv("KAZUSA_WORLD", "cast-world");
    try {
      const setup = createSetupHere(app);
      expect((await setup.status()).preset).toBe("cast-world");
      // The player's own pick, downloaded but not set up: a reload keeps it.
      write(
        path.join(app, "world/.git/config"),
        '[remote "origin"]\n\turl = https://example.com/other.git\n',
      );
      expect((await setup.status()).preset).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("downloads the world it was given by the address it was given", async () => {
    const page = "https://example.com/me/harbor";
    const permanent = "https://example.com/start/1";
    vi.stubEnv("KAZUSA_WORLD", permanent);
    try {
      let world = { given: true, downloaded: false };
      const list = vi.fn(async (_given: string | null) => [
        { id: page, ...world, package: { name: "harbor", kazusa: {} } },
      ]);
      const setup = createSetupHere(app, { ...folderCatalog(app), list });
      expect(await setup.status()).toMatchObject({
        preset: permanent,
        worlds: [{ id: permanent, title: "harbor" }],
      });
      expect(list).toHaveBeenCalledWith(permanent);

      // Its registry can't be reached: the address, for the download to try.
      list.mockResolvedValueOnce([]);
      expect((await setup.status()).preset).toBe(permanent);

      // Once it's the one downloaded, a reload opens on it still.
      mkdirSync(path.join(app, "world/workspaces"), { recursive: true });
      write(
        path.join(app, "world/.git/config"),
        '[remote "origin"]\n\turl = https://example.com/harbor.git\n',
      );
      write(
        path.join(app, "world/package.json"),
        JSON.stringify({ name: "harbor", kazusa: {} }),
      );
      expect((await setup.status()).preset).toBeNull();
      world = { given: true, downloaded: true };
      expect((await setup.status()).preset).toBe(page);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reports a saved key on the next visit", async () => {
    const setup = createSetupHere(app);
    store.entries.set("openrouter", "k");
    expect(await setup.status()).toMatchObject({
      savedKey: expect.objectContaining({ id: "openrouter" }),
      configured: false,
    });
  });

  it("saves a key given before the guide, once, for an offered provider", async () => {
    const setup = createSetupHere(app);
    await expect(
      setup.presetKey({ provider: "nobody", value: "k" }),
    ).rejects.toThrow("Unknown provider");
    await setup.presetKey({ provider: "openrp", value: "given" });
    expect(await setup.status()).toMatchObject({
      savedKey: expect.objectContaining({ id: "openrp" }),
    });
    // A key saved already stays, as the guide keeps it.
    await setup.presetKey({ provider: "openrp", value: "again" });
    expect(store.entries.get("openrp")).toBe("given");
    // Once set up, the world's Gateway owns its keys.
    await setup.apply({ world: "starter", cast: [] });
    store.entries.clear();
    await setup.presetKey({ provider: "openrp", value: "late" });
    expect(store.entries.size).toBe(0);
  });

  it("sets an older Kazusa's world aside, never a clone, and starts over", async () => {
    const setup = createSetupHere(app);
    // An older Kazusa's world: set up, no clone of its creator's repository.
    write(path.join(app, "world/openclaw.json"), "{}");
    write(path.join(app, "world/workspaces/ann/MEMORY.md"), "Played.\n");
    write(path.join(app, "world/.state/.env"), "OPENCLAW_GATEWAY_TOKEN=t\n");
    write(path.join(app, "worlds/starter/package.json"), "{}");
    expect(setup.outdated()).toBe(true);
    await setup.startOver();
    expect(existsSync(path.join(app, "world"))).toBe(false);
    expect(existsSync(path.join(app, "worlds"))).toBe(false);
    const [aside] = readdirSync(path.join(app, "old-worlds"));
    expect(
      readFileSync(
        path.join(app, "old-worlds", aside, "workspaces/ann/MEMORY.md"),
        "utf8",
      ),
    ).toBe("Played.\n");
    expect(setup.outdated()).toBe(false);
    expect(setup.configured()).toBe(false);

    // A clone is this version's: never set aside.
    write(path.join(app, "world/openclaw.json"), "{}");
    write(
      path.join(app, "world/.git/config"),
      '[remote "origin"]\n\turl = https://example.com/w.git\n',
    );
    expect(setup.outdated()).toBe(false);
    await expect(setup.startOver()).rejects.toThrow("doesn't need replacing");
  });

  it("says how far the picked world's download has got while it runs", async () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => (release = resolve));
    const setup = createSetup(app, store, folderCatalog(app, undefined, hold));
    expect(setup.downloads()).toEqual({ progress: null });
    const pending = setup.prepare("cast-world");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(setup.downloads().progress).toMatchObject({
      stage: "receiving",
      percent: 40,
    });
    release();
    await pending;
    expect(setup.downloads()).toEqual({ progress: null });
  });

  it("combines defaultGroup, defaultGroups, and defaultCharacters into defaultCast", async () => {
    const template = path.join(app, "worlds", "cast-world", "package.json");
    const pkg = JSON.parse(readFileSync(template, "utf8")) as {
      kazusa: Record<string, unknown>;
    };
    pkg.kazusa.defaultGroup = undefined;
    pkg.kazusa.defaultGroups = ["crew"];
    pkg.kazusa.defaultCharacters = ["cy", "missing-id"];
    writeFileSync(template, JSON.stringify(pkg));

    const setup = createSetupHere(app);
    const castWorld = await setup.prepare("cast-world");
    expect(castWorld.defaultCast).toEqual(["ann", "bo", "cy", "admin"]);
  });

  it("refuses a world that does not exist", async () => {
    await expect(
      createSetupHere(app).apply({ world: "../../etc", cast: [] }),
    ).rejects.toThrow("Unknown world");
  });

  it("treats bundled worlds as ready without reading an unrelated live folder and cancels downloads cleanly", async () => {
    let aborted = false;
    let release = () => {};
    const hold = new Promise<void>((resolve) => (release = resolve));
    const catalog: Catalog = {
      list: async () => [
        {
          id: "starter",
          downloaded: true,
          bundled: true,
          package: {
            name: "starter",
            version: "0.3.0",
            description: "Empty starter.",
            kazusa: { title: "Start from scratch", systemAgent: "arona" },
          },
        },
      ],
      download: async (_id, _onProgress, signal) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          release();
        });
        await hold;
      },
    };
    const setup = createSetup(app, store, catalog);
    // Even if world/ holds something else, bundled starter reads its own package.
    write(path.join(app, "world/package.json"), "{}");
    const { worlds } = await setup.status();
    expect(worlds[0]).toMatchObject({
      id: "starter",
      downloaded: true,
      title: "Start from scratch",
      characters: [],
    });

    const pending = setup.prepare("starter").catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 10));
    await setup.cancelDownload();
    await pending;
    expect(aborted).toBe(true);
    expect(setup.downloads()).toEqual({ progress: null });
  });
});
