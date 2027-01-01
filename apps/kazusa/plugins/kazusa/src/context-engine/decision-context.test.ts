import path from "node:path";
import { z } from "zod";
import { describe, expect, it, vi } from "vitest";
import { CONTEXT_ENGINE_CONFIG } from "./config.ts";
import {
  addressesThem,
  assembleDecisionBatch,
  assembleDecisionContext,
  namesOf,
  buildDecisionQuestions,
  parsePerceptionSkill,
  scoresReply,
  quietConversation,
  quietConversationOf,
  textTokens,
  truncateText,
} from "./decision-context.ts";
import { kazusaSkillsDir, readSkillFile } from "./skill-loader.ts";
import type { Stimulus } from "../stimulus.ts";

const NOW = Date.parse("2026-10-24T12:00:00Z");
const message: Stimulus = {
  id: "1",
  sender: "bob",
  sessionKey: "agent:alice:chat:direct:bob",
  timestamp: NOW,
  text: "Help with the exam?",
};

const shippedPerception = () =>
  readSkillFile(path.join(kazusaSkillsDir(), "perception", "SKILL.md"))!
    .document;

function assemble(
  overrides: Partial<Parameters<typeof assembleDecisionContext>[0]> = {},
) {
  return assembleDecisionContext({
    agentId: "alice",
    simTime: NOW,
    brainStatus: "idle",
    incomingBundle: [message],
    pendingQueue: [],
    sessionsContext: {},
    ...overrides,
  });
}

