#!/usr/bin/env node
/**
 * The one command: installs what's missing, then runs the frontend and, once
 * the setup guide has made a world, the Gateway. One Ctrl+C stops both.
 *
 * The Gateway keeps its token auth even on loopback, because without it any
 * website the player visits can POST to it. Nobody has to see the token: it is
 * made once, kept with the world's keys, and handed to the frontend's proxy.
 * The frontend binds to loopback because that proxy adds the token.
 *
 * `--public` (`npm run public`) serves a built frontend for a tunnel, such as
 * Cloudflare's, to put on the internet. The world is private there: whoever
 * signs in with the Gateway token is the owner, who lets others play or view
 * and can also set up and update this Kazusa from there. The Gateway itself
 * stays on loopback and only ever hears from the frontend. `--public --hot`
 * keeps that sign-in but runs the dev server, for frontend work: it serves
 * source, so no tunnel then.
 *
 * `--container` is `--public` in a container (`Dockerfile`): the frontend was
 * built into the image, so it isn't built again, and it listens on every
 * interface, so it can be reached from outside the container. The Gateway stays
 * on the container's loopback. See `Dockerfile` for what a container can be
 * given.
 *
 * `--port 4000`, or `KAZUSA_PORT` for the installed app, which can't be given
 * options, moves the frontend off port 3000. The Gateway's port is fixed.
 *
 * Saves and loads are this process's too, because both need the Gateway stopped
 * (the kazusa skill's `references/worlds.md` §4.6): the frontend stages a
 * request, and this stops the Gateway, saves or loads, and starts it again,
 * leaving the frontend running. Every clean stop autosaves.
 */
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { connect } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, parseEnv } from "node:util";
import {
  allowNewBundledPlugins,
  allowKazusaModelCalls,
  allowNewCharacterTools,
  denyImpliedTools,
  loadNewPlugins,
  raiseDecisionLimits,
  skipUnusedStartupWork,
  startProviderPlugins,
} from "./plugin-startup.mjs";
import { findGit } from "../apps/kazusa/plugins/kazusa/src/world/git.ts";
import {
  isClone,
  originOf,
  registeredAs,
  STARTER_ORIGIN,
  worldGit,
} from "../apps/kazusa/plugins/kazusa/src/world/repo.ts";
import {
  AUTOSAVE,
  autosaveStart,
  freeReplacedSaves,
  isRunning,
  loadGame,
  newSaveRef,
  readRequest,
  saveGame,
  writeRequest,
} from "../apps/kazusa/plugins/kazusa/src/world/saves.ts";
import { recoverStarts } from "../apps/kazusa/plugins/kazusa/src/world/starts.ts";
import { PLUGIN } from "./build-plugin.mjs";
import { capitalDrive, relinkWorkspaces } from "./drive-letter.mjs";
import { clearOldTraces } from "./old-traces.mjs";
import { syncSystemAgent, syncSystemAgentSkills } from "./system-agent.mjs";
import {
  applyPending,
  clearOtherBuildCaches,
  clearTrash,
  kazusaVersion,
  updatePaths,
} from "./update.mjs";

// Everything this starts gets its paths from these two, so a start from `d:\`
// runs from `D:\` (`scripts/drive-letter.mjs`).
const ROOT = capitalDrive(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
);
process.execPath = capitalDrive(process.execPath);
const WORLD = path.join(ROOT, "apps/kazusa/world");
const CONFIG = path.join(WORLD, "openclaw.json");
const ENV_FILE = path.join(WORLD, ".state/.env");
const UPDATE = updatePaths(ROOT);
const GATEWAY_PORT = 18789;
const WEB_PORT = webPort();
const POLL_MS = 500;

// The installer ships a built frontend and its own Node (`scripts/package.mjs`).
const PACKAGED = process.argv.includes("--packaged");
const CONTAINER = process.argv.includes("--container");
const PUBLIC = CONTAINER || process.argv.includes("--public");
// `--public --hot`: public sign-in on the dev server, for working on the
// frontend while a world runs in public mode. The dev server serves source and
// dev endpoints: never put it behind a tunnel.
const HOT = PUBLIC && process.argv.includes("--hot");

