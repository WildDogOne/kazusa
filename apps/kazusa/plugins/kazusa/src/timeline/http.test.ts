import { beforeEach, describe, expect, it, vi } from "vitest";
import { JournalEventSchema } from "@kazusa/client";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import {
  readSessionTranscriptCatalogPage,
  readVisibleSessionTranscriptMessageEntries,
} from "openclaw/plugin-sdk/session-transcript-runtime";
import { registerTimelineHttp } from "./http.ts";
import {
  openMessageDatabase,
  type LogWindow,
} from "../messaging/message-database.ts";
import type { Clock } from "../clock/clock.ts";
import {
  recordLedgerRows,
  resetLedgerJournal,
  withJournalSeq,
} from "../realtime.ts";

beforeEach(resetLedgerJournal);

vi.mock("openclaw/plugin-sdk/session-transcript-runtime", () => ({
  readSessionTranscriptCatalogPage: vi.fn(),
  readVisibleSessionTranscriptMessageEntries: vi.fn(),
}));

const mockReadSessionTranscript = vi.mocked(readSessionTranscriptCatalogPage);

/*
 * Ledger streams are read as raw message entries (which keep `__openclaw`).
 * Fixtures are written once in catalog shape, with the raw message under
 * `raw`, and served through both readers.
 */
vi.mocked(readVisibleSessionTranscriptMessageEntries).mockImplementation(
  async (opts) => {
    const page = (await mockReadSessionTranscript({
      ...opts,
      limit: 200,
      pluginId: "kazusa",
      sourceDomain: "kazusa",
    })) as {
      items: Array<{
        id?: string;
        text?: string;
        timestamp?: string;
        raw?: { __openclaw?: { kazusa?: unknown } };
      }>;
    };
    return page.items.map((item, seq) => ({
      entryId: item.id ?? String(seq),
      seq,
      role: "assistant",
      message: {
        role: "assistant",
        content: [{ type: "text", text: item.text ?? "" }],
        timestamp: item.timestamp ? Date.parse(item.timestamp) : undefined,
        __openclaw: item.raw?.__openclaw,
      },
    }));
  },
);

function createMockClock(): Clock {
  return {
    init: vi.fn().mockResolvedValue(undefined),
    time: () => 1_000_000,
    now: () => ({ simTime: 1_000_000, speed: 1, updatedAt: Date.now() }),
    setSpeed: vi.fn(),
    advance: vi.fn(),
    onClockChange: vi.fn().mockReturnValue(() => {}),
  } as unknown as Clock;
}

