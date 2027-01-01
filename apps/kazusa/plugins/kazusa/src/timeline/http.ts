import { castOf } from "../console.ts";
import { currentConfig } from "../current-config.ts";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { readVisibleSessionTranscriptMessageEntries } from "openclaw/plugin-sdk/session-transcript-runtime";
import { parseAgentSessionKey } from "openclaw/plugin-sdk/routing";
import type {
  JournalEvent,
  JournalKind,
  TimelineKind,
  TimelineResponse,
} from "@kazusa/client";
import { TIMELINE_KINDS, timelineKindOf } from "@kazusa/client";
import type { Clock } from "../clock/clock.ts";
import {
  messageJournal,
  type MessageDelivery,
} from "../messaging/messaging.ts";
import {
  decisionEvent,
  type DecisionWindow,
  type RecordedDecision,
} from "../perception/decision-database.ts";
import type { LogWindow } from "../messaging/message-database.ts";
import { createRouteRegistrar, sendJson } from "../http/helpers.ts";
import { operatorOf } from "../identity.ts";
import {
  journalKey,
  ledgerJournal,
  loadLedgerJournal,
  withJournalSeq,
  type LedgerJournalRow,
} from "../realtime.ts";

interface RawKazusaMetadata {
  kind: JournalKind;
  payload: Record<string, unknown>;
}

/**
 * `GET /kazusa/timeline`: one page of the world's journal, newest first, merged
 * from three sources: what characters did (their ledgers), messages (the
 * message database, only the window the page can use) and attention decisions.
 * Filters by actor, kind and sim-time window, then cuts `limit` rows, with
 * `nextCursor` for the page before.
 */
