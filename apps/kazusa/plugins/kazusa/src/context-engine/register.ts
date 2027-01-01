import type { QuietPerson } from "./context-engine.ts";
import fs from "node:fs/promises";
import path from "node:path";
import {
  characterVoice,
  readCharacterCard,
  worldWikiDir,
  systemAgentOf,
} from "../characters/card.ts";
import { createConsole } from "../console.ts";
import { currentConfig } from "../current-config.ts";
import { estimateTokens } from "openclaw/plugin-sdk/agent-core";
import {
  buildMemorySystemPromptAddition,
  delegateCompactionToRuntime,
  type OpenClawPluginApi,
  type OpenClawConfig,
} from "openclaw/plugin-sdk/core";
import { parseAgentSessionKey } from "openclaw/plugin-sdk/routing";
import type { Clock } from "../clock/clock.ts";
import {
  CONTEXT_ENGINE_CONFIG,
  DIALOGUE,
  type ContextEngineConfig,
} from "./config.ts";
import { contextSettings, contextSettingsBase } from "./settings.ts";
import {
  prepareContext,
  writtenAt,
  ledgerCutoff,
  readSessionStreams,
  type ContextEngine,
} from "./context-engine.ts";
import { currentBrainRun, noteContextUse } from "../perception/run-limits.ts";
import { pluginSkillLoader } from "./skill-loader.ts";
import type { ChatLine, InboxRow } from "../messaging/messaging.ts";
import type { EpisodeWithin, MemoryPrefetch } from "../memory/register.ts";
import { brainRequest, type RetrievalRequest } from "../memory/retrieve.ts";
import { openTaskStore } from "../taskman/store.ts";
import { notesOf, openNotesStore } from "../taskman/notes.ts";
import { personLabel } from "../person-label.ts";
import type { Player } from "../player.ts";
import type { VoiceMoments } from "../voices/moment.ts";
import { pluginSkillText } from "../skill-text.ts";
import { formatCompany, type Company } from "../messaging/company.ts";
import { openQuestions } from "./questions.ts";
import { habitsOf } from "./habits.ts";
import { spokenByCharacters } from "../world/language.ts";