describe("registerTimelineHttp", () => {
  it("registers GET /kazusa/timeline and serves journal events from session transcripts", async () => {
    const routes: Record<
      string,
      (req: unknown, res: unknown) => Promise<boolean>
    > = {};

    const api = {
      id: "kazusa",
      pluginConfig: { user: { id: "user:sensei", name: "Sensei" } },
      config: {
        gateway: { auth: { token: "test-service-token" } },
        agents: {
          list: [{ id: "alice" }],
        },
        session: { store: "/tmp/sessions" },
      },
      runtime: {
        agent: {
          session: {
            resolveStorePath: vi.fn(() => "/tmp/sessions/store"),
            createSessionEntryListReader: vi.fn(async () => async () => ({
              entries: [
                {
                  sessionKey: "agent:alice:tasks",
                  entry: { sessionId: "s-tasks" },
                },
                {
                  sessionKey: "agent:alice:chat:direct:user:sensei",
                  entry: { sessionId: "s-sensei" },
                },
              ],
            })),
          },
        },
      },
      registerHttpRoute: vi.fn((opts) => {
        routes[opts.path] = opts.handler;
      }),
    } as unknown as OpenClawPluginApi;
    Object.assign(api, {
      runtime: { ...api.runtime, config: { current: () => api.config } },
    });

    const clock = createMockClock();
    const windows: unknown[] = [];
    registerTimelineHttp(api, {
      clock,
      // As the message store does: what `without` names is left out.
      messages: async (window) => {
        windows.push(window);
        const all = [
          {
            id: "canonical-1",
            sequence: 7,
            sender: "alice",
            senderName: "Alice",
            chatId: "direct:abc",
            audience: ["alice", "bob", "user:sensei"],
            params: { text: "Hello Sensei!", requestId: "r", title: null },
            timestamp: 1_000_300,
            copies: [],
          },
        ];
        return all.filter(
          (m) =>
            ![m.sender, ...m.audience].some((id) =>
              window.without?.includes(id),
            ),
        );
      },
    });

    expect(api.registerHttpRoute).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/kazusa/timeline", match: "exact" }),
    );

    // Mock transcript items for the sessions
    mockReadSessionTranscript.mockImplementation(async (opts) => {
      if (opts.sessionKey === "agent:alice:tasks") {
        return {
          items: [
            {
              id: "msg-1",
              timestamp: new Date(1_000_100).toISOString(),
              text: 'Started study task: "Reading". Scheduled to conclude at 2026-10-21T08:20:00.000Z (20 minutes).\n\n> *Focusing deeply.*',
              raw: {
                __openclaw: {
                  kazusa: {
                    kind: "task.started",
                    payload: {
                      taskId: "alice:task-1",
                      type: "study",
                      description: "Reading",
                      duration: 20,
                      endAt: 1_001_300,
                      monologue: "Focusing deeply.",
                    },
                  },
                },
              },
            },
            {
              id: "msg-2",
              timestamp: new Date(1_000_200).toISOString(),
              text: "Delayed current task by 10 minutes. New completion time: 2026-10-21T08:30:00.000Z. Reason: Taking more notes.\n\n> *Need to write this down.*",
              raw: {
                __openclaw: {
                  kazusa: {
                    kind: "task.delayed",
                    payload: {
                      taskId: "alice:task-1",
                      endAt: 1_001_900,
                      reason: "Taking more notes",
                      monologue: "Need to write this down.",
                    },
                  },
                },
              },
            },
          ],
        } as never;
      }
      return { items: [] };
    });

    let resStatus = 0;
    let resJson: string | undefined;
    const res = {
      writeHead: (s: number) => {
        resStatus = s;
      },
      setHeader: vi.fn(),
      end: (data?: string) => {
        resJson = data;
      },
    };

    await routes["/kazusa/timeline"]?.(
      {
        method: "GET",
        headers: { authorization: "Bearer test-service-token" },
        url: "/kazusa/timeline",
      },
      res,
    );

    expect(resStatus).toBe(200);
    const parsed = JSON.parse(resJson ?? "{}");
    expect(parsed.events).toBeDefined();
    expect(parsed.events.length).toBe(3);

    // Newest-first order check
    expect(parsed.events[0].kind).toBe("message.sent");
    // One canonical row per message, addressed so a client can open its chat.
    expect(parsed.events[0]).toMatchObject({
      chatId: "direct:abc",
      actors: ["alice", "bob", "user:sensei"],
      payload: {
        messageId: "canonical-1",
        sequence: 7,
        senderId: "alice",
        preview: "Hello Sensei!",
      },
    });
    expect(parsed.events[1].kind).toBe("task.delayed");
    expect(parsed.events[2].kind).toBe("task.started");

    // Monotonic sequence numbers descending
    expect(parsed.events[0].seq).toBeGreaterThan(parsed.events[1].seq);
    expect(parsed.events[1].seq).toBeGreaterThan(parsed.events[2].seq);

    // Payloads come from structured metadata, never ledger text
    expect(parsed.events[1].payload.endAt).toBe(1_001_900);
    expect(parsed.events[1].payload.reason).toBe("Taking more notes");
    expect(parsed.events[1].payload.monologue).toBe("Need to write this down.");

    // Someone only watching is shown nothing a person said or was told: it is
    // left out of the window read, and of the page.
    await routes["/kazusa/timeline"]?.(
      {
        method: "GET",
        headers: {
          authorization: "Bearer test-service-token",
          "x-kazusa-role": "visitor",
        },
        url: "/kazusa/timeline",
      },
      res,
    );
    expect(resStatus).toBe(200);
    expect(windows.at(-1)).toMatchObject({ without: ["user:sensei"] });
    expect(windows[0]).not.toHaveProperty("without");
    expect(
      (
        JSON.parse(resJson ?? "{}") as { events: { kind: string }[] }
      ).events.map((event) => event.kind),
    ).toEqual(["task.delayed", "task.started"]);
  });

  it("filters events by kind and timestamp correctly", async () => {
    const routes: Record<
      string,
      (req: unknown, res: unknown) => Promise<boolean>
    > = {};

    const api = {
      id: "kazusa",
      config: {
        gateway: { auth: { token: "test-service-token" } },
        agents: { list: [{ id: "alice" }] },
        session: { store: "/tmp/sessions" },
      },
      runtime: {
        agent: {
          session: {
            resolveStorePath: vi.fn(() => "/tmp/sessions/store"),
            createSessionEntryListReader: vi.fn(async () => async () => ({
              entries: [
                {
                  sessionKey: "agent:alice:tasks",
                  entry: { sessionId: "s-tasks" },
                },
              ],
            })),
          },
        },
      },
      registerHttpRoute: vi.fn((opts) => {
        routes[opts.path] = opts.handler;
      }),
    } as unknown as OpenClawPluginApi;
    Object.assign(api, {
      runtime: { ...api.runtime, config: { current: () => api.config } },
    });

    registerTimelineHttp(api, { clock: createMockClock() });

    mockReadSessionTranscript.mockResolvedValue({
      items: [
        {
          id: "msg-1",
          timestamp: new Date(100).toISOString(),
          raw: {
            __openclaw: {
              kazusa: {
                kind: "task.started",
                payload: { taskId: "t1" },
              },
            },
          },
        },
        {
          id: "msg-2",
          timestamp: new Date(200).toISOString(),
          raw: {
            __openclaw: {
              kazusa: {
                kind: "task.delayed",
                payload: { taskId: "t2" },
              },
            },
          },
        },
        {
          id: "msg-3",
          timestamp: new Date(300).toISOString(),
          raw: {
            __openclaw: {
              kazusa: {
                kind: "task.started",
                payload: { taskId: "t3" },
              },
            },
          },
        },
      ],
    } as never);

    let resJson: string | undefined;
    const res = {
      writeHead: vi.fn(),
      setHeader: vi.fn(),
      end: (data?: string) => {
        resJson = data;
      },
    };

    // Filter by kinds=task.started and before=250
    await routes["/kazusa/timeline"]?.(
      {
        method: "GET",
        headers: { authorization: "Bearer test-service-token" },
        url: "/kazusa/timeline?kinds=task.started&before=250",
      },
      res,
    );

    const parsed = JSON.parse(resJson ?? "{}");
    expect(parsed.events.length).toBe(1);
    expect(parsed.events[0].payload.taskId).toBe("t1");

    // A page is cut by the whole history's order, without a row listed twice.
    const row = (simTime: number, taskId: string) => ({
      simTime,
      kind: "task.started" as const,
      payload: { taskId },
    });
    recordLedgerRows("alice", [
      row(500, "t5"),
      row(400, "t4"),
      row(400, "t4b"),
      row(500, "t5"),
    ]);
    const page = async (query: string) => {
      await routes["/kazusa/timeline"]?.(
        {
          method: "GET",
          headers: { authorization: "Bearer test-service-token" },
          url: `/kazusa/timeline?${query}`,
        },
        res,
      );
      return JSON.parse(resJson ?? "{}");
    };
    const newest = await page("limit=2");
    const whole = await page("limit=50");
    expect(whole.events).toHaveLength(6);
    expect(newest.events).toEqual(whole.events.slice(0, 2));
    expect(newest).toMatchObject({ hasMore: true, nextCursor: 400 });
    expect(whole.hasMore).toBe(false);
  });

  it("pages through messages to the oldest, reading only a window each time", async () => {
    const routes: Record<
      string,
      (req: unknown, res: unknown) => Promise<boolean>
    > = {};
    const api = {
      id: "kazusa",
      config: {
        gateway: { auth: { token: "test-service-token" } },
        agents: { list: [{ id: "alice" }, { id: "bob" }] },
        session: { store: "/tmp/sessions" },
      },
      runtime: {
        agent: {
          session: {
            resolveStorePath: vi.fn(() => "/tmp/sessions/store"),
            createSessionEntryListReader: vi.fn(async () => async () => ({
              entries: [],
            })),
          },
        },
      },
      registerHttpRoute: vi.fn((opts) => {
        routes[opts.path] = opts.handler;
      }),
    } as unknown as OpenClawPluginApi;
    Object.assign(api, {
      runtime: { ...api.runtime, config: { current: () => api.config } },
    });
    // The real database, so the route gets the window it asks for.
    const store = openMessageDatabase({ path: ":memory:" });
    for (let sequence = 1; sequence <= 25; sequence++)
      await store.register(`m${sequence}`, {
        id: `m${sequence}`,
        sequence,
        sender: "alice",
        senderName: "Alice",
        chatId: "direct:ab",
        audience: ["alice", "bob"],
        params: { text: `line ${sequence}`, requestId: `r${sequence}` },
        timestamp: 1_000 * sequence,
        copies: [],
      });
    const log = vi.fn(async (window: LogWindow) => store.log(window));
    registerTimelineHttp(api, { clock: createMockClock(), messages: log });

    const page = async (before?: number, kinds = "message.texted") => {
      let body = "{}";
      await routes["/kazusa/timeline"]?.(
        {
          method: "GET",
          headers: { authorization: "Bearer test-service-token" },
          url: `/kazusa/timeline?kinds=${kinds}&limit=10${before ? `&before=${before}` : ""}`,
        },
        {
          writeHead: vi.fn(),
          setHeader: vi.fn(),
          end: (data?: string) => {
            body = data ?? "{}";
          },
        },
      );
      return JSON.parse(body) as {
        events: { payload: { messageId: string } }[];
        hasMore: boolean;
        nextCursor?: number;
      };
    };
    const seen: string[] = [];
    let cursor: number | undefined;
    for (;;) {
      const result = await page(cursor);
      seen.push(...result.events.map((event) => event.payload.messageId));
      if (!result.hasMore) break;
      cursor = result.nextCursor;
    }
    expect(seen).toEqual(
      Array.from({ length: 25 }, (_, index) => `m${25 - index}`),
    );
    // Each page asked for one more than it shows, never everything.
    expect(log.mock.calls.map(([window]) => window.limit)).toEqual([
      11, 11, 11,
    ]);

    // Text chats busier than any talk don't crowd spoken lines off the page.
    for (let sequence = 26; sequence <= 28; sequence++)
      await store.register(`m${sequence}`, {
        id: `m${sequence}`,
        sequence,
        sender: "alice",
        senderName: "Alice",
        chatId: "huddle:porch",
        audience: ["alice", "bob"],
        params: { text: `aloud ${sequence}`, requestId: `r${sequence}` },
        timestamp: sequence - 25,
        copies: [],
      });
    const spoken = await page(undefined, "message.spoken");
    expect(spoken.events.map((event) => event.payload.messageId)).toEqual([
      "m28",
      "m27",
      "m26",
    ]);
    expect(spoken.hasMore).toBe(false);
    const both = await page(undefined, "message.spoken,message.texted");
    expect(both.events).toHaveLength(10);
  });

  it("serves Perception's recorded decisions without collapsing them", async () => {
    const routes: Record<
      string,
      (req: unknown, res: unknown) => Promise<boolean>
    > = {};
    const api = {
      id: "kazusa",
      config: {
        gateway: { auth: { token: "test-service-token" } },
        agents: { list: [{ id: "alice" }, { id: "bob" }] },
        session: { store: "/tmp/sessions" },
      },
      runtime: {
        agent: {
          session: {
            resolveStorePath: vi.fn(() => "/tmp/sessions/store"),
            createSessionEntryListReader: vi.fn(async () => async () => ({
              entries: [],
            })),
          },
        },
      },
      registerHttpRoute: vi.fn((opts) => {
        routes[opts.path] = opts.handler;
      }),
    } as unknown as OpenClawPluginApi;
    Object.assign(api, {
      runtime: { ...api.runtime, config: { current: () => api.config } },
    });

    // Two decisions at one sim time (a paused clock) during the same task.
    const decision = (agentId: string, messageId: string) => ({
      agentId,
      record: {
        outcome: "ignored" as const,
        lines: [
          {
            messageId,
            chatId: "direct:abc",
            sender: "user:sensei",
            excerpt: "Are you up?",
          },
        ],
        activity: { type: "sleeping", description: "Nap", endAt: 9_000 },
        simTime: 500,
        wallTime: 1_000,
      },
    });
    registerTimelineHttp(api, {
      clock: createMockClock(),
      decisions: async () => [
        decision("alice", "chat-1"),
        decision("alice", "chat-2"),
        decision("bob", "chat-3"),
      ],
    });

    let resJson: string | undefined;
    await routes["/kazusa/timeline"]?.(
      {
        method: "GET",
        headers: { authorization: "Bearer test-service-token" },
        url: "/kazusa/timeline?actors=alice",
      },
      {
        writeHead: vi.fn(),
        setHeader: vi.fn(),
        end: (data?: string) => {
          resJson = data;
        },
      },
    );

    const parsed = JSON.parse(resJson ?? "{}");
    expect(parsed.events).toHaveLength(2);
    expect(
      parsed.events.map(
        (event: { payload: { lines: { messageId: string }[] } }) =>
          event.payload.lines[0]?.messageId,
      ),
    ).toEqual(expect.arrayContaining(["chat-1", "chat-2"]));
    expect(parsed.events[0]).toMatchObject({
      kind: "attention.decided",
      simTime: 500,
      actors: ["alice"],
      chatId: "direct:abc",
      payload: { outcome: "ignored", activity: { type: "sleeping" } },
    });
    expect(parsed.events[0].payload).not.toHaveProperty("wallTime");
  });
});

