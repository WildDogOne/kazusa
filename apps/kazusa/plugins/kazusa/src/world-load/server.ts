import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { castOf } from "../console.ts";
import { currentConfig } from "../current-config.ts";
import { brainRunsNow } from "../perception/run-limits.ts";
import { playedNow } from "../stage/stage.ts";
import { resolveStateDir } from "../state-dir.ts";
import { worldLoad } from "./load.ts";

const SERVER = Symbol.for("kazusa.world-load.server");

/**
 * Serves the world's load (`worldLoad`) as JSON on `GET /load` at
 * `KAZUSA_LOAD_PORT`, for monitoring outside the world (a Checkmk check next to
 * LiteLLM's own numbers): plain counts, no names or text, so it has no
 * authentication and should only be reachable on a private network. Unset,
 * nothing listens. One server per process, however often the plugin registers.
 */
export function startWorldLoadServer(api: OpenClawPluginApi): void {
  const port = Number(process.env.KAZUSA_LOAD_PORT ?? "");
  if (!Number.isInteger(port) || port <= 0) return;
  const scope = globalThis as { [SERVER]?: Server };
  if (scope[SERVER]) return;

  const file = path.join(resolveStateDir(), "kazusa", "messages.sqlite");
  let db: DatabaseSync | undefined;
  const read = () => {
    // Its own read-only connection: WAL lets it read while Messaging writes.
    if (!db && existsSync(file))
      db = new DatabaseSync(file, { readOnly: true });
    if (!db) return undefined;
    const cast = new Set(castOf(currentConfig(api)));
    return worldLoad({
      db,
      now: Date.now(),
      isCharacter: (id) => cast.has(id) && !playedNow(id),
      runs: brainRunsNow(),
    });
  };

  const server = createServer((req, res) => {
    if (req.method !== "GET" || req.url?.split("?", 1)[0] !== "/load") {
      res.writeHead(404).end();
      return;
    }
    try {
      const load = read();
      const body = JSON.stringify(load ?? { error: "no messages yet" });
      res
        .writeHead(load ? 200 : 503, { "Content-Type": "application/json" })
        .end(body);
    } catch (error) {
      res
        .writeHead(500, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: String(error).slice(0, 200) }));
    }
  });
  server.on("error", (error) =>
    api.logger.warn(`world load: not serving on :${port}: ${String(error)}`),
  );
  server.listen(port, () =>
    api.logger.info(`world load: serving /load on :${port}`),
  );
  server.unref();
  scope[SERVER] = server;
}
