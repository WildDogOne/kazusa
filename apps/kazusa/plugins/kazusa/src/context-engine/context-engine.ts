import type { Habit } from "./habits.ts";
import type { OpenQuestion } from "./questions.ts";

/** Someone a person plays who has said nothing where they talk for a while. */
export interface QuietPerson {
  readonly id: string;
  readonly name: string;
  /** Sim time of their last line there, or of joining before saying any. */
  readonly since: number;
}
import { notesWithin } from "../taskman/notes.ts";
import type { CharacterVoice } from "../characters/card.ts";
import { renderAuthoredPage } from "../characters/render.ts";
import { estimateTokens } from "openclaw/plugin-sdk/agent-core";
import { buildMemorySystemPromptAddition } from "openclaw/plugin-sdk/core";
import type { SessionCatalogTranscriptItem } from "openclaw/plugin-sdk/session-catalog";
import { readLedgerRows } from "../ledger-reads.ts";
import { DIALOGUE, type ContextEngineConfig } from "./config.ts";
import type { SkillLoader } from "./skill-loader.ts";
import type { ActiveTask } from "../taskman/types.ts";
import type { ChatLine, InboxRow } from "../messaging/messaging.ts";
import { personLabel } from "../person-label.ts";
import { isGuest } from "../identity.ts";
import { createSkillText } from "../skill-text.ts";

export type { HarnessContextEngine as ContextEngine } from "openclaw/plugin-sdk/agent-harness-runtime";
import type { HarnessContextEngine as ContextEngine } from "openclaw/plugin-sdk/agent-harness-runtime";
import {
  formatAgo,
  formatClock,
  formatSimTime,
  formatSessionHeader,
  formatEnvelopeRecord,
  formatDayFrom,
} from "./format.ts";
import { withPlanHeadings } from "../memory/writes.ts";
type Message = Parameters<ContextEngine["assemble"]>[0]["messages"][number];

type AssemblyRequest = Parameters<ContextEngine["assemble"]>[0];

/** Estimated tokens of each part of a turn, for the log. */
/**
 * How long before the tail's part of a chat a recalled piece of it still counts
 * as the same conversation, in sim milliseconds.
 */
const SAME_TALK_MS = 60 * 60_000;
/**
 * A recalled piece of another conversation at least this old is said to be a
 * memory, with its age: unmarked, a 4-hour-old line about Sensei's ramen read
 * as the present, and Midori brought it up again (live, 2026-12-23).
 */
const MEMORY_MS = 30 * 60_000;

export type SectionTokens = Readonly<Record<string, number>>;

type PreparedContext = (
  request: AssemblyRequest,
  contextWindow?: number,
  recordsFrom?: number,
) => Awaited<ReturnType<ContextEngine["assemble"]>> & {
  readonly recordsFrom?: number;
  readonly sections: SectionTokens;
};

/** When a message was written; compaction summaries can carry a date string. */
export const writtenAt = (message: Message): number =>
  new Date(message.timestamp).getTime();

/**
 * What of the brain transcript the model sees: only the turn under way. Past
 * turns are in the records, and replaying them teaches the model to copy its
 * own tool calls. When the host gives a `prompt`, it appends the turn itself
 * after what we return, so `messages` holds nothing current.
 *
 * `since` is when the transcript ended as the console's run began. A job too
 * long for the model's window is summarized and taken up again in the same run,
 * with a prompt that only says to go on: what is newer than `since` is then
 * that job, and nothing else shows it.
 */
function brainHistory(
  messages: Message[],
  prompt: string | undefined,
  since?: number,
): { readonly summaries: Message[]; readonly turn: Message[] } {
  const isSummary = (message: Message): boolean =>
    message.role === "compactionSummary" || message.role === "branchSummary";
  if (since !== undefined && prompt) {
    const newer = messages.filter((message) => writtenAt(message) > since);
    const turn = newer.filter((message) => !isSummary(message));
    return {
      summaries: newer.filter(isSummary),
      // Only the stimulus: the host sends that again itself.
      turn: turn.some((message) => message.role !== "user") ? turn : [],
    };
  }
  const summaries = messages.filter(isSummary);
  if (prompt) return { summaries, turn: [] };
  const start = messages.findLastIndex((message) => message.role === "user");
  return { summaries, turn: start < 0 ? [] : messages.slice(start) };
}

const tokensOf = (content: string): number =>
  estimateTokens({ role: "user", content, timestamp: 0 });

/** One line, cut to about `tokens`, whitespace folded. */
function clip(text: string, tokens: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (tokensOf(line) <= tokens) return line;
  let low = 0;
  let high = line.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (tokensOf(`${line.slice(0, middle)}…`) <= tokens) low = middle;
    else high = middle - 1;
  }
  return `${line.slice(0, low).trimEnd()}…`;
}

/**
 * Assemble who a character is, what they carry forward, what they did lately,
 * where their chats stand, the conversation this turn is about, and the
 * situation. Guidance for the moment comes with the stimulus, from Perception;
 * nothing here reads the prompt to choose instructions.
 *
 * In order, slower to faster changing, so the provider's cache holds as far as
 * possible: `MEMORY.md`, recent activities, other chats, the active chat's
 * tail, the situation, and what comes to mind (context_engine.md).
 */