describe("withJournalSeq", () => {
  const event = {
    simTime: 1_798_804_234_568,
    kind: "task.started",
    actors: ["blaidd"],
    payload: { taskId: "a" },
  };

  it("sorts by sim time and is stable for one event", () => {
    expect(withJournalSeq(event).seq).toBe(withJournalSeq({ ...event }).seq);
    expect(
      withJournalSeq({ ...event, simTime: event.simTime + 1 }).seq,
    ).toBeGreaterThan(withJournalSeq(event).seq);
    expect(Number.isSafeInteger(withJournalSeq(event).seq)).toBe(true);
  });

  it("numbers events of any century as the client reads them", () => {
    for (const year of ["1200", "3000"]) {
      const at = {
        ...event,
        simTime: Date.parse(`${year}-05-20T12:00Z`),
        kind: "message.sent",
        payload: {
          messageId: "m",
          sequence: 1,
          senderId: "blaidd",
          preview: "Hm.",
        },
      };
      const numbered = withJournalSeq(at);
      expect(JournalEventSchema.safeParse(numbered).error).toBeUndefined();
      expect(
        withJournalSeq({ ...at, simTime: at.simTime + 1 }).seq,
      ).toBeGreaterThan(numbered.seq);
    }
  });

  it("tells every event of one millisecond apart, whatever their numbers", () => {
    const simTime = Date.parse("1200-05-20T12:00Z");
    const events = Array.from({ length: 300 }, (_, index) =>
      withJournalSeq({
        ...event,
        simTime,
        payload: { messageId: `m${index}` },
      }),
    );
    expect(new Set(events.map(({ seq }) => seq)).size).toBeLessThan(300);
    expect(new Set(events.map(({ id }) => id)).size).toBe(300);
  });
});