export function registerTimelineHttp(
  api: OpenClawPluginApi,
  deps: {
    readonly clock: Clock;
    /** Attention decisions in a sim-time window, newest first. */
    readonly decisions?: (
      window: DecisionWindow,
    ) => Promise<readonly RecordedDecision[]>;
    /** Messages in a sim-time window, newest first (`MessageStore.log`). */
    readonly messages?: (
      window: LogWindow,
    ) => Promise<readonly MessageDelivery[]>;
  },
): void {
  const getConfig = () => currentConfig(api);
  const route = createRouteRegistrar(api);

  route("timeline", "GET", async (req, res, viewer) => {
    // What a person outside the world says or is told is theirs alone.
    const owner = viewer.role === "owner";
    await deps.clock.init();
    const url = new URL(req.url ?? "/", "http://localhost");
    const query = url.searchParams;

    const before = query.get("before")
      ? parseInt(query.get("before")!, 10)
      : undefined;
    const after = query.get("after")
      ? parseInt(query.get("after")!, 10)
      : undefined;
    const limit = Math.min(
      query.get("limit") ? parseInt(query.get("limit")!, 10) : 50,
      500,
    );

    const actorsFilter = query.get("actors")
      ? query
          .get("actors")!
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const kindsFilter = query.get("kinds")
      ? query
          .get("kinds")!
          .split(",")
          .map((s) => s.trim())
          .filter((k): k is TimelineKind =>
            (TIMELINE_KINDS as readonly string[]).includes(k),
          )
      : undefined;

    const wants = (kind: TimelineKind): boolean =>
      !kindsFilter?.length || kindsFilter.includes(kind);
    const spoken = wants("message.spoken");
    const texted = wants("message.texted");
    const inWindow = (row: {
      readonly simTime: number;
      readonly kind: JournalKind;
      readonly chatId?: string;
    }): boolean =>
      wants(timelineKindOf(row)) &&
      (before === undefined || row.simTime < before) &&
      (after === undefined || row.simTime > after);

    const allAgentIds = castOf(getConfig());
    const targetAgents = actorsFilter
      ? allAgentIds.filter((id) => actorsFilter.includes(id))
      : allAgentIds;

    const sessionsApi = api.runtime.agent.session;
    interface RawJournalItem {
      simTime: number;
      kind: JournalKind;
      actors: string[];
      chatId?: string;
      payload: Record<string, unknown>;
    }
    const rawEvents: RawJournalItem[] = [];

    const readLedger = async (agentId: string): Promise<LedgerJournalRow[]> => {
      const storePath = sessionsApi.resolveStorePath(
        getConfig().session?.store,
        { agentId },
      );
      const readSessions = await sessionsApi.createSessionEntryListReader({
        agentId,
        storePath,
      });
      const snapshot = await readSessions();
      const found: LedgerJournalRow[] = [];
      for (const { sessionKey, entry } of snapshot.entries) {
        const key = parseAgentSessionKey(sessionKey);
        if (key?.agentId !== agentId || key.rest !== "tasks") continue;
        // The catalog projection drops `__openclaw`, where each row carries
        // its structured journal metadata, so read raw message entries
        // instead. Ledger text is narrative for characters and is never
        // parsed for fields.
        const sessionId = entry.sessionId?.trim();
        if (!sessionId) continue;
        const rows = await readVisibleSessionTranscriptMessageEntries({
          agentId,
          sessionKey,
          sessionId,
          storePath,
        });
        for (const { message } of rows) {
          const timestamp = message.timestamp;
          if (typeof timestamp !== "number" || !Number.isFinite(timestamp))
            continue;
          const kazusa = message.__openclaw?.kazusa as
            RawKazusaMetadata | undefined;
          if (!kazusa?.kind || !kazusa.payload) continue;
          found.push({
            simTime: timestamp,
            kind: kazusa.kind,
            payload: kazusa.payload,
          });
        }
      }
      return found;
    };

    for (const agentId of targetAgents) {
      try {
        await loadLedgerJournal(agentId, () => readLedger(agentId));
        for (const row of ledgerJournal(agentId))
          if (inWindow(row)) rawEvents.push({ ...row, actors: [agentId] });
      } catch (error: unknown) {
        // Continue querying other agents if one fails, but say why.
        api.logger.warn(
          `Timeline read failed for ${agentId}: ${String(error)}`,
        );
      }
    }

    // Only the newest `limit` in the window can make the page; one more tells
    // the page whether older rows remain (`hasMore`).
    const window = {
      limit: limit + 1,
      ...(before === undefined ? {} : { before }),
      ...(after === undefined ? {} : { after }),
      ...(actorsFilter ? { actors: targetAgents } : {}),
      // Left out of the windows themselves (messages and decisions), so they
      // can't crowd a page out.
      ...(!owner ? { without: [operatorOf(api).id] } : {}),
    };

    if (spoken || texted) {
      try {
        for (const delivery of (await deps.messages?.({
          ...window,
          // Left out of the window too, for the same reason.
          ...(spoken && texted ? {} : { said: spoken ? "spoken" : "texted" }),
        })) ?? [])
          rawEvents.push(messageJournal(delivery));
      } catch (error: unknown) {
        api.logger.warn(`Timeline message read failed: ${String(error)}`);
      }
    }

    // The attention decisions worth showing, in Perception's own database, not
    // a ledger: nothing character-facing ever reads them.
    if (wants("attention.decided")) {
      try {
        const targets = new Set(targetAgents);
        for (const { agentId, record } of (await deps.decisions?.(window)) ??
          []) {
          if (targets.has(agentId))
            rawEvents.push(decisionEvent(agentId, record));
        }
      } catch (error: unknown) {
        api.logger.warn(`Timeline decision read failed: ${String(error)}`);
      }
    }

    // Newest first, and only as far as the page reaches: the ledgers hold the
    // whole history, and naming every row of it (`journalKey`) costs far more
    // than the page. Rows of one millisecond stay together, as `seq` orders
    // them. A row read while the same row was appended is listed twice.
    const unique = new Map<string, RawJournalItem>();
    let last = Infinity;
    for (const e of rawEvents
      .filter(inWindow)
      .sort((a, b) => b.simTime - a.simTime)) {
      const at = Math.floor(e.simTime);
      if (unique.size > limit && at < last) break;
      const key = journalKey(e);
      if (!unique.has(key)) unique.set(key, e);
      last = at;
    }

    const journalEvents = [...unique.values()]
      .map((e) => withJournalSeq(e))
      .sort((a, b) => b.seq - a.seq) as JournalEvent[];

    const sliced = journalEvents.slice(0, limit);
    const hasMore = journalEvents.length > limit;
    const nextCursor =
      hasMore && sliced.length > 0
        ? sliced[sliced.length - 1].simTime
        : undefined;

    sendJson(res, 200, {
      events: sliced,
      nextCursor,
      hasMore,
    } satisfies TimelineResponse);
  });
}
