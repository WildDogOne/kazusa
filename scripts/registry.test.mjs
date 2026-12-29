import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findRegistry, isAddress } from "./registry.mjs";

afterEach(() => vi.unstubAllGlobals());

describe("isAddress", () => {
  it.each([
    ["https://example.com/a", true],
    ["http://localhost:3000/a", true],
    ["http://lab.localhost/a", true],
    ["http://127.0.0.1", true],
    ["http://[::1]:3000", true],
    ["http://example.com/a", false],
    ["http://example.com#.localhost/", false],
    ["http://localhost@example.com/", false],
    ["http://localhost.example.com/", false],
    ["http://127.0.0.1.example.com/", false],
    ["https://", false],
    ["ext::sh -c id", false],
    ["file:///etc/passwd", false],
  ])("%s: %s", (url, taken) => {
    expect(isAddress(url)).toBe(taken);
  });
});

describe("findRegistry", () => {
  /** A registry at `origin` whose one world is in `repository`. */
  function registryAt(origin, repository, worlds = "/worlds") {
    const world = {
      id: "1",
      name: "Harbor",
      page: `${origin}/harbor`,
      repository,
      version: "1.0.0",
      commit: "a".repeat(40),
    };
    vi.stubGlobal("fetch", async (url) =>
      Response.json(
        new URL(url).pathname.startsWith("/.well-known/")
          ? { name: "Harbor Registry", "worlds.v1": worlds }
          : { data: [world] },
      ),
    );
    return findRegistry(origin);
  }

  it("won't be sent to this machine by one elsewhere", async () => {
    const elsewhere = "https://example.com";
    const local = "http://localhost:18789";
    const good = await registryAt(elsewhere, "https://example.org/harbor.git");
    await expect(good.list()).resolves.toHaveLength(1);
    const bad = await registryAt(elsewhere, `${local}/harbor.git`);
    await expect(bad.list()).rejects.toThrow("doesn't know");
    const worlds = await registryAt(elsewhere, elsewhere, `${local}/worlds`);
    await expect(worlds.list()).resolves.toEqual([]);
    for (const host of [
      "localhost",
      "127.0.0.1",
      "[::1]",
      "[::ffff:127.0.0.1]",
    ]) {
      const secure = await registryAt(elsewhere, `https://${host}/harbor.git`);
      await expect(secure.list()).rejects.toThrow("doesn't know");
    }
    const building = await registryAt(local, `${local}/harbor.git`);
    await expect(building.list()).resolves.toHaveLength(1);
  });

  it("goes by the limits it states, and by none it has no word for", async () => {
    const limitsOf = async (limits) => {
      vi.stubGlobal("fetch", async () =>
        Response.json({ name: "Harbor Registry", limits }),
      );
      return (await findRegistry("https://example.com")).limits;
    };
    await expect(
      limitsOf({ all: { files: 3, weight: 1 }, music: { bytes: 5 } }),
    ).resolves.toEqual({ all: { files: 3 } });
    await expect(limitsOf()).resolves.toEqual({});
    await expect(limitsOf({ all: "lots" })).resolves.toEqual({});
  });

  it("follows a site that moved, but not to this machine", async () => {
    const asked = [];
    const moved = (to) => {
      asked.length = 0;
      vi.stubGlobal("fetch", async (url) => {
        asked.push(new URL(url).origin);
        return url.startsWith("https://example.com")
          ? new Response(null, { status: 308, headers: { location: to } })
          : Response.json({ name: "Harbor Registry" });
      });
      return findRegistry("https://example.com");
    };
    await expect(moved("https://www.example.com/r")).resolves.toMatchObject({
      origin: "https://example.com",
    });
    await expect(moved("http://127.0.0.1:18789/r")).resolves.toBeUndefined();
    expect(asked).toEqual(["https://example.com"]);
    // One that leads round is no registry either.
    await expect(moved("https://example.com/r")).resolves.toBeUndefined();
  });
});

describe("a registry of plain files", () => {
  let server;
  afterEach(() => server.close());

  /**
   * One with `worlds`, on a host that has never heard of worlds: it ignores
   * what follows a `?`, sends who asks for a folder to its slash, and has a
   * page of its own for what isn't there.
   */
  async function filesOf(worlds) {
    const folder = mkdtempSync(path.join(tmpdir(), "kazusa-files-"));
    server = createServer((request, response) => {
      const { pathname } = new URL(request.url, "http://localhost");
      const file = path.join(folder, pathname);
      if (existsSync(file) && statSync(file).isFile())
        return response.end(readFileSync(file));
      const index = path.join(file, "index.html");
      if (!existsSync(index)) {
        response.writeHead(404, { "content-type": "text/html" });
        return response.end("<h1>Not found</h1>");
      }
      if (pathname.endsWith("/")) return response.end(readFileSync(index));
      response.writeHead(301, { location: `${pathname}/` });
      response.end();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const all = worlds.map(({ id, page }) => ({
      id,
      name: id,
      page: `${origin}${page}`,
      repository: `https://git.example/${id}.git`,
      version: "1.2.0",
      commit: "a".repeat(40),
    }));
    const put = (name, content) => {
      mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
      writeFileSync(path.join(folder, name), JSON.stringify(content));
    };
    put(".well-known/kazusa-registry.json", {
      name: "Files",
      "worlds.v1": "/worlds/",
    });
    put("worlds/index.html", { data: all });
    for (const world of all) put(`worlds/${world.id}`, { data: world });
    return { origin, registry: await findRegistry(origin) };
  }

  it("lists its worlds, tells of each, and takes none", async () => {
    const { registry } = await filesOf([
      { id: "moor", page: "/moor" },
      { id: "harbor", page: "/harbor" },
    ]);
    expect(registry.publishes).toBe(false);
    const ids = (await registry.list()).map(({ id }) => id);
    expect(ids).toEqual(["moor", "harbor"]);
    await expect(registry.world("harbor")).resolves.toMatchObject({
      id: "harbor",
      version: "1.2.0",
    });
    await expect(registry.world("gone")).resolves.toBeUndefined();
  });

  it("has the world at an address found in its list, and no other", async () => {
    const { origin, registry } = await filesOf([
      { id: "moor", page: "/moor" },
      { id: "all", page: "/worlds.html" },
      { id: "fog", page: "/worlds.html?w=fog" },
      { id: "moss", page: "/worlds.html#moss" },
      { id: "harbor", page: "/bob/harbor/" },
    ]);
    const at = async (address) =>
      (await registry.at(`${origin}${address}`))?.id;
    await expect(at("/moor")).resolves.toBe("moor");
    await expect(at("/moor/")).resolves.toBe("moor");
    await expect(at("/moor?from=chat#top")).resolves.toBe("moor");
    await expect(at("/worlds.html?w=fog")).resolves.toBe("fog");
    await expect(at("/worlds.html?w=fog#top")).resolves.toBe("fog");
    await expect(at("/worlds.html#moss")).resolves.toBe("moss");
    await expect(at("/bob/harbor")).resolves.toBe("harbor");
    await expect(at("/moors")).resolves.toBeUndefined();
    // Another's page may end in its ID.
    await expect(at("/alice/harbor")).resolves.toBeUndefined();
  });

  it("doesn't give its only world for an address of none", async () => {
    const { origin, registry } = await filesOf([{ id: "a1", page: "/moor" }]);
    // Some registries have another address for a world, which ends in its ID.
    await expect(registry.at(`${origin}/start/A1`)).resolves.toBeDefined();
    await expect(registry.at(`${origin}/harbor`)).resolves.toBeUndefined();
  });
});