interface ContextEngineDeps {
  readonly pageName?: (id: string) => string | undefined;
  readonly clock: Clock;
  /**
   * Canonical "glance at the phone" view (`Messaging.inbox`); absent until
   * Messaging exists.
   */
  readonly inbox?: (
    agentId: string,
    since: number,
    ownSince: number,
  ) => Promise<readonly InboxRow[]>;
  /**
   * What they took in of these chats that no closed chunk holds yet
   * (`Messaging.recentLines`).
   */
  readonly chatTail?: (
    agentId: string,
    sessionKeys: readonly string[],
    now: number,
    except: readonly string[],
  ) => Promise<readonly ChatLine[]>;
  /** Who they talked with between two sim times (`Messaging.company`). */
  readonly company?: (
    agentId: string,
    from: number,
    to: number,
  ) => Promise<readonly Company[]>;
  /** The conversations in person they are in now, with someone else. */
  readonly huddles?: (agentId: string) => Promise<readonly string[]>;
  /**
   * People in a conversation in person with them who have said nothing there
   * for a while, with since when (`Messaging.quietPeople`).
   */
  readonly quiet?: (
    agentId: string,
    now: number,
  ) => Promise<readonly QuietPerson[]>;
  /**
   * The conversations in person in which they and someone else said or heard a
   * line since a sim time, over or not (`Messaging.talkedInPerson`).
   */
  readonly talkedInPerson?: (
    agentId: string,
    since: number,
  ) => Promise<readonly string[]>;
  /**
   * What the turn being built was handed (`Perception.runInput`): its stimulus
   * keys, left out of the tail, and the chats they came from.
   */
  readonly runInput?: (agentId: string) => Promise<{
    readonly keys: readonly string[];
    readonly sessionKeys: readonly string[];
  }>;
  /** Desires' `How you feel` line; absent until Desires exists. */
  readonly feelings?: (agentId: string, at: number) => Promise<string>;
  /**
   * Location's `Where you are` lines; absent for a world without places.
   * `evidence` is this turn's input, so places it names come to mind.
   */
  readonly whereabouts?: (
    agentId: string,
    at: number,
    evidence: string,
    options?: {
      readonly listLimit?: number;
      readonly exclude?: readonly string[];
    },
  ) => Promise<string | undefined>;
  /** The world's states as they read them: `here` is who is with them. */
  readonly states?: (
    agentId: string,
    here: readonly string[],
    prompt: string,
  ) => Promise<string | undefined>;
  /** Who and what is in front of them, for recognition. */
  readonly presence?: (
    agentId: string,
    at: number,
  ) => Promise<readonly string[]>;
  /** What comes to mind this turn; absent means no memory module. */
  readonly memory?: (
    request: RetrievalRequest,
    options?: {
      readonly turn?: boolean;
      readonly maxTokens?: number;
      readonly rosterLimit?: number;
      readonly exclude?: readonly string[];
      readonly episodes?: EpisodeWithin;
    },
  ) => Promise<
    Pick<MemoryPrefetch, "onYourMind" | "episodes" | "roster" | "ids">
  >;
  /** The character's brain run under way, if any (`currentBrainRun`). */
  readonly runOf?: (agentId: string) => string | undefined;
  /** The voice message this turn was offered, if it was (`voices/moment.ts`). */
  readonly voiceOffer?: VoiceMoments["offered"];
  /** The person at the keyboard and who they play, for the system agent. */
  readonly player?: Pick<Player, "person" | "playing">;
}

interface TurnSnapshot {
  readonly compose: Awaited<ReturnType<typeof prepareContext>>;
  recordsFrom?: number;
  /** Its section sizes were logged: once a run, at its first build. */
  logged?: boolean;
  /** What the host left for the first build: all the run can fill. */
  room?: number;
  /** How long the memory prefetch took, in real milliseconds. */
  readonly recallMs?: number;
}

const HOUR_MS = 3_600_000;

/**
 * What a character's turn shows of their chats, as it was assembled: the chats
 * its tail reads, the lines it shows of them, and the stimuli that woke it.
 * Recall, passive or by `recall`, leaves these out; the scene is frozen at the
 * turn's start, so it is not recomputed while the turn's clock runs on.
 */
export interface TurnChats {
  readonly sessionKeys: readonly string[];
  /** Stimulus keys (`stimulusKey`). */
  readonly keys: readonly string[];
  /** The tail's message ids. */
  readonly shown: readonly string[];
}

const TURN_CHATS = Symbol.for("kazusa.turnChats");

/** Each character's latest turn's chats, process-wide like the plugin's state. */
function turnChatsByAgent(): Map<string, TurnChats> {
  const holder = globalThis as { [TURN_CHATS]?: Map<string, TurnChats> };
  return (holder[TURN_CHATS] ??= new Map<string, TurnChats>());
}

/** What the character's latest turn shows of their chats. */
export const turnChats = (agentId: string): TurnChats | undefined =>
  turnChatsByAgent().get(agentId);

interface CachedTurn {
  readonly runId: string;
  readonly snapshot: Promise<TurnSnapshot>;
}

/**
 * What a turn reuses, and the model windows read so far, for one registration.
 * The engine object itself may be made afresh for each run, so these outlive
 * it.
 */
interface TurnCaches {
  /** Each character's current turn. */
  readonly turns: Map<string, CachedTurn>;
  /** A model's window per character and model: it changes only with the model. */
  readonly windows: Map<string, number>;
}

async function readOptionalWorkspaceFile(
  workspaceDir: string,
  filename: string,
): Promise<string> {
  try {
    return await fs.readFile(path.join(workspaceDir, filename), "utf8");
  } catch (error: unknown) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return "";
    }
    throw error;
  }
}