export async function prepareContext(params: {
  /**
   * Host-supplied execution history and current stimulus; called only for brain
   * runs.
   */
  readonly run: Parameters<ContextEngine["assemble"]>[0];
  readonly characterPage?: string;
  /** Whether the page is a character to play (`config.skills.roleplay`). */
  readonly roleplay?: boolean;
  /** The console's turn: it has no activity in the world. */
  readonly outsideWorld?: boolean;
  /**
   * When the transcript ended as this run began, for a run whose own work is
   * shown when it is taken up again (`brainHistory`).
   */
  readonly runSince?: number;
  readonly authoredGuidance?: string;
  readonly authoredMemory?: string;
  readonly pageName?: (id: string) => string | undefined;
  /** Who they are and how they sound, said again just before the turn. */
  readonly voice?: CharacterVoice;
  /** Whom this turn may send a voice message, when it was offered one. */
  readonly voiceFor?: string;
  /** What characters speak, by name, if the world picks a language. */
  readonly language?: string;
  readonly agentId: string;
  readonly workspaceDir?: string;
  /** Their task ledger from the activities' start on (`ledgerCutoff`). */
  readonly activities: Readonly<
    Record<string, readonly SessionCatalogTranscriptItem[]>
  >;
  readonly simTime: number;
  readonly activeTask: ActiveTask | null;
  /**
   * Who they have talked with since the activity started (`formatCompany`):
   * what they did can't be told without it, and the turn shows anyone since.
   */
  readonly company?: string;
  /**
   * Someone in `company` was talked with in person: the activity is then told
   * as what they set out to do, the talk being newer.
   */
  readonly talkedInPerson?: boolean;
  /** The person's questions lately where they talk (`openQuestions`). */
  readonly asked?: readonly OpenQuestion[];
  /** People who have said nothing where they talk for a while. */
  readonly quiet?: readonly QuietPerson[];
  /** Habits in how they talk lately (`habitsOf`). */
  readonly habits?: readonly Habit[];
  /**
   * The notes they ended their turns on in the current activity, oldest first
   * (`taskman/notes.ts`).
   */
  readonly notes?: readonly { readonly at: number; readonly text: string }[];
  /** What comes to mind this turn, rendered verbatim. */
  readonly onYourMind?: string;
  /**
   * Earlier episodes of their chats that come to mind, best first: never a line
   * the tail shows.
   */
  readonly episodes?: readonly { readonly lines: readonly ChatLine[] }[];
  /** The people they know, rendered verbatim. */
  readonly roster?: string;
  /** Their chats at a glance (`Messaging.inbox`), newest first. */
  readonly inbox?: readonly InboxRow[];
  /** The chats this turn is about: listed in the tail, not the inbox. */
  readonly tailChats?: readonly string[];
  /**
   * Other chats with a line lately: their read lines are in the tail too, so
   * their row stays in the inbox only for what they haven't read yet.
   */
  readonly latelyChats?: readonly string[];
  /**
   * What they took in of those chats that no closed chunk holds yet, oldest
   * first.
   */
  readonly tail?: readonly ChatLine[];
  /** One line of desire states, rendered verbatim. */
  readonly feelings?: string;
  /** The world's states as this character reads them, already rendered. */
  readonly states?: string;
  /** Position and travel times, rendered verbatim. */
  readonly whereabouts?: string;
  /**
   * For the system agent: who the person she talks with plays now, already
   * worded. Nobody in the world reads it.
   */
  readonly operator?: string;
  readonly config: ContextEngineConfig;
  readonly skillLoader: SkillLoader;
}): Promise<PreparedContext> {
  const { config, run, skillLoader } = params;
  const resolutionContext = {
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
  };

  const ownsSystemPrompt = params.characterPage !== undefined;
  const nameOf = params.pageName ?? (() => undefined);
  const card =
    params.characterPage === undefined
      ? undefined
      : renderAuthoredPage(params.characterPage, nameOf);
  const text = createSkillText(skillLoader);
  const inLanguage = (section: string): string | undefined =>
    params.language &&
    text.maybe(
      `kazusa-deliveries#${section}`,
      { language: params.language },
      resolutionContext,
    );
  const systemPrompt =
    card === undefined
      ? undefined
      : [
          params.roleplay === false
            ? undefined
            : await skillLoader.loadSkill(
                config.skills.roleplay,
                resolutionContext,
              ),
          params.roleplay === false ? undefined : inLanguage("language-header"),
          card,
          params.authoredGuidance &&
            renderAuthoredPage(params.authoredGuidance, nameOf),
        ]
          .filter(Boolean)
          .join("\n\n");
  const task = params.activeTask;
  const needsActivity = !task || Date.parse(task.endAt) <= params.simTime;
  const templates = new Map(
    [
      "activities",
      "chat-tail",
      "inbox",
      "inbox-row",
      "inbox-unread",
      "inbox-awaiting",
      "mind-chats",
      "mind-chat-earlier",
      "mind-chat-ago",
      "mind-more",
      "records-day",
      "records-chat",
      "record",
      "record-same-minute",
      "record-seen",
      "record-you",
      "record-unknown",
      "voice-anchor",
      "voice-tools",
      "voice-message",
      "with-you",
      "with-you-in-person",
      "asked",
      "quiet",
      "habit-opens",
      "habit-ends",
      "habit-sticker",
      "noted",
      "noted-row",
      "noted-row-same",
      "plans-day",
    ].map((section) => [
      section,
      text.maybe(`kazusa-deliveries#${section}`, {}, resolutionContext),
    ]),
  );
  const deliveries = (
    section: string,
    values: Readonly<Record<string, string>> = {},
  ): string => {
    const template = templates.get(section);
    if (template === undefined)
      throw new Error(`No skill has the section kazusa-deliveries#${section}`);
    return fill(template, values).trim();
  };
  // Talked with someone in person since the activity was set: what it says
  // is what they set out to do then, older than the talk (Arona went on
  // "eating ramen" for half an hour after the bowl was empty).
  const setBeforeTalk = Boolean(
    task &&
    !needsActivity &&
    params.company &&
    params.talkedInPerson &&
    templates.get("with-you-in-person"),
  );

  // Plans under the day as it reads now ("tomorrow, Sun 2026-11-22"): a
  // weaker model took tomorrow's dated plan for today's.
  const memory: Message | undefined =
    ownsSystemPrompt && params.authoredMemory
      ? {
          role: "user",
          content: `Your lasting memories and plans\n\n${renderAuthoredPage(
            withPlanHeadings(params.authoredMemory, (date) =>
              deliveries("plans-day", {
                when: formatDayFrom(date, params.simTime),
                date: formatSimTime(Date.parse(`${date}T00:00:00Z`)).slice(
                  0,
                  14,
                ),
              }),
            ),
            nameOf,
          )}`,
          // The day, not now: nothing about the first message may change from
          // turn to turn, or the provider's cache ends there.
          timestamp: Math.floor(params.simTime / DAY_MS) * DAY_MS,
        }
      : undefined;

  // Only what is the same every turn, so the provider reuses the whole system
  // prompt and what follows it. The clock lives in the situation message.
  const systemPromptAddition = ownsSystemPrompt
    ? undefined
    : buildMemorySystemPromptAddition({
        availableTools: run.availableTools ?? new Set(),
        citationsMode: run.citationsMode,
        agentId: params.agentId,
        agentSessionKey: run.sessionKey,
      });
  const systemPromptTokens = tokensOf(
    systemPrompt ?? systemPromptAddition ?? "",
  );

  // People are their ids: names collide, ids don't. A guest has no page anyone
  // could look their id up in, so their name comes with it.
  const who = (id: string, name?: string): string =>
    id === params.agentId
      ? deliveries("record-you", { id })
      : isGuest(id)
        ? personLabel(name, id)
        : id;
  const tailChats = new Set(params.tailChats ?? []);
  // A recalled piece of a conversation the tail shows, from within the hour
  // before the tail's part of it, is that same conversation: told after the
  // tail it read as the present, and Arona answered Sensei's question of
  // twenty minutes before. Older ones are said to be earlier.
  const tailFrom = new Map<string, number>();
  for (const line of params.tail ?? [])
    tailFrom.set(
      line.sessionKey,
      Math.min(tailFrom.get(line.sessionKey) ?? line.timestamp, line.timestamp),
    );
  const episodes = (params.episodes ?? []).filter((episode) => {
    const last = episode.lines.at(-1);
    if (!last) return true;
    const from = tailFrom.get(last.sessionKey);
    return from === undefined || last.timestamp < from - SAME_TALK_MS;
  });
  const earlier = (episode: (typeof episodes)[number]): boolean => {
    const last = episode.lines.at(-1);
    return last !== undefined && tailFrom.has(last.sessionKey);
  };
  /** The note before an episode: earlier in a chat shown, or how long ago. */
  const episodeNote = (
    episode: (typeof episodes)[number],
  ): string | undefined => {
    if (earlier(episode))
      return templates.get("mind-chat-earlier")
        ? deliveries("mind-chat-earlier")
        : undefined;
    const last = episode.lines.at(-1);
    if (
      !last ||
      params.simTime - last.timestamp < MEMORY_MS ||
      !templates.get("mind-chat-ago")
    )
      return undefined;
    return deliveries("mind-chat-ago", {
      when: formatAgo(last.timestamp, params.simTime),
    });
  };
  // A chat whose latest line already came to mind in a recalled excerpt: the
  // row would say it again (a third of v4's turns), unless it is waiting on a
  // reply, which the excerpt doesn't say.
  const recalledIds = new Set(
    episodes.flatMap((episode) => episode.lines.map((line) => line.id)),
  );
  const latelyChats = new Set(params.latelyChats ?? []);
  const rows = (params.inbox ?? [])
    .filter((row) => !tailChats.has(row.sessionKey))
    // A chat shown only for its last hour keeps its row while something
    // there is new or waits on them: the tail doesn't say so.
    .filter(
      (row) =>
        !latelyChats.has(row.sessionKey) || row.unread > 0 || row.awaiting,
    )
    .filter(
      (row) => row.awaiting || row.unread > 0 || !recalledIds.has(row.last.id),
    )
    .slice(0, DIALOGUE.inboxRows)
    .map((row) => {
      const values = {
        chat: formatSessionHeader(row.sessionKey),
        title: row.title ? ` "${row.title}"` : "",
        members: row.others.map((id) => who(id)).join(", "),
        who: who(row.last.sender, row.last.senderName),
        time: formatSimTime(row.last.timestamp),
        when: formatAgo(row.last.timestamp, params.simTime),
        count: String(row.unread),
      };
      // The newest line shows as a preview whether read or not.
      const shown = deliveries(row.unread > 0 ? "inbox-unread" : "inbox-row", {
        ...values,
        text: clip(row.last.text, DIALOGUE.inboxLineTokens),
      });
      return row.awaiting ? `${shown} ${deliveries("inbox-awaiting")}` : shown;
    });
  const inbox: Message | undefined = rows.length
    ? {
        role: "user",
        content: `${deliveries("inbox")}\n\n${rows.join("\n")}`,
        timestamp: params.simTime,
      }
    : undefined;

  // What they noted this activity, the first and the newest that fit. A time
  // only where a quarter of an hour has passed, as in chats: on every row, it
  // was most of what they read.
  const shownNotes = notesWithin(
    params.notes ?? [],
    DIALOGUE.notesTokens,
    (note) => tokensOf(note.text) + 2,
  );
  let lastTimed = Number.NEGATIVE_INFINITY;
  const noteRows = shownNotes.map((note) => {
    const timed = note.at - lastTimed >= DIALOGUE.recordGapMinutes * 60_000;
    if (timed) lastTimed = note.at;
    return {
      text: timed
        ? deliveries("noted-row", {
            time: formatClock(note.at, params.simTime),
            text: note.text,
          })
        : deliveries("noted-row-same", { text: note.text }),
    };
  });
  const noted =
    noteRows.length && templates.get("noted")
      ? [
          `${deliveries("noted")}\n\n${noteRows.map((row) => row.text).join("\n")}`,
        ]
      : [];
  const situation: Message = {
    role: "user",
    content: [
      // A leading sim-time stamp also stops the host from stamping this
      // message with its own clock and time zone.
      `[${formatSimTime(params.simTime)}] Current simulation time`,
      ...(params.outsideWorld
        ? []
        : [
            "",
            "### Current activity",
            task
              ? [
                  `Status: ${needsActivity ? "time to decide what's next" : setBeforeTalk ? "set before your talk" : "under way"}`,
                  `Activity: ${JSON.stringify(task.type)}`,
                  `Description: ${JSON.stringify(task.description)}`,
                  `Since ${formatClock(Date.parse(task.startedAt), params.simTime)}, until about ${formatClock(Date.parse(task.endAt), params.simTime)}`,
                  ...(setBeforeTalk
                    ? [
                        deliveries("with-you-in-person", {
                          people: params.company ?? "",
                          set: formatClock(
                            Date.parse(task.describedAt ?? task.startedAt),
                            params.simTime,
                          ),
                        }),
                      ]
                    : params.company && templates.get("with-you")
                      ? [deliveries("with-you", { people: params.company })]
                      : []),
                  ...noted,
                ].join("\n")
              : "No activity has been chosen yet.",
          ]),
      ...(params.operator ? ["", params.operator] : []),
      ...(params.whereabouts
        ? ["", "### Where you are", params.whereabouts]
        : []),
      ...(params.feelings ? ["", "### How you feel", params.feelings] : []),
      ...(params.states ? ["", "### Your state", params.states] : []),
    ].join("\n"),
    timestamp: params.simTime,
  };
  const render = ledgerRenderer(deliveries);
  const recalled = [
    ...(params.onYourMind ? [params.onYourMind] : []),
    ...(episodes.length
      ? [
          [
            deliveries("mind-chats"),
            // Ranked to get in, told in the order they happened: two pieces of
            // one chat read wrong newest first.
            ...[...episodes]
              .sort(
                (a, b) =>
                  (a.lines[0]?.timestamp ?? 0) - (b.lines[0]?.timestamp ?? 0),
              )
              .map((episode) => {
                const note = episodeNote(episode);
                return note
                  ? `${note}\n${render(episode.lines)}`
                  : render(episode.lines);
              }),
          ].join("\n\n"),
        ]
      : []),
  ];
  // Passive recall shows little on purpose; the rest is a `recall` away.
  const more = templates.get("mind-more") ? deliveries("mind-more") : "";
  const mindText = [
    ...(recalled.length
      ? ["### On your mind", ...recalled, ...(more ? [more] : [])]
      : []),
    ...(params.roster ? ["### People you know", params.roster] : []),
  ];
  const mind: Message | undefined = mindText.length
    ? {
        role: "user",
        content: mindText.join("\n\n"),
        timestamp: params.simTime,
      }
    : undefined;

  // Last before the turn, where it weighs most: their card's own-eyes layer,
  // after everything else they read.
  const anchorText =
    params.voice && templates.get("voice-anchor")
      ? [
          deliveries("voice-anchor", {
            name: params.voice.name,
            who: renderAuthoredPage(params.voice.who, nameOf),
          }),
          // Its own section, so a world that rewords the reminder keeps it. Not
          // for the console, which doesn't speak or act in the world.
          !params.outsideWorld && templates.get("voice-tools")
            ? deliveries("voice-tools")
            : "",
          params.voiceFor && templates.get("voice-message")
            ? deliveries("voice-message", { who: params.voiceFor })
            : "",
          inLanguage("language-footer"),
        ]
          .filter(Boolean)
          .join("\n\n")
      : "";
  const anchor: Message | undefined = anchorText
    ? { role: "user", content: anchorText, timestamp: params.simTime }
    : undefined;

  // Right before the turn, after who they are: what the person asked lately
  // that may still be waiting on them.
  const askedText =
    params.asked?.length && templates.get("asked")
      ? deliveries("asked", {
          questions: params.asked
            .map(
              (question) =>
                `- ${question.senderName} \`${question.sender}\` at ${formatClock(question.timestamp, params.simTime)}: ${JSON.stringify(question.text)}`,
            )
            .join("\n"),
        })
      : "";
  const asked: Message | undefined = askedText
    ? { role: "user", content: askedText, timestamp: params.simTime }
    : undefined;

  // With what they asked: someone who has gone quiet where they talk, so
  // they aren't asked the same thing again and again.
  const quietText =
    params.quiet?.length && templates.get("quiet")
      ? params.quiet
          .map((person) =>
            deliveries("quiet", {
              who: `${person.name} \`${person.id}\``,
              since: formatClock(person.since, params.simTime),
            }),
          )
          .join("\n\n")
      : "";
  const quiet: Message | undefined = quietText
    ? { role: "user", content: quietText, timestamp: params.simTime }
    : undefined;
  const quietTokens = quiet ? estimateTokens(quiet) : 0;

  // Right before the turn too: a habit in how they talk, so this line breaks
  // it (`habitsOf`).
  const habitText = (params.habits ?? [])
    .flatMap((habit) => {
      const section = `habit-${habit.kind}`;
      if (!templates.get(section)) return [];
      return [
        deliveries(section, {
          ...(habit.kind === "opens"
            ? { word: habit.word }
            : habit.kind === "ends"
              ? { symbols: habit.symbols.join(" ") }
              : { sticker: habit.name }),
          count: String(habit.count),
          of: String(habit.of),
        }),
      ];
    })
    .join("\n\n");
  const habits: Message | undefined = habitText
    ? { role: "user", content: habitText, timestamp: params.simTime }
    : undefined;
  const habitTokens = habits ? estimateTokens(habits) : 0;

  const memoryTokens = memory ? estimateTokens(memory) : 0;
  const inboxTokens = inbox ? estimateTokens(inbox) : 0;
  const situationTokens = estimateTokens(situation);
  const mindTokens = mind ? estimateTokens(mind) : 0;
  const anchorTokens = anchor ? estimateTokens(anchor) : 0;
  const askedTokens = asked ? estimateTokens(asked) : 0;
  // The conversation gets about as much room as who they are: the card's size,
  // the incoming stimulus counted in it. An oversized stimulus still arrives
  // whole; older lines go first.
  const tailLines = params.tail ?? [];
  const tailRoom =
    DIALOGUE.tailTokens - (run.prompt ? tokensOf(run.prompt) : 0);

  return (request, contextWindow, recordsFrom) => {
    // The host leaves less space as its current exchange grows.
    const hostBudget = request.tokenBudget ?? Number.POSITIVE_INFINITY;
    const maximum = config.maxContextTokens;
    const budget = Math.max(
      0,
      maximum === "unlimited"
        ? hostBudget
        : contextWindow === undefined
          ? Math.min(hostBudget, maximum)
          : hostBudget - Math.max(0, contextWindow - maximum),
    );
    // "Context overflow" is what makes OpenClaw compact the run and retry it,
    // which only the console's can (`register.ts`).
    const tooFull = (what: string): Error =>
      new Error(
        `${params.runSince === undefined ? "" : "Context overflow: "}Kazusa context budget cannot fit ${what}.`,
      );
    if (systemPromptTokens + memoryTokens > budget)
      throw tooFull("its system prompt additions");
    // What comes to mind is part of the situation, as it was inside it.
    if (
      systemPromptTokens + memoryTokens + situationTokens + mindTokens >
      budget
    )
      throw tooFull("current activity");
    const { summaries, turn } = brainHistory(
      request.messages,
      request.prompt,
      params.runSince,
    );
    const turnTokens = [...summaries, ...turn].reduce(
      (sum, message) => sum + estimateTokens(message),
      0,
    );
    let remaining =
      budget -
      systemPromptTokens -
      memoryTokens -
      situationTokens -
      mindTokens -
      turnTokens;
    // Their voice before the other chats, the tail and the activities: it is
    // what keeps them themselves, and small. Only a turn with no room left at
    // all goes without it.
    const shownAnchor =
      anchor && anchorTokens <= remaining ? anchor : undefined;
    if (shownAnchor) remaining -= anchorTokens;
    const shownAsked = asked && askedTokens <= remaining ? asked : undefined;
    if (shownAsked) remaining -= askedTokens;
    const shownQuiet = quiet && quietTokens <= remaining ? quiet : undefined;
    if (shownQuiet) remaining -= quietTokens;
    const shownHabits = habits && habitTokens <= remaining ? habits : undefined;
    if (shownHabits) remaining -= habitTokens;
    // The other chats, the tail and the activities share what is left, in
    // that order; any of them can be left out.
    const shownInbox = inbox && inboxTokens <= remaining ? inbox : undefined;
    if (shownInbox) remaining -= inboxTokens;

    const tailText = newestWithin(
      tailLines,
      Math.min(tailRoom, remaining),
      render,
    );
    const tail: Message | undefined = tailText
      ? {
          role: "user",
          content: `${deliveries("chat-tail")}\n\n${tailText}`,
          timestamp: params.simTime,
        }
      : undefined;
    const tailTokens = tail ? estimateTokens(tail) : 0;
    remaining -= tailTokens;

    // Whole records only; skip what cannot fit rather than cut its text.
    const records = renderLedgerRecords({
      sessionsContext: params.activities,
      simTime: params.simTime,
      tokenBudget: Math.max(0, remaining),
      trimTo: DIALOGUE.activityTrimTo,
      ...(recordsFrom === undefined ? {} : { keepFrom: recordsFrom }),
      text: deliveries,
      // On the same grid as the start, so the block changes once a step.
      wordsFrom: ledgerCutoff(
        params.simTime,
        DIALOGUE.activityWordsHours,
        DIALOGUE.activityGridHours,
      ),
    });
    // Stamped with the day it starts, not now: an unchanging first line keeps
    // the whole block in the provider's cache.
    const stamp =
      records.from === undefined
        ? params.simTime
        : Math.floor(records.from / DAY_MS) * DAY_MS;
    const activities: Message | undefined = records.text
      ? {
          role: "user",
          content: `[${formatSimTime(stamp)}] ${deliveries("activities")}\n\n${records.text}`,
          timestamp: stamp,
        }
      : undefined;

    // The host appends the pending turn after this history. Never replay
    // records as assistant/tool messages or persist these synthetic views.
    // The console's are stamped no later than its run began: the host hands
    // them back for the run's next model call, where a simulation clock ahead
    // of the real one would make them look like the run's own work.
    const { runSince } = params;
    const made = (message: Message | undefined): Message[] => {
      if (!message) return [];
      if (runSince === undefined) return [message];
      return [
        { ...message, timestamp: Math.min(writtenAt(message), runSince) },
      ];
    };
    const messages = [
      ...made(memory),
      ...made(activities),
      ...made(shownInbox),
      ...made(tail),
      ...made(situation),
      ...made(mind),
      ...summaries,
      ...made(shownAnchor),
      ...made(shownAsked),
      ...made(shownQuiet),
      ...made(shownHabits),
      ...turn,
    ];
    return {
      messages,
      estimatedTokens:
        messages.reduce((sum, message) => sum + estimateTokens(message), 0) +
        systemPromptTokens,
      ...(systemPrompt === undefined
        ? { systemPromptAddition }
        : { systemPrompt }),
      ...(records.from === undefined ? {} : { recordsFrom: records.from }),
      sections: {
        system: systemPromptTokens,
        memory: memoryTokens,
        activities: activities ? estimateTokens(activities) : 0,
        inbox: shownInbox ? inboxTokens : 0,
        tail: tailTokens,
        situation: situationTokens,
        mind: mindTokens,
        voice: shownAnchor ? anchorTokens : 0,
        ...(shownAsked ? { asked: askedTokens } : {}),
        ...(shownQuiet ? { quiet: quietTokens } : {}),
        ...(shownHabits ? { habits: habitTokens } : {}),
        turn: turnTokens,
      },
    };
  };
}

