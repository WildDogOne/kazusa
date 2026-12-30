import { castOf, createConsole } from "./console.ts";
import { createVoiceMoments, rubricOf } from "./voices/moment.ts";
import { openDecisionDatabase } from "./perception/decision-database.ts";
import { pluginSkillLoader } from "./context-engine/skill-loader.ts";
import { notesOf, openNotesStore } from "./taskman/notes.ts";
import { resolveStateDir } from "./state-dir.ts";
import { createHandBack } from "./stage/hand-back.ts";
import { conversationId } from "./messaging/conversations.ts";
import { QUIET_MS } from "./messaging/messaging.ts";
import { inBackground, rememberRegistration } from "./background.ts";
import { currentConfig } from "./current-config.ts";
import { readdirSync } from "node:fs";
import path from "node:path";
import { forgetSessions } from "./ledger.ts";
import { listAgentIds } from "openclaw/plugin-sdk/agent-scope-runtime";
import { runMigrations, type MigrationRecord } from "./migrations/index.ts";
import { playAsMigration } from "./migrations/0082-play-as.ts";
import { aronaInWorldMigration } from "./migrations/0151-arona-in-world.ts";
import { readCharacterCard, worldWikiDir } from "./characters/card.ts";
import { namesOf } from "./context-engine/decision-context.ts";
import { allOf, cachedStore, forgetState } from "./state.ts";
import type { StatRecord } from "@kazusa/client";
import type { LocationRecord } from "./location/location.ts";
import type { FamiliarityRecord } from "./memory/familiarity.ts";
import {
  definePluginEntry,
  type OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import type { CharacterStatus } from "@kazusa/client";
import { createDecisionContextAssembler } from "./context-engine/decision-sources.ts";
import { formatSimTime } from "./context-engine/format.ts";
import { registerClock } from "./clock/register.ts";
import { DEFAULT_CAPABILITIES, registerClockHttp } from "./clock/http.ts";
import { registerContextEngine, turnChats } from "./context-engine/register.ts";
import { brainRequest } from "./memory/retrieve.ts";
import { registerContextHttp } from "./context-engine/http.ts";
import { registerSimulation, simulationNow } from "./simulation/settings.ts";
import { directDecisions, resetDecisionHealth } from "./decisions/direct.ts";
import {
  configuredRoot,
  decidesAt,
  decisionModels,
  ownRoot,
} from "./decisions/catalog.ts";
import { createJevProvider, gatewayJevDeps } from "./decisions/jev.ts";
import {
  createSwitchingDecisionProvider,
  gatewayLlmDecisionDeps,
  isLlmDecision,
  llmDecisionModel,
} from "./decisions/llm.ts";
import { createSpeechCheck } from "./messaging/speech-check.ts";
import {
  createDecisionUsage,
  type DecisionUsageBucket,
} from "./decisions/usage.ts";
import { registerDecisionModelsHttp } from "./decisions/http.ts";
import { registerNightModelsHttp } from "./memory/night-http.ts";
import { startWorldLoadServer } from "./world-load/server.ts";
import { MEMORY_CONFIG } from "./memory/config.ts";
import { modelsConfig } from "./models/config.ts";
import { catalogModels } from "./models/http.ts";
import { DIALOGUE } from "./context-engine/config.ts";
import { modelSelection } from "./models/selection.ts";
import { registerPerception } from "./perception/register.ts";
import { roomForSleep } from "./perception/run-limits.ts";
import { beginGatewayLifetime, followGatewayLifetime } from "./shutdown.ts";
import {
  registerBrainHttp,
  registerBrainTraceHttp,
} from "./perception/http.ts";
import { registerDesires } from "./desires/register.ts";
import { registerDesiresHttp } from "./desires/http.ts";
import { registerStats } from "./stats/register.ts";
import { registerStatsHttp } from "./stats/http.ts";
import { registerLocation, type PlaceEdits } from "./location/register.ts";
import { registerLocationHttp } from "./location/http.ts";
import { registerWorldUpdate } from "./world-update/register.ts";
import { registerRepoSearch } from "./repo-search/register.ts";
import { chronicleFile, registerMemory } from "./memory/register.ts";
import { chronicleStore } from "./memory/chronicle.ts";
import { OFFER_CHARS } from "./memory/sleep.ts";
import { registerModels } from "./models/register.ts";
import { registerGeneral } from "./world/general.ts";
import { registerWikiEditor } from "./editor/register.ts";
import { registerCharacterCard } from "./characters/card.ts";
import { adminCall, registerProvidersHttp } from "./providers/http.ts";
import { openPauseSetting, registerProviderPause } from "./providers/pause.ts";
import { registerSkills } from "./skills/register.ts";
import { registerTaskman } from "./taskman/register.ts";
import { registerMessaging } from "./messaging/register.ts";
import { registerSentPictures } from "./sent-pictures/register.ts";
import {
  registerVoices,
  SPEECH_CPP,
  speechCppProblem,
} from "./voices/register.ts";
import { registerWelcome } from "./messaging/welcome.ts";
import { registerMachine } from "./machine/register.ts";
import { registerMilestones } from "./milestones/milestones.ts";
import { registerBridges } from "./bridges/register.ts";
import {
  registerCharactersHttp,
  resolveCharacterStatus,
} from "./characters/http.ts";
import {
  forwardClockOnce,
  withJournalSeq,
  sharedBroadcaster,
} from "./realtime.ts";
import { registerTimelineHttp } from "./timeline/http.ts";
import { registerUsageHttp } from "./usage/http.ts";
import { playControl, registerStage, stageControl } from "./stage/register.ts";
import { createPlayers } from "./player.ts";
import { createAbsence } from "./stage/absence.ts";
import { stopBrainRuns } from "./perception/run-limits.ts";
import { PERCEPTION_CONFIG } from "./perception/types.ts";
import { characterName } from "./identity.ts";
import { registerStickerHttp } from "./stickers/http.ts";
import { registerScene } from "./scene/http.ts";
import { createRouteRegistrar } from "./http/helpers.ts";
import { usesOfMessage } from "./memory/familiarity.ts";
import { registerRecorder } from "./recorder/register.ts";

/** How long the names a speaker knows someone by stay read (`namesFor`). */
const NAMES_TTL_MS = 5 * 60_000;
const namesSeen = new Map<string, { at: number; names: string[] }>();
/** How far back speech in person counts as what just happened to them. */
const VOICE_LATELY_MS = 30 * 60_000;

export default definePluginEntry({
  id: "kazusa",
  name: "Kazusa",
  description: "Core simulation plugin for Kazusa roleplay agents",
  register(api: OpenClawPluginApi): void {
    rememberRegistration(api);
    beginGatewayLifetime();
    // A stop through the host's stdin lifeline sends no process signal; this
    // is how anything waiting on a paused clock hears of it.
    api.on("gateway_start", (_event, ctx) =>
      followGatewayLifetime(ctx.abortSignal),
    );
    const jev = gatewayJevDeps(api);
    const decisionUsage = createDecisionUsage(
      api.runtime.state.openKeyedStore<DecisionUsageBucket>({
        namespace: "decisions",
        retention: "retained",
      }),
      (error) => api.logger.warn(`Decision usage: ${String(error)}`),
    );
    const jevProvider = createJevProvider({
      ...jev,
      onUsage: decisionUsage.record,
    });
    // Jev, or a chat model when the world's decision pick is an `llm:` ref.
    const decisionProvider = createSwitchingDecisionProvider({
      jev: jevProvider,
      llm: gatewayLlmDecisionDeps(api),
      decision: async () => (await modelSelection(api).read()).decision,
      onSwitch: resetDecisionHealth,
    });
    // Still OpenClaw's configured decision model, but Kazusa calls it itself.
    api.registerDecisionProvider(decisionProvider);
    const decide = directDecisions(decisionProvider, async () => {
      // Whose model decides now: a chat model's provider, or Jev's.
      const decision = (await modelSelection(api).read()).decision;
      return isLlmDecision(decision)
        ? llmDecisionModel(decision).split("/")[0]
        : (await jev.route())?.provider;
    });
    registerDecisionModelsHttp(api, {
      selection: modelSelection(api),
      keyConfigured: jev.keyConfigured,
      config: modelsConfig(api.pluginConfig),
      openclaw: () => currentConfig(api),
      listed: async (provider) =>
        decisionModels(
          provider,
          configuredRoot(currentConfig(api), provider),
          (await api.runtime.modelAuth.resolveApiKeyForProvider({ provider }))
            .apiKey,
        ),
      chatModels: async () =>
        catalogModels(
          await adminCall(api)("models.list", {
            view: "all",
            includeDetails: true,
          }),
        ),
    });
    const sleepFallback = MEMORY_CONFIG.safeParse(
      (api.pluginConfig as { memory?: unknown } | undefined)?.memory ?? {},
    ).data?.sleep.model;
    // Plain load numbers for monitoring, only with KAZUSA_LOAD_PORT set.
    startWorldLoadServer(api);
    registerNightModelsHttp(api, {
      selection: modelSelection(api),
      chatModels: async () =>
        catalogModels(
          await adminCall(api)("models.list", {
            view: "all",
            includeDetails: true,
          }),
        ),
      ...(sleepFallback ? { fallback: sleepFallback } : {}),
    });
    const getConfig = () => currentConfig(api);
    const systemConsole = createConsole(api);
    const broadcaster = sharedBroadcaster();
    const clock = registerClock(api);
    const milestones = registerMilestones(api);
    registerMachine(api);
    // A world played before milestones were kept, or whose clock runs without
    // anyone pressing play, has been played: say so once it's loaded.
    api.registerService({
      id: "kazusa-first-play",
      start: () => {
        inBackground(
          api,
          async () => {
            await clock.init();
            if (clock.hasRun()) await milestones.reach("firstPlay");
          },
          (error) =>
            api.logger.warn(`First play not checked: ${String(error)}`),
        );
      },
    });

    // Forward clock ticks and journal events to observer clients. The listener
    // only touches process-wide state, so it outlives this registration.
    forwardClockOnce(() =>
      clock.onClockChange((snapshot) => {
        broadcaster.broadcast({
          type: "clock",
          clock: {
            simTime: snapshot.simTime,
            speed: snapshot.speed,
            updatedAt: Date.now(),
            ...(snapshot.hold ? { hold: snapshot.hold } : {}),
          },
        });
        broadcaster.broadcast({
          type: "journal",
          event: withJournalSeq({
            simTime: snapshot.simTime,
            kind: "clock.changed",
            actors: [],
            payload: { speed: snapshot.speed },
          }),
        });
      }),
    );

    const stage = registerStage(api);
    // Everyone who plays and whom; read once at start-up so a stream's events
    // can be filtered synchronously from then on.
    const players = createPlayers(api, stage);
    const { operator } = players;
    // Someone invited who has gone leaves nobody standing still in the world:
    // their character goes back to their own model. The operator's stays theirs.
    const absence = createAbsence((person) => {
      // From a timer that a request, long over, set.
      inBackground(
        api,
        async () => {
          const played = (await players.all()).find(
            (one) => one.person.id === person,
          );
          if (played)
            await play(played.person, undefined, () => absence.isGone(person));
        },
        (error) =>
          api.logger.warn(`Couldn't end ${person}'s play: ${String(error)}`),
      );
    });
    api.on("gateway_start", () => {
      void (async () => {
        await players.owner.playing();
        for (const { person } of await players.all())
          if (person.id !== operator.id) absence.expect(person.id);
      })().catch((error: unknown) => {
        api.logger.warn(`Who is played couldn't be read: ${String(error)}`);
      });
    });
    const models = registerModels(api);
    const voices = registerVoices(api, { selection: models });
    const desires = registerDesires(api, { clock });
    registerDesiresHttp(api, { desires, broadcaster });
    const stats = registerStats(api, { clock, broadcaster });
    registerStatsHttp(api, { stats, clock });
    const placesRef: { current?: PlaceEdits } = {};
    const sleepTurnRef: {
      current?: (agentId: string, text: string) => Promise<void>;
    } = {};
    // Messaging registers later; recall reads chats once it has, leaving out
    // what the turn already shows (its stimuli and tail).
    const messagingRef: { current?: ReturnType<typeof registerMessaging> } = {};
    const memory = registerMemory(api, {
      clock,
      broadcaster,
      states: stats.review,
      room: roomForSleep,
      turn: sleepTurnRef,
      places: placesRef,
      episodes: (agentId, query, options) => {
        const messaging = messagingRef.current;
        if (!messaging) return [];
        // Never what the turn shows: its stimuli and its chat tail.
        return messaging.episodes(
          agentId,
          query,
          turnChats(options?.brain ?? agentId),
          options?.budget,
        );
      },
    });
    models.instead.current = memory.sleep.nightModel;
    // With a key already saved, the world is embedded before the first turns.
    api.on("gateway_start", () => {
      memory.fillIn();
    });
    const pauseSetting = openPauseSetting(api);
    registerProviderPause(api, { clock, enabled: pauseSetting.read });
    registerProvidersHttp(api, {
      pause: pauseSetting,
      checkOwn: (entry, address, key) =>
        entry.id === SPEECH_CPP
          ? speechCppProblem(address, key)
          : Promise.resolve(undefined),
      decidesOnly: (entry, address, key) =>
        decidesAt(entry.id, ownRoot(entry.id, address), key),
      // A new key may be the one memory search waits for.
      saved: () => memory.fillIn(),
    });
    const location = registerLocation(api, {
      clock,
      evaluate: decide,
      broadcaster,
      stage,
      rememberedPlaces: memory.places,
      placeChanges: memory.placeChanges,
      visited: memory.visited,
      familiarity: memory.familiarity,
      use: memory.use,
    });
    placesRef.current = location.pages;
    const scene = registerScene(api, createRouteRegistrar(api));
    registerLocationHttp(api, { location, times: scene.times, players });
    registerWorldUpdate(api, { clock, location, broadcaster });
    registerRepoSearch(api);
    // On unless a world turns it off: observing is what the client is for.
    const observer =
      (api.pluginConfig?.observer as { enabled?: boolean } | undefined)
        ?.enabled !== false;
    // A world without places has no positions to serve.
    registerClockHttp(api, clock, {
      players,
      onPlay: () => milestones.reach("firstPlay"),
      console: () => {
        const agent = systemConsole.agent();
        const member = systemConsole.member();
        return agent && member ? { member, agent } : undefined;
      },
      getCapabilities: () => ({
        ...DEFAULT_CAPABILITIES,
        ...(observer ? {} : ({ observe: "unavailable" } as const)),
        ...(location.world
          ? ({ places: "live", location: "live" } as const)
          : {}),
      }),
    });
    const taskman = registerTaskman(api, {
      clock,
      broadcaster,
      extensions: [
        desires.taskExtension,
        stats.taskExtension,
        memory.sleep.taskExtension,
        ...(location.taskExtension ? [location.taskExtension] : []),
      ],
      stage,
      company: async (agentId, from, to) =>
        (await messagingRef.current?.company(agentId, from, to)) ?? [],
    });
    const perceptionRef: {
      current?: Pick<ReturnType<typeof registerPerception>, "runInput">;
    } = {};
    registerContextEngine(api, {
      clock,
      voiceOffer: (agentId) => moments.offered(agentId),
      pageName: memory.pageName,
      feelings: desires.feelings,
      states: stats.situation,
      whereabouts: location.whereabouts,
      presence: location.presence,
      memory: memory.prefetch,
      // Only what the character read shows its words: an ignored message was
      // never shown, and a deferred one has not been yet.
      inbox: async (agentId, since, ownSince) =>
        (await messagingRef.current?.inbox(agentId, since, ownSince)) ?? [],
      chatTail: async (agentId, sessionKeys, now, except) =>
        (await messagingRef.current?.recentLines(
          agentId,
          sessionKeys,
          now,
          except,
          {
            closedChunks: DIALOGUE.tailClosedChunks,
            minutes: DIALOGUE.tailMinutes,
            maxTokens: DIALOGUE.tailChatTokens,
          },
        )) ?? [],
      // Only conversations with someone else: lines said to nobody are not
      // replayed as "the conversation so far".
      huddles: async (agentId) =>
        (await messagingRef.current?.huddles(agentId, { withOthers: true })) ??
        [],
      quiet: async (agentId, now) =>
        (await messagingRef.current?.quietPeople(
          agentId,
          (id) => stage.isPlayed(id),
          now,
        )) ?? [],
      talkedInPerson: async (agentId, since) =>
        (await messagingRef.current?.talkedInPerson(agentId, since)) ?? [],
      company: async (agentId, from, to) =>
        (await messagingRef.current?.company(agentId, from, to)) ?? [],
      runInput: async (agentId) =>
        (await perceptionRef.current?.runInput(agentId)) ?? {
          keys: [],
          sessionKeys: [],
        },
      player: players.owner,
    });
    registerContextHttp(api);
    registerSimulation(api);
    registerSkills(api);
    registerUsageHttp(api, decisionUsage);

    const assembleDecisionContext = createDecisionContextAssembler(api, {
      clock,
      chatFacts: async (agentId, sessionKeys) =>
        (await messagingRef.current?.chatFacts(agentId, sessionKeys)) ?? [],
      phone: async (agentId, simTime) =>
        (await messagingRef.current?.phone(agentId, simTime)) ?? [],
      traffic: async (agentId, sessionKey, simTime) =>
        messagingRef.current?.traffic(agentId, sessionKey, simTime),
      recollections: memory.recollections,
    });
    const voiceSkills = pluginSkillLoader(api);
    const voiceNotes = openNotesStore(api);
    const messagesOf = () => messagingRef.current;
    // Stores are one per file and process, so these are their owners' own.
    const moments = createVoiceMoments({
      now: () => clock.time(),
      voiced: voices.voiced,
      task: (agentId) => taskman.store.lookup(agentId),
      notes: async (agentId, taskId) =>
        (await notesOf(voiceNotes, agentId, taskId)).map(({ text }) => text),
      way: async (agentId) => (await location.wayOf(agentId))?.title,
      place: async (agentId) => (await location.placeOf(agentId))?.title,
      company: async (agentId) =>
        (await location.company(agentId, clock.time())).map((id) => ({
          id,
          name: memory.pageName(id) ?? id,
        })),
      texted: async (agentId, since) =>
        (await messagesOf()?.textedWith(agentId, since)) ?? [],
      sent: async (agentId, since) =>
        (await messagesOf()?.voicedAt(agentId, since)) ?? [],
      acquaintance: memory.acquaintance,
      chat: async (agentId, sessionKey, except) =>
        (await messagesOf()?.recentLines(
          agentId,
          [sessionKey],
          clock.time(),
          except,
        )) ?? [],
      aloud: async (agentId) => {
        const messages = messagesOf();
        if (!messages) return [];
        const now = clock.time();
        const since = now - VOICE_LATELY_MS;
        const chats = await messages.talkedInPerson(agentId, since);
        if (!chats.length) return [];
        const lines = await messages.recentLines(agentId, chats, now, [], {
          closedChunks: 0,
          minutes: VOICE_LATELY_MS / 60_000,
          maxTokens: Infinity,
        });
        // A slow conversation's open chunk goes back further.
        return lines.filter(({ timestamp }) => timestamp >= since);
      },
      // The world's decision model, a chat model here as for every decision.
      evaluate: directDecisions(decisionProvider, undefined, {
        optional: true,
      }),
      rubric: (agentId) => rubricOf(voiceSkills, agentId),
      record: (agentId, record) =>
        openDecisionDatabase({
          path: path.join(resolveStateDir(), "kazusa", "decisions.sqlite"),
        }).recordVoice(agentId, record),
      warn: (message) => api.logger.warn(message),
      timeoutMs: PERCEPTION_CONFIG.parse(api.pluginConfig?.perception ?? {})
        .decisionTimeoutMs,
    });
    const perception = registerPerception(api, {
      clock,
      prepare: moments.prepare,
      turnOver: moments.over,
      evaluateDecision: decide,
      assembleDecisionContext,
      broadcaster,
      // The night a run went over ends with it (`memory/sleep.ts`).
      onRunStarted: memory.sleep.runStarted,
      onRunEnded: memory.sleep.runEnded,
      leftOnRead: async (agentId, sessionKeys) =>
        (await messagingRef.current?.leftOnRead(
          systemConsole.speaksAs(agentId),
          sessionKeys,
          (id) => stage.isPlayed(id),
          clock.time(),
        )) ?? [],
      confirm: async (agentId, item) => {
        if (!item.silence) return location.confirm(agentId, item);
        const wroteAt = await messagingRef.current?.stillSilent(agentId, item);
        return wroteAt === undefined
          ? undefined
          : {
              ...item,
              text: `nothing new. You last wrote at ${formatSimTime(wroteAt)} and ${item.senderName ?? item.sender} hasn't answered.`,
            };
      },
      // The console is outside the world: never offstage.
      onstage: async (agentId) =>
        agentId === systemConsole.agent() || (await stage.isOnstage(agentId)),
      played: (agentId) => stage.isPlayed(agentId),
      simulation: () => simulationNow(api),
      realtime: async (agentId, item) =>
        item.sessionKey.includes(":chat:") &&
        ((await messagingRef.current?.isHuddle(
          systemConsole.speaksAs(agentId),
          item.sessionKey,
        )) ??
          false),
      company: async (agentId, item) => {
        const messaging = messagingRef.current;
        if (!messaging) return undefined;
        let chatId: string;
        try {
          chatId = conversationId(
            systemConsole.speaksAs(agentId),
            item.sessionKey,
          );
        } catch {
          return undefined;
        }
        const members = await messaging.membersOf(chatId);
        const played = await Promise.all(
          members.map((id) => stage.isPlayed(id)),
        );
        // A person long quiet there is not waiting on anyone: paced as
        // among characters only (`QUIET_MS`).
        const now = clock.time();
        const listening = await Promise.all(
          members.map(async (id, at) => {
            if (!played[at]) return false;
            const since = await messaging.quietSince(chatId, id);
            return since === undefined || now - since < QUIET_MS;
          }),
        );
        // Turns the characters took since a person there last spoke: past a
        // few, they wait for that person (`waitForPersonTurns`).
        const attended = listening.some(Boolean);
        let turnsSincePerson: number | undefined;
        if (attended) {
          const spoke = await Promise.all(
            members.map((id, at) =>
              played[at]
                ? messaging.quietSince(chatId, id)
                : Promise.resolve(undefined),
            ),
          );
          const last = Math.max(
            ...spoke.filter((at): at is number => at !== undefined),
          );
          if (Number.isFinite(last))
            turnsSincePerson = (
              await messaging.sendersSince(chatId, last)
            ).filter((id, at, all) => at === 0 || all[at - 1] !== id).length;
        }
        // Since when it has been characters only for them: a person's last
        // line there, or the other characters arriving, starts it again.
        const self = systemConsole.speaksAs(agentId);
        const joined = await messaging.joinedAtOf(chatId);
        const others = members.filter((id, at) => id !== self && !played[at]);
        const personAt = await Promise.all(
          members.map((id, at) =>
            played[at]
              ? messaging.quietSince(chatId, id)
              : Promise.resolve(undefined),
          ),
        );
        const othersFrom = others
          .map((id) => joined[id])
          .filter((at): at is number => at !== undefined);
        const starts = [
          joined[self],
          ...personAt,
          othersFrom.length ? Math.min(...othersFrom) : undefined,
        ].filter((at): at is number => at !== undefined);
        // Only characters crowd a conversation; a person in it does not.
        return {
          characters: played.filter((p) => !p).length,
          attended,
          ...(turnsSincePerson !== undefined ? { turnsSincePerson } : {}),
          ...(starts.length
            ? { charactersOnlySince: Math.max(...starts) }
            : {}),
        };
      },
      thinking: async (agentId) => (await models.read(agentId)).thinking,
      model: models.model,
      // The turn's first build waits for this embedding; start it at handoff.
      warm: (agentId, message) => {
        void taskman.store
          .lookup(agentId)
          .then((task) => {
            memory.warm(
              brainRequest({
                agentId: systemConsole.speaksAs(agentId),
                prompt: message,
                ...(task ? { task: task.description } : {}),
                now: clock.time(),
              }),
            );
          })
          .catch((error: unknown) => {
            api.logger.warn(
              `Memory: could not start ${agentId}'s embedding early: ${String(error)}`,
            );
          });
      },
    });
    perceptionRef.current = perception;
    registerBrainHttp(api);
    registerBrainTraceHttp(api, (agentId) => perception.getBrainState(agentId));
    location.attachPerception(perception);
    // A night asked for by hand: a turn of their own, like a job's next run.
    sleepTurnRef.current = (agentId, text) =>
      perception.receive(agentId, {
        id: `sleep:${agentId}:${clock.time()}`,
        sessionKey: `agent:${agentId}:tasks`,
        sender: "kazusa:memory",
        // A stimulus holds this much; what a night shows is budgeted under it.
        text: text.slice(0, OFFER_CHARS),
        idle: true,
        resume: true,
        timestamp: clock.time(),
      });

    const stopSupervisor = taskman.attachSupervisor(perception);
    api.lifecycle.onDispose?.(stopSupervisor);
    // When someone's activity ends: the check-in for it.
    const stopWaking = taskman.wakeWith((agentId) => {
      inBackground(
        api,
        async () => {
          await clock.init();
          const note = await location
            .settle(agentId)
            .catch((error: unknown) => {
              api.logger.warn(`Location settle: ${String(error)}`);
              return undefined;
            });
          await perception.deadline(agentId, note);
        },
        (error) =>
          api.logger.warn(
            `Taskman: waking ${agentId} failed: ${String(error)}`,
          ),
      );
    });
    api.lifecycle.onDispose?.(stopWaking);

    registerTimelineHttp(api, {
      clock,
      decisions: (window) => perception.decisions(window),
      messages: async (window) =>
        (await messagingRef.current?.messageLog(window)) ?? [],
    });

    const getStatuses = async (): Promise<Record<string, CharacterStatus>> => {
      if (!messagingRef.current) return {};
      const roster = castOf(getConfig());
      const statuses: Record<string, CharacterStatus> = {};
      await Promise.all(
        roster.map(async (id) => {
          try {
            statuses[id] = await resolveCharacterStatus(id, {
              taskStore: taskman.store,
              perception,
              messaging: messagingRef.current!,
              stage,
            });
          } catch {
            // Ignore individual agent status failures
          }
        }),
      );
      return statuses;
    };

    const sentPictures = registerSentPictures(api, {
      selection: models,
      worldModel: models.worldModel,
    });
    const messaging = registerMessaging(api, {
      clock,
      perception,
      // With the world's decision model, when it is a chat model; with Jev,
      // none (`speech-check.ts`).
      speechCheck: createSpeechCheck({
        complete: gatewayLlmDecisionDeps(api).complete,
        model: async () => {
          const decision = (await modelSelection(api).read()).decision;
          return isLlmDecision(decision)
            ? llmDecisionModel(decision)
            : undefined;
        },
        info: (message) => api.logger.info(message),
        warn: (message) => api.logger.warn(message),
      }),
      knownFromStart: memory.alwaysKnew,
      placeOf: location.placeOf,
      wayOf: location.wayOf,
      justLeft: async (id) => {
        await clock.init();
        return await location.justLeft(id, clock.time());
      },
      namesFor: async (speaker, id) => {
        const key = `${speaker}\u0000${id}`;
        const cached = namesSeen.get(key);
        if (cached && Date.now() - cached.at < NAMES_TTL_MS)
          return cached.names;
        const workspace = api.runtime.agent.resolveAgentWorkspaceDir(
          getConfig(),
          speaker,
        );
        const own = readCharacterCard(path.join(workspace, "wiki"), id)?.page;
        const world = readCharacterCard(worldWikiDir(api), id)?.page;
        const who = id.replace(/^user:/u, "");
        const names = [
          ...new Set([...namesOf(who, world), ...namesOf(who, own)]),
        ];
        namesSeen.set(key, { at: Date.now(), names });
        return names;
      },
      broadcaster,
      getStatuses,
      observer,
      wearing: stats.wearing,
      voice: moments,
      players,
      absence,
      embedder: memory.embedder,
      pictures: sentPictures,
      onSent: () => milestones.reach("firstOwnerMessage"),
      redescribe: (id, description, at) =>
        taskman.redescribe(id, description, at),
      // What a conversation settled, for those it concerns who weren't there,
      // read with the speech check's model (`memory/chronicle.ts`).
      chronicle: {
        store: chronicleStore(chronicleFile()),
        world: () => memory.world(),
        cast: () => castOf(getConfig()),
        nameOf: (id) => memory.world().pages.get(id)?.name ?? id,
        complete: gatewayLlmDecisionDeps(api).complete,
        model: async () => {
          const decision = (await modelSelection(api).read()).decision;
          return isLlmDecision(decision)
            ? llmDecisionModel(decision)
            : undefined;
        },
        tell: (agentId, text, id) =>
          perception.receive(agentId, {
            id,
            sessionKey: `agent:${agentId}:tasks`,
            sender: "kazusa:chronicle",
            text,
            idle: true,
            resume: true,
            timestamp: clock.time(),
          }),
        info: (message) => api.logger.info(message),
        warn: (message) => api.logger.warn(message),
      },
    });
    voices.follow(messaging);
    messagingRef.current = messaging;
    // Off unless KAZUSA_RECORD=1: keeps prompts, calls, replies and memory
    // versions for measuring a run (`recorder/register.ts`).
    registerRecorder(api, {
      clock,
      runInput: perception.runInput.bind(perception),
      night: memory.sleep.day,
      answering: (agentId, sessionKey, keys) =>
        messaging.answering(agentId, sessionKey, keys),
      worldWiki: worldWikiDir(api),
    });
    // Talking with someone is what makes them familiar (`usesOfMessage`).
    api.lifecycle.onDispose?.(
      messaging.onEvent((event) => {
        if (event.type !== "message") return;
        const { sender, audience, timestamp } = event.delivery;
        for (const [agentId, ids] of usesOfMessage(sender, audience))
          void memory.use(agentId, ids, timestamp).catch((error: unknown) => {
            api.logger.warn(
              `Memory: can't note who ${agentId} talked with: ${String(error)}`,
            );
          });
      }),
    );
    registerWelcome(api, messaging, milestones);
    // Groups linked to Discord channels: guests in, the group's lines out.
    registerBridges(api, {
      messaging,
      players,
      absence,
      pictures: sentPictures,
    });

    // A world character lives by their World Wiki page, which the Wiki edits
    // with their memory, looks, stickers and the world's backdrops.
    registerCharacterCard(api);
    registerWikiEditor(api, { places: () => location.world?.map.places });

    // Huddles live in Messaging; Location reads them for sightings and
    // `With you`, and takes people out of them when they walk away.
    location.attachConversations(messaging);

    registerGeneral(api, {
      players,
      restartConsole: async (agentId) => {
        stopBrainRuns(agentId, "the system agent wears someone else now");
        await perception.takeOver(agentId);
      },
    });
    const setOnstage = stageControl({
      stage,
      clock,
      interrupt: (id) => {
        messaging.interrupt(id);
      },
      exit: location.exit,
      forgetSightings: (id) => perception.forgetForeseen(id),
      enter: location.enter,
      reschedule: (id) => taskman.reschedule(id),
      resumeDesires: desires.resume,
      drain: (id) => perception.drain(id),
    });
    const play = playControl({
      stage,
      clock,
      bringOn: (id, person) => setOnstage(id, true, [], person),
      sendOff: (id) => setOnstage(id, false),
      operator: operator.id,
      stop: (id) => {
        stopBrainRuns(id, "a person took them over");
        messaging.interrupt(id);
      },
      // In order, each on its own: one failing (a database still starting)
      // never leaves the others undone; the failures are said together.
      endActivity: async (id, at) => {
        const failed: unknown[] = [];
        for (const end of [
          () => location.halt(id),
          () => taskman.end(id, at),
          () => desires.settle(id, at),
        ])
          await end().catch((error: unknown) => failed.push(error));
        if (failed.length)
          throw new AggregateError(failed, failed.map(String).join("; "));
      },
      reschedule: (id) => taskman.reschedule(id),
      resumeDesires: desires.resume,
      drain: (id) => perception.takeOver(id),
      handBack: createHandBack({
        messageLog: (window) => messaging.messageLog(window),
        nameOf: (id) => characterName(api, getConfig(), id).catch(() => id),
        movedSince: async (id, since) =>
          ((await location.record(id))?.since ?? 0) > since,
        idleWake: (id) => perception.idleWake(id),
        lookBack: (id, lines) => memory.sleep.lookBack(id, lines),
      }),
      changed: () => {
        broadcaster.broadcast({ type: "player" });
      },
      warn: (message) => api.logger.warn(message),
    });
    // The world's first start: who the setup guide picked to play, once. Any
    // later start leaves who is played (nobody included) as it was.
    api.on("gateway_start", () => {
      const first = operator.defaultCharacter;
      if (!first) return;
      void (async () => {
        if (!(await stage.untouched())) return;
        // Deleted since, and their record of being played with them.
        if (!castOf(getConfig()).includes(first)) return;
        await play(players.owner.person, first);
      })().catch((error: unknown) => {
        api.logger.warn(`Couldn't start as ${first}: ${String(error)}`);
      });
    });
    // What this world's data needs from earlier releases, once each, in order
    // (`migrations/`, one file per pull request).
    api.on("gateway_start", () => {
      const console = systemConsole.member();
      void runMigrations(
        [
          playAsMigration({
            operator,
            worldWiki: worldWikiDir(api),
            // Every workspace on disk, in the cast or not yet.
            ownWikis: () => {
              const homes = new Set(
                listAgentIds(getConfig()).map((id) =>
                  path.dirname(
                    api.runtime.agent.resolveAgentWorkspaceDir(getConfig(), id),
                  ),
                ),
              );
              return [...homes].flatMap((home) =>
                readdirSync(home, { withFileTypes: true })
                  .filter((entry) => entry.isDirectory())
                  .map((entry) => path.join(home, entry.name, "wiki")),
              );
            },
            isAgent: (id) => listAgentIds(getConfig()).includes(id),
            stats: api.runtime.state.openKeyedStore<StatRecord>({
              namespace: "stats",
              retention: "retained",
            }),
            locations: cachedStore(
              "location",
              api.runtime.state.openKeyedStore<LocationRecord>({
                namespace: "location",
                retention: "retained",
              }),
            ),
            familiarity: cachedStore(
              "familiarity",
              api.runtime.state.openKeyedStore<FamiliarityRecord>({
                namespace: "familiarity",
                retention: "retained",
              }),
            ),
            oldChats: async () =>
              (await messaging.listChats(operator.id)).filter(
                (chat) =>
                  !(
                    chat.members.length === 2 &&
                    console &&
                    chat.members.includes(console)
                  ),
              ).length,
            playing: () => stage.playing(operator.id),
            play: (id) => play(players.owner.person, id),
          }),
          aronaInWorldMigration({
            face: () => systemConsole.face(),
            workspaceOf: (id) =>
              api.runtime.agent.resolveAgentWorkspaceDir(getConfig(), id),
            hasPage: (id) =>
              readCharacterCard(worldWikiDir(api), id) !== undefined,
            keepModel: async (id) => {
              const agent = systemConsole.agent();
              if (!agent) return false;
              const own = await models.overrides(agent);
              if (own.model || own.thinking) return false;
              const { model, thinking } = await models.overrides(id);
              if (!model && !thinking) return false;
              await models.update(
                {
                  ...(model ? { model } : {}),
                  ...(thinking ? { thinking } : {}),
                },
                agent,
              );
              return true;
            },
          }),
        ],
        api.runtime.state.openKeyedStore<MigrationRecord>({
          namespace: "migrations",
          retention: "retained",
        }),
        api.logger,
      );
    });
    registerCharactersHttp(api, {
      taskman,
      perception,
      messaging,
      broadcaster,
      stage,
      setOnstage,
      stopTurn: (id) => stopBrainRuns(id, "they were deleted"),
      removePage: memory.removePage,
      hasPageOn: memory.hasPageOn,
      forget: async (id) => {
        await allOf([
          forgetState(api, id).finally(() => stats.load()),
          forgetSessions(id),
        ]);
      },
      players,
      play,
      absence,
    });
    registerStickerHttp(api, createRouteRegistrar(api));
  },
});
