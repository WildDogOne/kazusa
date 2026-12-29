import { currentConfig } from "../current-config.ts";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import type { SessionCatalogTranscriptItem } from "openclaw/plugin-sdk/session-catalog";
import type { Clock } from "../clock/clock.ts";
import { readLedgerRows } from "../ledger-reads.ts";
import type {
  ChatFacts,
  GroupTraffic,
  OpenChat,
} from "../messaging/messaging.ts";
import type { MemoryService } from "../memory/register.ts";
import { CONTEXT_ENGINE_CONFIG } from "./config.ts";
import {
  assembleDecisionBatch,
  namesOf,
  parsePerceptionSkill,
  scoresReply,
  type CharacterFiles,
  type DecisionContextAssembler,
  type PerceptionSkillRubric,
} from "./decision-context.ts";
import {
  pluginSkillLoader,
  readSkillFile,
  type ParsedSkillDocument,
  type SkillLoader,
} from "./skill-loader.ts";
import { readCharacterCard, worldWikiDir } from "../characters/card.ts";

/** Bound disk I/O before token selection; never follow a file symlink. */
async function readText(
  filename: string,
  signal?: AbortSignal,
): Promise<string | null> {
  signal?.throwIfAborted();
  try {
    const file = await fs.open(
      filename,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      if (!(await file.stat()).isFile()) return null;
      const buffer = Buffer.alloc(128 * 1024);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      signal?.throwIfAborted();
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      await file.close();
    }
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ELOOP")
    )
      return null;
    throw error;
  }
}

/**
 * Who a character is, for a judgment about them: their World Wiki page (its
 * front matter and opening as `identity`, its sections as `soul`) and their
 * `MEMORY.md`. `IDENTITY.md` and `SOUL.md` are no longer read.
 */