// Run through Node, because `.bin` holds `.cmd` shims that Windows can't spawn.
const NEXT = path.join(ROOT, "node_modules/next/dist/bin/next");
const OPENCLAW = path.join(ROOT, "node_modules/openclaw/openclaw.mjs");
// New worlds load these plugins by path, so an older install has to pick up
// any added since. Every dependency but OpenClaw itself is a plugin.
const PLUGINS = Object.keys(
  JSON.parse(readFileSync(path.join(ROOT, "apps/kazusa/package.json"), "utf8"))
    .dependencies,
)
  .filter((name) => name !== "openclaw")
  .map((name) => path.join(ROOT, "node_modules", name));
// A checkout runs the plugin's TypeScript; an installer ships it bundled.
const PLUGIN_BUNDLE = path.join(ROOT, PLUGIN, "dist/index.js");
const BROWSER_OPENERS = {
  darwin: ["open"],
  linux: ["xdg-open"],
  win32: ["cmd", "/c", "start", ""],
};

/**
 * OpenClaw runs the plugin's bundle when there is one. In a checkout where it
 * was built (`scripts/build-plugin.mjs`), it's built again before each start,
 * so it never runs older code than the source; if that fails it's removed and
 * the source runs. One that can't be removed either stops the start. An
 * installer's and a container image's were built with the source beside them,
 * and an image may be read-only (`Dockerfile`): those run as they are.
 */
function refreshPluginBundle() {
  if (PACKAGED || CONTAINER || !existsSync(PLUGIN_BUNDLE)) return;
  try {
    execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts/build-plugin.mjs"), ROOT, "--refresh"],
      { stdio: "inherit" },
    );
  } catch {
    fail(
      `The Kazusa plugin's bundle couldn't be built again or removed, so the Gateway would run old code. Delete ${path.dirname(PLUGIN_BUNDLE)} and start again.`,
    );
  }
}

/** The environment with our Node first, for anything the Gateway's agents run. */
function withBundledNode(env) {
  if (!PACKAGED) return env;
  // Windows spells it `Path`, and a second `PATH` beside it would be ambiguous.
  const key =
    Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
  const nodeDir = path.dirname(process.execPath);
  return { ...env, [key]: `${nodeDir}${path.delimiter}${env[key] ?? ""}` };
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function webPort() {
  const { values } = parseArgs({
    options: { port: { type: "string" } },
    strict: false,
  });
  const asked = values.port ?? (process.env.KAZUSA_PORT?.trim() || "3000");
  const port = /^\d+$/.test(asked) ? Number(asked) : 0;
  if (port < 1 || port > 65535 || port === GATEWAY_PORT)
    fail(
      `Kazusa's port must be a number from 1 to 65535, and not ${GATEWAY_PORT}, which the Gateway uses.`,
    );
  return port;
}

function requireSupportedNode() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if ((major === 24 && minor >= 16) || (major === 26 && minor >= 1)) return;
  if (major > 26) return;
  fail(
    `Kazusa needs Node.js 24.16+ (24.x) or 26.1+. This is ${process.version}.`,
  );
}

function gatewayToken(token = randomBytes(32).toString("hex")) {
  mkdirSync(path.dirname(ENV_FILE), { recursive: true });
  const saved = existsSync(ENV_FILE)
    ? parseEnv(readFileSync(ENV_FILE, "utf8")).OPENCLAW_GATEWAY_TOKEN
    : undefined;
  if (saved) return saved;
  appendFileSync(ENV_FILE, `OPENCLAW_GATEWAY_TOKEN=${token}\n`, {
    mode: 0o600,
  });
  return token;
}