describe("Bounded decision evidence", () => {
  it("preserves all three character sources with independent allowances", () => {
    const config = CONTEXT_ENGINE_CONFIG.parse({
      decisionIdentityMaxTokens: 100,
      decisionSoulMaxTokens: 200,
      decisionMemoryMaxTokens: 150,
    });
    const result = assemble({
      config,
      characterFiles: {
        identity: "Identity ".repeat(3000),
        soul: "Protect Bob ".repeat(3000),
        memory: "Promise ".repeat(3000),
      },
    });
    expect(result).toMatchObject({
      character: {
        identity: expect.stringContaining("Identity"),
        soul: expect.stringContaining("Protect Bob"),
        memory: expect.stringContaining("Promise"),
      },
    });
    const { character } = z
      .object({ character: z.record(z.string(), z.string()) })
      .parse(result);
    for (const [key, limit] of Object.entries({
      identity: 100,
      soul: 200,
      memory: 150,
    })) {
      expect(textTokens(String(character[key]))).toBeLessThanOrEqual(limit);
    }
  });

  it("bounds the entire serialized state with maximum-sized incoming messages and a long queue", () => {
    const result = assemble({
      incomingBundle: Array.from({ length: 16 }, (_, i) => ({
        ...message,
        id: String(i),
        text: "火".repeat(32_000),
      })),
      pendingQueue: Array.from({ length: 1000 }, (_, i) => ({
        ...message,
        id: `queued-${i}`,
        text: "queued ".repeat(4000),
      })),
      characterFiles: {
        identity: "I".repeat(32000),
        soul: "S".repeat(32000),
        memory: "M".repeat(32000),
      },
      wiki: ["article ".repeat(10000)],
    });
    expect(textTokens(JSON.stringify(result))).toBeLessThanOrEqual(
      24_000 - 512,
    );
    expect(result).toMatchObject({ incomingBundle: expect.any(Array) });
  });

  it("keeps unknown activity unknown and exposes current input only while thinking", () => {
    expect(assemble()).toMatchObject({
      currentActivity: null,
      currentAttention: null,
    });
    expect(
      assemble({
        brainStatus: "busy_thinking",
        brainContext: "Responding to Bob about tomorrow's exam",
      }),
    ).toMatchObject({
      currentAttention: "Responding to Bob about tomorrow's exam",
    });
    expect(assemble({ brainContext: "Old thought" })).toMatchObject({
      currentAttention: null,
    });
  });

  it("gives timing evidence: activity progress and where each conversation stands", () => {
    const result = assemble({
      activeTask: {
        id: "task",
        type: "studying",
        description: "Exam revision",
        duration: 120,
        startedAt: new Date(NOW - 90 * 60_000).toISOString(),
        endAt: new Date(NOW + 30 * 60_000).toISOString(),
      },
      chats: [
        {
          sessionKey: "agent:alice:chat:group:club",
          kind: "group",
          title: "Club",
          memberCount: 100,
          lastSpokeAt: NOW - 3 * 60_000,
          unanswered: 4,
          waitingSince: NOW - 2 * 60_000,
        },
        {
          sessionKey: "agent:alice:chat:direct:bob",
          kind: "direct",
          title: null,
          memberCount: 2,
          lastSpokeAt: null,
          unanswered: 1,
          waitingSince: NOW,
        },
      ],
    });
    expect(result).toMatchObject({
      currentActivity: { elapsedMinutes: 90, remainingMinutes: 30 },
      conversations: [
        {
          channel: "chat:group:club",
          kind: "group",
          title: "Club",
          members: 100,
          youLastSpokeMinutesAgo: 3,
          unansweredMessages: 4,
          waitingMinutes: 2,
        },
        {
          channel: "chat:direct:bob",
          kind: "direct",
          title: null,
          members: 2,
          youLastSpokeMinutesAgo: null,
          unansweredMessages: 1,
          waitingMinutes: 0,
        },
      ],
    });
  });

  it("says how many others in a conversation are about to reply", () => {
    const chat = {
      kind: "huddle" as const,
      title: null,
      memberCount: 5,
      lastSpokeAt: null,
      unanswered: 1,
      waitingSince: NOW,
    };
    const result = assemble({
      othersReplying: { "agent:alice:chat:huddle:office": 2 },
      chats: [
        { ...chat, sessionKey: "agent:alice:chat:huddle:office" },
        { ...chat, sessionKey: "agent:alice:chat:huddle:hall" },
      ],
    }) as { conversations: Record<string, unknown>[] };
    expect(result.conversations[0]).toMatchObject({ othersAboutToReply: 2 });
    expect(result.conversations[1]).not.toHaveProperty("othersAboutToReply");
  });

  it("says how often the character has replied in a conversation lately", () => {
    const chat = {
      kind: "huddle" as const,
      title: null,
      memberCount: 5,
      lastSpokeAt: null,
      unanswered: 1,
      waitingSince: NOW,
    };
    const result = assemble({
      ownReplies: { "agent:alice:chat:huddle:office": 4 },
      chats: [
        { ...chat, sessionKey: "agent:alice:chat:huddle:office" },
        { ...chat, sessionKey: "agent:alice:chat:huddle:hall" },
      ],
    }) as { conversations: Record<string, unknown>[] };
    expect(result.conversations[0]).toMatchObject({ youReplied: 4 });
    expect(result.conversations[1]).not.toHaveProperty("youReplied");
  });

  it("says which lines are meant for them, and how often the sender has tried", () => {
    const office = {
      sessionKey: "agent:kazusa:chat:group:office",
      kind: "group" as const,
      title: "Office",
      memberCount: 6,
      lastSpokeAt: null,
      unanswered: 4,
      waitingSince: NOW - 60_000,
      unansweredBy: { "guest:discord-1": 3, reisa: 1 },
    };
    const line = (id: string, sender: string, text: string): Stimulus => ({
      id,
      sender,
      sessionKey: office.sessionKey,
      timestamp: NOW,
      text,
    });
    const result = assemble({
      agentId: "kazusa",
      names: namesOf("kazusa", {
        name: "Kazusa Kyouyama",
        aliases: ["Cath Palug"],
      }),
      chats: [office],
      incomingBundle: [
        line("1", "guest:discord-1", "hello kazusa"),
        line("2", "guest:discord-1", "Hiiiiiiii"),
        line("3", "reisa", "Anyone up for cake?"),
      ],
    });
    expect(result).toMatchObject({
      incomingBundle: [
        { addressesYou: true, linesFromThemSinceYouSpoke: 3 },
        { addressesYou: false, linesFromThemSinceYouSpoke: 3 },
        { addressesYou: false, linesFromThemSinceYouSpoke: 1 },
      ],
    });
    // A chat without facts (a check-in, a sighting) says neither.
    expect(JSON.stringify(assemble())).not.toContain("addressesYou");
  });

  it("addresses a group member by their short name instead of a shared family name", () => {
    const group = { kind: "group" as const, memberCount: 4 };
    const names = namesOf("midori-saiba", {
      name: "Saiba Midori",
      shortName: "Midori",
      aliases: ["Green"],
    });
    expect(addressesThem("Hey Midori, are you coming?", group, names)).toBe(
      true,
    );
    expect(addressesThem("Hey Saiba, are you coming?", group, names)).toBe(
      false,
    );
    expect(addressesThem("Saiba Midori, over here!", group, names)).toBe(true);
    expect(addressesThem("@Green", group, names)).toBe(true);
  });

  it("tells a line meant for someone by name, mention or a chat of two", () => {
    const names = namesOf("anna-niki", {
      name: "Anna Niki",
      aliases: ["杏奈"],
    });
    expect(names).toEqual(["anna-niki", "Anna Niki", "杏奈", "Anna"]);
    const group = { kind: "group" as const, memberCount: 5 };
    const to = (text: string) => addressesThem(text, group, names);
    expect(to("ANNA, come here")).toBe(true);
    expect(to("@Anna Niki what's up")).toBe(true);
    expect(to("@anna-niki hi")).toBe(true);
    expect(to("ねえ杏奈さん")).toBe(true);
    // Whole words only: another name that starts the same is not hers.
    expect(to("Annabelle is late")).toBe(false);
    expect(to("@anna-nikita hi")).toBe(false);
    expect(to("Who has the keys?")).toBe(false);
    expect(
      addressesThem(
        "Who has the keys?",
        { kind: "direct", memberCount: 2 },
        names,
      ),
    ).toBe(true);
    expect(
      addressesThem(
        "Who has the keys?",
        { kind: "huddle", memberCount: 2 },
        names,
      ),
    ).toBe(true);
  });

  it("shows what the character is still in the middle of saying", () => {
    expect(assemble()).toMatchObject({ currentSpeech: null });
    expect(
      assemble({
        brainStatus: "busy_thinking",
        currentSpeech: {
          sessionKey: "agent:alice:chat:direct:bob",
          medium: "typing",
          state: "composing",
          said: ["Wait..."],
          unsaid: ["I told you not to go there!"],
        },
      }),
    ).toMatchObject({
      currentSpeech: {
        chat: "chat:direct:bob",
        medium: "typing",
        state: "composing",
        said: ["Wait..."],
        unsaid: ["I told you not to go there!"],
      },
    });
  });

  it("keeps overdue timing and drops opaque stimulus IDs from model evidence", () => {
    const result = assemble({
      activeTask: {
        id: "task-id",
        type: "studying",
        description: "Physics",
        duration: 60,
        startedAt: new Date(NOW - 3_600_000).toISOString(),
        endAt: new Date(NOW - 120_000).toISOString(),
      },
    });
    expect(result).toMatchObject({
      currentActivity: { remainingMinutes: -2 },
      incomingBundle: [{ sender: "bob", text: message.text }],
    });
    expect(JSON.stringify(result)).not.toContain('"id":"1"');
    expect(JSON.stringify(result)).not.toContain("task-id");
  });

  it("does not duplicate a source message already included in incoming evidence", () => {
    const result = assemble({
      sessionsContext: {
        [message.sessionKey]: [
          {
            type: "userMessage",
            text: message.text,
            timestamp: new Date(NOW).toISOString(),
            sender: {
              identity: {
                id: "bob",
                type: "observation",
                pluginId: "kazusa",
                accountId: null,
                senderKind: "bot",
              },
              label: "Bob",
            },
          },
        ],
      },
    });
    expect(result).toMatchObject({ recentChannelContext: [] });
  });

  it("counts clipping markers and handles tiny and non-Latin budgets", () => {
    for (const budget of [0, 1, 10, 100, 1000]) {
      for (const text of ["A".repeat(10000), "🙂日本語".repeat(1000)]) {
        const clipped = truncateText(text, budget);
        expect(textTokens(clipped)).toBeLessThanOrEqual(budget);
        expect(clipped.isWellFormed()).toBe(true);
      }
    }
  });

  it("parses the shipped perception rubric", async () => {
    const { readFile } = await import("node:fs/promises");
    const rubric = parsePerceptionSkill(
      await readFile(
        new URL(
          "../../../../shared/skills/perception/SKILL.md",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    expect(Object.keys(buildDecisionQuestions("idle", rubric))).toEqual([
      "wake_decision",
      "response_latency",
    ]);
    expect(Object.keys(buildDecisionQuestions("idle", rubric, true))).toEqual([
      "wake_decision",
    ]);
    expect(rubric.instructions).toContain("currentSpeech.unsaid is a plan");
    // The facts the code adds are the ones the rubric names.
    expect(rubric.instructions).toContain("addressesYou");
    expect(rubric.instructions).toContain("linesFromThemSinceYouSpoke");
    expect(assemble({ queuedReview: true })).toMatchObject({
      queuedReview: true,
    });
    // Silence is asked first: it is the default.
    expect(Object.keys(rubric.questions.wake_decision.criteria)).toEqual([
      "IGNORE",
      "WAKE",
      "DEFER",
    ]);
    expect(Object.keys(rubric.questions.attention_allocation.criteria)).toEqual(
      ["IGNORE", "STEER", "QUEUE_NEXT", "DEFER"],
    );
    // About to speak while someone else has the floor: only the floor.
    expect(
      buildDecisionQuestions("busy_thinking", rubric, false, {
        sessionKey: "agent:alice:chat:huddle:club",
        medium: "speaking",
        floor: { speaking: ["bob"], waiting: 0 },
      }),
    ).toEqual({
      floor: {
        type: "choice",
        instructions: expect.stringContaining("How badly do they want in?"),
        criteria: {
          CUT_IN: expect.any(String),
          NEXT: expect.any(String),
          WAIT: expect.any(String),
        },
      },
    });
  });

  it("asks everyone in a conversation in person whether they still follow it, a pair too", async () => {
    const { readFile } = await import("node:fs/promises");
    const rubric = await readFile(
      new URL("../../../../shared/skills/perception/SKILL.md", import.meta.url),
      "utf8",
    );
    const line: Stimulus = {
      id: "lunch-1",
      sender: "bob",
      sessionKey: "agent:alice:chat:huddle:lunch",
      timestamp: NOW,
      text: "Anyway, the vending machine ate my coins again.",
    };
    const lunch = {
      sessionKey: "agent:alice:chat:huddle:lunch",
      kind: "huddle" as const,
      title: "Talking at the cafeteria",
      memberCount: 5,
      lastSpokeAt: NOW - 12 * 60_000,
      unanswered: 9,
      waitingSince: NOW - 11 * 60_000,
    };
    const batch = (
      overrides: Partial<Parameters<typeof assembleDecisionBatch>[0]> = {},
    ) =>
      assembleDecisionBatch({
        agentId: "alice",
        simTime: NOW,
        brainStatus: "idle",
        incomingBundle: [line],
        pendingQueue: [],
        sessionsContext: {},
        chats: [lunch],
        rubric,
        ...overrides,
      });
    const asked = batch();
    expect(asked.questions.still_following).toMatchObject({
      type: "choice",
      instructions: expect.stringContaining("Are they still following it?"),
      criteria: {
        FOLLOWING: expect.any(String),
        TUNED_OUT: expect.any(String),
      },
    });
    expect(asked.state).toMatchObject({
      quietIn: { conversation: "chat:huddle:lunch", quietMinutes: 12 },
    });
    expect(quietConversationOf(asked)).toBe("chat:huddle:lunch");
    // Never spoke there: counted from the first line they heard.
    expect(
      batch({ chats: [{ ...lunch, lastSpokeAt: null }] }).state,
    ).toMatchObject({ quietIn: { quietMinutes: 11 } });
    // Before 1970, sim time is negative.
    const longAgo = Date.parse("1200-05-20T12:00Z");
    expect(
      quietConversation(
        [{ ...lunch, lastSpokeAt: null, joinedAt: longAgo - 5 * 60_000 }],
        [{ ...message, sessionKey: lunch.sessionKey }],
        longAgo,
      ),
    ).toMatchObject({ quietMinutes: 5 });

    // No timer decides: just after their own line, and in a pair, too, with
    // how long they have been quiet and in it.
    expect(
      batch({
        chats: [
          {
            ...lunch,
            memberCount: 2,
            lastSpokeAt: NOW - 60_000,
            joinedAt: NOW - 50 * 60_000,
          },
        ],
      }).state,
    ).toMatchObject({ quietIn: { quietMinutes: 1, minutesIn: 50 } });

    const notAsked = [
      // A group text isn't a conversation in person.
      batch({ chats: [{ ...lunch, kind: "group" }] }),
      // Nothing of it in what they are hearing now.
      batch({ incomingBundle: [message] }),
      // About to speak, not hearing.
      batch({
        speech: {
          sessionKey: lunch.sessionKey,
          medium: "speaking",
          floor: { speaking: ["bob"], waiting: 0 },
        },
      }),
      // Thinking: maybe answering that very conversation, or waiting to speak.
      batch({ brainStatus: "busy_thinking" }),
    ];
    for (const result of notAsked) {
      expect(result.questions.still_following).toBeUndefined();
      expect(result.state).not.toHaveProperty("quietIn");
      expect(quietConversationOf(result)).toBeUndefined();
    }
    // A world's older rubric without the question never asks.
    const older = parsePerceptionSkill(rubric);
    const { still_following: _following, ...questions } = older.questions;
    expect(
      batch({ rubric: { ...older, questions } }).questions.still_following,
    ).toBeUndefined();
  });

  it("scores a private text by itself, and shows the other chats on the phone", async () => {
    const { readFile } = await import("node:fs/promises");
    const shipped = parsePerceptionSkill(
      await readFile(
        new URL(
          "../../../../shared/skills/perception/SKILL.md",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const one = (...choices: string[]) => ({
      description: `Which of ${choices.join(", ")}?`,
      criteria: Object.fromEntries(choices.map((choice) => [choice, "It is."])),
    });
    const scoring = parsePerceptionSkill({
      frontmatter: {
        rubric: {
          ...shipped,
          reply: {
            questions: {
              need: one("NOTHING", "TALK", "ASK", "STUCK"),
              pull: one("NONE", "SOME", "FRIEND", "COMPELS"),
              free: one("NO", "PEEK", "YES"),
              spark: one("NO", "SOME", "STRONG"),
              left: one("NOTHING", "TALK", "ASK", "STUCK"),
            },
            group: {
              need: one("NOTHING", "TALK", "ASK", "STUCK"),
              duty: one("NO", "YES"),
            },
            habits: { alice: "FLOODS" },
          },
        },
      },
    } as unknown as Parameters<typeof parsePerceptionSkill>[0]);
    const { sessionKey } = message;
    const open = (key: string, other: string, minutes: number) => ({
      sessionKey: key,
      with: other,
      messages: 12,
      bothWrote: true,
      lastFromThem: true,
      lastAt: NOW - minutes * 60_000,
      newest: "lol",
    });
    const base = {
      agentId: "alice",
      simTime: NOW,
      brainStatus: "idle" as const,
      incomingBundle: [message],
      pendingQueue: [],
      sessionsContext: {},
      rubric: scoring,
      phone: [
        open(sessionKey, "bob", 0),
        open("agent:alice:chat:direct:carol", "carol", 4),
        open("agent:alice:chat:direct:dave", "dave", 30),
      ],
    };
    const batch = assembleDecisionBatch(base);
    expect(Object.keys(batch.questions)).toEqual([
      "need",
      "pull",
      "free",
      "spark",
    ]);
    expect(batch.reply).toMatchObject({
      about: "text",
      habit: "FLOODS",
      counts: {
        texts: 12,
        live: 1,
        ago: null,
        minutesLeft: null,
        asleep: false,
        player: false,
        outsider: false,
      },
    });
    expect(batch.state).toMatchObject({
      phone: {
        openChats: [
          { with: "bob", thisIsTheChatWithTheNewText: true, textsSoFar: 12 },
          { with: "carol", minutesSinceLastText: 4 },
          { with: "dave" },
        ],
      },
    });
    const silence = {
      ...message,
      silence: { messageId: "m1", looks: 0, since: NOW },
    };
    expect(
      Object.keys(
        assembleDecisionBatch({ ...base, incomingBundle: [silence] }).questions,
      ),
    ).toEqual(["left", "pull", "free"]);

    const request = {
      brainStatus: "idle" as const,
      incomingBundle: [message],
      pendingQueue: [],
    };
    const group = { ...message, sessionKey: "agent:alice:chat:group:club" };
    expect(scoresReply({ ...request, incomingBundle: [group] })).toBe(true);
    const lines = assembleDecisionBatch({
      ...base,
      incomingBundle: [{ ...group, text: "Alice, are you there?" }],
      names: ["alice"],
      traffic: { lines: 9, mine: 1 },
    });
    expect(Object.keys(lines.questions)).toEqual([
      "need",
      "pull",
      "free",
      "spark",
      "duty",
    ]);
    expect(lines.reply?.counts).toMatchObject({
      texts: 9,
      group: { named: true, mine: 1 },
    });
    // A visitor is no player, and counts for the line that names them.
    const visiting = (...texts: [sender: string, text: string][]) =>
      assembleDecisionBatch({
        ...base,
        incomingBundle: texts.map(([sender, text]) => ({
          ...group,
          sender,
          text,
        })),
        names: ["alice"],
      }).reply?.counts;
    const guest = "guest:discord-1";
    expect(visiting([guest, "alice, hi"])).toMatchObject({
      player: false,
      outsider: true,
    });
    expect(visiting([guest, "hello all"])).toMatchObject({ outsider: true });
    // Two characters are alone in a group only without guests.
    const pair = (sender: string) =>
      assembleDecisionBatch({
        ...base,
        incomingBundle: [{ ...group, sender, text: "hello all" }],
        names: ["alice"],
        chats: [
          {
            sessionKey: group.sessionKey,
            kind: "group",
            title: "Club",
            memberCount: 2,
            lastSpokeAt: null,
            joinedAt: null,
            unanswered: 1,
            waitingSince: null,
            unansweredBy: {},
          },
        ],
      }).reply?.counts.group?.named;
    expect(pair(guest)).toBe(false);
    expect(pair("bob")).toBe(true);
    expect(visiting([guest, "hi"], ["bob", "alice?"])).toMatchObject({
      outsider: false,
    });
    expect(scoresReply(request)).toBe(true);
    expect(scoresReply({ ...request, brainStatus: "busy_thinking" })).toBe(
      false,
    );
    expect(
      scoresReply({
        ...request,
        incomingBundle: [
          message,
          { ...message, sessionKey: "agent:alice:chat:group:club" },
        ],
      }),
    ).toBe(false);
  });

  it("scores texts by Kazusa's own rubric when a world's has no usable part for it", () => {
    const shipped = shippedPerception();
    const { reply } = parsePerceptionSkill(shipped);
    const { reply: _reply, ...older } = shipped.frontmatter?.rubric as Record<
      string,
      unknown
    >;
    for (const written of [undefined, null, { questions: {} }, "off"]) {
      const world = {
        body: "",
        frontmatter: {
          rubric: { ...older, instructions: "Judge.", reply: written },
        },
      };
      expect(parsePerceptionSkill(world, shipped)).toMatchObject({
        instructions: "Judge.",
        reply,
      });
      expect(() => parsePerceptionSkill(world)).toThrow("no usable reply part");
    }
  });

  it("keeps what an older world's own rubric says about texts, and takes the rest from Kazusa's", () => {
    const shipped = shippedPerception();
    const { reply } = parsePerceptionSkill(shipped);
    const { reply: _reply, ...rest } = shipped.frontmatter?.rubric as Record<
      string,
      unknown
    >;
    const unreadable = vi.fn();
    const parsed = (written: unknown) =>
      parsePerceptionSkill(
        { body: "", frontmatter: { rubric: { ...rest, reply: written } } },
        shipped,
        unreadable,
      ).reply;
    const { group: _group, ...before } = reply;
    const own = {
      ...before,
      habits: { alice: "FLOODS" },
      weights: { talk: 2, busyRests: 1 },
    };
    expect(parsed(own)).toEqual({
      ...reply,
      habits: { alice: "FLOODS" },
      weights: { ...reply.weights, talk: 2 },
    });
    expect(parsed({ habits: { alice: "SLOW" } })).toEqual({
      ...reply,
      habits: { alice: "SLOW" },
    });
    expect(parsed(undefined)).toEqual(reply);
    expect(parsed({ questions: {} })).toEqual(reply);
    // One question of its own, one level of another, one weight.
    const { need, pull } = reply.questions;
    expect(
      parsed({
        questions: {
          need: { ...need, description: "Mine?" },
          pull: { criteria: { SOME: "A bit." } },
        },
        weights: { bar: 9 },
      }),
    ).toEqual({
      ...reply,
      questions: {
        ...reply.questions,
        need: { ...need, description: "Mine?" },
        pull: { ...pull, criteria: { ...pull.criteria, SOME: "A bit." } },
      },
      weights: { ...reply.weights, bar: 9 },
    });
    expect(unreadable).not.toHaveBeenCalled();
    expect(parsed({ questions: { need: "off" } })).toEqual(reply);
    expect(unreadable).toHaveBeenCalledOnce();
  });

  it("shows who has the floor, and refuses to judge speech without a rubric for it", () => {
    expect(
      assemble({
        brainStatus: "busy_thinking",
        incomingBundle: [],
        speech: {
          sessionKey: "agent:alice:chat:huddle:club",
          medium: "speaking",
          floor: { speaking: ["bob"], turn: "bob", waiting: 1 },
        },
      }),
    ).toMatchObject({
      speech: {
        conversation: expect.stringContaining("huddle"),
        floor: {
          speakingNow: ["bob"],
          whoseTurn: "bob",
          othersWaitingToSpeak: 1,
        },
      },
    });
    expect(assemble()).toMatchObject({ speech: null });
    const older = parsePerceptionSkill(
      `---
rubric:
  instructions: Judge.
  questions:
    wake_decision:
      criteria: { WAKE: Now. }
    attention_allocation:
      criteria: { STEER: Now. }
    response_latency:
      criteria:
        - { minutes: 0, description: Now. }
        - { minutes: 5, description: Soon. }
---
`,
      shippedPerception(),
    );
    expect(() =>
      buildDecisionQuestions("busy_thinking", older, false, {
        sessionKey: "agent:alice:chat:huddle:club",
        medium: "speaking",
        floor: { speaking: ["bob"], waiting: 0 },
      }),
    ).toThrow("no floor question");
  });

  it("parses prompt instructions and criteria dynamically from perception skill YAML frontmatter", () => {
    const rawMarkdown = `---
name: perception
description: "Classifier prompt"
rubric:
  instructions: |
    Judge attention strictly from this character's identity and values.
    Do not optimize for a helpful assistant.
  questions:
    wake_decision:
      description: "Should the character start a new thought or turn?"
      criteria:
        WAKE: "Devote a new thought to the evidence."
        IGNORE: "Continue current activity."
    attention_allocation:
      description: "How should the character allocate attention while actively thinking?"
      criteria:
        STEER: "Interrupt current thought immediately."
        QUEUE_NEXT: "Attend after current thought finishes."
        IGNORE: "Discard this evidence."
    response_latency:
      description: "How soon would they reply?"
      criteria:
        - minutes: 0
          description: "Now."
        - minutes: 30
          description: "Later."
---

# Perception Attention Gate Rubrics
`;

    const rubric = parsePerceptionSkill(rawMarkdown, shippedPerception());
    expect(rubric.instructions).toContain("Judge attention strictly");
    expect(rubric.questions.wake_decision.description).toContain(
      "Should the character start a new thought",
    );
    expect(rubric.questions.wake_decision.criteria).toEqual({
      WAKE: "Devote a new thought to the evidence.",
      IGNORE: "Continue current activity.",
    });
    expect(rubric.questions.attention_allocation.description).toContain(
      "allocate attention while actively thinking",
    );
    expect(rubric.questions.attention_allocation.criteria).toEqual({
      STEER: "Interrupt current thought immediately.",
      QUEUE_NEXT: "Attend after current thought finishes.",
      IGNORE: "Discard this evidence.",
    });

    const idleQuestions = buildDecisionQuestions("idle", rubric);
    expect(idleQuestions).toHaveProperty("wake_decision");
    expect(idleQuestions.wake_decision).toMatchObject({
      type: "choice",
      instructions: expect.stringContaining("Judge attention strictly"),
      criteria: {
        WAKE: "Devote a new thought to the evidence.",
        IGNORE: "Continue current activity.",
      },
    });

    expect(idleQuestions.response_latency).toEqual({
      type: "score",
      instructions: expect.stringContaining("How soon would they reply?"),
      criteria: [
        { minutes: 0, description: "Now." },
        { minutes: 30, description: "Later." },
      ],
    });

    const busyQuestions = buildDecisionQuestions("busy_thinking", rubric);
    expect(busyQuestions).not.toHaveProperty("response_latency");
    expect(busyQuestions).toHaveProperty("attention_allocation");
    expect(busyQuestions.attention_allocation).toMatchObject({
      type: "choice",
      instructions: expect.stringContaining("Judge attention strictly"),
      criteria: {
        STEER: "Interrupt current thought immediately.",
        QUEUE_NEXT: "Attend after current thought finishes.",
        IGNORE: "Discard this evidence.",
      },
    });

    const batch = assembleDecisionBatch({
      agentId: "alice",
      simTime: NOW,
      brainStatus: "busy_thinking",
      incomingBundle: [message],
      pendingQueue: [],
      sessionsContext: {},
      rubric,
    });
    expect(batch.state).toBeDefined();
    expect(batch.questions).toHaveProperty("attention_allocation");
  });

  it("throws Zod validation error when perception skill is missing rubric or required fields", () => {
    expect(() => parsePerceptionSkill("# Incomplete")).toThrow();
    expect(() =>
      parsePerceptionSkill(`---
name: perception
rubric:
  instructions: "Test"
  questions: {}
---
`),
    ).toThrow();
  });
});
