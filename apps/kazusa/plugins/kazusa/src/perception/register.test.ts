import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetStateCaches } from "../state.ts";
import { requestContinuation, takeContinuation } from "./continue.ts";
import { registerPerception, unsaidPrompt } from "./register.ts";
import { noteUnsaid, takeUnsaid } from "./unsaid.ts";

const authStore = vi.hoisted(() => ({
  usageStats: {},
}));
vi.mock("openclaw/plugin-sdk/provider-auth", () => ({
  ensureAuthProfileStore: () => authStore,
  listProfilesForProvider: (
    store: typeof authStore,
    provider: string,
  ): string[] =>
    Object.keys(store.usageStats).filter((id) => id.startsWith(`${provider}:`)),
}));

const NOW = Date.parse("2026-10-24T12:00:00Z");

function setup(extra: Partial<Parameters<typeof registerPerception>[1]> = {}) {
  const stores = new Map<string, Map<string, unknown>>();
  const on = vi.fn();
  const subscription = vi.fn();
  const dispose = vi.fn();
  const registerChannel = vi.fn();
  const dispatchBrain = vi.fn<
    OpenClawPluginApi["runtime"]["channel"]["reply"]["dispatchReplyWithBufferedBlockDispatcher"]
  >(async ({ replyOptions }) => {
    await replyOptions?.turnAdoptionLifecycle?.onAdopted();
    return { queuedFinal: false, counts: { tool: 0, block: 0, final: 0 } };
  });
  const runEmbeddedAgent = vi.fn(async () => ({ runId: "embedded-1" }));

  const api = {
    pluginConfig: {
      perception: {
        coalesceWindowMs: 0,
        midTurnGatherMs: 0,
      },
    },
    config: {},
    on,
    registerChannel,
    logger: { info: vi.fn(), warn: vi.fn() },
    lifecycle: {
      onDispose: dispose,
      runInBackgroundContext: <T>(run: () => T): T => run(),
    },
    agent: { events: { registerAgentEventSubscription: subscription } },
    runtime: {
      channel: {
        reply: { dispatchReplyWithBufferedBlockDispatcher: dispatchBrain },
      },
      state: {
        openKeyedStore: ({ namespace }: { namespace: string }) => {
          const store = stores.get(namespace) ?? new Map<string, unknown>();
          stores.set(namespace, store);
          return {
            lookup: async (key: string) => structuredClone(store.get(key)),
            register: async (key: string, value: unknown) => {
              store.set(key, structuredClone(value));
            },
            registerIfAbsent: async (key: string, value: unknown) => {
              if (!store.has(key)) store.set(key, structuredClone(value));
            },
            entries: async () =>
              [...store].map(([key, value]) => ({
                key,
                value: structuredClone(value),
              })),
          };
        },
      },
      agent: {
        session: {
          patchSessionEntry: vi.fn(async () => ({ sessionId: "ledger-1" })),
        },
        resolveAgentWorkspaceDir: vi.fn(() => "/mock/workspace/alice"),
        resolveAgentTimeoutMs: vi.fn(() => 60000),
        runEmbeddedAgent,
      },
    },
    registerTool: vi.fn(),
  } as unknown as OpenClawPluginApi;
  Object.assign(api, {
    runtime: { ...api.runtime, config: { current: () => api.config } },
  });

  const clock = {
    time: () => NOW,
    init: async () => {},
    now: () => ({ simTime: NOW, speed: 1, formatted: "" }),
    onClockChange: () => () => {},
  };
  const perception = registerPerception(api, {
    clock,
    ...extra,
  });

  const hook = (name: string) =>
    on.mock.calls.find(([registered]) => registered === name)?.[1];

  const dispatch = async (
    content = "Hello Alice",
    context: {
      sessionKey?: string;
      senderId?: string;
      messageId?: string;
    } = {},
  ) => {
    const beforeDispatch = hook("before_dispatch");
    return beforeDispatch(
      {
        content,
        messageId: context.messageId ?? "message-1",
      },
      {
        sessionKey: context.sessionKey ?? "agent:alice:chat:direct:bob",
        senderId: context.senderId ?? "bob",
      },
    );
  };

  return {
    api,
    stores,
    dispatch,
    perception,
    hook,
    subscription,
    dispose,
    runEmbeddedAgent,
    registerChannel,
    dispatchBrain,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetStateCaches();
});

