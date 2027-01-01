import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  symlinkSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyUpdate } from "../apps/kazusa/plugins/kazusa/src/world-update/apply.ts";
import { planUpdate } from "../apps/kazusa/plugins/kazusa/src/world-update/plan.ts";
import { commitTree } from "../apps/kazusa/plugins/kazusa/src/world-update/tree.ts";
import { availableUpdate } from "../apps/kazusa/plugins/kazusa/src/world/package.ts";
import {
  downloadedRelease,
  explainedAt,
  PLAY,
  standOn,
  worldGit,
} from "../apps/kazusa/plugins/kazusa/src/world/repo.ts";
import {
  loadGame,
  saveGame,
} from "../apps/kazusa/plugins/kazusa/src/world/saves.ts";
import { createSetup } from "../apps/web/lib/setup/setup.ts";
import {
  checkLiveWorld,
  checkPublish,
  cloneWorld,
  downloadLiveWorld,
  downloadSize,
  listWorlds,
  newerKazusaOf,
  liveSaves,
  publishWorld,
  SOURCES,
  WORLD,
} from "./world.mjs";

const git = (dir, ...args) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgSign=false",
      ...args,
    ],
    { cwd: dir, encoding: "utf8" },
  ).trim();

const put = (file, text) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

/** A published world `demo` with two releases, as its creator's repository. */
function published() {
  const repo = mkdtempSync(path.join(tmpdir(), "kazusa-demo-world-"));
  git(repo, "init", "--quiet", "--initial-branch=main");
  const release = (version, lore) => {
    put(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "demo-world",
        displayName: "Demo",
        version,
        kazusa: {},
      }),
    );
    put(path.join(repo, "shared/wiki/concepts/lore.md"), lore);
    put(path.join(repo, "workspaces/ami/SOUL.md"), "Ami.\n");
    put(path.join(repo, "workspaces/ami/stickers/happy.webp"), "\x00\x01");
    git(repo, "add", "-A");
    git(repo, "commit", "--quiet", "-m", `Release ${version}`);
    git(repo, "tag", `v${version}`);
  };
  release("0.1.0", "Old lore.\n");
  release("0.2.0", "New lore.\n");
  return repo;
}

/** A Kazusa copy whose sources list the published `demo`. */
function kazusa(source = published()) {
  const root = mkdtempSync(path.join(tmpdir(), "kazusa-world-"));
  put(
    path.join(root, SOURCES),
    JSON.stringify({ worlds: [{ id: "demo", provider: "git", url: source }] }),
  );
  return { root, source, live: path.join(root, WORLD) };
}

/** Where a picked world is cloned before it moves into `world/`. */
const cloning = (root) => path.join(root, "apps/kazusa/library/.world.cloning");

/** Whether `version` may follow `last`, as a registry counts. */
const isHigher = (version, last) =>
  last === null || version.localeCompare(last, "en", { numeric: true }) > 0;

/** A release the creator tags with notes, as Publish will. */
function release(source, version, file = "shared/wiki/concepts/more.md") {
  put(path.join(source, file), `${version}\n`);
  const pkg = JSON.parse(readFileSync(path.join(source, "package.json")));
  put(path.join(source, "package.json"), JSON.stringify({ ...pkg, version }));
  git(source, "add", "-A");
  git(source, "commit", "--quiet", "-m", `Release ${version}`);
  git(source, "tag", "-a", `v${version}`, "-m", `${version}: more lore.`);
  return git(source, "rev-parse", "HEAD");
}

describe("listWorlds and cloneWorld", () => {
  it("lists worlds by their package.json, then clones the picked one's newest release into world/", async () => {
    const { root, source, live } = kazusa();
    const [peeked] = await listWorlds(root);
    expect(peeked).toMatchObject({
      id: "demo",
      downloaded: false,
      package: { name: "demo-world", version: "0.2.0" },
    });
    git(source, "commit", "--quiet", "--allow-empty", "-m", "Unreleased");
    const seen = [];
    await cloneWorld(root, "demo", (p) => seen.push(p));
    expect(git(live, "rev-parse", PLAY)).toBe(
      git(source, "rev-parse", "v0.2.0^{commit}"),
    );
    expect(git(live, "symbolic-ref", "HEAD")).toBe(`refs/heads/${PLAY}`);
    // The release alone: no other branch or tag, so nothing unreleased is
    // ever fetched. (A local path's clone links every object; over the network
    // only the release's history comes down.)
    expect(git(live, "for-each-ref", "--format=%(refname)")).toBe(
      ["refs/heads/play", "refs/tags/v0.2.0"].join("\n"),
    );
    expect(git(live, "config", "core.autocrlf")).toBe("false");
    expect(git(live, "config", "maintenance.auto")).toBe("false");
    // The machine's config and runtime state are local.
    put(path.join(live, "openclaw.json"), "{}");
    put(path.join(live, ".state/db.sqlite"), "db");
    expect(git(live, "status", "--porcelain")).toBe("");
    expect(existsSync(cloning(root))).toBe(false);
    const [listed] = await listWorlds(root);
    expect(listed).toMatchObject({ id: "demo", downloaded: true });
    // Picked again: already here.
    await cloneWorld(root, "demo");
    expect(git(live, "status", "--porcelain")).toBe("");
    await expect(cloneWorld(root, "elsewhere")).rejects.toThrow(
      "No world elsewhere is listed.",
    );
  });

  it("replaces another pick that wasn't set up, never a world that was", async () => {
    const { root, source, live } = kazusa();
    await cloneWorld(root, "demo");
    const other = published();
    put(
      path.join(root, SOURCES),
      JSON.stringify({
        worlds: [
          { id: "demo", provider: "git", url: source },
          { id: "other", provider: "git", url: other },
        ],
      }),
    );
    await cloneWorld(root, "other");
    expect(git(live, "remote", "get-url", "origin")).toBe(other);
    put(path.join(live, "openclaw.json"), "{}");
    await expect(cloneWorld(root, "demo")).rejects.toThrow(/set up already/);
  });

  it("lists a world cloned from a repository nobody listed, by its URL", async () => {
    const { root, source } = kazusa();
    await cloneWorld(root, "demo");
    put(path.join(root, SOURCES), JSON.stringify({ worlds: [] }));
    expect(await listWorlds(root)).toMatchObject([
      { id: source, downloaded: true, package: { name: "demo-world" } },
    ]);
    await expect(
      cloneWorld(root, "http://plain.example/w.git"),
    ).rejects.toThrow("No world http://plain.example/w.git is listed.");
  });

  it("shows the cover a world's package.json names, before and after it's downloaded", async () => {
    const { root, source } = kazusa();
    const pkg = JSON.parse(readFileSync(path.join(source, "package.json")));
    const named = (cover) => {
      put(
        path.join(source, "package.json"),
        JSON.stringify({ ...pkg, kazusa: { cover } }),
      );
      git(source, "commit", "--quiet", "-am", `Cover ${cover}`);
    };
    put(path.join(source, "shared/cover.webp"), "\x00\x01");
    git(source, "add", "-A");
    named("shared/cover.webp");
    release(source, "0.3.0");
    const cover = `data:image/webp;base64,${Buffer.from("\x00\x01").toString("base64")}`;
    expect(await listWorlds(root)).toMatchObject([
      { downloaded: false, cover },
    ]);
    await cloneWorld(root, "demo");
    expect(await listWorlds(root)).toMatchObject([{ downloaded: true, cover }]);
    // Only a picture inside the repository, links resolved.
    put(path.join(root, "secret.webp"), "secret");
    symlinkSync(
      path.join(root, "secret.webp"),
      path.join(root, WORLD, "shared/link.webp"),
    );
    const pkgFile = path.join(root, WORLD, "package.json");
    put(
      pkgFile,
      JSON.stringify({ ...pkg, kazusa: { cover: "shared/link.webp" } }),
    );
    expect((await listWorlds(root))[0]).not.toHaveProperty("cover");
    for (const outside of ["../cover.webp", "..\\cover.webp", "package.json"]) {
      named(outside);
      const [peeked] = await listWorlds(kazusa(source).root);
      expect(peeked).not.toHaveProperty("cover");
    }
  });

  it("clones a pasted URL of a listed world as that world, and refuses a repository that isn't one", async () => {
    const { root, source } = kazusa();
    expect(await cloneWorld(root, `${source}/`)).toBe("demo");
    const { root: other } = kazusa();
    const plain = mkdtempSync(path.join(tmpdir(), "kazusa-not-a-world-"));
    git(plain, "init", "--quiet", "--initial-branch=main");
    put(path.join(plain, "README.md"), "Not a world.\n");
    git(plain, "add", "-A");
    git(plain, "commit", "--quiet", "-m", "Readme");
    put(
      path.join(other, SOURCES),
      JSON.stringify({
        worlds: [{ id: "plain", provider: "git", url: plain }],
      }),
    );
    await expect(cloneWorld(other, "plain")).rejects.toThrow(
      "isn't a Kazusa world",
    );
    // A package.json that names itself but isn't one, either.
    put(
      path.join(plain, "package.json"),
      JSON.stringify({ name: "x", kazusa: null }),
    );
    git(plain, "add", "-A");
    git(plain, "commit", "--quiet", "-m", "Not quite");
    await expect(cloneWorld(other, "plain")).rejects.toThrow(
      "isn't a Kazusa world",
    );
    // A world that carries this machine's own config never lands.
    put(
      path.join(plain, "package.json"),
      JSON.stringify({ name: "x", kazusa: {} }),
    );
    put(path.join(plain, "openclaw.json"), "{}");
    git(plain, "add", "-A");
    git(plain, "commit", "--quiet", "-m", "Brings config");
    await expect(cloneWorld(other, "plain")).rejects.toThrow(
      "carries openclaw.json",
    );
    expect(existsSync(path.join(other, WORLD, ".git"))).toBe(false);
  });

  it("lists a world whose package.json can't be read with why, and the rest still", async () => {
    const { root } = kazusa();
    await cloneWorld(root, "demo");
    put(path.join(root, SOURCES), JSON.stringify({ worlds: [] }));
    put(path.join(root, WORLD, "package.json"), "{ not json");
    const [entry] = await listWorlds(root);
    expect(entry).toHaveProperty("error");
  });

  it("shelves a listed world whole when another is picked, and moves it back in when it's picked again", async () => {
    const { root, source, live } = kazusa();
    await cloneWorld(root, "demo");
    const shelf = path.join(root, "apps/kazusa/library/demo");
    // Picking the starter instead shelves it, leaving this machine's state.
    put(path.join(live, "assets/cover.webp"), "cover");
    put(path.join(live, ".state/kept.txt"), "mine");
    put(
      path.join(root, "apps/kazusa/starter/package.json"),
      JSON.stringify({ name: "starter", kazusa: {} }),
    );
    await cloneWorld(root, "starter");
    expect(existsSync(path.join(shelf, "package.json"))).toBe(true);
    expect(existsSync(path.join(shelf, ".git"))).toBe(true);
    expect(existsSync(path.join(shelf, "assets/cover.webp"))).toBe(true);
    expect(existsSync(path.join(live, "assets"))).toBe(false);
    expect(existsSync(path.join(live, ".state/kept.txt"))).toBe(true);
    // Picking it again is a move: nothing is fetched.
    rmSync(source, { recursive: true, force: true });
    expect(await cloneWorld(root, "demo")).toBe("demo");
    expect(existsSync(shelf)).toBe(false);
    expect(
      readFileSync(path.join(live, "shared/wiki/concepts/lore.md"), "utf8"),
    ).toBe("New lore.\n");
  });

  it("keeps what the machine already has in world/, such as the Gateway's token", async () => {
    const { root, live } = kazusa();
    put(path.join(live, ".state/.env"), "OPENCLAW_GATEWAY_TOKEN=t\n");
    put(path.join(live, "shared/half-copied.md"), "From a run that died.\n");
    await cloneWorld(root, "demo");
    expect(readFileSync(path.join(live, ".state/.env"), "utf8")).toContain(
      "OPENCLAW_GATEWAY_TOKEN",
    );
    expect(existsSync(path.join(live, "shared/half-copied.md"))).toBe(false);
    expect(git(live, "status", "--porcelain")).toBe("");
  });

  it("finishes an install that was cut short, whatever it had put in world/", async () => {
    const { root, source, live } = kazusa();
    put(path.join(source, "assets/cover.webp"), "cover");
    release(source, "0.3.0");
    // Parts of the same world and of another, without the `.git` that would
    // have come last.
    put(path.join(live, "assets/half.webp"), "half");
    put(path.join(live, "tools/other-world.mjs"), "stray");
    put(path.join(live, ".state/kept.txt"), "mine");
    put(path.join(live, "openclaw.json.bak"), "{}");
    await cloneWorld(root, "demo");
    expect(git(live, "status", "--porcelain")).toBe("");
    expect(existsSync(path.join(live, "assets/cover.webp"))).toBe(true);
    expect(existsSync(path.join(live, "tools"))).toBe(false);
    expect(existsSync(path.join(live, ".state/kept.txt"))).toBe(true);
    expect(existsSync(path.join(live, "openclaw.json.bak"))).toBe(true);
  });

  it("finishes shelving a world that a stop cut short", async () => {
    const { root, live } = kazusa();
    await cloneWorld(root, "demo");
    put(path.join(live, "notes.copying"), "The player's own.\n");
    put(path.join(live, "shared/note.md"), "The player's own.\n");
    // The shelf got `shared/` whole, and not the `.git` that marks the shelf
    // whole. The stop came while `shared/` was being removed here: the note
    // is gone, the lore not yet.
    const shelf = path.join(root, "apps/kazusa/library/demo");
    cpSync(path.join(live, "shared"), path.join(shelf, "shared"), {
      recursive: true,
    });
    rmSync(path.join(live, "shared/note.md"));
    put(
      path.join(root, "apps/kazusa/starter/package.json"),
      JSON.stringify({ name: "starter", kazusa: {} }),
    );
    await cloneWorld(root, "starter");
    expect(git(shelf, "status", "--porcelain")).toBe("?? shared/note.md");
    expect(readFileSync(path.join(shelf, "shared/note.md"), "utf8")).toBe(
      "The player's own.\n",
    );
    expect(existsSync(path.join(shelf, "notes.copying"))).toBe(true);
    expect(existsSync(path.join(live, "notes.copying"))).toBe(false);
    // It is whole again, so picking it back is a move.
    expect(await cloneWorld(root, "demo")).toBe("demo");
    expect(existsSync(path.join(live, "shared/note.md"))).toBe(true);
  });

  it("leaves nothing when a clone fails", async () => {
    const { root, live } = kazusa(path.join(tmpdir(), "kazusa-nowhere-world"));
    await expect(cloneWorld(root, "demo")).rejects.toThrow();
    expect(existsSync(live)).toBe(false);
    expect(existsSync(cloning(root))).toBe(false);
  });

  it("says why a world can't be listed", async () => {
    const { root } = kazusa(path.join(tmpdir(), "kazusa-nowhere-world"));
    const [listed] = await listWorlds(root);
    expect(listed).toMatchObject({ id: "demo", error: expect.any(String) });
  });
});

