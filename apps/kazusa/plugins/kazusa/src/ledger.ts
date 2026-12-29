import { rmSync } from "node:fs";
import path from "node:path";
import {
  generateSecureUuid,
  type OpenClawPluginApi,
} from "openclaw/plugin-sdk/core";
import {
  deleteSessionEntry,
  listSessionEntries,
  resolveStorePath,
} from "openclaw/plugin-sdk/session-store-runtime";
import { publishSessionTranscriptUpdateByIdentity } from "openclaw/plugin-sdk/session-transcript-runtime";
import { appendToLedger, ledgerChanged } from "./ledger-reads.ts";
import { recordLedgerRows, type LedgerJournalRow } from "./realtime.ts";

/**
 * Passive per-character ledgers written outside a chat. Every ledger is
 * character-facing narrative, replayed into the character's and the decision
 * model's context; observer-only records belong in a keyed store instead.
 */
const LEDGERS = {
  tasks: "Tasks",
} as const;

export type LedgerStream = keyof typeof LEDGERS;

/**
 * Append one narrative row to `agent:<agentId>:<stream>`, carrying structured
 * journal metadata (`{ kind, payload }`) for the timeline.
 */
export async function appendLedgerEntry(
  api: OpenClawPluginApi,
  entry: {
    readonly agentId: string;
    readonly stream: LedgerStream;
    readonly text: string;
    readonly timestamp: number;
    readonly metadata?: unknown;
  },
): Promise<void> {
  const { agentId, stream, text, timestamp, metadata } = entry;
  const sessionKey = `agent:${agentId}:${stream}`;
  const now = Date.now();
  const ledger = await api.runtime.agent.session.patchSessionEntry({
    agentId,
    sessionKey,
    fallbackEntry: {
      sessionId: "",
      updatedAt: now,
      displayName: LEDGERS[stream],
    },
    update: (current) =>
      current.sessionId?.trim()
        ? null
        : { sessionId: generateSecureUuid(), updatedAt: now },
  });
  const sessionId = ledger?.sessionId?.trim();
  if (!sessionId) {
    throw new Error(`Could not initialize ledger ${sessionKey}.`);
  }
  const identity = { agentId, sessionKey, sessionId };
  // A ledger needs an append, without loading its history into a
  // SessionManager. The identity helper owns the write transaction; notify
  // transcript subscribers only after it returns a committed message ID.
  //
  // Writers often run inside the character's :brain turn (task tools). The
  // lenient append inherits that turn's writer claim and OpenClaw refuses it
  // for this other session ("session writer claim changed before transcript
  // persistence"). The strict append fences against this ledger's own session.
  const appended = await appendToLedger({
    ...identity,
    message: {
      role: "assistant",
      content: [{ type: "text", text }],
      // Character experience uses simulation time. Native entry/envelope
      // bookkeeping remains wall-clock for OpenClaw's lifecycle machinery.
      timestamp,
      ...(metadata ? { __openclaw: { kazusa: metadata } } : {}),
    },
  });
  if (appended.kind !== "result") {
    throw new Error(`Ledger append ${appended.kind}: ${sessionKey}.`);
  }
  await publishSessionTranscriptUpdateByIdentity({
    ...identity,
    update: { messageId: appended.result.messageId },
  });
  const journal = metadata as Partial<LedgerJournalRow> | undefined;
  if (journal?.kind && journal.payload)
    recordLedgerRows(agentId, [
      { simTime: timestamp, kind: journal.kind, payload: journal.payload },
    ]);
}

/** A run just stopped holds its session for a moment longer. */
const FORGET_TRIES = 5;

/**
 * Deletes every session of someone deleted: what they thought, did and read.
 * What they said is kept with everyone's messages.
 */
export async function forgetSessions(agentId: string): Promise<void> {
  const failures: unknown[] = [];
  for (const { sessionKey } of listSessionEntries({ agentId })) {
    for (let tries = 1; ; tries++)
      try {
        // Otherwise the transcript stays where it was. OpenClaw still keeps a
        // packed copy in the agent's own database, which nothing reads.
        await deleteSessionEntry({
          agentId,
          sessionKey,
          archiveTranscript: true,
        });
        break;
      } catch (error) {
        if (tries === FORGET_TRIES) {
          failures.push(error);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    ledgerChanged(agentId, sessionKey);
  }
  // Where the archives went, and nothing else.
  rmSync(path.dirname(resolveStorePath(undefined, { agentId })), {
    recursive: true,
    force: true,
  });
  if (failures.length) throw failures[0];
}