/**
 * Pack historical ledger records newest-first within a simulation cutoff and
 * token budget.
 */
export function packLedgerRecords(params: {
  readonly sessionsContext: Readonly<
    Record<string, readonly SessionCatalogTranscriptItem[]>
  >;
  readonly simTime: number;
  readonly cutoff: number;
  readonly tokenBudget: number;
}): Map<string, string[]> {
  const { sessionsContext, simTime, cutoff, tokenBudget } = params;
  const records = Object.entries(sessionsContext)
    .flatMap(([sessionKey, messages]) =>
      messages.flatMap((message) => {
        const timestamp = Date.parse(message.timestamp ?? "");
        return (message.type === "userMessage" ||
          message.type === "agentMessage") &&
          message.text?.trim() &&
          Number.isFinite(timestamp) &&
          timestamp >= cutoff &&
          timestamp <= simTime
          ? [{ sessionKey, message, timestamp }]
          : [];
      }),
    )
    .sort(
      (a, b) =>
        a.timestamp - b.timestamp || a.sessionKey.localeCompare(b.sessionKey),
    );
  const selected = new Map<string, string[]>();
  let used = 0;
  for (const event of records.reverse()) {
    const record = formatEnvelopeRecord({
      ...event,
    });
    const streamHeader = `### ${formatSessionHeader(event.sessionKey)}`;
    const group = selected.get(event.sessionKey);
    const cost =
      estimateTokens({
        role: "user",
        content: record,
        timestamp: event.timestamp,
      }) +
      (group
        ? 0
        : estimateTokens({
            role: "user",
            content: `\n\n${streamHeader}`,
            timestamp: event.timestamp,
          }));
    if (used + cost > tokenBudget) continue;
    if (group) group.push(record);
    else selected.set(event.sessionKey, [record]);
    used += cost;
  }
  return selected;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Where the records begin: `hours` back, floored to a grid of `gridHours` so
 * the start moves once per step, not every turn, and the block stays in the
 * provider's cache in between.
 */
export function ledgerCutoff(
  simTime: number,
  hours: number,
  gridHours: number,
): number {
  const step = gridHours * HOUR_MS;
  return Math.floor((simTime - hours * HOUR_MS) / step) * step;
}

/** Fills a skill template's `{placeholders}` once, without rescanning values. */
function fill(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) =>
    key in values ? (values[key] ?? whole) : whole,
  );
}