describe("checkLiveWorld and downloadLiveWorld", () => {
  it("finds a newer release without fetching it, then fetches only its tag", async () => {
    const { root, source, live } = kazusa();
    expect(await checkLiveWorld(root)).toEqual({ checked: false });
    await cloneWorld(root, "demo");
    const here = git(live, "rev-parse", PLAY);
    expect(await checkLiveWorld(root)).toMatchObject({
      current: { commit: here, version: "0.2.0" },
      latest: { version: "0.2.0" },
      newer: false,
    });
    const next = release(source, "0.3.0");
    git(source, "commit", "--quiet", "--allow-empty", "-m", "Unreleased");
    // Off GitHub: no size, no page.
    expect(await checkLiveWorld(root)).toEqual({
      checked: true,
      current: { commit: here, version: "0.2.0" },
      latest: { commit: next, version: "0.3.0", url: null },
      newer: true,
      downloaded: false,
    });
    const seen = [];
    await downloadLiveWorld(root, (p) => seen.push(p));
    expect(git(live, "rev-parse", "v0.3.0^{commit}")).toBe(next);
    // Only the release: not the work pushed after it, and the world unmoved.
    expect(() =>
      git(live, "cat-file", "-e", git(source, "rev-parse", "HEAD")),
    ).toThrow();
    expect(git(live, "rev-parse", PLAY)).toBe(here);
    expect(await checkLiveWorld(root)).toMatchObject({
      latest: { version: "0.3.0", notes: "0.3.0: more lore." },
      newer: true,
      downloaded: true,
    });
    // Taken, as `world_update` leaves it.
    git(live, "update-ref", `refs/heads/${PLAY}`, next);
    expect(await checkLiveWorld(root)).toMatchObject({
      current: { commit: next, version: "0.3.0" },
      newer: false,
    });
  });

  it("doesn't offer the version the world is on again when its tag moved", async () => {
    const { root, source, live } = kazusa();
    await cloneWorld(root, "demo");
    const here = git(live, "rev-parse", PLAY);
    // The creator re-releases 0.2.0 on another commit.
    git(source, "commit", "--quiet", "--allow-empty", "-m", "Redo");
    git(source, "tag", "-f", "v0.2.0");
    expect(await checkLiveWorld(root)).toMatchObject({
      current: { commit: here, version: "0.2.0" },
      latest: { version: "0.2.0" },
      newer: false,
    });
  });

  it("counts a release as downloaded only once its tag is here", async () => {
    const { root, source, live } = kazusa();
    await cloneWorld(root, "demo");
    const next = release(source, "0.3.0");
    // The commit, fetched some other way, without its tag.
    git(live, "fetch", "--quiet", "--no-tags", source, `${next}:refs/fetched`);
    expect(await checkLiveWorld(root)).toMatchObject({
      newer: true,
      downloaded: false,
    });
  });
});

describe("downloadSize", () => {
  it("counts what a release has that the world's commit lacks, once each", () => {
    const tree = (files) =>
      new Map(
        Object.entries(files).map(([file, [sha, size]]) => [
          file,
          { sha, size },
        ]),
      );
    const from = tree({
      "package.json": ["p1", 10],
      "shared/wiki/places/hub.md": ["h1", 100],
      "workspaces/ami/SOUL.md": ["s1", 50],
    });
    const chapter = new Map(from).set("package.json", { sha: "p3", size: 12 });
    expect(downloadSize(from, chapter)).toBe(12);
    const to = tree({
      "package.json": ["p2", 11],
      "shared/wiki/places/hub.md": ["h2", 120],
      "workspaces/ami/SOUL.md": ["s1", 50],
      "workspaces/ami/portraits/happy.webp": ["w1", 5000],
      "workspaces/bo/portraits/happy.webp": ["w1", 5000],
    });
    // The same picture twice is downloaded once.
    expect(downloadSize(from, to)).toBe(11 + 120 + 5000);
  });
});