export async function readCharacterFiles(
  workspace: string,
  card: string | undefined,
  signal?: AbortSignal,
): Promise<CharacterFiles> {
  const memory = await readText(path.join(workspace, "MEMORY.md"), signal);
  if (card === undefined) return { identity: null, soul: null, memory };
  const sections = card.search(/^## /m);
  return sections < 0
    ? { identity: card, soul: null, memory }
    : {
        identity: card.slice(0, sections).trim(),
        soul: card.slice(sections).trim(),
        memory,
      };
}

/** Four catalog pages: how far back a decision looks, at most. */
const DECISION_ROWS = 800;

export function createDecisionContextAssembler(
  api: OpenClawPluginApi,
  deps: {
    readonly clock: Pick<Clock, "time">;
    readonly skillLoader?: SkillLoader;
    /** Canonical conversation state; absent until Messaging exists. */
    readonly chatFacts?: (
      agentId: string,
      sessionKeys: readonly string[],
    ) => Promise<readonly ChatFacts[]>;
    /** Their private chats of the last hour; read only when texts are scored. */
    readonly phone?: (
      agentId: string,
      simTime: number,
    ) => Promise<readonly OpenChat[]>;
    /** How busy a group has been; read only when its lines are scored. */
    readonly traffic?: (
      agentId: string,
      sessionKey: string,
      simTime: number,
    ) => Promise<GroupTraffic | undefined>;
    /** What comes to mind about these stimuli, one string per thing. */
    readonly recollections?: MemoryService["recollections"];
  },
): DecisionContextAssembler {
  const getConfig = () => currentConfig(api);
  const wikiDir = worldWikiDir(api);
  const config = CONTEXT_ENGINE_CONFIG.parse(
    api.pluginConfig?.contextEngine ?? {},
  );
  const skillLoader = deps.skillLoader ?? pluginSkillLoader(api);
  // A document is the same object until the skill changes.
  const rubrics = new WeakMap<ParsedSkillDocument, PerceptionSkillRubric>();
  const rubricOf = (agentId: string, document: ParsedSkillDocument) => {
    const known = rubrics.get(document);
    if (known) return known;
    // Kazusa's own is the last place looked.
    const shipped = readSkillFile(
      path.join(
        skillLoader.getCandidateRoots().at(-1) ?? "",
        "perception",
        "SKILL.md",
      ),
    )?.document;
    const rubric = parsePerceptionSkill(document, shipped, () =>
      api.logger.warn(
        `Perception ${agentId}: the rubric's reply part can't be read, so Kazusa's own is used`,
      ),
    );
    rubrics.set(document, rubric);
    return rubric;
  };
  return async (agentId, request) => {
    const simTime = deps.clock.time();
    const stimuli = [...request.incomingBundle, ...request.pendingQueue];
    const keys = [
      ...new Set([
        `agent:${agentId}:tasks`,
        ...stimuli.map((item) => item.sessionKey),
        ...(request.speech ? [request.speech.sessionKey] : []),
      ]),
    ];
    const workspace = api.runtime.agent.resolveAgentWorkspaceDir(
      getConfig(),
      agentId,
    );
    const card = readCharacterCard(wikiDir, agentId);
    const storePath = api.runtime.agent.session.resolveStorePath(
      getConfig().session?.store,
      { agentId },
    );
    // An idle decision recalls, and so does the floor (whether to cut in or
    // wait), which reads how they stand with whoever is talking: who defers to
    // whom. Other mid-turn decisions (lines heard while thinking or speaking)
    // without it kept Jev's choices within its own run-to-run spread in
    // replay, and skip a search each.
    const recollections =
      request.brainStatus === "idle" || request.speech
        ? deps.recollections
        : undefined;
    const [streams, characterFiles, wiki, skillMarkdown, chats] =
      await Promise.all([
        Promise.all(
          keys.slice(0, 32).map(async (sessionKey) => {
            const cutoff = simTime - config.decisionShortTermHours * 3_600_000;
            // The newest dialogue since the cutoff, newest first.
            const recent = (
              rows: readonly SessionCatalogTranscriptItem[],
            ): SessionCatalogTranscriptItem[] => {
              const items: SessionCatalogTranscriptItem[] = [];
              for (const item of rows.slice(0, DECISION_ROWS)) {
                const time = Date.parse(item.timestamp ?? "");
                if (time < cutoff) break;
                if (
                  time <= simTime &&
                  item.text?.trim() &&
                  (item.type === "userMessage" || item.type === "agentMessage")
                )
                  items.push(item);
                if (items.length >= config.decisionHistoryItems) break;
              }
              return items;
            };
            request.signal?.throwIfAborted();
            // Catalog pages may contain non-dialogue entries. Follow up to four
            // pages, stopping at the time cutoff or once the rows hold the
            // configured count of usable records. Read again only once the
            // ledger has changed.
            const rows = await readLedgerRows({
              agentId,
              sessionKey,
              storePath,
              pluginId: api.id,
              cutoff,
              maxRows: DECISION_ROWS,
              enough: (sofar) =>
                recent(sofar).length >= config.decisionHistoryItems,
            }).catch((error: unknown) => {
              request.signal?.throwIfAborted();
              api.logger.warn(
                `Decision context could not read ${sessionKey}: ${String(error)}`,
              );
              return [];
            });
            const items = recent(rows);
            return [sessionKey, items.reverse()] as const;
          }),
        ),
        readCharacterFiles(workspace, card?.text, request.signal),
        Promise.resolve(
          recollections?.(
            {
              agentId,
              // Oldest first, as they came: a chat's search keeps its newest.
              stimulus: [
                ...[...request.pendingQueue, ...request.incomingBundle].map(
                  (item) => item.text,
                ),
                ...(request.currentSpeech?.unsaid ?? []),
              ].join("\n"),
              seeds: [
                ...stimuli.map((item) => item.sender),
                ...(request.speech?.floor?.speaking ?? []),
                ...(request.speech?.floor?.turn
                  ? [request.speech.floor.turn]
                  : []),
              ],
              now: deps.clock.time(),
            },
            config.decisionWikiMaxArticles,
          ) ?? [],
        ),
        skillLoader.loadSkillDocument("perception", {
          agentId,
          workspaceDir: workspace,
        }),
        deps.chatFacts?.(
          agentId,
          request.incomingBundle
            .map((item) => item.sessionKey)
            .filter((key) => key.includes(":chat:")),
        ) ?? [],
      ]);
    const rubric = rubricOf(agentId, skillMarkdown);
    const scored = scoresReply(request);
    const phone = scored ? await deps.phone?.(agentId, simTime) : undefined;
    const chat = request.incomingBundle[0]?.sessionKey;
    const traffic =
      scored && chat?.includes(":chat:group:")
        ? await deps.traffic?.(agentId, chat, simTime)
        : undefined;
    request.signal?.throwIfAborted();
    return assembleDecisionBatch({
      ...request,
      agentId,
      simTime,
      config,
      characterFiles,
      wiki,
      chats,
      names: namesOf(agentId, card?.page),
      ...(phone ? { phone } : {}),
      ...(traffic ? { traffic } : {}),
      rubric,
      sessionsContext: Object.fromEntries(streams),
    });
  };
}