type LedgerStreams = Readonly<
  Record<string, readonly SessionCatalogTranscriptItem[]>
>;

/** One record as a character reads it: from a ledger, or a chat's line. */
export interface RecordLine {
  readonly sessionKey: string;
  readonly timestamp: number;
  readonly text: string;
  /** Who said it, by id; none in the task ledger, or when unknown. */
  readonly sender?: string;
  readonly senderName?: string;
}

/** Readable records from `from` to `to`, oldest first, in the order shown. */
function ledgerRecords(
  sessionsContext: LedgerStreams,
  from: number,
  to: number,
): RecordLine[] {
  return Object.entries(sessionsContext)
    .flatMap(([sessionKey, messages]) =>
      messages.flatMap((message): RecordLine[] => {
        const timestamp = Date.parse(message.timestamp ?? "");
        const text = message.text?.trim();
        // The catalog projects __openclaw.senderIdentity into
        // sender.identity. Roles, dialogue, display names and peer keys are
        // never author evidence.
        const sender = message.sender?.identity.id;
        return (message.type === "userMessage" ||
          message.type === "agentMessage") &&
          text &&
          Number.isFinite(timestamp) &&
          timestamp >= from &&
          timestamp <= to
          ? [
              {
                sessionKey,
                timestamp,
                text,
                ...(sender ? { sender } : {}),
                ...(message.sender?.label
                  ? { senderName: message.sender.label }
                  : {}),
              },
            ]
          : [];
      }),
    )
    .sort(
      (a, b) =>
        a.timestamp - b.timestamp || a.sessionKey.localeCompare(b.sessionKey),
    );
}