function isListening(port) {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Applies the update Settings staged (`scripts/update.mjs`), then hands this
 * terminal to the version now on disk. Never settles: this process only waits
 * for the new one and exits with it.
 */
function updateAndRestart() {
  const result = applyPending(ROOT);
  if (result)
    console.log(
      result.ok
        ? `\nUpdated to ${result.version}. Starting it.\n`
        : result.applied
          ? `\nUpdated to ${result.version}, but installing its dependencies failed: ${result.error}\nTrying again. Your world is unchanged.\n`
          : `\nCouldn't update to ${result.version}: ${result.error}\nStarting the version you had. Your world is unchanged.\n`,
    );
  const next = spawn(process.execPath, process.argv.slice(1), {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, KAZUSA_RESTARTED: "1" },
  });
  // Ctrl+C reaches the new process on its own; this one keeps waiting for it.
  process.on("SIGINT", () => undefined);
  process.on("SIGTERM", () => next.kill("SIGTERM"));
  next.once("exit", (code) => process.exit(code ?? 0));
  return new Promise(() => undefined);
}

requireSupportedNode();
// Before updating or installing: either would pull files out from under a
// running copy, such as one still stopping for the update it staged.
for (const [port, name, remedy] of [
  [GATEWAY_PORT, "the Gateway", "and try again"],
  [
    WEB_PORT,
    "the frontend",
    PACKAGED
      ? "or set the environment variable KAZUSA_PORT to another port, such as 4000"
      : `or use another port: npm run ${PUBLIC ? "public" : "dev"} -- --port 4000`,
  ],
]) {
  if (await isListening(port))
    fail(
      `Port ${port} is already in use, so ${name} can't start. Stop whatever is using it, ${remedy}.`,
    );
}
// Staged before the last stop, so nothing has run it yet.
if (existsSync(UPDATE.pending)) await updateAndRestart();
clearTrash(ROOT);
if (CONTAINER) clearOtherBuildCaches(ROOT);
// An update whose `npm ci` failed left a half-installed `node_modules`.
if (
  existsSync(UPDATE.reinstall) ||
  !existsSync(NEXT) ||
  !PLUGINS.every((dir) => existsSync(dir))
) {
  console.log("Installing dependencies.");
  execFileSync("npm", ["ci", "--no-audit", "--no-fund"], {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  rmSync(UPDATE.reinstall, { force: true });
}
relinkWorkspaces(ROOT);

const firstRun = !existsSync(CONFIG);
// A container may be given its owner's token (`KAZUSA_OWNER_TOKEN`), so
// whoever started it can send its owner a sign-in link (`/#owner=<token>`).
// The first start keeps it; a token saved already stays.
const given = process.env.KAZUSA_OWNER_TOKEN?.trim() || undefined;
// It is the only thing between a visitor and the owner's seat, becomes a line
// of the env file, and has to fit the sign-in request
// (`apps/web/app/sign-in/route.ts`).
if (given !== undefined && !/^[\w.~+/=-]{32,512}$/.test(given))
  fail(
    "KAZUSA_OWNER_TOKEN must be 32 to 512 characters, none of them a space or a line break.",
  );
const token = gatewayToken(given);
// Both are saved by now (`scripts/provider-key.mjs` ran first): nothing this
// starts, a tool a character runs included, needs them in its environment.
delete process.env.KAZUSA_OWNER_TOKEN;
delete process.env.KAZUSA_PROVIDER_KEY;
const children = new Map();
let stopping = false;
/** Aborted once Kazusa is stopping. */
const halt = new AbortController();
let updating = false;

function stop(exitCode, { fromConsole = false } = {}) {
  if (stopping) return;
  stopping = true;
  halt.abort();
  clearInterval(updateWatch);
  process.exitCode = exitCode;
  console.log(
    "\nStopping. The Gateway lets running turns finish first, which can take a few minutes.",
  );
  // Windows has no SIGTERM: kill() ends a child outright, so leave Ctrl+C to do it.
  if (fromConsole && process.platform === "win32") return;
  // A terminal's Ctrl+C reaches the children too; this covers everything else.
  // Never kill the Gateway: it can leave agent databases degraded. Closing its
  // lifeline stops it as Ctrl+C would, even on Windows, where kill() can't.
  for (const [name, child] of children) {
    if (name === "gateway") child.stdin.end();
    else child.kill("SIGTERM");
  }
}

// Settings stages an update for this process to apply once everything stops.
// It waits a poll first, so the page that asked for it hears back.
let updateSeen = false;
const updateWatch = setInterval(() => {
  // Once the Gateway has started: a request older than that is settled first.
  const request = gatewayStarted && !stopping && !saving && readRequest(WORLD);
  if (request?.phase === "waiting") void carryOut(request);
  if (stopping || saving || !existsSync(UPDATE.pending)) return;
  if (!updateSeen) {
    updateSeen = true;
    return;
  }
  updating = true;
  console.log(
    "\nUpdating Kazusa. It stops first, then starts the new version.",
  );
  stop(0);
  if (children.size === 0) void updateAndRestart();
}, POLL_MS);

// ------------------------------------------------------------ saves

let saving = false;
let gatewayStarted = false;
/** Set while a save or load has the Gateway stopped: its exit isn't the end. */
let gatewayStopped;

/** The Gateway's own routes, as the frontend's proxy calls them. */
async function gatewayRoute(route, init = {}) {
  const response = await fetch(
    `http://127.0.0.1:${GATEWAY_PORT}/kazusa/${route}`,
    {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      signal: AbortSignal.timeout(10_000),
    },
  );
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
  return body;
}

const setSpeed = (speed) =>
  gatewayRoute("clock", {
    method: "POST",
    body: JSON.stringify({ action: "set_speed", speed }),
  });

/** Stops only the Gateway, as a full stop would, and resolves its exit code. */
function stopGateway() {
  const gateway = children.get("gateway");
  if (!gateway) return Promise.resolve(0);
  return new Promise((resolve) => {
    gatewayStopped = (code) => {
      gatewayStopped = undefined;
      resolve(code);
    };
    gateway.stdin.end();
  });
}

/** The one autosave, as the Gateway's clean stop left the world. */
function autosave() {
  const git = isClone(WORLD) ? worldGit(WORLD) : undefined;
  if (!git) return;
  try {
    saveGame(git, WORLD, AUTOSAVE, {
      kind: "autosave",
      name: "Last stop",
      kazusaVersion: kazusaVersion(ROOT),
    });
    console.log("Autosaved the world.");
  } catch (error) {
    console.warn(`Couldn't autosave the world: ${error.message}`);
  }
}

/**
 * The save or load itself, on a stopped Gateway: the save made, or what a load
 * couldn't keep of this machine.
 */
function saveOrLoad(request) {
  const git = worldGit(WORLD);
  if (!git)
    throw new Error(
      "Git isn't available, so the world can't be saved or loaded.",
    );
  if (request.op === "load")
    return { warnings: loadGame(git, WORLD, request.ref) };
  const ref = request.ref ?? newSaveRef(git);
  saveGame(git, WORLD, ref, {
    kind: request.kind ?? "save",
    name: request.name,
    kazusaVersion: kazusaVersion(ROOT),
  });
  return { ref };
}

/**
 * Carries out the frontend's save or load: pauses the world (a save), stops the
 * Gateway, which lets running turns finish, saves or loads, and starts it
 * again, paused after a load. Each phase is written back for the frontend.
 */
async function carryOut(request) {
  saving = true;
  const set = (phase, extra = {}) => {
    request = { ...request, ...extra, phase };
    writeRequest(WORLD, request);
  };
  let error;
  let stopped = false;
  try {
    if (request.op === "save") {
      set("pausing");
      let speed;
      try {
        const { clock } = await gatewayRoute("world");
        speed = clock?.speed ?? 0;
        await setSpeed(0);
      } catch {
        throw new Error(
          "The world isn't running yet, so it can't be saved. Try again once it has started.",
        );
      }
      set("pausing", { speed });
    }
    set("stopping");
    console.log(
      `\n${request.op === "save" ? "Saving" : "Loading"} the world. The Gateway stops first, letting running turns finish.`,
    );
    const code = await stopGateway();
    stopped = true;
    if (code !== 0)
      throw new Error(
        `The Gateway didn't stop cleanly (exit code ${code}), so nothing was ${request.op === "save" ? "saved" : "loaded"}.`,
      );
    set(request.op === "save" ? "saving" : "loading");
    const { ref, warnings } = saveOrLoad(request);
    if (ref) set("saving", { ref });
    if (warnings?.length) {
      for (const warning of warnings) console.warn(warning);
      set("loading", { warnings });
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
    console.warn(`Couldn't ${request.op} the world: ${error}`);
    // Half one game and half the other: never run it. The next start redoes it.
    if (request.phase === "loading") {
      console.error("Start Kazusa again to finish loading the save.");
      saving = false;
      return stop(1);
    }
  }
  if (stopped && !stopping) {
    set("starting");
    // A save made while traces were on brings them back.
    await clearTraces();
  }
  if (stopped && !stopping) {
    startGateway({ loadedSave: request.op === "load" });
    // Up once Kazusa's own routes answer, not just the port: the page that
    // asked reloads or refetches then. A few minutes at most.
    const resume =
      !error && request.op === "save" && request.speed
        ? () => setSpeed(request.speed)
        : () => gatewayRoute("world");
    let up = false;
    for (let tries = 0; tries < 600 && !stopping && !up; tries++)
      // The world runs on as it did before the save.
      up = await resume().then(
        () => true,
        () => sleep(POLL_MS).then(() => false),
      );
    if (!up && !stopping) error ??= "The world didn't come back up.";
  }
  if (stopping && stopped && !error) set("starting");
  else set(error ? "failed" : "done", error ? { error } : {});
  if (!error)
    console.log(
      request.op === "save" ? "Saved the world." : "Loaded the save.",
    );
  saving = false;
}

/**
 * A save or load that Kazusa stopped in the middle of: a load cut short is done
 * again, since the world may be half one game and half the other.
 */
function finishCutShort() {
  const request = readRequest(WORLD);
  if (!isRunning(request)) return false;
  const loading = request.op === "load";
  try {
    if (request.phase === "saving" || request.phase === "loading") {
      saveOrLoad(request);
    } else if (request.phase !== "starting") {
      writeRequest(WORLD, {
        ...request,
        phase: "failed",
        error: `Kazusa stopped before it could ${request.op} the world.`,
      });
      return false;
    }
    writeRequest(WORLD, { ...request, phase: "done" });
  } catch (error) {
    writeRequest(WORLD, { ...request, phase: "failed", error: error.message });
  }
  return loading;
}

function start(name, command, args, options) {
  const child = spawn(command, args, {
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
  children.set(name, child);
  // Closing a lifeline the child already let go of isn't an error.
  child.stdin?.on("error", () => undefined);
  for (const stream of [child.stdout, child.stderr]) {
    let partial = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      const lines = (partial + chunk).split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) console.log(`[${name}] ${line}`);
    });
  }
  child.once("error", (error) => {
    console.error(`[${name}] couldn't start: ${error.message}`);
    children.delete(name);
    stop(1);
  });
  child.once("exit", (code) => {
    children.delete(name);
    // The frontend holds no state, but a browser's open connection keeps its
    // graceful shutdown waiting. Once the Gateway has stopped, force the rest.
    if (stopping && name === "gateway") {
      const force = setTimeout(() => {
        for (const other of children.values()) other.kill("SIGKILL");
      }, 5000);
      force.unref();
    }
    if (name === "gateway" && gatewayStopped) {
      gatewayStopped(code);
      return;
    }
    if (name === "gateway" && stopping && code === 0) autosave();
    if (updating) {
      if (children.size === 0) void updateAndRestart();
      return;
    }
    if (!stopping) {
      console.error(`[${name}] stopped unexpectedly (exit code ${code}).`);
      stop(code || 1);
    }
  });
}

process.on("SIGINT", () => {
  // Quitting mid-update: the next start applies it instead.
  updating = false;
  stop(0, { fromConsole: true });
});
process.on("SIGTERM", () => stop(0));

// Never the dev server on the internet: it serves source and dev endpoints.
const BUILT = existsSync(path.join(ROOT, "apps/web/.next/BUILD_ID"));
if (PUBLIC && !PACKAGED && !HOT && !(CONTAINER && BUILT))
  execFileSync(process.execPath, [NEXT, "build"], {
    cwd: path.join(ROOT, "apps/web"),
    stdio: "inherit",
  });

/**
 * How long a start may spend freeing replaced autosaves; the next start carries
 * on. With the old traces' two minutes, far under Kazusa Cloud's 30 for a
 * start.
 */
const FREE_SAVES_MS = 2 * 60_000;

/** The space of replaced autosaves comes back. Never in a world's way. */
async function freeSaves() {
  const bin = existsSync(CONFIG) && isClone(WORLD) ? findGit(ROOT) : undefined;
  if (!bin) return;
  try {
    const { freed, cutShort } = await freeReplacedSaves(
      bin,
      WORLD,
      AbortSignal.any([halt.signal, AbortSignal.timeout(FREE_SAVES_MS)]),
    );
    if (freed >= 1e6)
      console.log(
        `Freed ${Math.round(freed / 1e6)} MB of replaced or deleted saves.`,
      );
    if (cutShort && !stopping)
      console.log("Some replaced saves are left for the next start.");
  } catch (error) {
    console.warn(`Couldn't free the space of replaced saves: ${error.message}`);
  }
}

// Before the frontend, whose downloads and deleted saves use the repository
// too, and before what needs the room: a save cut short, the old traces.
await freeSaves();

if (!stopping)
  start(
    "web",
    process.execPath,
    [
      NEXT,
      PACKAGED || (PUBLIC && !HOT) ? "start" : "dev",
      "--hostname",
      CONTAINER ? "0.0.0.0" : "127.0.0.1",
      "--port",
      String(WEB_PORT),
    ],
    {
      cwd: path.join(ROOT, "apps/web"),
      env: {
        ...process.env,
        KAZUSA_GATEWAY_URL: `http://127.0.0.1:${GATEWAY_PORT}`,
        OPENCLAW_GATEWAY_TOKEN: token,
        // Scene art is read from here, so it never waits on a busy Gateway.
        KAZUSA_WORLD_DIR: WORLD,
        // Tells the updater someone can restart Kazusa once it's staged.
        KAZUSA_SUPERVISED: "1",
        ...(PUBLIC
          ? { KAZUSA_AUTH_MODE: "public", KAZUSA_OWNER_SIGN_IN: "1" }
          : {}),
      },
    },
  );

while (!stopping && !(await isListening(WEB_PORT))) await sleep(POLL_MS);
if (!stopping) {
  const url = `http://localhost:${WEB_PORT}`;
  console.log(`\nKazusa is running. Open ${url}\n`);
  if (HOT)
    console.log(
      `This is the dev server: it serves source, so never tunnel it. Sign in with OPENCLAW_GATEWAY_TOKEN from ${path.relative(ROOT, ENV_FILE)}.\n`,
    );
  else if (CONTAINER)
    console.log(
      `The owner signs in with OPENCLAW_GATEWAY_TOKEN from ${path.relative(ROOT, ENV_FILE)}, or a link to /#owner=<that token>.\n`,
    );
  else if (PUBLIC)
    console.log(
      `For your phone and your friends, tunnel it: cloudflared tunnel --url ${url}\nSign in there with OPENCLAW_GATEWAY_TOKEN from ${path.relative(ROOT, ENV_FILE)}. Only you can open the world until you let others in, under Settings > Access.\n`,
    );
  // Someone who double-clicked an icon has no terminal habit to fall back on.
  // After an update, the page that asked for it reloads itself.
  const opener = BROWSER_OPENERS[process.platform];
  if (
    opener &&
    !process.env.KAZUSA_RESTARTED &&
    (firstRun || PACKAGED) &&
    !PUBLIC
  )
    spawn(opener[0], [...opener.slice(1), url], { stdio: "ignore" });
}

// The setup guide writes the config last, once the world is complete. A world
// an older Kazusa made (not a clone of its creator's repository) doesn't run:
// the frontend offers to set it aside and start a new one.
if (existsSync(CONFIG) && !isClone(WORLD))
  console.log(
    `\nThis world was made by an older Kazusa, which this version can't run. Open http://localhost:${WEB_PORT} to start a new world.\n`,
  );
while (!stopping && !(existsSync(CONFIG) && isClone(WORLD)))
  await sleep(POLL_MS);
/**
 * Brings this world's config up to this Kazusa and starts the Gateway: at
 * start, and again after a save or load (a save's config is from then).
 */
function startGateway({ loadedSave = false } = {}) {
  gatewayStarted = true;
  refreshPluginBundle();
  try {
    for (const line of syncSystemAgent(ROOT)) console.log(line);
  } catch (error) {
    console.warn(`Couldn't update the system agent's tools: ${error.message}`);
  }
  try {
    syncSystemAgentSkills(ROOT);
  } catch (error) {
    console.warn(`Couldn't update the system agent's skills: ${error.message}`);
  }
  try {
    for (const line of loadNewPlugins(ROOT)) console.log(line);
    for (const line of allowNewBundledPlugins(ROOT)) console.log(line);
  } catch (error) {
    console.warn(`Couldn't add new plugins to this world: ${error.message}`);
  }
  try {
    for (const line of denyImpliedTools(ROOT)) console.log(line);
    for (const line of allowNewCharacterTools(ROOT)) console.log(line);
  } catch (error) {
    console.warn(`Couldn't settle characters' tool policy: ${error.message}`);
  }
  try {
    for (const line of startProviderPlugins(ROOT)) console.log(line);
  } catch (error) {
    console.warn(
      `Couldn't set provider plugins to start with the Gateway: ${error.message}`,
    );
  }
  try {
    for (const line of skipUnusedStartupWork(ROOT)) console.log(line);
  } catch (error) {
    console.warn(`Couldn't turn off unused start-up work: ${error.message}`);
  }
  try {
    for (const line of raiseDecisionLimits(ROOT)) console.log(line);
  } catch (error) {
    console.warn(`Couldn't raise the decision limits: ${error.message}`);
  }
  try {
    for (const line of allowKazusaModelCalls(ROOT)) console.log(line);
  } catch (error) {
    console.warn(
      `Couldn't let Kazusa pick models for its calls: ${error.message}`,
    );
  }
  // Before its nights are too many to tell how a world's characters started.
  // Only a world its creator can publish for the first time needs it.
  try {
    const git = isClone(WORLD) ? worldGit(WORLD) : undefined;
    if (git && !registeredAs(git) && originOf(git) === STARTER_ORIGIN) {
      const names = recoverStarts(WORLD);
      if (names.length)
        console.log(`Kept how these characters started: ${names.join(", ")}.`);
    }
  } catch (error) {
    console.warn(`Couldn't keep how characters started: ${error.message}`);
  }
  start("gateway", process.execPath, [OPENCLAW, "gateway"], {
    cwd: WORLD,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...withBundledNode(process.env),
      // The frontend decides who is the owner and says so to the Gateway, which
      // a public Gateway would overrule by making everyone a visitor.
      ...(PUBLIC ? { KAZUSA_AUTH_MODE: "local" } : {}),
      OPENCLAW_CONFIG_PATH: "./openclaw.json",
      OPENCLAW_STATE_DIR: "./.state",
      OPENCLAW_GATEWAY_HOST_LIFELINE: "stdin",
      ...(loadedSave ? { KAZUSA_LOADED_SAVE: "1" } : {}),
    },
  });
}

/** Old debug traces go before the Gateway opens the databases. */
async function clearTraces() {
  for (const line of await clearOldTraces(WORLD, { stopped: () => stopping }))
    console.log(line);
}

if (!stopping) {
  // Starting over sets the old world's `.state/` aside, the token with it; the
  // frontend already has this one.
  gatewayToken(token);
  const loadedSave = finishCutShort();
  // A world that never ran: its beginning fills the autosave slot.
  try {
    const git = worldGit(WORLD);
    if (git && autosaveStart(git, WORLD, kazusaVersion(ROOT)))
      console.log("Autosaved the world's start.");
  } catch (error) {
    console.warn(`Couldn't autosave the world's start: ${error.message}`);
  }
  await clearTraces();
  if (!stopping) startGateway({ loadedSave });
}
