import { isUser } from "../identity.ts";
import type { Play } from "../stage/register.ts";
import { currentConfig } from "../current-config.ts";
import { listAgentIds } from "openclaw/plugin-sdk/agent-scope-runtime";
import { resolveConfigPath } from "openclaw/plugin-sdk/state-paths";
import {
  KeyedAsyncQueue,
  type OpenClawConfig,
  type OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import {
  type CharacterDetail,
  type CharacterDetailResponse,
  type CharacterStatus,
  type CharacterSummary,
  type CharactersResponse,
  CharacterCreatePayloadSchema,
  CharacterDeletePayloadSchema,
  type CharacterPastResponse,
  type CharacterCreateResponse,
  type WikiEditResult,
  PlayedActivityPayloadSchema,
  PlayPayloadSchema,
  ReleasePayloadSchema,
  type PlayResponse,
  type PlayedActivityResponse,
  StagePayloadSchema,
  type StageResponse,
} from "@kazusa/client";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { Perception } from "../perception/perception.ts";
import type { TaskStore } from "../taskman/types.ts";
import type { Messaging } from "../messaging/messaging.ts";
import type { KazusaRealtimeBroadcaster } from "../realtime.ts";
import type { TaskmanService } from "../taskman/register.ts";
import { readCharacterCard, worldWikiDir } from "./card.ts";
import { castOf, createConsole } from "../console.ts";
import { characterFile } from "../wiki-layout.ts";
import { localAvatarUrl, registerAvatarHttp } from "./avatar.ts";
import { defaultPortraitUrl } from "../scene/portraits.ts";
import { decisionFailures } from "../decisions/failures.ts";
import type { Stage } from "../stage/stage.ts";
import {
  createRouteRegistrar,
  readJsonBody,
  sendJson,
  type RouteRegistrar,
} from "../http/helpers.ts";
import { WatchingError, type Players } from "../player.ts";
import type { Absence } from "../stage/absence.ts";
import type { MemoryService } from "../memory/register.ts";

/**
 * What the roster shows of a character, from their World Wiki page: its name,
 * aliases and summary, the groups they are in, and its opening paragraph; their
 * face is the avatar picture in their workspace.
 */
/**
 * Changes the cast in `openclaw.json` as written, the way the system agent
 * does: OpenClaw's own writer refuses `agents` while an entry holds an
 * `$include` (the system agent's does), and the Gateway reloads the file
 * itself.
 */
function editCast(
  change: (entries: Record<string, Record<string, unknown>>) => void,
): void {
  const file = resolveConfigPath(process.env);
  const config = JSON.parse(readFileSync(file, "utf8")) as {
    agents?: { entries?: Record<string, Record<string, unknown>> };
  };
  change(((config.agents ??= {}).entries ??= {}));
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`);
  renameSync(temporary, file);
}

/**
 * Waits for the Gateway to reload the cast written by `editCast`, so an answer
 * means the change is in: the roster read right after shows it. Gives up after
 * `ms` (the file is written either way; the reload lands later).
 */
async function castReloaded(
  getConfig: () => Parameters<typeof listAgentIds>[0],
  done: (ids: readonly string[]) => boolean,
  ms = 20_000,
): Promise<void> {
  const until = Date.now() + ms;
  while (!done(listAgentIds(getConfig())) && Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 200));
}

/** One queue for the process: the plugin can be registered more than once. */
const CAST_CHANGES = Symbol.for("kazusa.cast-changes");

/** Every page id in the World Wiki, any folder. */
function wikiPageIds(wikiDir: string): Set<string> {
  const ids = new Set<string>();
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }))
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
      else if (entry.name.endsWith(".md")) ids.add(entry.name.slice(0, -3));
  };
  walk(wikiDir);
  return ids;
}

export async function loadCharacterData(
  api: OpenClawPluginApi,
  agentId: string,
  config: OpenClawConfig = api.config,
): Promise<{
  name: string;
  shortName?: string;
  avatarUrl?: string;
  portraitUrl?: string;
  summary?: string;
  groups: string[];
  aliases: string[];
  lead: string;
}> {
  const card = readCharacterCard(worldWikiDir(api), agentId)?.page;
  const configured = api.runtime.agent
    .resolveAgentIdentity(config, agentId)
    ?.name?.trim();
  const avatarUrl = await localAvatarUrl(api, agentId, config);
  const portraitUrl = defaultPortraitUrl(
    agentId,
    api.runtime.agent.resolveAgentWorkspaceDir(config, agentId),
  );
  return {
    name: configured || card?.name || agentId,
    ...(card?.shortName && (!configured || configured === card.name)
      ? { shortName: card.shortName }
      : {}),
    ...(avatarUrl === undefined ? {} : { avatarUrl }),
    ...(portraitUrl === undefined ? {} : { portraitUrl }),
    ...(card?.summary ? { summary: card.summary } : {}),
    // Only groups they're in; one that has merely heard of them isn't.
    groups: [
      ...(card?.in ?? []),
      ...(card?.legacyGroups ?? []).filter(({ level }) => level !== "heard of"),
    ].map(({ ref }) => ref),
    aliases: [...(card?.aliases ?? [])],
    lead: card?.lead ?? "",
  };
}

export async function resolveCharacterStatus(
  agentId: string,
  deps: {
    readonly taskStore: TaskStore;
    readonly perception: Perception;
    readonly messaging: Messaging;
    readonly stage: Pick<Stage, "isOnstage" | "lookup">;
  },
): Promise<CharacterStatus> {
  const [task, brainState, onstage, stageRecord] = await Promise.all([
    deps.taskStore.lookup(agentId),
    deps.perception.getBrainState(agentId),
    deps.stage.isOnstage(agentId),
    deps.stage.lookup(agentId),
  ]);
  const composingIn = deps.messaging.getComposingChats(agentId);
  const playedBy = stageRecord?.playedBy;
  const decisionFailure = decisionFailures().of(agentId);

  return {
    // Played, only what the person says they are doing.
    task: playedBy
      ? stageRecord.activity
      : task
        ? {
            id: task.id,
            type: task.type,
            description: task.description,
            startedAt: new Date(task.startedAt).getTime(),
            endAt: new Date(task.endAt).getTime(),
          }
        : undefined,
    brain: brainState.brain,
    composingIn,
    queued: brainState.queued,
    onstage,
    ...(!onstage && stageRecord ? { offstageSince: stageRecord.since } : {}),
    ...(playedBy ? { playedBy } : {}),
    ...(brainState.failure
      ? {
          failure: {
            error: brainState.failure.error,
            at: brainState.failure.at,
            ...(brainState.failure.reason
              ? { reason: brainState.failure.reason }
              : {}),
            ...(brainState.failure.provider
              ? { provider: brainState.failure.provider }
              : {}),
          },
        }
      : {}),
    ...(decisionFailure ? { decisionFailure } : {}),
  };
}

export function registerCharactersHttp(
  api: OpenClawPluginApi,
  deps: {
    readonly taskman: TaskmanService;
    readonly perception: Perception;
    readonly messaging: Messaging;
    readonly broadcaster: KazusaRealtimeBroadcaster;
    readonly stage: Pick<Stage, "isOnstage" | "lookup">;
    /** Sends a character off or brings them back, with every effect. */
    readonly setOnstage: (
      id: string,
      onstage: boolean,
      together: readonly string[],
    ) => Promise<void>;
    /** Stops the turn they are in, if any. */
    readonly stopTurn: (id: string) => void;
    readonly removePage: MemoryService["removePage"];
    readonly hasPageOn: MemoryService["hasPageOn"];
    /** Deletes all the world kept about them: their state and sessions. */
    readonly forget: (id: string) => Promise<void>;
    /** Everyone who plays, and the character each does. */
    readonly players: Players;
    /** Plays a character, or nobody (`undefined`), with every effect. */
    readonly play: Play;
    /** Someone invited has no page open yet, or none that was seen. */
    readonly absence: Pick<Absence, "expect">;
  },
): void {
  const getConfig = () => currentConfig(api);
  const { players } = deps;
  const systemConsole = createConsole(api);
  const route = createRouteRegistrar(api);
  registerAvatarHttp(api, route);
  const statusDeps = {
    taskStore: deps.taskman.store,
    perception: deps.perception,
    messaging: deps.messaging,
    stage: deps.stage,
  };

  const broadcastStatus = async (agentId: string): Promise<void> => {
    try {
      const status = await resolveCharacterStatus(agentId, statusDeps);
      deps.broadcaster.broadcast({
        type: "status",
        characterId: agentId,
        status,
      });
    } catch {
      // Broadcast error must not crash background tasks
    }
  };

  // Wire automatic status pushes when brain or task state changes
  deps.perception.onBrainStateChange((agentId) => {
    void broadcastStatus(agentId);
  });
  api.lifecycle?.onDispose?.(
    decisionFailures().onChange((agentId) => {
      void broadcastStatus(agentId);
    }),
  );
  deps.taskman.onTaskChange((agentId) => {
    void broadcastStatus(agentId);
  });
  deps.messaging.onEvent((event) => {
    // Whom a person writes to is theirs to know.
    if (event.type === "typing" && !isUser(event.typing.senderId)) {
      void broadcastStatus(event.typing.senderId);
    }
  });

  route("characters", "GET", async (_req, res) => {
    const config = getConfig();
    const agentIds = castOf(config);
    const characters: CharacterSummary[] = await Promise.all(
      agentIds.map(async (id) => {
        const data = await loadCharacterData(api, id, config);
        const status = await resolveCharacterStatus(id, statusDeps);
        return {
          id,
          name: data.name,
          shortName: data.shortName,
          kind: "agent",
          avatarUrl: data.avatarUrl,
          portraitUrl: data.portraitUrl,
          ...(data.summary ? { summary: data.summary } : {}),
          groups: data.groups,
          aliases: data.aliases,
          status,
        };
      }),
    );

    sendJson(res, 200, { characters } satisfies CharactersResponse);
  });

  route("character/stage", "POST", async (req, res) => {
    const { ids, onstage } = StagePayloadSchema.parse(await readJsonBody(req));
    const roster = new Set(castOf(getConfig()));
    const unknown = ids.filter((id) => !roster.has(id));
    if (unknown.length) {
      sendJson(res, 404, {
        error: `Character not found: ${unknown.join(", ")}`,
      });
      return;
    }
    // One at a time: each change moves people and conversations others see.
    // Someone being played stays on while a group goes off around them.
    const asked = [...new Set(ids)];
    const played = onstage
      ? new Set<string>()
      : new Set(
          (
            await Promise.all(
              asked.map(async (id) =>
                (await statusDeps.stage.lookup(id))?.playedBy ? id : null,
              ),
            )
          ).filter((id) => id !== null),
        );
    const group = asked.filter((id) => !played.has(id));
    const statuses: Record<string, CharacterStatus> = {};
    for (const id of group) {
      await deps.setOnstage(id, onstage, group);
      const status = await resolveCharacterStatus(id, statusDeps);
      deps.broadcaster.broadcast({ type: "status", characterId: id, status });
      statuses[id] = status;
    }
    sendJson(res, 200, { statuses } satisfies StageResponse);
  });

  // One at a time: each reads the cast and the wiki, then changes both.
  // Who is played too: nobody can start playing someone being deleted.
  const scope = globalThis as { [CAST_CHANGES]?: KeyedAsyncQueue };
  const changes = (scope[CAST_CHANGES] ??= new KeyedAsyncQueue());

  // Who the person plays: a character of the cast, or nobody (watching). The
  // character they leave goes back to their own model first.
  route("player", "POST", async (req, res, viewer) => {
    const { characterId } = PlayPayloadSchema.parse(await readJsonBody(req));
    await changes.enqueue("cast", async () => {
      const config = getConfig();
      if (characterId !== null) {
        if (!castOf(config).includes(characterId)) {
          sendJson(res, 404, { error: `Character not found: ${characterId}` });
          return;
        }
        // The console wears them: one person can't be both.
        if (characterId === systemConsole.face()) {
          sendJson(res, 400, {
            error:
              viewer.role === "owner"
                ? "They're the console operator. Pick someone else for that first."
                : "They're the world's console operator, so nobody can play them.",
          });
          return;
        }
      }
      const player = players.of(viewer);
      const before = await player.playing();
      await deps.play(player.person, characterId ?? undefined);
      if (viewer.role === "collaborator" && characterId !== null)
        deps.absence.expect(player.person.id);
      const after = await player.playing();
      for (const id of new Set([before?.id, after?.id]))
        if (id) await broadcastStatus(id);
      sendJson(res, 200, { player: after ?? null } satisfies PlayResponse);
    });
  });

  // What the character they play is doing, for the others there to see.
  route("player/activity", "POST", async (req, res, viewer) => {
    const { activity } = PlayedActivityPayloadSchema.parse(
      await readJsonBody(req),
    );
    await changes.enqueue("cast", async () => {
      const actor = await players.of(viewer).playing();
      if (!actor) throw new WatchingError();
      await deps.taskman.setPlayed(actor.id, activity ?? undefined);
      sendJson(res, 200, {
        status: await resolveCharacterStatus(actor.id, statusDeps),
      } satisfies PlayedActivityResponse);
    });
  });

  // The owner ends someone's play: the character goes back to their own model.
  route("player/release", "POST", async (req, res) => {
    const { characterId } = ReleasePayloadSchema.parse(await readJsonBody(req));
    const played = (await players.all()).find(
      ({ character }) => character === characterId,
    );
    if (played) {
      // They may switch first: whoever they play by then stays theirs.
      await deps.play(played.person, undefined, (id) => id === characterId);
      await broadcastStatus(characterId);
    }
    sendJson(res, 200, { ok: true });
  });

  const changing = (handle: Parameters<RouteRegistrar>[2]) =>
    ((req, res, viewer) =>
      changes.enqueue("cast", () => handle(req, res, viewer))) as typeof handle;

  route(
    "character/create",
    "POST",
    changing(async (req, res) => {
      const { id, name } = CharacterCreatePayloadSchema.parse(
        await readJsonBody(req),
      );
      const config = getConfig();
      const cast = listAgentIds(config);
      const wikiDir = worldWikiDir(api);
      // Characters, places and concepts share one namespace of ids.
      const taken = cast.includes(id) || wikiPageIds(wikiDir).has(id);
      // The console's workspace is apart from everyone's.
      const anchorAgent = castOf(config)[0];
      const workspaces = anchorAgent
        ? path.dirname(
            api.runtime.agent.resolveAgentWorkspaceDir(config, anchorAgent),
          )
        : path.resolve("workspaces");
      const workspace = path.join(workspaces, id);
      if (taken || existsSync(workspace)) {
        sendJson(res, 409, {
          error: `There is already a page or character called ${id}.`,
        });
        return;
      }
      const page = characterFile(wikiDir, id);
      mkdirSync(path.dirname(page), { recursive: true });
      writeFileSync(
        page,
        `---\nname: ${JSON.stringify(name)}\n---\n\n# ${name}\n`,
        { flag: "wx" },
      );
      mkdirSync(path.join(workspace, "wiki"), { recursive: true });
      writeFileSync(path.join(workspace, "MEMORY.md"), `# ${name}\n`, {
        flag: "wx",
      });
      const like = anchorAgent
        ? config.agents?.entries?.[anchorAgent]
        : undefined;
      try {
        // Offstage until someone brings them on: a new character costs nothing yet.
        await deps.setOnstage(id, false, [id]);
        editCast((entries) => {
          entries[id] = {
            // Beside the rest of the cast's, written the way theirs are.
            workspace: `${
              typeof like?.workspace === "string"
                ? path.posix.dirname(like.workspace)
                : "./workspaces"
            }/${id}`,
            // The same tools as the rest of the cast.
            ...(like?.tools ? { tools: structuredClone(like.tools) } : {}),
          };
        });
      } catch (error) {
        // Nothing half made: the page and workspace go again.
        rmSync(page, { force: true });
        rmSync(workspace, { recursive: true, force: true });
        throw error;
      }
      await castReloaded(getConfig, (ids) => ids.includes(id));
      sendJson(res, 200, { id } satisfies CharacterCreateResponse);
    }),
  );

  // Who would miss them, and whether someone had this id before: chats, and what
  // others remember, are kept by id.
  route("character/past", "GET", async (req, res) => {
    const { id } = CharacterDeletePayloadSchema.parse({
      id: new URL(req.url ?? "/", "http://localhost").searchParams.get("id"),
    });
    const met = new Set(await deps.messaging.everMet(id));
    const knownBy = castOf(getConfig()).filter(
      (other) => other !== id && (met.has(other) || deps.hasPageOn(other, id)),
    );
    const name = await deps.messaging.lastName(id);
    sendJson(res, 200, {
      knownBy,
      used: met.size > 0 || knownBy.length > 0 || name !== undefined,
      ...(name === undefined ? {} : { name }),
    } satisfies CharacterPastResponse);
  });

  route(
    "character/delete",
    "POST",
    changing(async (req, res) => {
      const { id } = CharacterDeletePayloadSchema.parse(
        await readJsonBody(req),
      );
      const config = getConfig();
      if (!castOf(config).includes(id)) {
        sendJson(res, 404, { error: `Character not found: ${id}` });
        return;
      }
      if (id === systemConsole.face()) {
        sendJson(res, 400, {
          error:
            "They're the console operator. Pick someone else for that first.",
        });
        return;
      }
      if ((await deps.stage.lookup(id))?.playedBy) {
        sendJson(res, 400, {
          error: "They're being played. Whoever plays them has to stop first.",
        });
        return;
      }
      const workspace = api.runtime.agent.resolveAgentWorkspaceDir(config, id);
      // Once their page is gone so are they: what can't be cleared is logged.
      const failed = (error: unknown) =>
        api.logger.warn(`Could not delete all of ${id}: ${String(error)}`);
      const erase = () => {
        try {
          rmSync(workspace, { recursive: true, force: true, maxRetries: 3 });
        } catch (error) {
          failed(error);
        }
      };
      // Stopped first: nothing they were doing goes on half done.
      await deps.setOnstage(id, false, [id]);
      deps.stopTurn(id);
      const settle = await deps.messaging.leaveGroups(id);
      let changed: readonly string[] | undefined;
      try {
        let entry: Record<string, unknown> = {};
        editCast((entries) => {
          entry = entries[id];
          delete entries[id];
        });
        try {
          changed = deps.removePage(id);
        } catch (error) {
          editCast((entries) => {
            entries[id] = entry;
          });
          throw error;
        }
        erase();
        await castReloaded(getConfig, (ids) => !ids.includes(id));
      } finally {
        await settle(changed !== undefined);
      }
      // Again, for a last write of theirs from before the cast was read.
      erase();
      await deps.forget(id).catch(failed);
      sendJson(res, 200, {
        id,
        changed: [...changed],
        relocated: [],
      } satisfies WikiEditResult);
    }),
  );

  route("character", "GET", async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const id = url.searchParams.get("id");
    if (!id) {
      sendJson(res, 400, { error: "Missing required id query parameter." });
      return;
    }

    const config = getConfig();
    const agentIds = new Set(castOf(config));
    if (!agentIds.has(id)) {
      sendJson(res, 404, { error: `Character not found: ${id}` });
      return;
    }

    const data = await loadCharacterData(api, id, config);
    const status = await resolveCharacterStatus(id, statusDeps);
    const character: CharacterDetail = {
      id,
      name: data.name,
      shortName: data.shortName,
      kind: "agent",
      avatarUrl: data.avatarUrl,
      portraitUrl: data.portraitUrl,
      ...(data.summary ? { summary: data.summary } : {}),
      groups: data.groups,
      aliases: data.aliases,
      status,
      bodyMarkdown: data.lead,
    };

    sendJson(res, 200, { character } satisfies CharacterDetailResponse);
  });
}