/**
 * Renders records as a character reads them, every line from
 * `kazusa-deliveries` (`text`, read once: rendering runs many times while
 * fitting a budget). People are their ids: names collide, ids don't.
 *
 * Grouped by where they happened, each chat (and `tasks`) whole and in order,
 * the one with the latest record last: interleaved by time, a conversation's
 * lines lay scattered through a day of every other chat, and characters said
 * again what they had said there minutes before. Each group dates its first
 * line and every new day.
 */
export function ledgerRenderer(
  text: (section: string) => string,
  /**
   * Activity rows before this show their first line only, what happened, and
   * not the words they wrote about it on the lines after; the newest such row,
   * the activity they are in, shows whole.
   */
  wordsFrom = Number.NEGATIVE_INFINITY,
): (records: readonly RecordLine[]) => string {
  const format = {
    day: text("records-day"),
    chat: text("records-chat"),
    record: text("record"),
    sameMinute: text("record-same-minute"),
    seen: text("record-seen"),
    you: text("record-you"),
    unknown: text("record-unknown"),
  };
  return (records) => {
    const current = records.findLast(
      (record) =>
        record.sessionKey.endsWith(":tasks") && record.text.includes("\n"),
    );
    // Records come oldest first, so a group's place is its last record's.
    const streams = new Map<string, RecordLine[]>();
    for (const record of records) {
      const stream = streams.get(record.sessionKey) ?? [];
      stream.push(record);
      // Re-inserted, so the map's order is each group's latest record.
      streams.delete(record.sessionKey);
      streams.set(record.sessionKey, stream);
    }
    const lines: string[] = [];
    for (const [sessionKey, stream] of streams) {
      const header = formatSessionHeader(sessionKey);
      lines.push(fill(format.chat, { chat: header }));
      let day = "";
      let previous = Number.NEGATIVE_INFINITY;
      let lastDay = "";
      for (const record of stream) {
        const { text: words, timestamp, sender, senderName } = record;
        const at = formatSimTime(timestamp);
        const date = at.slice(0, 14);
        const time = at.slice(15);
        if (date !== day) {
          lines.push(fill(format.day, { date }));
          day = date;
        }
        if (header === "tasks")
          lines.push(
            fill(format.seen, {
              time,
              text:
                timestamp < wordsFrom && record !== current
                  ? (words.split("\n")[0] ?? words)
                  : words,
            }),
          );
        else {
          // A guest has no page anyone could look their id up in, so their
          // name comes with it, as Discord gave it.
          const who = !sender
            ? format.unknown
            : sender === sessionKey.split(":")[1]
              ? fill(format.you, { id: sender })
              : isGuest(sender)
                ? personLabel(senderName, sender)
                : sender;
          // A time where a chat app shows one, not on every line: read as a
          // log, timed lines were answered in a clerk's voice.
          const quiet =
            timestamp - previous >= DIALOGUE.recordGapMinutes * 60_000;
          lines.push(
            fill(
              quiet || date !== lastDay ? format.record : format.sameMinute,
              { who, time, text: words },
            ),
          );
        }
        lastDay = date;
        previous = timestamp;
      }
    }
    return lines.join("\n");
  };
}