/**
 * Wire host lifecycle and session I/O; selection and skill expansion stay in
 * the engine.
 */
/** A ledger of a direct chat with a person (`user:`): the console's. */
const PERSONS_CHAT = /:chat:direct:user:/;

export function registerContextEngine(
  api: OpenClawPluginApi,
  deps: ContextEngineDeps,
): void {
  const getConfig = () => currentConfig(api);
  const caches: TurnCaches = { turns: new Map(), windows: new Map() };
  api.registerContextEngine("kazusa", () =>
    createContextEngine(api, deps, getConfig, caches),
  );
}

async function ownLedgers(
  api: OpenClawPluginApi,
  getConfig: () => OpenClawConfig,
  agentId: string,
): Promise<{
  readonly storePath: string;
  readonly streams: ReadonlyArray<{ readonly sessionKey: string }>;
}> {
  const sessions = api.runtime.agent.session;
  const storePath = sessions.resolveStorePath(getConfig().session?.store, {
    agentId,
  });
  const readSessions = await sessions.createSessionEntryListReader({
    agentId,
    storePath,
  });
  const snapshot = await readSessions();
  // Only their activities: chats come from Messaging's canonical store, and
  // the host passes active brain turns itself.
  const streams = snapshot.entries.filter(({ sessionKey }) => {
    const key = parseAgentSessionKey(sessionKey);
    return key?.agentId === agentId && key.rest === "tasks";
  });
  return { storePath, streams };
}