describe("a registry", () => {
  let server;
  afterEach(() => {
    vi.unstubAllEnvs();
    server?.close();
    server = undefined;
  });

  /** What a creator types: a wrong code, then the right one. */
  async function* codes() {
    yield "nope";
    yield "AB12";
  }

  /** Answers for the git repositories in `folder`, as git's own server does. */
  function serveGit(folder, request, response, pathname, search) {
    const backend = path.join(git(folder, "--exec-path"), "git-http-backend");
    const child = spawn(backend, {
      env: {
        PATH: process.env.PATH,
        GIT_PROJECT_ROOT: folder,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: pathname.slice("/git".length),
        QUERY_STRING: search.slice(1),
        REQUEST_METHOD: request.method,
        REMOTE_USER: "me",
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
        GIT_PROTOCOL: request.headers["git-protocol"] ?? "",
      },
    });
    child.stdin.on("error", () => {});
    request.pipe(child.stdin);
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.on("close", () => {
      const all = Buffer.concat(chunks);
      const end = all.indexOf("\r\n\r\n");
      for (const line of all.subarray(0, end).toString().split("\r\n")) {
        const [name, value] = line.split(": ");
        if (name === "Status") response.statusCode = Number.parseInt(value);
        else response.setHeader(name, value);
      }
      response.end(all.subarray(end + 4));
    });
  }

  /**
   * A stand-in registry with one world, which nobody finds there until it's
   * `listed`. It loses its first answer to `finish`, and its git isn't there
   * for the first upload. Until then its git wants the upload's key to fetch,
   * and always to push.
   */
  async function registry() {
    const folder = mkdtempSync(path.join(tmpdir(), "kazusa-registry-"));
    const repository = path.join(folder, "harbor");
    git(folder, "init", "--quiet", "--bare", "--initial-branch=main", "harbor");
    const seen = {
      started: [],
      finished: [],
      keys: 0,
      repository,
      world: null,
      listed: false,
    };
    /** The last version, or a higher one that's no longer there. */
    const last = () => seen.last ?? seen.world?.version ?? null;
    const login = `Basic ${Buffer.from("x-access-token:k").toString("base64")}`;
    server = createServer(async (request, response) => {
      if (request.url.startsWith("/git/")) {
        const { pathname, search } = new URL(request.url, seen.origin);
        const isKeyed = request.headers.authorization === login;
        const isPush = (pathname + search).includes("git-receive-pack");
        if (!isKeyed && (isPush || !seen.listed)) {
          response.writeHead(401, { "WWW-Authenticate": "Basic" });
          return response.end();
        }
        return serveGit(folder, request, response, pathname, search);
      }
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = raw ? JSON.parse(raw) : undefined;
      const answer = (data) => response.end(JSON.stringify({ data }));
      const refuse = (status, code, message) => {
        response.statusCode = status;
        response.end(JSON.stringify({ error: { code, message } }));
      };
      const { pathname, searchParams } = new URL(request.url, seen.origin);
      const page = `${seen.origin}/me/harbor`;
      if (seen.gone) return refuse(503, "down", "Down.");
      if (pathname === "/.well-known/kazusa-registry.json")
        return response.end(
          JSON.stringify({
            name: "Harbor Registry",
            "worlds.v1": "/worlds",
            "publish.v1": `${seen.origin}/publishes`,
            limits: seen.limits,
          }),
        );
      if (pathname === "/worlds" && seen.others && !searchParams.has("page"))
        return answer(seen.others);
      if (pathname === "/worlds")
        return answer(
          seen.world &&
            seen.listed &&
            [null, page, `${seen.origin}/start/1`].includes(
              searchParams.get("page"),
            )
            ? [seen.shown ?? seen.world]
            : [],
        );
      if (pathname === "/worlds/1")
        return seen.world && seen.listed
          ? answer(seen.shown ?? seen.world)
          : refuse(404, "gone", "Gone.");
      if (pathname === "/publishes") {
        seen.started.push(body);
        if (body.world === "gone") return refuse(404, "gone", "Gone.");
        return answer({ id: "1", secret: "s", page: `${seen.origin}/confirm` });
      }
      if (request.headers.authorization !== "Bearer s")
        return refuse(403, "not_yours", "No.");
      if (pathname.endsWith("/finish")) {
        seen.finished.push(body.commit);
        if (seen.finished.length === 1) return request.socket.destroy();
        if (
          seen.world?.commit !== body.commit &&
          !isHigher(body.version, last())
        )
          return refuse(422, "kazusa_version_refused", "Higher, please.");
        const main = git(repository, "rev-parse", "main");
        if (seen.world?.commit !== body.commit)
          seen.world = {
            id: "1",
            name: "Harbor",
            description: "By the sea.",
            author: "Me",
            cover: null,
            page,
            repository: `${seen.origin}/git/harbor`,
            version: body.version,
            commit: main,
          };
        // Took it, and can't say so.
        if (seen.mute) return refuse(500, "down", "Down.");
        return answer({
          status: seen.listed ? "released" : "reviewing",
          version: seen.answered ?? seen.world.version,
          page,
        });
      }
      if (body.code !== "AB12")
        return refuse(403, "kazusa_publish_code_wrong", "Wrong.");
      seen.keys++;
      answer({
        world: seen.answersFor ?? "1",
        repository: `${seen.origin}/git/${seen.keys === 1 || seen.isDown ? "down" : "harbor"}`,
        key: "k",
        package: "harbor",
        last: last(),
        parent: seen.world?.commit ?? null,
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    seen.origin = `http://127.0.0.1:${server.address().port}`;
    vi.stubEnv("KAZUSA_REGISTRIES", seen.origin);
    put(
      path.join(folder, ".gitconfig"),
      [
        // The person's own sign-in, which isn't for here.
        '[credential]\n\thelper = "!f() { echo username=me; echo password=mine; }; f"\n',
        // Asked for while nothing here can answer.
        `[url "${folder}/other.git"]\n\tinsteadOf = ${seen.origin}/git/other.git\n`,
      ].join(""),
    );
    vi.stubEnv("HOME", folder);
    return seen;
  }

  /** A world started from the starter, as setup leaves it. */
  async function started() {
    const { root, live } = kazusa();
    cpSync(
      path.join(import.meta.dirname, "../apps/kazusa/starter"),
      path.join(root, "apps/kazusa/starter"),
      { recursive: true },
    );
    await cloneWorld(root, "starter");
    const manifest = path.join(live, "package.json");
    const name = (displayName) =>
      put(
        manifest,
        JSON.stringify({
          ...JSON.parse(readFileSync(manifest, "utf8")),
          displayName,
        }),
      );
    return { root, live, name };
  }

  it("takes what its creator confirmed, then updates the same world", async () => {
    const seen = await registry();
    const { root, live, name } = await started();
    expect((await checkPublish(root)).problem).toBe("unnamed");
    name("Harbor");
    // A picture that says how it was made.
    const drawn = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "red" },
    })
      .withExif({ IFD0: { ImageDescription: "my address" } })
      .webp()
      .toBuffer();
    put(path.join(live, "shared/cover.webp"), drawn);
    put(path.join(live, "shared/wiki/characters/arona.md"), "# Arona\n");
    put(
      path.join(live, "workspaces/arona/MEMORY.md"),
      "# Arona\n\nI know the harbor.\n",
    );
    await expect(checkPublish(root)).resolves.toMatchObject({
      problem: null,
      page: null,
      version: null,
      next: "1.0.0",
    });
    const progress = [];
    const page = `${seen.origin}/me/harbor`;
    await expect(
      publishWorld(root, { codes: codes() }, (at) => progress.push(at)),
    ).resolves.toEqual({ version: "1.0.0", listed: false, page });
    const url = `${seen.origin}/confirm`;
    expect(progress.slice(0, 2)).toEqual([
      { stage: "confirming", percent: 0, url },
      { stage: "confirming", percent: 0, url, wrong: true },
    ]);
    // The first upload failed, and the first answer was lost.
    expect(seen.keys).toBe(2);
    expect(seen.finished).toHaveLength(2);
    // Only stages the dialog has words for.
    expect(new Set(progress.map(({ stage }) => stage))).toEqual(
      new Set(["confirming", "sending", "checking"]),
    );
    expect(git(seen.repository, "rev-parse", "main")).toBe(seen.finished[0]);
    const cover = execFileSync("git", ["show", "main:shared/cover.webp"], {
      cwd: seen.repository,
    });
    expect((await sharp(cover).metadata()).exif).toBeUndefined();

    put(path.join(live, "shared/wiki/concepts/tides.md"), "# Tides\n");
    await expect(checkPublish(root)).resolves.toMatchObject({
      problem: null,
      page,
      version: "1.0.0",
      next: "1.1.0",
    });
    // Someone who has since lived in it goes as they were published.
    put(path.join(live, "workspaces/arona/wiki/days/2026-10-24.md"), "A day");
    put(
      path.join(live, "workspaces/arona/MEMORY.md"),
      "# Arona\n\nA secret.\n",
    );
    await publishWorld(root, { codes: codes() }, () => {});
    expect(
      git(seen.repository, "show", "main:workspaces/arona/MEMORY.md"),
    ).toBe("# Arona\n\nI know the harbor.");
    expect(seen.started.map(({ world }) => world)).toEqual([null, "1"]);
    expect(git(seen.repository, "rev-parse", "main^")).toBe(seen.finished[0]);
    // The world stands on it, its game as it was.
    expect(git(live, "rev-parse", PLAY)).toBe(seen.world.commit);
    expect(
      readFileSync(path.join(live, "workspaces/arona/MEMORY.md"), "utf8"),
    ).toContain("A secret.");
    for (seen.listed of [false, true])
      await expect(checkLiveWorld(root)).resolves.toMatchObject({
        current: { version: "1.1.0" },
        newer: false,
      });

    // One that's gone from the registry starts again as a new world.
    git(live, "config", "kazusa.published.world", "gone");
    seen.world = null;
    await publishWorld(root, { codes: codes() }, () => {});
    expect(seen.started.slice(-2).map(({ world }) => world)).toEqual([
      "gone",
      null,
    ]);
    // The old one's versions would be taken for later ones of the new.
    expect(git(live, "tag")).toBe("v1.0.0");
  }, 40_000);

  it.each([
    { world: { version: "1.0.0", commit: "a".repeat(40) } },
    { last: "1.0.0" },
  ])(
    "sends nothing made for what has since changed: %o",
    async (change) => {
      const seen = await registry();
      const { root, name } = await started();
      name("Harbor");
      // Out from another machine, while the first upload here fails.
      const other = (at) => {
        if (at.stage === "sending") Object.assign(seen, change);
      };
      await expect(
        publishWorld(root, { codes: codes() }, other),
      ).rejects.toThrow("from elsewhere");
      expect(seen.keys).toBe(2);
      expect(git(seen.repository, "for-each-ref")).toBe("");
    },
    40_000,
  );

  const versionSent = (seen) =>
    JSON.parse(git(seen.repository, "show", "main:package.json")).version;

  it("goes out as the version its creator typed, if it's higher", async () => {
    const { seen, first, second } = await twoMachines();
    const publish = (world, version, given = codes()) =>
      publishWorld(world.root, { codes: given, version }, () => {});
    await expect(publish(first, "1.9.0")).resolves.toMatchObject({
      version: "1.9.0",
    });
    const asked = seen.started.length;
    await expect(publish(first, "1.9.0")).rejects.toMatchObject({
      about: { problem: "too-low", version: "1.9.0" },
    });
    expect(seen.started).toHaveLength(asked);
    // Higher as numbers, though not as text. The answer names a later one, as it
    // may when it's asked twice.
    seen.answered = "4.0.0";
    await expect(publish(first, "1.10.0")).resolves.toMatchObject({
      version: "1.10.0",
    });
    expect(versionSent(seen)).toBe("1.10.0");
    expect(git(first.live, "tag")).toBe("v1.0.0\nv1.10.0\nv1.9.0");
    await expect(checkPublish(first.root)).resolves.toMatchObject({
      version: "1.10.0",
      next: "1.10.1",
    });
    // Only told of a higher one once the code is in, it sends nothing either.
    seen.last = "3.0.0";
    const sent = git(seen.repository, "rev-parse", "main");
    await expect(publish(first, "2.0.0")).rejects.toMatchObject({
      about: { problem: "too-low", version: "3.0.0" },
    });
    expect(git(seen.repository, "rev-parse", "main")).toBe(sent);
    // What the registry says of one it refuses is what they're told.
    await expect(
      publishWorld(first.root, { codes: codes(), version: "4.0.0" }, (at) => {
        if (at.stage === "checking") seen.last = "5.0.0";
      }),
    ).rejects.toThrow("Higher, please.");
    await expect(checkLiveWorld(second.root)).resolves.toMatchObject({
      current: { version: "1.0.0" },
      latest: { version: "1.10.0" },
      newer: true,
    });
  }, 40_000);

  it("takes a world from its creator's repository, whose players follow it", async () => {
    const seen = await registry();
    const { root, source, live } = kazusa();
    put(path.join(source, "shared/wiki/characters/ami.md"), "# Ami\n");
    put(path.join(source, "workspaces/ami/MEMORY.md"), "# Ami\n\nHers.\n");
    put(path.join(source, "shared/code/index.ts"), "code");
    rmSync(path.join(source, "workspaces/ami/stickers"), { recursive: true });
    const manifest = path.join(source, "package.json");
    const say = (kazusa) =>
      put(
        manifest,
        JSON.stringify({ ...JSON.parse(readFileSync(manifest)), kazusa }),
      );
    say({ plugins: { load: { paths: ["./shared/code"] } } });
    release(source, "0.3.0");
    await cloneWorld(root, "demo");
    const player = kazusa(source);
    await cloneWorld(player.root, "demo");
    // Lived through here, and tagged by hand: neither goes.
    put(path.join(live, "workspaces/ami/wiki/days/2027-01-01.md"), "A day");
    put(path.join(live, "workspaces/ami/MEMORY.md"), "# Ami\n\nA secret.\n");
    git(live, "add", "-A", "--force", "workspaces");
    git(live, "commit", "--quiet", "-m", "Mine");
    git(live, "tag", "v0.4.0");
    await expect(checkPublish(root)).resolves.toMatchObject({
      problem: null,
      from: "",
      version: null,
      next: "0.4.1",
      includes: ["code"],
      blank: [],
    });
    await expect(
      publishWorld(root, { codes: codes(), version: "0.3.0" }, () => {}),
    ).rejects.toMatchObject({ about: { problem: "too-low" } });
    await expect(
      publishWorld(root, { codes: codes() }, () => {}),
    ).resolves.toMatchObject({ version: "0.4.1" });
    expect(seen.started.at(-1)).not.toHaveProperty("from");
    expect(git(seen.repository, "show", "main:shared/code/index.ts")).toBe(
      "code",
    );
    expect(git(seen.repository, "show", "main:workspaces/ami/MEMORY.md")).toBe(
      "# Ami\n\nHers.",
    );
    expect(git(seen.repository, "rev-list", "--count", "main")).toBe("1");
    expect(await checkPublish(root)).toMatchObject({
      from: null,
      version: "0.4.1",
    });

    // The last release where it was says where it went.
    say({ movedTo: seen.world.page });
    const last = release(source, "0.3.1");
    await downloadLiveWorld(player.root, () => {});
    await update(player);
    // Until it can be started there, it's as before.
    await expect(checkLiveWorld(player.root)).resolves.toMatchObject({
      latest: { commit: last },
      newer: false,
    });
    seen.listed = true;
    await expect(checkLiveWorld(player.root)).resolves.toMatchObject({
      latest: { version: "0.4.1" },
      newer: true,
    });
    expect(git(player.live, "remote", "get-url", "origin")).toBe(source);
    // It stays when what's there can't be used.
    seen.shown = { ...seen.world, commit: "f".repeat(40) };
    await expect(downloadLiveWorld(player.root, () => {})).rejects.toThrow();
    expect(git(player.live, "remote", "get-url", "origin")).toBe(source);
    delete seen.shown;
    // Nor does an upload of theirs that failed make it another world's.
    git(player.live, "config", "kazusa.sending.registry", "http://127.0.0.1:1");
    git(player.live, "config", "kazusa.sending.world", "9");
    await downloadLiveWorld(player.root, () => {});
    expect(git(player.live, "remote", "get-url", "origin")).toBe(
      seen.world.repository,
    );
    expect(git(player.live, "config", "--list", "--local")).not.toMatch(
      /kazusa\.(sending|published)/,
    );
    expect(downloadedRelease(worldGit(player.live))).toMatchObject({
      commit: seen.world.commit,
      version: "0.4.1",
    });
    await update(player);
    await expect(checkLiveWorld(player.root)).resolves.toMatchObject({
      current: { version: "0.4.1" },
      newer: false,
    });
    // Its page is the world this is.
    expect(
      (await listWorlds(player.root)).filter(({ downloaded }) => downloaded),
    ).toMatchObject([{ id: seen.world.page }]);
    await expect(
      publishWorld(root, { codes: codes() }, () => {}),
    ).resolves.toMatchObject({ version: "0.4.2" });
    expect((await checkLiveWorld(player.root)).newer).toBe(true);
  }, 60_000);

  it("goes above a version it downloaded, once its repository is gone", async () => {
    await registry();
    const { root, source } = kazusa();
    await cloneWorld(root, "demo");
    release(source, "2.0.0");
    await downloadLiveWorld(root, () => {});
    rmSync(source, { recursive: true });
    await expect(checkPublish(root)).resolves.toMatchObject({ next: "2.0.1" });
  }, 40_000);

  it("follows its creator's repository until it's published", async () => {
    const seen = await registry();
    const { root, source, live } = kazusa();
    await cloneWorld(root, "demo");
    seen.isDown = true;
    await expect(
      publishWorld(root, { codes: codes() }, () => {}),
    ).rejects.toThrow();
    expect(seen.world).toBeNull();
    release(source, "0.9.0");
    await expect(checkLiveWorld(root)).resolves.toMatchObject({
      latest: { version: "0.9.0" },
      newer: true,
    });
    await expect(checkPublish(root)).resolves.toMatchObject({ next: "0.9.1" });
    // The same world there, on top of what its players have.
    seen.isDown = false;
    await publishWorld(root, { codes: codes() }, () => {});
    expect(seen.started.at(-1).world).toBe("1");
    expect(seen.world.version).toBe("0.9.1");
    expect(git(live, "tag")).toBe("v0.9.1");
    // Its last release there took a higher number.
    release(source, "0.12.0");
    git(live, "config", "kazusa.published.from", source);
    await expect(checkPublish(root)).resolves.toMatchObject({
      next: "0.12.1",
    });
  }, 40_000);

  it("follows its page once it's out, even if the answer never came", async () => {
    const seen = await registry();
    const { root, live } = kazusa();
    await cloneWorld(root, "demo");
    seen.mute = true;
    await expect(
      publishWorld(root, { codes: codes() }, () => {}),
    ).rejects.toThrow();
    seen.mute = false;
    seen.listed = true;
    const second = kazusa();
    await cloneWorld(second.root, seen.world.page);
    await publishWorld(second.root, { codes: codes() }, () => {});
    await expect(checkPublish(root)).resolves.toMatchObject({
      problem: "behind",
    });
    // One that stopped halfway goes on.
    const { origin, repository } = { ...seen, ...seen.world };
    git(live, "config", "kazusa.published.registry", origin);
    git(live, "config", "kazusa.published.world", "1");
    await downloadLiveWorld(root, () => {});
    expect(git(live, "remote", "get-url", "origin")).toBe(repository);
    expect(git(live, "config", "kazusa.installed.registry")).toBe(origin);
    expect(git(live, "config", "--list", "--local")).not.toContain(
      "kazusa.sending",
    );
    await update({ root, live });
    await expect(checkPublish(root)).resolves.toMatchObject({
      problem: null,
      version: seen.world.version,
    });
    await publishWorld(root, { codes: codes() }, () => {});
    expect(seen.started.at(-1).world).toBe("1");
  }, 40_000);

  it("offers a world once when a source here lists it too", async () => {
    const seen = await registry();
    await twoMachines(seen);
    const source = published();
    const manifest = path.join(source, "package.json");
    const listedWith = async (repository) => {
      const pkg = JSON.parse(readFileSync(manifest));
      put(manifest, JSON.stringify({ ...pkg, repository }));
      git(source, "commit", "--quiet", "-am", "Its address");
      git(source, "tag", "--force", "v0.3.0");
      return (await listWorlds(kazusa(source).root)).map(({ id }) => id);
    };
    const { page, repository } = seen.world;
    expect(
      await listedWith({ type: "git", url: `${repository}.git` }),
    ).not.toContain(page);
    // Its creator can write anything there.
    expect(await listedWith({ url: 42 })).toEqual(["demo", page]);
    // Listed by where it is now, however old its manifest.
    await listedWith("https://example.com/old.git");
    const there = `${seen.origin}/git/other.git`;
    git(tmpdir(), "clone", "--quiet", source, `${process.env.HOME}/other.git`);
    const listedBy = (url) => {
      seen.world = { ...seen.world, repository: url };
      return listWorlds(kazusa(url).root);
    };
    expect(await listedBy(there)).toMatchObject([{ package: {} }]);
    // Unless it can't be reached there.
    expect(await listedBy(`${seen.origin}/git/gone`)).toMatchObject([
      { error: expect.any(String) },
      { id: page },
    ]);
  }, 40_000);

  it("moves a copy whose last release there took the same number", async () => {
    const seen = await registry();
    const { root, source } = kazusa();
    await cloneWorld(root, "demo");
    const player = kazusa(source);
    await cloneWorld(player.root, "demo");
    await publishWorld(root, { codes: codes() }, () => {});
    seen.listed = true;
    const { version } = seen.world;
    const manifest = path.join(source, "package.json");
    put(
      manifest,
      JSON.stringify({
        ...JSON.parse(readFileSync(manifest)),
        kazusa: { movedTo: seen.world.page },
      }),
    );
    release(source, version);
    await downloadLiveWorld(player.root, () => {});
    await update(player);
    await expect(checkLiveWorld(player.root)).resolves.toMatchObject({
      current: { version },
      newer: false,
    });
    git(path.join(root, WORLD), "config", "kazusa.published.from", source);
    await publishWorld(root, { codes: codes() }, () => {});
    const next = { latest: { commit: seen.world.commit }, newer: true };
    await expect(checkLiveWorld(player.root)).resolves.toMatchObject(next);
    // One that fails halfway is finished by downloading again.
    const lock = path.join(player.live, ".git/config.lock");
    writeFileSync(lock, "");
    await expect(downloadLiveWorld(player.root, () => {})).rejects.toThrow();
    rmSync(lock, { force: true });
    await expect(checkLiveWorld(player.root)).resolves.toMatchObject({
      ...next,
      downloaded: false,
    });
    await downloadLiveWorld(player.root, () => {});
    expect(git(player.live, "remote", "get-url", "origin")).toBe(
      seen.world.repository,
    );
    await update(player);
    await expect(checkLiveWorld(player.root)).resolves.toMatchObject({
      current: { version: seen.world.version },
      newer: false,
    });
  }, 60_000);

  const TIDES = "shared/wiki/concepts/tides.md";
  const MOON = "shared/wiki/concepts/moon.md";
  const MEMORY = "workspaces/arona/MEMORY.md";

  /** Two machines with one creator's world: made on `first`, `second` a copy. */
  async function twoMachines(seen) {
    seen ??= await registry();
    const first = await started();
    first.name("Harbor");
    put(path.join(first.live, "shared/wiki/characters/arona.md"), "# Arona\n");
    put(path.join(first.live, MEMORY), "# Arona\n\nI know the harbor.\n");
    await publishWorld(first.root, { codes: codes() }, () => {});
    seen.listed = true;
    const second = kazusa();
    await cloneWorld(second.root, seen.world.page);
    return { seen, first, second };
  }

  it("marks the world it was given, whichever of its addresses that was", async () => {
    const { seen, second } = await twoMachines();
    const { page } = seen.world;
    const permanent = `${seen.origin}/start/1`;
    const given = async (root, address) =>
      (await listWorlds(root, address)).filter((world) => world.given);
    const { root } = kazusa();
    for (const address of [page, `${page}/`, permanent])
      expect(await given(root, address)).toMatchObject([
        { id: page, downloaded: false, package: { displayName: "Harbor" } },
      ]);
    expect(await given(root, seen.world.repository)).toMatchObject([
      { id: page },
    ]);
    expect(await given(root)).toEqual([]);
    expect(await given(root, `${seen.origin}/start/2`)).toEqual([]);

    // Another world in the same repository isn't it.
    seen.others = [
      { ...seen.world, id: "other", page: `${seen.origin}/me/other` },
      seen.world,
    ];
    expect(await given(root, permanent)).toMatchObject([{ id: page }]);
    // Their repository alone doesn't say which.
    expect(await given(root, seen.world.repository)).toEqual([]);

    // One registry that never answers hides no other's worlds.
    const silent = createServer(() => {});
    await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const registries = process.env.KAZUSA_REGISTRIES;
    vi.stubEnv(
      "KAZUSA_REGISTRIES",
      `http://127.0.0.1:${silent.address().port},${registries}`,
    );
    expect((await listWorlds(root)).map(({ id }) => id)).toContain(page);
    vi.stubEnv("KAZUSA_REGISTRIES", registries);
    silent.closeAllConnections();
    silent.close();

    // One that isn't among the first is there too, before them.
    seen.others = Array.from({ length: 5 }, (_, at) => ({
      ...seen.world,
      id: `other-${at}`,
      page: `${seen.origin}/me/other-${at}`,
      repository: `${seen.origin}/git/other-${at}`,
    }));
    const all = await listWorlds(root, permanent);
    // This folder's `demo` comes ahead of what registries list.
    expect(all).toHaveLength(6);
    expect(all[1]).toMatchObject({ id: page, given: true });

    // What a download knows of it comes ahead of the download.
    const reports = [];
    await cloneWorld(root, permanent, (report) => reports.push(report));
    expect(reports[0].world).toEqual({
      id: permanent,
      page,
      title: "Harbor",
      description: "By the sea.",
    });

    // Once downloaded it's known here, whoever can be reached.
    seen.gone = true;
    for (const address of [page, permanent])
      expect(await given(second.root, address)).toMatchObject([
        { id: page, downloaded: true },
      ]);
    expect(await given(kazusa().root, permanent)).toEqual([]);
  }, 40_000);

  it("lists what it can when a registry never answers", async () => {
    const { root } = kazusa();
    const silent = createServer(() => {});
    await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${silent.address().port}`;
    vi.stubEnv("KAZUSA_REGISTRIES", origin);
    const began = Date.now();
    const all = await listWorlds(root, `${origin}/me/harbor`);
    expect(all.map(({ id }) => id)).toEqual(["demo"]);
    expect(Date.now() - began).toBeLessThan(8_000);
    silent.closeAllConnections();
    silent.close();
  }, 20_000);

  it("goes on from a fresh copy of its creator's own world", async () => {
    const { seen, first, second } = await twoMachines();
    await expect(checkPublish(second.root)).resolves.toMatchObject({
      problem: null,
      page: seen.world.page,
      version: "1.0.0",
    });
    put(path.join(second.live, TIDES), "# Tides\n");
    // Played with there, who knows what they were published knowing.
    put(path.join(second.live, "workspaces/arona/wiki/days/2027-01-01.md"), "");
    put(path.join(second.live, MEMORY), "# Arona\n\nA secret.\n");
    await expect(
      publishWorld(second.root, { codes: codes() }, () => {}),
    ).resolves.toMatchObject({ version: "1.1.0" });
    expect(seen.started.at(-1).world).toBe("1");
    expect(git(seen.repository, "show", `main:${TIDES}`)).toBe("# Tides");
    expect(git(seen.repository, "show", `main:${MEMORY}`)).toBe(
      "# Arona\n\nI know the harbor.",
    );
    expect((await checkPublish(second.root)).version).toBe("1.1.0");
    await expect(checkLiveWorld(second.root)).resolves.toMatchObject({
      newer: false,
    });

    // The first machine, behind now, would take the tides away again.
    put(path.join(first.live, MOON), "# Moon\n");
    await expect(checkPublish(first.root)).resolves.toMatchObject({
      problem: "behind",
      version: "1.1.0",
      behind: { commit: seen.world.commit, changed: null },
    });
    await expect(publishWorld(first.root, {}, () => {})).rejects.toThrow(
      "behind",
    );
    await expect(checkLiveWorld(first.root)).resolves.toMatchObject({
      latest: { version: "1.1.0" },
      newer: true,
    });
    await downloadLiveWorld(first.root, () => {});
    // What `world_update` does.
    const repo = worldGit(first.live);
    const theirs = commitTree(repo, seen.world.commit);
    const plan = planUpdate(first.live, theirs, commitTree(repo, PLAY), {
      layout: "keep",
    });
    expect(plan.changes.filter(({ conflicts }) => conflicts?.length)).toEqual(
      [],
    );
    applyUpdate(first.live, theirs, plan, commitTree(repo, PLAY));
    standOn(repo, seen.world.commit);
    const report = path.join(
      first.live,
      ".state/kazusa/world-update/report.json",
    );
    put(report, "{}");
    expect((await checkPublish(first.root)).problem).toBe("updating");
    rmSync(report);
    await publishWorld(first.root, { codes: codes() }, () => {});
    expect(git(seen.repository, "show", `main:${TIDES}`)).toBe("# Tides");
    expect(git(seen.repository, "show", `main:${MOON}`)).toBe("# Moon");
    expect(seen.world.version).toBe("1.2.0");
  }, 40_000);

  it("finds out it's behind before anything is sent, if not before", async () => {
    const { seen, second } = await twoMachines();
    const newest = { ...seen.world, version: "1.1.0", commit: "a".repeat(40) };
    // Out from the other machine while its creator types the code.
    async function* late() {
      seen.world = newest;
      yield "AB12";
    }
    const sent = git(seen.repository, "rev-parse", "main");
    await expect(
      publishWorld(second.root, { codes: late() }, () => {}),
    ).rejects.toThrow("Version 1.1.0 was published from elsewhere");
    expect(git(seen.repository, "rev-parse", "main")).toBe(sent);
  }, 40_000);

  it.each(["updates to", "goes out without"])(
    "%s a version from elsewhere that waits, once it's told of it",
    async (way) => {
      const { seen, first, second } = await twoMachines();
      // What everyone is shown until the next is approved.
      seen.shown = seen.world;
      put(path.join(second.live, TIDES), "# Tides\n");
      await publishWorld(second.root, { codes: codes() }, () => {});
      const waiting = seen.world.commit;
      put(path.join(first.live, MOON), "# Moon\n");
      const about = { problem: "behind", version: "1.1.0" };
      const publish = (over) =>
        publishWorld(first.root, { codes: codes(), over }, () => {});
      await expect(publish()).rejects.toMatchObject({ about });
      await expect(checkPublish(first.root)).resolves.toMatchObject({
        ...about,
        behind: { commit: waiting, changed: 1 },
      });
      await expect(checkLiveWorld(first.root)).resolves.toMatchObject({
        latest: { commit: waiting, version: "1.1.0" },
        newer: true,
        downloaded: true,
      });
      const isUpdate = way === "updates to";
      if (isUpdate) await update(first);
      await expect(publish(isUpdate ? undefined : waiting)).resolves.toEqual(
        expect.objectContaining({ version: isUpdate ? "1.2.0" : "2.0.0" }),
      );
      expect(git(seen.repository, "rev-parse", "main^")).toBe(waiting);
      const files = git(
        seen.repository,
        "ls-tree",
        "-r",
        "--name-only",
        "main",
      );
      expect(files).toContain(MOON);
      expect(files.includes(TIDES)).toBe(isUpdate);
      expect((await checkPublish(first.root)).problem).toBeNull();
    },
    40_000,
  );

  it("doesn't offer a player a version its registry took back", async () => {
    const { seen, first, second } = await twoMachines();
    const old = seen.world;
    put(path.join(first.live, TIDES), "# Tides\n");
    await publishWorld(first.root, { codes: codes() }, () => {});
    await downloadLiveWorld(second.root, () => {});
    expect((await checkLiveWorld(second.root)).newer).toBe(true);
    seen.shown = old;
    expect((await checkLiveWorld(second.root)).newer).toBe(false);
  }, 40_000);

  it("never makes a new world of somebody else's copy", async () => {
    const { seen, second } = await twoMachines();
    // Whoever isn't its creator gets no code from the registry.
    async function* none() {}
    await expect(
      publishWorld(second.root, { codes: none() }, () => {}),
    ).rejects.toThrow("Cancelled");
    git(second.live, "config", "kazusa.installed.world", "gone");
    const asked = seen.started.length;
    await expect(
      publishWorld(second.root, { codes: codes() }, () => {}),
    ).rejects.toThrow("page is gone");
    expect(seen.started.slice(asked).map(({ world }) => world)).toEqual([
      "gone",
    ]);
    // Nor is it for another registry to take.
    git(
      second.live,
      "config",
      "kazusa.installed.registry",
      "https://b.example",
    );
    expect((await checkPublish(second.root)).problem).toBe("not-yours");
  }, 40_000);

  it("goes on from a version whose answer never came", async () => {
    const { seen, first } = await twoMachines();
    seen.mute = true;
    await expect(
      publishWorld(first.root, { codes: codes() }, () => {}),
    ).rejects.toThrow("Down.");
    seen.mute = false;
    expect(seen.world.version).toBe("1.0.1");
    expect((await checkPublish(first.root)).problem).toBeNull();
    await expect(
      publishWorld(first.root, { codes: codes() }, () => {}),
    ).resolves.toMatchObject({ version: "1.0.2" });
  }, 40_000);

  it("goes out without a newer version's changes only when told of that one", async () => {
    const { seen, first, second } = await twoMachines();
    put(path.join(second.live, TIDES), "# Tides\n");
    put(path.join(second.live, MEMORY), "# Arona\n\nI know the tides.\n");
    await publishWorld(second.root, { codes: codes() }, () => {});
    put(path.join(first.live, MOON), "# Moon\n");
    // Played with here, who goes as this world last had them.
    put(path.join(first.live, "workspaces/arona/wiki/days/2027-01-01.md"), "");
    const { behind } = await checkPublish(first.root);
    // Another one comes out while the code is awaited.
    async function* late() {
      put(path.join(second.live, "shared/wiki/concepts/fog.md"), "# Fog\n");
      await publishWorld(second.root, { codes: codes() }, () => {});
      yield "AB12";
    }
    await expect(
      publishWorld(
        first.root,
        { codes: late(), over: behind.commit },
        () => {},
      ),
    ).rejects.toMatchObject({ about: { problem: "behind", version: "1.2.0" } });
    const third = seen.world.commit;
    expect(git(seen.repository, "rev-parse", "main")).toBe(third);
    await expect(
      publishWorld(first.root, { over: behind.commit }, () => {}),
    ).rejects.toMatchObject({ about: { problem: "behind", version: "1.2.0" } });

    const again = await checkPublish(first.root);
    expect(again.version).toBe("1.2.0");
    expect(again.behind).toEqual({ commit: third, changed: 3 });
    await expect(
      publishWorld(first.root, { codes: codes(), over: third }, () => {}),
      // Without two pages that one has.
    ).resolves.toMatchObject({ version: "2.0.0" });
    expect(git(seen.repository, "rev-parse", "main^")).toBe(third);
    const files = git(seen.repository, "ls-tree", "-r", "--name-only", "main");
    expect(files).toContain(MOON);
    expect(files).not.toMatch(/tides|fog/);
    expect(git(seen.repository, "show", `main:${MEMORY}`)).toBe(
      "# Arona\n\nI know the harbor.",
    );
    expect(await checkPublish(first.root)).toMatchObject({
      problem: null,
      behind: null,
      version: "2.0.0",
    });
    expect((await checkLiveWorld(first.root)).newer).toBe(false);
  }, 40_000);

  it("asks again when what went without a newer version never went out", async () => {
    const { seen, first, second } = await twoMachines();
    put(path.join(second.live, TIDES), "# Tides\n");
    put(path.join(second.live, MEMORY), "# Arona\n\nI know the tides.\n");
    await publishWorld(second.root, { codes: codes() }, () => {});
    put(path.join(first.live, "workspaces/arona/wiki/days/2027-01-01.md"), "");
    put(path.join(first.live, "shared/wiki/concepts/fog.md"), "# Fog\n");
    const theirs = seen.world.commit;
    const cancelled = async () => {
      const controller = new AbortController();
      await expect(
        publishWorld(
          first.root,
          { codes: codes(), over: theirs },
          // Before git runs, so it never gets there first.
          ({ stage }) => stage === "sending" && controller.abort(),
          controller.signal,
        ),
      ).rejects.toThrow();
      expect(seen.world.version).toBe("1.1.0");
      expect(await checkPublish(first.root)).toMatchObject({
        problem: "behind",
        version: "1.1.0",
      });
    };
    await cancelled();
    await expect(
      publishWorld(first.root, { codes: codes() }, () => {}),
    ).rejects.toMatchObject({ about: { problem: "behind", version: "1.1.0" } });
    await cancelled();
    // It did go out this time, though nobody heard.
    seen.mute = true;
    await expect(
      publishWorld(first.root, { codes: codes(), over: theirs }, () => {}),
    ).rejects.toThrow("Down.");
    seen.mute = false;
    expect(seen.world.version).toBe("2.0.0");
    expect(git(seen.repository, "show", `main:${MEMORY}`)).toBe(
      "# Arona\n\nI know the harbor.",
    );
    expect((await checkPublish(first.root)).behind).toBeNull();
    // Somebody else's one page on top of it counts as one.
    await update(second);
    put(path.join(second.live, MOON), "# Moon\n");
    await publishWorld(second.root, { codes: codes() }, () => {});
    await downloadLiveWorld(first.root, () => {});
    expect(await checkPublish(first.root)).toMatchObject({
      version: "2.1.0",
      behind: { changed: 1 },
    });
  }, 60_000);

  it("takes a picture changed elsewhere over the original of the one it sent", async () => {
    const seen = await registry();
    const first = await started();
    first.name("Harbor");
    const photo = (background, orientation = 6) =>
      sharp({ create: { width: 8, height: 6, channels: 3, background } })
        .withMetadata({ orientation })
        .withExifMerge({ IFD3: { GPSLatitudeRef: "N" } })
        .jpeg()
        .toBuffer();
    const [cover, avatar] = ["shared/cover.jpg", "shared/avatar.jpg"];
    const own = await photo("red");
    put(path.join(first.live, cover), own);
    put(path.join(first.live, avatar), own);
    await publishWorld(first.root, { codes: codes() }, () => {});
    seen.listed = true;
    const second = kazusa();
    await cloneWorld(second.root, seen.world.page);
    put(path.join(second.live, cover), await photo("blue"));
    await publishWorld(second.root, { codes: codes() }, () => {});

    const repo = worldGit(first.live);
    await downloadLiveWorld(first.root, () => {});
    const theirs = commitTree(repo, seen.world.commit);
    const plan = planUpdate(first.live, theirs, commitTree(repo, PLAY), {
      layout: "keep",
    });
    expect(
      plan.changes
        .filter(({ path: file }) => file.startsWith("shared/"))
        .map(({ path: file, outcome }) => [file, outcome]),
    ).toEqual([[cover, "updated"]]);
    applyUpdate(first.live, theirs, plan, commitTree(repo, PLAY));
    const taken = readFileSync(path.join(first.live, cover));
    expect((await sharp(taken).stats()).dominant.b).toBeGreaterThan(200);
    // What nobody changed stays as it was, location and all.
    expect(readFileSync(path.join(first.live, avatar)).equals(own)).toBe(true);
  }, 40_000);

  it("goes out with the character its creator plays, whom others can play", async () => {
    const seen = await registry();
    const { root, live, name } = await started();
    const page = "shared/wiki/characters/sensei.md";
    put(path.join(live, page), "---\nname: Sensei\n---\n\nRuns Schale.\n");
    put(path.join(live, "workspaces/sensei/MEMORY.md"), "# Sensei\n");
    const config = { user: { id: "user:sensei", name: "Sensei" } };
    put(
      path.join(live, "openclaw.json"),
      JSON.stringify({ plugins: { entries: { kazusa: { config } } } }),
    );
    const manifest = path.join(live, "package.json");
    const own = JSON.parse(readFileSync(manifest, "utf8"));
    put(
      manifest,
      JSON.stringify({
        ...own,
        kazusa: { ...own.kazusa, defaultUserCharacter: "sensei", config },
      }),
    );
    name("Harbor");
    await publishWorld(root, { codes: codes() }, () => {});
    seen.listed = true;
    expect(git(seen.repository, "show", `main:${page}`)).toContain(
      "Runs Schale.",
    );
    const copy = kazusa();
    await cloneWorld(copy.root, seen.world.page);
    const setup = createSetup(
      path.join(copy.root, "apps/kazusa"),
      { saved: async () => [], set: async () => {} },
      { list: async () => [], download: async () => {} },
    );
    await expect(setup.prepare(seen.world.page)).resolves.toMatchObject({
      defaultUserCharacter: "sensei",
      characters: [{ id: "arona" }, { id: "sensei", name: "Sensei" }],
    });
    // The next person starts as whoever the world has them be.
    const { kazusa: sent } = JSON.parse(
      readFileSync(path.join(copy.live, "package.json"), "utf8"),
    );
    expect(sent.config.user).toEqual({ id: "user:sensei", name: "Sensei" });
  }, 40_000);

  /** Saves `first`'s game, then adds a page to publish. */
  async function saved({ live }) {
    const repo = worldGit(live);
    const config = { user: { id: "user:me", name: "Me" } };
    put(
      path.join(live, "openclaw.json"),
      JSON.stringify({ plugins: { entries: { kazusa: { config } } } }),
    );
    const ref = "refs/saves/older";
    saveGame(repo, live, ref, { kind: "save" });
    return {
      load: () => loadGame(repo, live, ref),
      page: () => put(path.join(live, TIDES), "# Tides\n"),
    };
  }

  /** Takes the newest version as `world_update` does, and finishes. */
  async function update({ root, live }) {
    const repo = worldGit(live);
    const { latest } = await checkLiveWorld(root);
    await downloadLiveWorld(root, () => {});
    const theirs = commitTree(repo, latest.commit);
    const ours = commitTree(repo, PLAY);
    applyUpdate(
      live,
      theirs,
      planUpdate(live, theirs, ours, { layout: "keep" }),
      ours,
    );
    standOn(repo, latest.commit);
  }

  it.each([
    ["the code is awaited", ({ wrong }) => wrong],
    ["the files are gathered", ({ stage }) => stage === "sending"],
    ["it is sent", ({ stage, percent }) => stage === "sending" && percent],
    ["the registry takes it", ({ stage }) => stage === "checking"],
  ])(
    "undoes nothing when an older save is loaded while %s",
    async (_, isThen) => {
      const { seen, first } = await twoMachines();
      const save = await saved(first);
      save.page();
      const stood = git(first.live, "rev-parse", PLAY);
      let loaded = false;
      let sent = false;
      const load = (at) => {
        sent ||= at.percent > 0;
        if (loaded || !isThen(at)) return;
        loaded = true;
        save.load();
      };
      const publish = publishWorld(first.root, { codes: codes() }, load);
      await publish.catch(({ message }) =>
        expect(message).toContain("changed meanwhile"),
      );
      expect(loaded).toBe(true);
      // Before anything was sent, nothing is; after that, it's out.
      expect(seen.world.version).toBe(sent ? "1.1.0" : "1.0.0");
      if (!sent) return;
      // It has none of what went out, so it doesn't stand on it.
      expect(git(first.live, "rev-parse", PLAY)).toBe(stood);
      expect((await checkPublish(first.root)).problem).toBe("behind");
      await update(first);
      await publishWorld(first.root, { codes: codes() }, () => {});
      expect(git(seen.repository, "show", `main:${TIDES}`)).toBe("# Tides");
    },
    40_000,
  );

  it("isn't stopped by locks a power cut left", async () => {
    const { first } = await twoMachines();
    const save = await saved(first);
    const old = new Date(Date.now() - 11 * 60_000);
    const lock = (name, at) => {
      const file = path.join(first.live, ".git", `${name}.lock`);
      put(file, "");
      if (at) utimesSync(file, at, at);
      return file;
    };
    const left = [
      ...["refs/kazusa/sent", "refs/kazusa/publishing", "refs/heads/play"],
      ...["refs/saves/older", "refs/tags/v1.0.1", "HEAD", "index", "config"],
    ];
    for (const name of left) lock(name, old);
    // Somebody may be running git.
    const held = lock("refs/heads/mine");
    // A folder that git deletes as it's looked through can't be read either.
    const gone = path.join(first.live, ".git/refs/gone");
    mkdirSync(gone, { mode: 0 });
    expect(worldGit(first.live)).toBeDefined();
    rmdirSync(gone);
    save.load();
    expect(existsSync(held)).toBe(true);
    for (const name of left) lock(name, old);
    // A long load has its own, and Saves asks how it's going all the while.
    const index = path.join(first.live, ".git/index.lock");
    const request = (phase) =>
      put(
        path.join(first.live, ".state/kazusa/save-request.json"),
        JSON.stringify({ op: "load", phase }),
      );
    request("loading");
    liveSaves(first.root);
    await expect(
      publishWorld(first.root, { codes: codes() }, () => {}),
    ).rejects.toThrow();
    expect(existsSync(index)).toBe(true);
    request("done");
    liveSaves(first.root);
    expect(existsSync(index)).toBe(true);
    first.name("Harbor");
    await publishWorld(first.root, { codes: codes() }, () => {});
    expect((await checkPublish(first.root)).version).toBe("1.0.1");
  }, 40_000);

  it("undoes nothing when one is loaded after an answer that never came", async () => {
    const { seen, first } = await twoMachines();
    const save = await saved(first);
    save.page();
    seen.mute = true;
    await expect(
      publishWorld(first.root, { codes: codes() }, () => {}),
    ).rejects.toThrow("Down.");
    seen.mute = false;
    expect((await checkPublish(first.root)).problem).toBeNull();
    save.load();
    expect((await checkPublish(first.root)).problem).toBe("behind");
    await update(first);
    expect(readFileSync(path.join(first.live, TIDES), "utf8")).toBe(
      "# Tides\n",
    );
  }, 40_000);

  it("counts on from a first version whose answer never came", async () => {
    const seen = await registry();
    const first = await started();
    first.name("Harbor");
    const save = await saved(first);
    seen.mute = true;
    await expect(
      publishWorld(first.root, { codes: codes() }, () => {}),
    ).rejects.toThrow("Down.");
    Object.assign(seen, { mute: false, listed: true });
    save.load();
    await update(first);
    await expect(checkPublish(first.root)).resolves.toMatchObject({
      problem: null,
      version: "1.0.0",
      next: "1.0.1",
    });
    await expect(
      publishWorld(first.root, { codes: codes() }, () => {}),
    ).resolves.toMatchObject({ version: "1.0.1" });
  }, 40_000);

  it("undoes nothing when an update is taken while the code is awaited", async () => {
    const { seen, first, second } = await twoMachines();
    async function* late() {
      put(path.join(second.live, TIDES), "# Tides\n");
      await publishWorld(second.root, { codes: codes() }, () => {});
      await update(first);
      yield "AB12";
    }
    await expect(
      publishWorld(first.root, { codes: late() }, () => {}),
    ).rejects.toThrow("changed meanwhile");
    expect(seen.world.version).toBe("1.1.0");
    // Nothing is left in the way of the next try.
    await publishWorld(first.root, { codes: codes() }, () => {});
    expect(git(seen.repository, "show", `main:${TIDES}`)).toBe("# Tides");
  }, 40_000);

  it("can be updated to a version nobody is shown yet", async () => {
    const seen = await registry();
    const first = await started();
    first.name("Harbor");
    git(first.live, "tag", "v3.0.0", PLAY);
    const save = await saved(first);
    save.page();
    seen.mute = true;
    await expect(
      publishWorld(first.root, { codes: codes() }, () => {}),
    ).rejects.toThrow("Down.");
    seen.mute = false;
    save.load();
    first.name("Harbor");
    await expect(
      publishWorld(first.root, { codes: codes() }, () => {}),
    ).rejects.toMatchObject({ about: { problem: "behind", version: "1.0.0" } });
    await expect(checkPublish(first.root)).resolves.toMatchObject({
      problem: "behind",
      version: "1.0.0",
    });
    await expect(checkLiveWorld(first.root)).resolves.toMatchObject({
      latest: { version: "1.0.0" },
      newer: true,
      downloaded: true,
    });
    await update(first);
    await publishWorld(first.root, { codes: codes() }, () => {});
    expect(git(seen.repository, "show", `main:${TIDES}`)).toBe("# Tides");
  }, 40_000);

  it("can be updated to one from elsewhere that nobody is shown", async () => {
    const { seen, first, second } = await twoMachines();
    put(path.join(second.live, TIDES), "# Tides\n");
    await publishWorld(second.root, { codes: codes() }, () => {});
    seen.listed = false;
    await expect(
      publishWorld(first.root, { codes: codes() }, () => {}),
    ).rejects.toMatchObject({ about: { problem: "behind", version: "1.1.0" } });
    await update(first);
    await publishWorld(first.root, { codes: codes() }, () => {});
    expect(git(seen.repository, "show", `main:${TIDES}`)).toBe("# Tides");
  }, 40_000);

  it("offers no tag of its creator's as an update after a failed upload", async () => {
    const seen = await registry();
    const { root, live, name } = await started();
    name("Harbor");
    const later = git(live, "commit-tree", `${PLAY}^{tree}`, "-m", "Later");
    git(live, "tag", "v3.0.0", later);
    seen.isDown = true;
    await expect(
      publishWorld(root, { codes: codes() }, () => {}),
    ).rejects.toThrow();
    expect(seen.world).toBeNull();
    await expect(checkLiveWorld(root)).resolves.toMatchObject({ latest: null });
    expect((await checkPublish(root)).problem).toBeNull();
    expect(git(live, "rev-parse", `refs/kazusa/own/tags/v3.0.0/${later}`)).toBe(
      later,
    );
  }, 40_000);

  it("takes no answer for another world", async () => {
    const { seen, first } = await twoMachines();
    seen.answersFor = "2";
    await expect(
      publishWorld(first.root, { codes: codes() }, () => {}),
    ).rejects.toThrow("taken for another world");
    expect(git(first.live, "config", "kazusa.published.world")).toBe("1");
  }, 40_000);

  it("keeps the history its creator made by hand", async () => {
    const seen = await registry();
    const { root, live, name } = await started();
    name("Harbor");
    git(live, "commit", "--quiet", "--all", "--message", "By hand");
    git(live, "tag", "v0.5.0");
    const own = git(live, "rev-parse", PLAY);
    await publishWorld(root, { codes: codes() }, () => {});
    expect(git(live, "rev-parse", PLAY)).toBe(seen.world.commit);
    expect(git(live, "tag")).toBe("v1.0.0");
    const kept = git(live, "for-each-ref", "--format=%(objectname)");
    expect(kept.split("\n").filter((id) => id === own)).toHaveLength(2);
  }, 40_000);

  it("keeps its creator's own tag of a version that comes out", async () => {
    const { first, second } = await twoMachines();
    const tagged = ({ live }) => {
      const made = git(live, "commit-tree", `${PLAY}^{tree}`, "-m", "Mine");
      git(live, "tag", "--annotate", "--message", "Mine", "v1.1.0", made);
      return git(live, "rev-parse", "v1.1.0");
    };
    const tags = [first, second].map((world) => ({
      ...world,
      own: tagged(world),
    }));
    // A tag may name a file as well.
    const file = git(first.live, "rev-parse", `${PLAY}:package.json`);
    git(first.live, "tag", "--force", "v1.1.0", file);
    tags[0].own = file;
    put(path.join(first.live, TIDES), "# Tides\n");
    await publishWorld(first.root, { codes: codes() }, () => {});
    // Git is at work on that tag there, and then it isn't.
    const lock = path.join(second.live, ".git/refs/tags/v1.1.0.lock");
    put(lock, "");
    await expect(downloadLiveWorld(second.root, () => {})).rejects.toThrow();
    rmSync(lock);
    await downloadLiveWorld(second.root, () => {});
    for (const { live, own } of tags) {
      expect(git(live, "log", "-1", "--format=%s", "v1.1.0")).toBe(
        "Release 1.1.0",
      );
      expect(git(live, "rev-parse", `refs/kazusa/own/tags/v1.1.0/${own}`)).toBe(
        own,
      );
    }
  }, 40_000);

  it.runIf(existsSync(tmpdir().toUpperCase()))(
    "keeps its creator's own tag in capitals, where that's the same file",
    async () => {
      const { first } = await twoMachines();
      const own = git(
        first.live,
        "commit-tree",
        `${PLAY}^{tree}`,
        "-m",
        "Mine",
      );
      git(first.live, "tag", "V1.0.1", own);
      await publishWorld(first.root, { codes: codes() }, () => {});
      expect(git(first.live, "for-each-ref", "refs/kazusa/own/tags")).toContain(
        own,
      );
    },
    40_000,
  );

  describe("sends how someone started", () => {
    /** A first night in `live`, before which they knew `known`. */
    const night = ({ live }, known) => {
      put(path.join(live, `workspaces/arona/.start/MEMORY.md`), known);
      put(path.join(live, MEMORY), "# Arona\n\nA secret.\n");
      put(path.join(live, "workspaces/arona/wiki/days/a.md"), "A secret.\n");
    };
    const publish = ({ root }, over) =>
      publishWorld(root, { codes: codes(), over }, () => {});
    const sent = (seen) => git(seen.repository, "show", `main:${MEMORY}`);

    it("at first, and as their creator changes it since", async () => {
      const seen = await registry();
      const first = await started();
      first.name("Harbor");
      const page = "shared/wiki/characters/arona.md";
      put(path.join(first.live, page), "# Arona\n");
      night(first, "# Arona\n\nI know the harbor.\n");
      expect((await checkPublish(first.root)).blank).toEqual([]);
      await publish(first);
      expect(sent(seen)).toBe("# Arona\n\nI know the harbor.");
      expect(git(seen.repository, "ls-tree", "-r", "main")).not.toMatch(
        /\.start|days/,
      );
      night(first, "# Arona\n\nI know the tides.\n");
      await publish(first);
      expect(sent(seen)).toBe("# Arona\n\nI know the tides.");
    }, 40_000);

    it("as a newer version from another machine has it", async () => {
      const { seen, first, second } = await twoMachines();
      // It was set up from the world's page, and has published nothing.
      night(second, "# Arona\n\nI know the harbor.\n");
      night(first, "# Arona\n\nI know the tides.\n");
      await publish(first);
      await update(second);
      put(path.join(second.live, TIDES), "# Tides\n");
      await publish(second);
      expect(sent(seen)).toBe("# Arona\n\nI know the tides.");
    }, 40_000);

    it("as an older save has it", async () => {
      const { first } = await twoMachines();
      const start = path.join(first.live, "workspaces/arona/.start/MEMORY.md");
      const before = await saved(first);
      night(first, "# Arona\n\nI know the harbor.\n");
      before.load();
      expect(existsSync(start)).toBe(false);
      night(first, "# Arona\n\nI know the harbor.\n");
      const after = await saved(first);
      night(first, "# Arona\n\nI know the tides.\n");
      after.load();
      expect(readFileSync(start, "utf8")).toContain("harbor");
    }, 40_000);
  });

  it("goes by the registry's limits, and keeps what it took before they fell", async () => {
    const seen = await registry();
    const { root, live, name } = await started();
    name("Harbor");
    put(path.join(live, "shared/wiki/characters/mika.md"), "# Mika\n");
    await publishWorld(root, { codes: codes() }, () => {});
    seen.limits = { page: { files: 1 } };
    put(path.join(live, "shared/wiki/characters/ren.md"), "# Ren\n");
    const limit = { of: "page", unit: "files", most: 1 };
    await expect(checkPublish(root)).resolves.toMatchObject({
      problem: "too-big",
      limit,
    });
    await expect(
      publishWorld(root, { codes: codes() }, () => {}),
    ).rejects.toMatchObject({ about: { problem: "too-big", limit } });
    expect(seen.started).toHaveLength(1);
    seen.listed = true;
    const player = kazusa();
    await cloneWorld(player.root, seen.world.page);
    expect(
      existsSync(path.join(player.live, "shared/wiki/characters/mika.md")),
    ).toBe(true);
  }, 40_000);

  it("names who would start with no memories", async () => {
    const seen = await registry();
    const { root, live, name } = await started();
    name("Harbor");
    put(path.join(live, "shared/wiki/characters/ren.md"), "# Ren\n");
    put(path.join(live, "workspaces/ren/MEMORY.md"), "# Ren\n");
    put(
      path.join(live, "shared/wiki/characters/mika.md"),
      "---\nname: Mika\n---\n\n# Mika\n",
    );
    const memory = path.join(live, "workspaces/mika/MEMORY.md");
    put(memory, "# Mika\n\nA secret.\n");
    // Ren never had any to lose.
    expect((await checkPublish(root)).blank).toEqual([]);
    put(path.join(live, "workspaces/mika/wiki/days/a.md"), "");
    expect((await checkPublish(root)).blank).toEqual(["Mika"]);
    await publishWorld(root, { codes: codes() }, () => {});
    expect(git(seen.repository, "show", "main:workspaces/mika/MEMORY.md")).toBe(
      "# Mika",
    );
    // Nor has the version just published any.
    expect((await checkPublish(root)).blank).toEqual(["Mika"]);
    put(path.join(live, "workspaces/mika/.start/MEMORY.md"), "# Mika\n");
    expect((await checkPublish(root)).blank).toEqual([]);
  }, 40_000);

  it("sends what characters know now if told to, and has them so from then on", async () => {
    const seen = await registry();
    const { root, live, name } = await started();
    name("Harbor");
    const memory = "workspaces/mika/MEMORY.md";
    const known = (what) =>
      put(path.join(live, memory), `# Mika\n\nI know ${what}.\n`);
    const published = () => git(seen.repository, "show", `main:${memory}`);
    put(path.join(live, "shared/wiki/characters/mika.md"), "# Mika\n");
    known("the harbor");
    expect((await checkPublish(root)).slept).toBe(false);
    put(
      path.join(live, "workspaces/mika/.start/MEMORY.md"),
      "# Mika\n\nI know the harbor.\n",
    );
    known("the tides");
    expect((await checkPublish(root)).slept).toBe(true);
    await publishWorld(root, { codes: codes(), current: true }, () => {});
    expect(published()).toContain("the tides");
    known("a secret");
    expect(await checkPublish(root)).toMatchObject({ slept: true, blank: [] });
    await publishWorld(root, { codes: codes() }, () => {});
    expect(published()).toContain("the tides");
  }, 40_000);

  it("leaves a save alone that's loaded while the registry takes one", async () => {
    await registry();
    const first = await started();
    first.name("Harbor");
    put(path.join(first.live, "shared/wiki/characters/mika.md"), "# Mika\n");
    put(path.join(first.live, "workspaces/mika/MEMORY.md"), "# Mika\n");
    const start = path.join(first.live, "workspaces/mika/.start/MEMORY.md");
    put(start, "# Mika\n\nI know the harbor.\n");
    const save = await saved(first);
    await publishWorld(first.root, { codes: codes(), current: true }, (at) => {
      if (at.stage === "checking") save.load();
    });
    expect(readFileSync(start, "utf8")).toContain("the harbor");
  }, 40_000);

  it("keeps what characters were published knowing, from a save older than any version", async () => {
    const seen = await registry();
    const first = await started();
    first.name("Harbor");
    const save = await saved(first);
    const memory = "workspaces/mika/MEMORY.md";
    const page = "shared/wiki/characters/mika.md";
    put(path.join(first.live, page), "# Mika\n");
    put(path.join(first.live, memory), "# Mika\n\nI know the harbor.\n");
    await publishWorld(first.root, { codes: codes() }, () => {});
    seen.listed = true;
    save.load();
    put(path.join(first.live, page), "# Mika\n");
    put(path.join(first.live, memory), "# Mika\n\nA secret.\n");
    put(path.join(first.live, "workspaces/mika/wiki/days/a.md"), "");
    await expect(checkPublish(first.root)).resolves.toMatchObject({
      problem: "behind",
      blank: [],
    });
    await publishWorld(
      first.root,
      { codes: codes(), over: seen.world.commit },
      () => {},
    );
    expect(git(seen.repository, "show", `main:${memory}`)).toBe(
      "# Mika\n\nI know the harbor.",
    );
  }, 40_000);

  it("names nobody while the version they'd start from isn't here", async () => {
    const seen = await registry();
    const first = await started();
    first.name("Harbor");
    put(path.join(first.live, "shared/wiki/characters/mika.md"), "# Mika\n");
    const save = await saved(first);
    put(
      path.join(first.live, "workspaces/mika/MEMORY.md"),
      "# Mika\n\nI know the harbor.\n",
    );
    await publishWorld(first.root, { codes: codes() }, () => {});
    seen.listed = true;
    const second = kazusa();
    await cloneWorld(second.root, seen.world.page);
    put(path.join(second.live, TIDES), "# Tides\n");
    await publishWorld(second.root, { codes: codes() }, () => {});
    save.load();
    put(path.join(first.live, "workspaces/mika/MEMORY.md"), "# Mika\n");
    put(path.join(first.live, "workspaces/mika/wiki/days/a.md"), "");
    await expect(checkPublish(first.root)).resolves.toMatchObject({
      problem: "behind",
      behind: { changed: null },
      blank: [],
    });
  }, 40_000);

  it("keeps what a refused version gave, and not that version", async () => {
    const { seen, first } = await twoMachines();
    const { root, live } = first;
    const approved = seen.world;
    const memory = "workspaces/mika/MEMORY.md";
    put(path.join(live, "shared/wiki/characters/mika.md"), "# Mika\n");
    put(path.join(live, memory), "# Mika\n\nI know the stars.\n");
    await publishWorld(root, { codes: codes() }, () => {});
    const refused = seen.world.commit;
    Object.assign(seen, { world: approved, last: "1.1.0" });
    // Counted from it, though the registry shows 1.0.0.
    await expect(checkPublish(root)).resolves.toMatchObject({
      problem: null,
      version: "1.1.0",
      next: "1.1.1",
    });
    const asked = seen.started.length;
    await expect(
      publishWorld(root, { version: "1.1.0" }, () => {}),
    ).rejects.toMatchObject({
      about: { problem: "too-low", version: "1.1.0" },
    });
    expect(seen.started).toHaveLength(asked);

    put(path.join(live, "workspaces/mika/wiki/days/2027-01-01.md"), "");
    put(path.join(live, memory), "# Mika\n\nA secret.\n");
    const { bytes } = await checkPublish(root);
    // Nor is what its creator commits on top a version.
    git(live, "add", memory);
    git(live, "commit", "--quiet", "--message", "Mine");
    expect((await checkPublish(root)).bytes).toBe(bytes);
    put(path.join(live, TIDES), "# Tides\n");
    // As some have git do: this one would go along.
    git(live, "config", "--global", "push.followTags", "true");
    git(live, "tag", "--annotate", "--message", "Mine", "v9", approved.commit);
    expect((await checkPublish(root)).next).toBe("1.2.0");
    await expect(
      publishWorld(root, { codes: codes() }, () => {}),
    ).resolves.toMatchObject({ version: "1.2.0" });
    expect(git(seen.repository, "tag")).toBe("");
    expect(git(seen.repository, "show", `main:${memory}`)).toBe(
      "# Mika\n\nI know the stars.",
    );
    expect(git(seen.repository, "rev-list", "main").split("\n")).toEqual([
      seen.world.commit,
      approved.commit,
    ]);
    expect(git(live, "for-each-ref", "refs/kazusa/released")).toContain(
      refused,
    );
    await expect(checkPublish(root)).resolves.toMatchObject({
      problem: null,
      version: "1.2.0",
      next: "1.2.1",
    });
    await expect(checkLiveWorld(root)).resolves.toMatchObject({
      current: { version: "1.2.0" },
      newer: false,
    });

    // None of them was ever approved.
    Object.assign(seen, { world: null, last: "1.2.0" });
    git(live, "add", memory);
    git(live, "commit", "--quiet", "--message", "Mine");
    const { next } = await checkPublish(root);
    await expect(
      publishWorld(root, { codes: codes() }, () => {}),
    ).resolves.toMatchObject({ version: next });
    expect(next).toBe("1.2.1");
    expect(git(seen.repository, "show", `main:${memory}`)).toBe(
      "# Mika\n\nI know the stars.",
    );
    expect(git(seen.repository, "rev-list", "main")).toBe(seen.world.commit);
  }, 40_000);

  describe("never sends what a character lived through, though its creator committed it", () => {
    /** Lives on in `live`, all of it committed and tagged as a version. */
    async function livesOn({ root, live }) {
      put(path.join(live, "workspaces/arona/wiki/days/2027-01-01.md"), "");
      put(path.join(live, MEMORY), "# Arona\n\nA secret.\n");
      const { bytes } = await checkPublish(root);
      git(live, "add", "--force", "workspaces/arona");
      git(live, "commit", "--quiet", "--message", "Mine");
      git(live, "tag", "--force", "v1.0.0");
      // Nor is it looked over.
      expect((await checkPublish(root)).bytes).toBe(bytes);
    }
    const publish = ({ root }, over) =>
      publishWorld(root, { codes: codes(), over }, () => {});
    const sent = (seen) => git(seen.repository, "show", `main:${MEMORY}`);
    const HARBOR = "# Arona\n\nI know the harbor.";

    it("at first", async () => {
      const seen = await registry();
      const first = await started();
      first.name("Harbor");
      const page = "shared/wiki/characters/mika.md";
      put(path.join(first.live, page), "---\nname: Mika\n---\n\nA star.\n");
      const memory = "workspaces/mika/MEMORY.md";
      put(path.join(first.live, memory), "# Mika\n\nA secret.\n");
      put(path.join(first.live, "workspaces/mika/wiki/days/a.md"), "");
      git(first.live, "add", "--force", "workspaces/mika");
      const starter = readFileSync(path.join(first.live, MEMORY), "utf8");
      await livesOn(first);
      await publish(first);
      expect(sent(seen)).toBe(starter.trim());
      expect(git(seen.repository, "show", `main:${memory}`)).toBe("# Mika");
    }, 40_000);

    it("as an update, from any machine", async () => {
      const { seen, first, second } = await twoMachines();
      await livesOn(second);
      await publish(second);
      expect(sent(seen)).toBe(HARBOR);
      // Behind now, and published anyway.
      await livesOn(first);
      await publish(first, seen.world.commit);
      expect(sent(seen)).toBe(HARBOR);
    }, 40_000);

    it("as a new world, when the last one is gone", async () => {
      const { seen, first } = await twoMachines();
      git(first.live, "config", "kazusa.published.world", "gone");
      seen.world = null;
      await livesOn(first);
      await publish(first);
      expect(seen.started.at(-1).world).toBeNull();
      expect(sent(seen)).toBe(HARBOR);
    }, 40_000);
  });

  it("knows its last version under what its creator commits and tags", async () => {
    const seen = await registry();
    const { root, live, name } = await started();
    name("Harbor");
    await publishWorld(root, { codes: codes() }, () => {});
    // Nobody is shown it until it's approved.
    expect(seen.listed).toBe(false);
    put(path.join(live, TIDES), "# Tides\n");
    git(live, "add", TIDES);
    // As git run in the world's folder signs it, without the tests' own name.
    const commit = (...message) =>
      execFileSync("git", ["commit", "--quiet", "--allow-empty", ...message], {
        cwd: live,
      });
    commit("--message", "Tides", "--message", "Release 3.1.0");
    const next = { problem: null, version: "1.0.0", next: "1.1.0" };
    await expect(checkPublish(root)).resolves.toMatchObject(next);
    commit("--message", "Release 7.0.0");
    git(live, "tag", "v7.0.0");
    await expect(checkPublish(root)).resolves.toMatchObject(next);
    const later = git(live, "commit-tree", `${PLAY}^{tree}`, "-m", "Later");
    git(live, "tag", "v8.0.0", later);
    await expect(checkPublish(root)).resolves.toMatchObject(next);
    await expect(
      publishWorld(root, { codes: codes() }, () => {}),
    ).resolves.toMatchObject({ version: "1.1.0" });
  }, 40_000);

  it("is updated to its registry's versions, whatever its creator tagged", async () => {
    const { seen, first, second } = await twoMachines();
    const git2 = worldGit(second.live);
    git(second.live, "commit", "--quiet", "--allow-empty", "--message", "Mine");
    git(second.live, "tag", "v9.0.0");
    await saved(second);
    expect(liveSaves(second.root).saves[0].version).toBeNull();
    put(path.join(first.live, TIDES), "# Tides\n");
    await publishWorld(first.root, { codes: codes() }, () => {});
    await expect(checkLiveWorld(second.root)).resolves.toMatchObject({
      current: { version: null },
      latest: { version: "1.1.0" },
      newer: true,
    });
    const later = git(
      second.live,
      "commit-tree",
      "v9.0.0^{tree}",
      "-m",
      "Later",
    );
    git(second.live, "tag", "v9.0.1", later);
    expect(downloadedRelease(git2)).toBeUndefined();
    await downloadLiveWorld(second.root, () => {});
    expect(downloadedRelease(git2)?.version).toBe("1.1.0");

    // A registry of plain files names commits Kazusa didn't make.
    const { repository } = seen;
    const byHand = git(
      repository,
      "commit-tree",
      "main^{tree}",
      "-m",
      "By hand",
    );
    git(repository, "update-ref", "refs/heads/main", byHand);
    seen.world = { ...seen.world, version: "1.2.0", commit: byHand };
    await downloadLiveWorld(second.root, () => {});
    expect(downloadedRelease(git2)).toMatchObject({
      version: "1.2.0",
      commit: byHand,
    });
  }, 40_000);

  it("keeps a tag its creator made when its world starts again as new", async () => {
    const seen = await registry();
    const { root, live, name } = await started();
    name("Harbor");
    const made = git(live, "commit-tree", `${PLAY}^{tree}`, "-m", "By hand");
    git(live, "tag", "v1.0.0", made);
    await publishWorld(root, { codes: codes() }, () => {});
    const sent = git(live, "rev-parse", "v1.0.0");
    expect(sent).not.toBe(made);
    await publishWorld(root, { codes: codes() }, () => {});
    git(live, "tag", "--delete", "v1.0.1");
    // The world is gone there, and its v1.0.0 is set aside as well.
    git(live, "config", "kazusa.published.world", "gone");
    seen.world = null;
    await publishWorld(root, { codes: codes() }, () => {});
    const aside = git(
      live,
      "for-each-ref",
      "--format=%(objectname)",
      "refs/kazusa/own/tags/v1.0.0/",
    );
    expect(aside.split("\n").toSorted()).toEqual([made, sent].toSorted());
    // Nor is a later version of that one taken for one of this.
    await expect(checkPublish(root)).resolves.toMatchObject({
      problem: null,
      version: "1.0.0",
    });
  }, 40_000);

  it("gives a world to start and later versions of it", async () => {
    const seen = await registry();
    const creator = await started();
    creator.name("Harbor");
    await publishWorld(creator.root, { codes: codes() }, () => {});

    const { root, live } = kazusa();
    expect((await listWorlds(root)).map(({ id }) => id)).not.toContain(
      seen.world.page,
    );
    seen.listed = true;
    const page = `${seen.origin}/me/harbor`;
    expect((await listWorlds(root)).at(-1)).toMatchObject({
      id: page,
      downloaded: false,
      package: { displayName: "Harbor" },
    });
    await expect(cloneWorld(root, `${page}/lore`)).rejects.toThrow(
      "That world isn't available",
    );
    await expect(
      cloneWorld(root, `${seen.origin}/git/other.git`),
    ).rejects.not.toThrow("isn't available");
    await expect(cloneWorld(root, page)).resolves.toBe(page);
    await expect(cloneWorld(root, page)).resolves.toBe(page);
    // Its registry has another address for it, that never changes.
    const hosted = kazusa();
    await expect(
      cloneWorld(hosted.root, `${seen.origin}/start/1`),
    ).resolves.toBe(page);
    // Another world of the same repository isn't this one.
    git(live, "config", "kazusa.installed.world", "2");
    await cloneWorld(root, page);
    expect(git(live, "config", "kazusa.installed.world")).toBe("1");
    expect(git(live, "rev-parse", PLAY)).toBe(seen.world.commit);
    const installed = {
      id: page,
      downloaded: true,
      package: { displayName: "Harbor", version: "1.0.0" },
    };
    expect((await listWorlds(root)).at(-1)).toMatchObject(installed);
    // Not one of those setup shows, or with nobody there to ask.
    vi.stubEnv("KAZUSA_REGISTRIES", "http://127.0.0.1:9");
    expect((await listWorlds(root)).at(-1)).toMatchObject(installed);
    vi.stubEnv("KAZUSA_REGISTRIES", seen.origin);
    await expect(checkLiveWorld(root)).resolves.toMatchObject({
      checked: true,
      current: { version: "1.0.0" },
      newer: false,
    });

    put(path.join(creator.live, "shared/wiki/concepts/tides.md"), "# Tides\n");
    await publishWorld(creator.root, { codes: codes() }, () => {});
    // Whatever else reaches its repository isn't a version.
    git(seen.repository, "tag", "v9.0.0", "main");
    await expect(checkLiveWorld(root)).resolves.toMatchObject({
      latest: { version: "1.1.0", commit: seen.world.commit },
      newer: true,
      downloaded: false,
    });
    await downloadLiveWorld(root, () => {});
    await expect(checkLiveWorld(root)).resolves.toMatchObject({
      newer: true,
      downloaded: true,
    });
    expect(git(live, "tag")).toBe("v1.0.0\nv1.1.0");

    // Going by its repository's address, it's still the same world.
    await expect(cloneWorld(root, seen.world.repository)).resolves.toBe(page);

    // One with a lower number is no update.
    const good = seen.world;
    seen.world = { ...good, version: "0.9.0", commit: "a".repeat(40) };
    await expect(checkLiveWorld(root)).resolves.toMatchObject({
      latest: { version: "0.9.0" },
      newer: false,
    });

    // A bad later version is refused, and the world stays as it is.
    const bad = published();
    git(bad, "push", "--quiet", "--force", seen.repository, "HEAD:main");
    seen.world = {
      ...good,
      version: "1.2.0",
      commit: git(bad, "rev-parse", "HEAD"),
    };
    await expect(downloadLiveWorld(root, () => {})).rejects.toThrow(
      "This world can't be used",
    );
    expect(git(live, "tag")).toBe("v1.0.0\nv1.1.0");
    expect(git(live, "rev-parse", PLAY)).not.toBe(seen.world.commit);

    // Nor does it go by its repository's tags when its registry isn't known.
    seen.world = good;
    git(live, "config", "kazusa.installed.world", "");
    await expect(checkLiveWorld(root)).rejects.toThrow("record");
    git(live, "config", "kazusa.installed.world", "1");

    // Taken down, the copy here goes on with what it has.
    seen.listed = false;
    await expect(checkLiveWorld(root)).resolves.toMatchObject({
      latest: { version: "1.1.0", url: null },
      downloaded: true,
    });
    await downloadLiveWorld(root, () => {});
    git(live, "update-ref", "-d", "refs/kazusa/released/v1.1.0");
    await expect(checkLiveWorld(root)).resolves.toMatchObject({
      latest: null,
      newer: false,
    });
  }, 40_000);

  it("says when a world was made with a newer Kazusa than the one here", async () => {
    const seen = await registry();
    const runs = (root, version) => put(path.join(root, "VERSION"), version);
    const creator = await started();
    runs(creator.root, "0.12.0-3-g5a32cac");
    creator.name("Harbor");
    seen.listed = true;
    const send = async () => {
      await publishWorld(creator.root, { codes: codes() }, () => {});
      const manifest = JSON.parse(
        git(seen.repository, "show", `${seen.world.commit}:package.json`),
      );
      seen.world.madeWith = manifest.kazusa.madeWith;
    };
    await send();
    expect(seen.world.madeWith).toBe("0.12.0");

    const { root } = kazusa();
    const shown = async () => (await listWorlds(root)).at(-1).newerKazusa;
    runs(root, "0.11.2");
    await expect(shown()).resolves.toBe("0.12.0");
    runs(root, "0.12.0");
    await expect(shown()).resolves.toBeUndefined();
    // Downloaded, its own files say so.
    await cloneWorld(root, seen.world.page);
    await expect(shown()).resolves.toBeUndefined();
    expect(newerKazusaOf(root)).toBeNull();
    runs(root, "0.11.2");
    await expect(shown()).resolves.toBe("0.12.0");
    expect(newerKazusaOf(root)).toBe("0.12.0");

    runs(creator.root, "0.13.0");
    await send();
    const next = { newer: true, latest: { madeWith: "0.13.0" } };
    await expect(checkLiveWorld(root)).resolves.toMatchObject({
      ...next,
      downloaded: false,
    });
    await downloadLiveWorld(root, () => {});
    seen.world.madeWith = undefined;
    await expect(checkLiveWorld(root)).resolves.toMatchObject({
      ...next,
      downloaded: true,
    });
  }, 40_000);

  it("warns of code and skills until a registry it asks has explained them", async () => {
    const seen = await registry();
    const creator = await started();
    creator.name("Harbor");
    seen.listed = true;
    const send = async (skill, explained) => {
      put(path.join(creator.live, "shared/skills/fish/SKILL.md"), skill);
      await publishWorld(creator.root, { codes: codes() }, () => {});
      Object.assign(seen.world, { includes: ["skills"], explained });
    };
    const page = `${seen.origin}/me/harbor/code`;
    await send("One", null);
    const player = kazusa();
    const listed = async (root, given) => {
      const world = (await listWorlds(root, given)).find(
        ({ id }) => id === seen.world.page,
      );
      expect(world.includes).toEqual(["skills"]);
      return world.explained;
    };
    await expect(listed(player.root)).resolves.toBeUndefined();
    seen.world.explained = page;
    await expect(listed(player.root)).resolves.toBe(page);

    // Any other site can say so too, so it isn't believed.
    vi.stubEnv("KAZUSA_REGISTRIES", "http://127.0.0.1:9");
    await expect(listed(player.root, seen.world.page)).resolves.toBeUndefined();
    const other = kazusa();
    await cloneWorld(other.root, seen.world.page);
    const explains = ({ live }) =>
      explainedAt(worldGit(live), seen.world.commit);
    const prepared = async ({ root }) => {
      const world = await createSetup(
        path.join(root, "apps/kazusa"),
        { saved: async () => [], set: async () => {} },
        { list: async () => [], download: async () => {} },
      ).prepare(seen.world.page);
      expect(world.includes).toEqual(["skills"]);
      return world.explained;
    };
    expect(explains(other)).toBeUndefined();
    await expect(prepared(other)).resolves.toBeNull();
    vi.stubEnv("KAZUSA_REGISTRIES", seen.origin);
    for (const one of [player, other]) {
      await cloneWorld(one.root, seen.world.page);
      expect(explains(one)).toBe(page);
    }
    await expect(prepared(player)).resolves.toBe(page);

    // Taken back, and said again.
    seen.world.explained = null;
    await cloneWorld(player.root, seen.world.page);
    await expect(prepared(player)).resolves.toBeNull();
    seen.world.explained = page;
    await cloneWorld(player.root, seen.world.page);

    // It holds for that version alone, whatever is said of the next.
    const first = seen.world.commit;
    await send("Two", page);
    await cloneWorld(player.root, seen.world.page);
    expect(explainedAt(worldGit(player.live), first)).toBe(page);
    await send("Three", null);
    await downloadLiveWorld(player.root, () => {});
    expect(explains(player)).toBeUndefined();
    expect(availableUpdate(player.live)).toMatchObject({
      changes: ["skills"],
      explained: undefined,
    });
    // Explained once it was here.
    const check = async (explained) => {
      seen.world.explained = explained;
      await checkLiveWorld(player.root);
      return availableUpdate(player.live).explained;
    };
    await expect(check(page)).resolves.toBe(page);
    await expect(check(null)).resolves.toBeUndefined();
    await expect(check(page)).resolves.toBe(page);
    await send("Four", page);
    // A crash left git's config locked. Nobody can check less for it.
    const lock = path.join(player.live, ".git/config.lock");
    writeFileSync(lock, "");
    const hourAgo = Date.now() / 1000 - 3600;
    utimesSync(lock, hourAgo, hourAgo);
    await expect(checkLiveWorld(player.root)).resolves.toMatchObject({
      newer: true,
    });
    // One that waits here keeps what was said of it.
    expect(availableUpdate(player.live)).toMatchObject({ explained: page });
    await downloadLiveWorld(player.root, () => {});
    expect(availableUpdate(player.live)).toMatchObject({
      commit: seen.world.commit,
      changes: ["skills"],
      explained: page,
    });
  }, 40_000);

  it("never takes a registry's world for a repository nobody checks", async () => {
    const seen = await registry();
    const { root, live } = kazusa();
    seen.listed = true;
    seen.world = {
      id: "1",
      name: "Harbor",
      page: `${seen.origin}/me/harbor`,
      repository: `${seen.origin}/git/harbor`,
      version: "1.0.0",
      commit: "a".repeat(40),
    };
    expect((await listWorlds(root)).at(-1)?.id).toBe(seen.world.page);
    // One that leads to another site, or to a repository, isn't shown.
    for (const page of [
      "http://localhost:9/me/harbor",
      `${seen.origin}/git/other.git`,
    ]) {
      seen.world.page = page;
      expect((await listWorlds(root)).map(({ id }) => id)).not.toContain(page);
    }
    // Nor is one's page, while the registry doesn't answer.
    const page = "http://127.0.0.1:9/me/harbor";
    vi.stubEnv("KAZUSA_REGISTRIES", "not an address,http://127.0.0.1:9/");
    await expect(cloneWorld(root, page)).rejects.toThrow("Couldn't reach");
    expect(existsSync(path.join(live, "package.json"))).toBe(false);
  });

  it("refuses a version with what a world may not have", async () => {
    const seen = await registry();
    const bad = published();
    seen.listed = true;
    seen.world = {
      id: "1",
      name: "Harbor",
      page: `${seen.origin}/me/harbor`,
      repository: `${seen.origin}/git/harbor`,
      version: "1.0.0",
      commit: git(bad, "rev-parse", "HEAD"),
    };
    git(bad, "push", "--quiet", seen.repository, "HEAD:main");
    const { root, live } = kazusa();
    seen.world.id = " ";
    await expect(cloneWorld(root, seen.world.page)).rejects.toThrow(
      "in a way this Kazusa doesn't know",
    );
    seen.world.id = "1";
    await expect(cloneWorld(root, seen.world.page)).rejects.toThrow(
      "This world can't be used",
    );
    expect(existsSync(path.join(live, "package.json"))).toBe(false);
  });
});