/**
 * The newest records that fit `tokenBudget` as rendered, contiguous: the first
 * older line that doesn't fit ends them, so nothing in between is missing.
 */
function newestWithin(
  records: readonly RecordLine[],
  tokenBudget: number,
  render: (records: readonly RecordLine[]) => string,
): string {
  if (!records.length || tokenBudget <= 0) return "";
  const fits = (start: number): boolean =>
    tokensOf(render(records.slice(start))) <= tokenBudget;
  // Dropping older records only shrinks the rendering: a binary search finds
  // the oldest start that fits.
  let low = 0;
  let high = records.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (fits(middle)) high = middle;
    else low = middle + 1;
  }
  return low < records.length ? render(records.slice(low)) : "";
}

/**
 * Their records, oldest first, so new ones only ever append and the provider's
 * prompt cache survives. Everything since `cutoff` when it fits; otherwise last
 * turn's start (`keepFrom`) while it still fits, else cut back to `trimTo` of
 * the budget so the start holds again for a while. Whole records only, measured
 * as rendered (`ledgerRenderer`); `from` is when the first one shown happened,
 * the next turn's `keepFrom`.
 */
export function renderLedgerRecords(params: {
  readonly sessionsContext: LedgerStreams;
  readonly simTime: number;
  /** The earliest record shown; the reader has usually cut there already. */
  readonly cutoff?: number;
  readonly tokenBudget: number;
  /** Share of the budget to cut back to when the records outgrow it. */
  readonly trimTo: number;
  /** Where last turn's records started. */
  readonly keepFrom?: number;
  /** A `kazusa-deliveries` section, by name. */
  readonly text: (section: string) => string;
  /** Activity rows before this show what happened only (`ledgerRenderer`). */
  readonly wordsFrom?: number;
}): { readonly text: string; readonly from?: number } {
  const { simTime, tokenBudget } = params;
  const records = ledgerRecords(
    params.sessionsContext,
    params.cutoff ?? Number.NEGATIVE_INFINITY,
    simTime,
  );
  if (records.length === 0) return { text: "" };
  const render = ledgerRenderer(params.text, params.wordsFrom);
  const tokens = (from: readonly RecordLine[]): number =>
    estimateTokens({ role: "user", content: render(from), timestamp: simTime });
  // A record that could never fit is skipped, not cut, and hides nothing older.
  const fits = records.filter((record) => tokens([record]) <= tokenBudget);
  const fitsFrom = (start: number, budget = tokenBudget): boolean =>
    tokens(fits.slice(start)) <= budget;
  // The oldest start within a budget; dropping older records only shrinks the
  // rendering, so a binary search finds it.
  const oldestWithin = (budget: number): number => {
    let low = 0;
    let high = fits.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (fitsFrom(middle, budget)) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  let start = 0;
  if (!fitsFrom(0)) {
    const keepFrom = params.keepFrom;
    const kept =
      keepFrom === undefined
        ? -1
        : fits.findIndex((record) => record.timestamp >= keepFrom);
    start =
      kept > 0 && fitsFrom(kept)
        ? kept
        : oldestWithin(tokenBudget * params.trimTo);
    // The newest record alone can be over the trimmed share.
    if (start >= fits.length) start = oldestWithin(tokenBudget);
  }
  const shown = fits.slice(start);
  return {
    text: render(shown),
    ...(shown[0] ? { from: shown[0].timestamp } : {}),
  };
}

/**
 * Read session catalog transcripts for the brain context within the simulation
 * time window.
 */
export async function readSessionStreams(params: {
  agentId: string;
  streams: readonly { sessionKey: string }[];
  storePath?: string;
  pluginId: string;
  now: number;
  cutoff: number;
}): Promise<Record<string, SessionCatalogTranscriptItem[]>> {
  const { agentId, streams, storePath, pluginId, now, cutoff } = params;
  const sessionsContext: Record<string, SessionCatalogTranscriptItem[]> = {};

  for (const { sessionKey } of streams) {
    const messages: SessionCatalogTranscriptItem[] = [];
    // Read again only once the ledger has changed (`ledger-reads.ts`).
    const rows = await readLedgerRows({
      agentId,
      sessionKey,
      storePath,
      pluginId,
      cutoff,
    });
    for (const message of rows) {
      const timestamp = message.timestamp
        ? Date.parse(message.timestamp)
        : Number.NaN;
      if (Number.isNaN(timestamp)) continue;
      if (timestamp > now) continue;
      if (timestamp < cutoff) break;
      messages.push(message);
    }
    sessionsContext[sessionKey] = messages.reverse();
  }
  return sessionsContext;
}