function createContextEngine(
  api: OpenClawPluginApi,
  {
    clock,
    pageName,
    inbox,
    chatTail,
    company,
    huddles,
    quiet,
    talkedInPerson,
    runInput,
    feelings,
    states,
    whereabouts,
    voiceOffer,
    presence,
    memory,
    runOf = currentBrainRun,
    player,
  }: ContextEngineDeps,
  getConfig: () => OpenClawConfig,
  { turns, windows }: TurnCaches,
): ContextEngine {
  const config = CONTEXT_ENGINE_CONFIG.parse(
    api.pluginConfig?.contextEngine ?? {},
  );
  const skillLoader = pluginSkillLoader(api);
  const text = pluginSkillText(api);
  const systemConsole = createConsole(api);
  const tasks = openTaskStore(api);
  const notesStore = openNotesStore(api);
  const settings = contextSettings(api);
  // Where each character's records started last turn, so the start holds and
  // the provider keeps them cached. Losing it costs one re-read.
  const recordsStarts = api.runtime.state.openKeyedStore<{
    readonly from: number;
  }>({ namespace: "records", retention: "retained" });
  async function prepareTurn(
    params: Parameters<ContextEngine["assemble"]>[0],
    brainAgentId: string,
  ): Promise<TurnSnapshot> {
    const prompt = params.prompt ?? "";
    await clock.init();
    const now = clock.time();
    // The console's turns are who it wears (`self`): their page, memories and
    // chats. Not their life in the world: where they are, what they are doing
    // and who waits on them are their own brain's.
    const consoleTurn = systemAgentOf(getConfig()) === brainAgentId;
    const self = systemConsole.speaksAs(brainAgentId);
    const worn = consoleTurn && self !== brainAgentId;
    // The world's and this character's choices in Settings, over the config.
    const chosen = await settings
      .resolve(contextSettingsBase(api.pluginConfig), brainAgentId)
      .then(({ effective }) => effective)
      .catch((error: unknown) => {
        api.logger.warn(
          `Context engine: can't read ${brainAgentId}'s context settings: ${String(error)}`,
        );
        return contextSettingsBase(api.pluginConfig);
      });
    const turnConfig: ContextEngineConfig = {
      ...config,
      // The console's jobs are long, and all of a job is this one turn's tool
      // calls: only the model's window limits them.
      maxContextTokens: consoleTurn ? "unlimited" : chosen.maxContextTokens,
    };
    const cutoff = ledgerCutoff(
      now,
      DIALOGUE.activityHours,
      DIALOGUE.activityGridHours,
    );
    const { storePath, streams } = await ownLedgers(api, getConfig, self);
    const workspaceDir = api.runtime.agent.resolveAgentWorkspaceDir(
      getConfig(),
      self,
    );
    const [
      activities,
      activeTask,
      here,
      rows,
      input,
      inPerson,
      talked,
      feeling,
      recordsStart,
    ] = await Promise.all([
      consoleTurn
        ? {}
        : readSessionStreams({
            agentId: self,
            streams,
            storePath,
            pluginId: api.id,
            now,
            cutoff,
          }),
      consoleTurn ? undefined : tasks.lookup(self),
      consoleTurn ? [] : (presence?.(self, now) ?? []),
      // A chat with a person is the console's: in the world it is only
      // remembered (recall), never one to answer.
      consoleTurn
        ? []
        : Promise.resolve(
            inbox?.(
              self,
              now - DIALOGUE.inboxHours * HOUR_MS,
              now - DIALOGUE.inboxOwnHours * HOUR_MS,
            ) ?? [],
          ).then((all) =>
            all.filter((row) => !PERSONS_CHAT.test(row.sessionKey)),
          ),
      runInput?.(brainAgentId) ?? { keys: [], sessionKeys: [] },
      consoleTurn ? [] : (huddles?.(self) ?? []),
      consoleTurn
        ? []
        : (talkedInPerson?.(
            self,
            now - DIALOGUE.tailOtherChatsMinutes * 60_000,
          ) ?? []),
      feelings?.(self, now),
      recordsStarts.lookup(brainAgentId).catch((error: unknown) => {
        api.logger.warn(
          `Context engine: can't read where ${brainAgentId}'s records start: ${String(error)}`,
        );
        return undefined;
      }),
    ]);
    const noted = activeTask
      ? await notesOf(notesStore, brainAgentId, activeTask.id)
      : [];
    // Who they've been with this activity: the turn shows anyone since.
    const met = activeTask
      ? await (company?.(
          brainAgentId,
          Date.parse(activeTask.describedAt ?? activeTask.startedAt),
          now,
        ) ?? [])
      : [];
    // The chats this turn is about: what reached them, and where they are
    // talking in person, even when a check-in wakes them. Then every other
    // chat with a line in the last hour: what was said there lately is part
    // of what they know when they answer anyone. A conversation in person
    // that is over is no chat of theirs any more, so those come by who was
    // sent its lines.
    const about = new Set([...input.sessionKeys, ...inPerson]);
    const since = now - DIALOGUE.tailOtherChatsMinutes * 60_000;
    const lately = rows
      .filter(
        (row) => row.last.timestamp >= since && !about.has(row.sessionKey),
      )
      .map((row) => row.sessionKey);
    const tailChats = [...new Set([...about, ...lately, ...talked])];
    const fetched = tailChats.length
      ? await (chatTail?.(self, tailChats, now, input.keys) ?? [])
      : [];
    // Only the newest lines the conversation block has room for: a line left
    // out of it stays recallable. About as the block counts them (the
    // stimulus takes its share first); the block may still drop a few more
    // when the host leaves less room.
    const tailRoom =
      DIALOGUE.tailTokens -
      estimateTokens({ role: "user", content: prompt, timestamp: 0 });
    let tailStart = fetched.length;
    for (let spent = 0; tailStart > 0; tailStart--) {
      const line = fetched[tailStart - 1];
      spent += Math.ceil((line.sender.length + line.text.length + 9) / 4);
      if (spent > tailRoom) break;
    }
    const tail = fetched.slice(tailStart);
    turnChatsByAgent().set(brainAgentId, {
      sessionKeys: tailChats,
      keys: input.keys,
      shown: tail.map((line) => line.id),
    });
    // What the person asked lately where they are talking, so a question
    // meant for them isn't lost under the others' talk.
    const played = consoleTurn
      ? undefined
      : await player?.playing().catch(() => undefined);
    const asked = consoleTurn
      ? []
      : openQuestions({
          lines: fetched,
          self,
          people: new Set([
            ...(player ? [player.person.id] : []),
            ...(played ? [played.id] : []),
          ]),
          chats: about,
          now,
        });
    // A habit in how they talk where this turn is: told, so they vary it.
    const habits = consoleTurn
      ? []
      : habitsOf({ lines: fetched, self, chats: about });
    // A person who has said nothing for a while where they talk: told, so
    // they stop asking them again and again (`QUIET_MS`).
    const quietPeople = consoleTurn
      ? []
      : await (quiet?.(self, now) ?? Promise.resolve([])).catch(
          (error: unknown) => {
            api.logger.warn(
              `Context engine: can't tell who is quiet near ${self}: ${String(error)}`,
            );
            return [];
          },
        );
    const awaiting = rows.flatMap((row) =>
      row.awaiting ? [row.awaiting.sender] : [],
    );
    // One memory search a turn: what comes to mind is about what arrived.
    const recallStart = performance.now();
    const recollection = await memory?.(
      brainRequest({
        agentId: self,
        prompt,
        ...(activeTask ? { task: activeTask.description } : {}),
        here,
        awaiting,
        now,
      }),
      {
        turn: true,
        maxTokens: chosen.onYourMindTokens,
        rosterLimit: chosen.peopleLimit,
        // Who is in front of them is in With you already.
        exclude: here,
        episodes: {
          count: DIALOGUE.episodeCount,
          tokens: DIALOGUE.episodeTokens,
          hours: DIALOGUE.episodeHours,
          context: tail
            .slice(-DIALOGUE.episodeContextLines)
            .map((line) => `${line.senderName}: ${line.text}`),
          ...(self !== brainAgentId ? { brain: brainAgentId } : {}),
        },
      },
    );
    const recallMs = Math.round(performance.now() - recallStart);
    // After memory: Places you know leaves out what On your mind shows.
    const place = consoleTurn
      ? undefined
      : await whereabouts?.(self, now, prompt, {
          listLimit: chosen.placesLimit,
          exclude: recollection?.ids ?? [],
        });
    const state = await states?.(self, here, prompt);
    // The console talks with the person, never with who they play; it needs
    // to know who that is to do what they ask for themselves in the world.
    const operator =
      consoleTurn && player
        ? await player.playing().then(
            (playing) =>
              text(
                playing
                  ? "kazusa-deliveries#operator-playing"
                  : "kazusa-deliveries#operator-watching",
                {
                  operator: player.person.name,
                  ...(playing
                    ? { character: personLabel(playing.name, playing.id) }
                    : {}),
                },
                { agentId: self },
              ),
            (error: unknown) => {
              api.logger.warn(
                `Context engine: can't read who is being played: ${String(error)}`,
              );
              return undefined;
            },
          )
        : undefined;
    const card =
      consoleTurn && !worn
        ? undefined
        : readCharacterCard(worldWikiDir(api), self);
    const authoredMemory = card
      ? await readOptionalWorkspaceFile(workspaceDir, "MEMORY.md")
      : undefined;
    const voice = card ? characterVoice(card.page) : undefined;
    const voiceFor = voice ? voiceOffer?.(self)?.to : undefined;
    const language = card ? spokenByCharacters() : undefined;
    // The console's standing rules, as who it wears or as itself.
    const operatorName = player?.person.name ?? "the operator";
    const consoleRules = consoleTurn
      ? [
          ...(card
            ? [
                text(
                  "kazusa-deliveries#console-wearing",
                  { operator: operatorName, name: card.page.name },
                  { agentId: self },
                ),
              ]
            : []),
          text(
            "kazusa-deliveries#console",
            { operator: operatorName },
            { agentId: self },
          ),
        ].join("\n\n")
      : self === systemConsole.member()
        ? text(
            "kazusa-deliveries#console-face",
            { operator: operatorName },
            { agentId: self },
          )
        : undefined;
    const page = card
      ? card.text
      : consoleTurn
        ? text(
            "kazusa-deliveries#console-nobody",
            { operator: operatorName },
            { agentId: self },
          )
        : undefined;
    const compose = await prepareContext({
      run: params,
      ...(page !== undefined
        ? {
            characterPage: page,
            ...(voice ? { voice } : {}),
            ...(voiceFor ? { voiceFor } : {}),
            ...(language ? { language } : {}),
            authoredMemory: authoredMemory ?? "",
            ...(consoleRules ? { authoredGuidance: consoleRules } : {}),
            // Wearing nobody, the console plays no one.
            ...(consoleTurn && !card ? { roleplay: false } : {}),
            ...(consoleTurn
              ? {
                  outsideWorld: true,
                  runSince: Math.max(0, ...params.messages.map(writtenAt)),
                }
              : {}),
            pageName,
          }
        : {}),
      agentId: self,
      workspaceDir,
      activities,
      activeTask: activeTask ?? null,
      ...(met.length ? { company: formatCompany(met) } : {}),
      ...(met.some((person) => person.inPerson)
        ? { talkedInPerson: true }
        : {}),
      ...(noted.length ? { notes: noted } : {}),
      ...(asked.length ? { asked } : {}),
      ...(quietPeople.length ? { quiet: quietPeople } : {}),
      ...(habits.length ? { habits } : {}),
      onYourMind: recollection?.onYourMind,
      episodes: recollection?.episodes,
      roster: recollection?.roster,
      inbox: rows,
      tailChats: [...about],
      latelyChats: lately,
      tail,
      feelings: feeling,
      states: state,
      whereabouts: place,
      ...(operator ? { operator } : {}),
      simTime: now,
      config: turnConfig,
      skillLoader,
    });
    return { compose, recordsFrom: recordsStart?.from, recallMs };
  }

  return {
    info: {
      id: "kazusa",
      name: "Kazusa character context",
      ownsCompaction: true,
      hostRequirements: {
        "agent-run": {
          requiredCapabilities: [
            "assemble-before-prompt",
            "owned-system-prompt",
          ],
        },
      },
      transcriptSemantics: {
        currentTurnFence: "before-current-turn-entry-v1",
        turnAdvancementIdempotency: "atomic-idempotent-v1",
      },
    },
    // OpenClaw already persists the canonical transcript. With no secondary
    // store to advance, ingestion/commit are side-effect-free and replay safe.
    async ingest() {
      return { ingested: false };
    },
    async commitTurn() {
      return { status: "committed" };
    },
    // Assembly windows the original records; summarizing the brain cannot
    // shrink the ledgers it retrieves. The host also calls this for preflight,
    // manual requests and overflow recovery. Report a benign skip, never a
    // fabricated token reduction or a runtime summarization pass.
    //
    // Except for a console run that outgrew the model's window: its size is its
    // own tool calls, so OpenClaw summarizes them and the run goes on.
    // Between runs there is nothing to gain, as no turn shows an earlier one.
    async compact(params) {
      const agentId = parseAgentSessionKey(params.sessionKey ?? "")?.agentId;
      const trigger = params.runtimeContext?.trigger;
      if (
        agentId !== undefined &&
        agentId === systemAgentOf(getConfig()) &&
        (trigger === "overflow" || trigger === "timeout_recovery")
      )
        return delegateCompactionToRuntime({
          ...params,
          customInstructions: text(
            "kazusa-deliveries#console-compaction",
            {},
            { agentId },
          ),
        });
      return {
        ok: true,
        compacted: false,
        reason: "Nothing to compact: Kazusa selects context during assembly.",
      };
    },
    async assemble(params) {
      const sessionKey = params.sessionKey;
      const owner = parseAgentSessionKey(sessionKey ?? "");
      const agentId = owner?.agentId;
      // The slot is global, but private character state belongs only in brain
      // turns, never chat ledgers, operator sessions, or spawned helper agents.
      if (!owner || owner.rest !== "brain") {
        return {
          messages: params.messages,
          estimatedTokens: params.messages.reduce(
            (sum, message) => sum + estimateTokens(message),
            0,
          ),
          systemPromptAddition: buildMemorySystemPromptAddition({
            availableTools: params.availableTools ?? new Set(),
            citationsMode: params.citationsMode,
            agentId,
            agentSessionKey: sessionKey,
          }),
        };
      }
      const brainAgentId = owner.agentId;
      // Reuse the scene as it was when the run started.
      const runId = params.runId ?? runOf(brainAgentId);
      const cached = turns.get(brainAgentId);
      const turn =
        runId !== undefined && cached?.runId === runId ? cached : undefined;
      const snapshot = turn?.snapshot ?? prepareTurn(params, brainAgentId);
      if (runId !== undefined && !turn)
        turns.set(brainAgentId, { runId, snapshot });
      // The model's window, which the host budgets: read once per model. Its
      // session entry waited in OpenClaw's transcript worker (1.9 s of each
      // build with 16 characters thinking).
      const windowKey = `${brainAgentId}\u0000${params.model ?? ""}`;
      const contextWindow: Promise<number | undefined> = windows.has(windowKey)
        ? Promise.resolve(windows.get(windowKey))
        : api.runtime.agent.session
            .getSessionEntryAsync({
              agentId: brainAgentId,
              sessionKey: `agent:${brainAgentId}:brain`,
            })
            .then((session) => {
              if (session?.contextTokens)
                windows.set(windowKey, session.contextTokens);
              return session?.contextTokens;
            })
            .catch(() => undefined);
      let prepared: TurnSnapshot;
      let window: number | undefined;
      try {
        [prepared, window] = await Promise.all([snapshot, contextWindow]);
      } catch (error) {
        if (turns.get(brainAgentId)?.snapshot === snapshot)
          turns.delete(brainAgentId);
        throw error;
      }
      const assembled = prepared.compose(params, window, prepared.recordsFrom);
      if (runId !== undefined && systemAgentOf(getConfig()) === brainAgentId) {
        // The host takes the run's tool calls off what it had for the first
        // build, so what is missing since is how much they fill.
        const { tokenBudget } = params;
        prepared.room ??= tokenBudget;
        if (tokenBudget !== undefined && prepared.room)
          noteContextUse(
            runId,
            prepared.room - tokenBudget + assembled.estimatedTokens,
            prepared.room,
          );
      }
      if (!prepared.logged) {
        prepared.logged = true;
        api.logger.info(
          `Context ${brainAgentId}: ${Object.entries(assembled.sections)
            .map(([section, tokens]) => `${section}=${tokens}`)
            .join(" ")} total=${assembled.estimatedTokens}` +
            (prepared.recallMs === undefined
              ? ""
              : ` recall=${prepared.recallMs}ms`),
        );
      }
      try {
        if (
          assembled.recordsFrom !== undefined &&
          assembled.recordsFrom !== prepared.recordsFrom &&
          (runId === undefined ||
            turns.get(brainAgentId)?.snapshot === snapshot)
        ) {
          prepared.recordsFrom = assembled.recordsFrom;
          await recordsStarts.register(brainAgentId, {
            from: assembled.recordsFrom,
          });
        }
      } catch (error: unknown) {
        api.logger.warn(
          `Context engine: could not keep where records start: ${String(error)}`,
        );
      }
      return assembled;
    },
  };
}