describe("Perception host integration", () => {
  it("claims invalid and empty ledger ingress and independently blocks non-brain inference", async () => {
    const h = setup();
    expect(await h.dispatch("x".repeat(32_001))).toEqual({ handled: true });
    expect(await h.dispatch("")).toEqual({ handled: true });
    expect(h.dispatchBrain).not.toHaveBeenCalled();
    const gate = h.hook("before_agent_run");
    for (const sessionKey of [
      "agent:alice:main",
      "agent:alice:chat:direct:bob",
      "agent:alice:tasks",
      "agent:bob:brain",
    ]) {
      expect(await gate({}, { agentId: "alice", sessionKey })).toMatchObject({
        outcome: "block",
      });
    }
    expect(
      await gate({}, { agentId: "alice", sessionKey: "agent:alice:brain" }),
    ).toBeUndefined();
  });

  it("captures the current brain input without treating it as an activity", async () => {
    const h = setup();
    await h.hook("before_agent_reply")(
      { cleanedBody: "Answer Bob about exams" },
      { agentId: "alice", sessionKey: "agent:alice:brain" },
    );
    expect(h.stores.get("inbox")?.get("alice")).toMatchObject({
      brainContext: "Answer Bob about exams",
    });
  });

  it("claims incoming chat before dispatch and delivers stimulus to brain", async () => {
    const h = setup();
    const result = await h.dispatch();
    expect(result).toEqual({ handled: true });
    expect(h.dispatchBrain).toHaveBeenCalledTimes(1);
    expect(h.runEmbeddedAgent).not.toHaveBeenCalled();
    expect(
      h.api.runtime.agent.session.patchSessionEntry,
    ).not.toHaveBeenCalled();

    // Second call with same message id is deduplicated by stimulus id
    await h.dispatch();
    expect(h.dispatchBrain).toHaveBeenCalledTimes(1);
  });

  it("hands over what came before the models were ready, once they are", async () => {
    let ready = false;
    let waiting: (() => void) | undefined;
    const h = setup({
      models: {
        ready: () => ready,
        onceReady: (run) => {
          waiting = run;
        },
      },
    });
    await h.hook("gateway_start")({}, {});
    await h.dispatch();
    expect(h.dispatchBrain).not.toHaveBeenCalled();
    ready = true;
    waiting?.();
    await vi.waitFor(() => expect(h.dispatchBrain).toHaveBeenCalledTimes(1));
  });

  it("ignores self-authored outgoing messages in before_dispatch", async () => {
    const h = setup();
    const result = await h.dispatch("Hello Bob", { senderId: "alice" });
    expect(result).toEqual({ handled: true });
    expect(h.dispatchBrain).not.toHaveBeenCalled();
  });

  it("claims incoming chat messages via before_dispatch hook", async () => {
    const h = setup();
    const result = await h.dispatch("Hey from Discord", {
      messageId: "msg-discord-1",
    });

    expect(result).toEqual({ handled: true });
    expect(h.dispatchBrain).toHaveBeenCalledWith(
      expect.objectContaining({
        ctx: expect.objectContaining({
          Body: expect.stringContaining("Hey from Discord"),
          AgentId: "alice",
          SessionKey: "agent:alice:brain",
          Provider: "kazusa",
          CommandAuthorized: false,
          InboundEventKind: "room_event",
        }),
      }),
    );
  });

  it("ignores non-chat session keys in before_dispatch", async () => {
    const h = setup();
    const result = await h.dispatch("Task updated", {
      sessionKey: "agent:alice:tasks",
    });
    expect(result).toBeUndefined();
  });

  describe("a failed run", () => {
    const failing = () => {
      const h = setup();
      const { handle } = h.subscription.mock.calls[0][0];
      const event = (data: Record<string, unknown>, agent = "alice") =>
        handle({
          sessionKey: `agent:${agent}:brain`,
          runId: "run-1",
          data,
        });
      const failure = async (agent = "alice") =>
        (
          (await h.stores.get("inbox")?.get(agent)) as
            { failure?: { error: string; runId: string } } | undefined
        )?.failure;
      return { h, event, failure };
    };

    it("is kept and stops there, not handing off into the same failure", async () => {
      const { h, event, failure } = failing();
      requestContinuation("alice", "the places", 5);
      await event({ phase: "error", error: "billing error" });
      expect(await failure()).toMatchObject({
        error: "billing error",
        runId: "run-1",
      });
      expect(takeContinuation("alice")).toBeUndefined();
      expect(h.dispatchBrain).not.toHaveBeenCalled();
    });

    it("clears when a run gets through", async () => {
      const { event, failure } = failing();
      await event({ phase: "error", error: "billing error" });
      await event({ phase: "end" });
      expect(await failure()).toBeUndefined();
    });

    it("remembers an error reported while finishing", async () => {
      const { event, failure } = failing();
      await event({ phase: "finishing", error: "billing error" });
      expect(await failure()).toBeUndefined();
      await event({ phase: "end" });
      expect((await failure())?.error).toBe("billing error");
    });

    it("forgets an attempt that timed out once a retry gets through", async () => {
      const { event, failure } = failing();
      await event({ phase: "finishing", error: "LLM request timed out." });
      await event({ phase: "finishing" });
      await event({ phase: "end" });
      expect(await failure()).toBeUndefined();
    });

    it("keeps OpenClaw's reason and the provider, from whichever phase said it", async () => {
      const { event, failure } = failing();
      const errorObservation = {
        provider: "openrp",
        model: "venice/google-gemma-4-31b-it",
        failoverReason: "billing",
      };
      await event({
        phase: "finishing",
        error: "billing error",
        errorObservation,
      });
      await event({ phase: "end" });
      expect(await failure()).toMatchObject({
        error: "billing error",
        reason: "billing",
        provider: "openrp",
      });
      await event({
        phase: "error",
        error: "timed out",
        errorObservation: {
          provider: "venice",
          failoverReason: "timeout",
        },
      });
      expect(await failure()).toMatchObject({
        reason: "timeout",
        provider: "venice",
      });
    });

    it("keeps finishing's reason for an end with the same error only", async () => {
      const { event, failure } = failing();
      const errorObservation = {
        provider: "openrp",
        failoverReason: "billing",
      };
      await event({
        phase: "finishing",
        error: "billing error",
        errorObservation,
      });
      await event({ phase: "error", error: "billing error" });
      expect(await failure()).toMatchObject({
        reason: "billing",
        provider: "openrp",
      });
      await event({
        phase: "finishing",
        error: "billing error",
        errorObservation,
      });
      await event({ phase: "error", error: "Brain stuck." });
      expect(await failure()).toEqual(
        expect.not.objectContaining({ reason: expect.anything() }),
      );
      expect((await failure())?.error).toBe("Brain stuck.");
    });

    it("reads why a key was set aside before any call", async () => {
      authStore.usageStats = {
        "openrp:manual": {
          disabledUntil: Date.now() + 600_000,
          disabledReason: "billing",
        },
      };
      const { event, failure } = failing();
      await event({
        phase: "error",
        error:
          'Auth profile "openrp:manual" is temporarily unavailable for openrp/venice/google-gemma-4-31b-it.',
      });
      expect(await failure()).toMatchObject({
        reason: "billing",
        provider: "openrp",
      });
      authStore.usageStats = {};
    });

    it("covers every character, but not a run someone stopped", async () => {
      const { event, failure } = failing();
      await event({ phase: "error", error: "billing error" }, "bob");
      expect((await failure("bob"))?.error).toBe("billing error");
      await event({ phase: "error", error: "stopped", aborted: true });
      expect(await failure()).toBeUndefined();
    });
  });

  describe("speech never said", () => {
    const run = () => {
      const h = setup();
      const { handle } = h.subscription.mock.calls[0][0];
      const event = (data: Record<string, unknown>) =>
        handle({ sessionKey: "agent:alice:brain", runId: "run-1", data });
      return { h, event };
    };

    it("is handed back for one turn more once the run ends", async () => {
      const { h, event } = run();
      await event({ phase: "start" });
      noteUnsaid("alice", "[face=happy] Hi Bob!");
      await event({ phase: "end" });
      await vi.waitFor(() =>
        expect(h.dispatchBrain).toHaveBeenCalledWith(
          expect.objectContaining({
            ctx: expect.objectContaining({
              Body: expect.stringContaining("[face=happy] Hi Bob!"),
              SessionKey: "agent:alice:brain",
            }),
          }),
        ),
      );
      expect(takeUnsaid("alice")).toBeUndefined();
    });

    it("is not handed back after a run that failed", async () => {
      const { h, event } = run();
      await event({ phase: "start" });
      noteUnsaid("alice", "[face=happy] Hi Bob!");
      await event({ phase: "error", error: "billing error" });
      expect(h.dispatchBrain).not.toHaveBeenCalled();
      // Nor kept as a second chance used up.
      expect(noteUnsaid("alice", "again")).toBe(true);
      expect(takeUnsaid("alice")).toBe("again");
    });

    it("quotes most of it back", () => {
      expect(unsaidPrompt("[face=happy] Hi!")).toContain("[face=happy] Hi!");
      const long = unsaidPrompt(`[face=happy] ${"a".repeat(2_000)}`);
      expect(long).toContain(`${"a".repeat(500)}`);
      expect(long).not.toContain("a".repeat(600));
    });
  });

  it("tracks brain active lifecycle in real-time", async () => {
    const h = setup();
    const eventHandler = h.subscription.mock.calls[0][0];

    // Start brain run
    await eventHandler.handle({
      sessionKey: "agent:alice:brain",
      runId: "brain-run-1",
      data: { phase: "start" },
    });

    const state1 = (await h.stores.get("inbox")?.get("alice")) as {
      brainRun?: string;
    };
    expect(state1?.brainRun).toBe("brain-run-1");

    // End brain run
    await eventHandler.handle({
      sessionKey: "agent:alice:brain",
      runId: "brain-run-1",
      data: { phase: "end" },
    });

    const state2 = (await h.stores.get("inbox")?.get("alice")) as {
      brainRun?: string;
    };
    expect(state2?.brainRun).toBeUndefined();
  });

  it("rejects writes from a disposed plugin generation", async () => {
    const h = setup();
    for (const [dispose] of h.dispose.mock.calls) dispose();
    await expect(h.dispatch()).resolves.toEqual({ handled: true });
    expect(h.dispatchBrain).not.toHaveBeenCalled();
  });

  it("wires assembleDecisionContext dependency to perception instance", () => {
    const api = {
      pluginConfig: { perception: { coalesceWindowMs: 0 } },
      config: {},
      on: vi.fn(),
      registerChannel: vi.fn(),
      logger: { info: vi.fn(), warn: vi.fn() },
      lifecycle: {
        onDispose: vi.fn(),
        runInBackgroundContext: <T>(run: () => T): T => run(),
      },
      agent: { events: { registerAgentEventSubscription: vi.fn() } },
      runtime: {
        channel: {
          reply: { dispatchReplyWithBufferedBlockDispatcher: vi.fn() },
        },
        state: {
          openKeyedStore: () => ({
            lookup: vi.fn(),
            register: vi.fn(),
            entries: vi.fn(),
          }),
        },
      },
      registerTool: vi.fn(),
    } as unknown as OpenClawPluginApi;
    Object.assign(api, {
      runtime: { ...api.runtime, config: { current: () => api.config } },
    });
    const assembleDecisionContext = vi.fn();
    const perception = registerPerception(api, {
      clock: {
        time: () => NOW,
        init: async () => {},
        now: () => ({ simTime: NOW, speed: 1, formatted: "" }),
        onClockChange: () => () => {},
      },
      assembleDecisionContext,
    });
    expect(perception).toBeDefined();
  });

  it("claims a cron run for a character silently, without a check-in", async () => {
    const h = setup();
    const deadline = vi.spyOn(h.perception, "deadline");
    const result = await h.hook("before_agent_reply")(
      { cleanedBody: "Wake alice" },
      { trigger: "cron", jobId: "cron-job-1", agentId: "alice" },
    );
    // Activity ends wake from Taskman's own timer.
    expect(deadline).not.toHaveBeenCalled();
    expect(result).toEqual({ handled: true });
  });

  it("registers an internal ingress channel whose outbound sends nothing", async () => {
    const h = setup();
    const { plugin } = h.registerChannel.mock.calls[0][0];
    expect(plugin.id).toBe("kazusa");
    // Present so OpenClaw resolves the channel from the Gateway's registry.
    expect(plugin.outbound?.deliveryMode).toBe("direct");
    await expect(
      plugin.outbound?.sendText?.({ cfg: {}, to: "x", text: "hi" }),
    ).resolves.toEqual({
      channel: "kazusa",
      messageId: "",
      outcome: "not_sent",
    });
    expect(plugin.config.listAccountIds({})).toEqual(["default"]);
  });

  it("keeps automatic replies private and explicitly skips outbound payloads", async () => {
    const h = setup();
    await h.dispatch();
    const { ctx, replyOptions, dispatcherOptions } =
      h.dispatchBrain.mock.calls[0][0];
    expect(replyOptions?.sourceReplyDeliveryMode).toBe("message_tool_only");
    expect(replyOptions?.runId).toBe(ctx.ProviderUpdateId);
    expect(replyOptions?.runId).toBeTruthy();
    expect(ctx.MessageSid).toBeUndefined();
    expect(ctx.AmbientTranscriptBody).toBe(ctx.BodyForAgent);
    expect(ctx.AmbientTranscriptBody).not.toContain(ctx.ProviderUpdateId);
    expect(
      dispatcherOptions.transformReplyPayload?.({ text: "Must stay private" }),
    ).toBeNull();
    await expect(
      dispatcherOptions.deliver({ text: "No recipient" }, { kind: "final" }),
    ).rejects.toThrow("no automatic outbound");
  });

  it("uses the same dispatcher for urgent steering and lets the host own fallback", async () => {
    const h = setup({
      assembleDecisionContext: async () => ({
        state: "Fire in the kitchen!",
        questions: {
          attention_allocation: {
            type: "choice",
            criteria: { STEER: "Now", QUEUE_NEXT: "Later" },
          },
        },
      }),
    });
    h.api.runtime.decisions = {
      evaluate: vi.fn(async () => ({
        status: "ok" as const,
        provenance: {
          providerId: "test",
          rubricVersion: "2",
          runtimeGeneration: "1",
        },
        result: {
          answers: {
            attention_allocation: { type: "choice" as const, choice: "STEER" },
          },
        },
      })),
    } as unknown as OpenClawPluginApi["runtime"]["decisions"];
    await h.subscription.mock.calls[0][0].handle({
      sessionKey: "agent:alice:brain",
      runId: "busy",
      data: { phase: "start" },
    });
    h.dispatchBrain.mockImplementationOnce(async ({ replyOptions }) => {
      // This is also used when the active run ends before native injection.
      replyOptions?.turnAdoptionLifecycle?.onDeferred?.();
      return {
        queuedFinal: false,
        counts: { tool: 0, block: 0, final: 0 },
        deferredToActiveRun: "followup",
      };
    });
    await h.dispatch("Fire in the kitchen!", {
      sessionKey: "agent:alice:chat:huddle:kitchen",
    });
    const { ctx, replyOptions } = h.dispatchBrain.mock.calls[0][0];
    expect(ctx.InboundEventKind).toBe("user_request");
    expect(ctx.SessionKey).toBe("agent:alice:brain");
    expect(h.stores.get("inbox")?.get("alice")).toMatchObject({
      pending: [
        expect.objectContaining({
          id: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
      ],
    });
    await replyOptions?.turnAdoptionLifecycle?.onAdopted();
    expect(h.stores.get("inbox")?.get("alice")).toMatchObject({
      pending: [],
    });
    expect(h.runEmbeddedAgent).not.toHaveBeenCalled();
    expect(h.dispatchBrain).toHaveBeenCalledTimes(1);
  });

  it("aborts dispatcher ownership on disposal without acknowledging pending input", async () => {
    const h = setup();
    h.dispatchBrain.mockImplementationOnce(async ({ replyOptions }) => {
      replyOptions?.turnAdoptionLifecycle?.onDeferred?.();
      return {
        queuedFinal: false,
        counts: { tool: 0, block: 0, final: 0 },
        deferredToActiveRun: "followup",
      };
    });
    await h.dispatch();
    const { replyOptions } = h.dispatchBrain.mock.calls[0][0];
    for (const [dispose] of h.dispose.mock.calls) dispose();
    expect(replyOptions?.abortSignal?.aborted).toBe(true);
    await expect(
      replyOptions?.turnAdoptionLifecycle?.onAdopted(),
    ).rejects.toThrow();
    expect(h.stores.get("inbox")?.get("alice")).toMatchObject({
      pending: [
        expect.objectContaining({
          id: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
      ],
    });
  });

  it("allows native lifecycle callbacks while dispatch is pending, and returns before generation ends", async () => {
    const h = setup();
    const generation = Promise.withResolvers<void>();
    h.dispatchBrain.mockImplementationOnce(async ({ replyOptions }) => {
      const handle = h.subscription.mock.calls[0][0].handle;
      await handle({
        sessionKey: "agent:alice:brain",
        runId: "native-1",
        data: { phase: "start" },
      });
      await replyOptions?.turnAdoptionLifecycle?.onAdopted();
      await generation.promise;
      return { queuedFinal: false, counts: { tool: 0, block: 0, final: 0 } };
    });
    await h.dispatch();
    expect(h.stores.get("inbox")?.get("alice")).toMatchObject({
      brainRun: "native-1",
      pending: [],
    });
    generation.resolve();
  });

  it("resolves human sender on direct chat session when senderId is generic or missing", async () => {
    const h = setup();
    await h.dispatch("Hello Alice from Sensei", {
      sessionKey: "agent:alice:chat:direct:user:sensei",
      senderId: "user",
    });
    expect(h.dispatchBrain).toHaveBeenCalledTimes(1);
    const { ctx } = h.dispatchBrain.mock.calls[0][0];
    expect(ctx.Body).toContain("user:sensei");
  });
});
