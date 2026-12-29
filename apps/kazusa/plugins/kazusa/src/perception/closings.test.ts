import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetStateCaches } from "../state.ts";
import { closingCall, registerClosings, type Closing } from "./closings.ts";

const user = { role: "user", content: "wake up" };
const says = (text: string) => ({
  role: "assistant",
  content: [{ type: "text", text }],
  timestamp: 5,
});
const acts = {
  role: "assistant",
  content: [{ type: "toolCall", id: "t", name: "speak", arguments: {} }],
};
const result = { role: "toolResult", toolCallId: "t", content: "ok" };

describe("closingCall", () => {
  const closing = (...messages: unknown[]) =>
    closingCall("run-1", messages)?.closing;

  it("tells a typed tool call from a note and from silence", () => {
    expect(closing(user, says("`speak` [face=happy] Hi!"))).toBe("typed");
    expect(closing(user, says('{"start_task": {"type": "eating"}}'))).toBe(
      "typed",
    );
    expect(closing(user, says("Finally, some peace."))).toBe("note");
    expect(closing(user, says("`NO_REPLY`"))).toBe("silent");
  });
  it("leaves out the word that only tells the host to send nothing", () => {
    expect(
      closingCall("run-1", [user, says("Some peace.\n\nNO_REPLY")])?.steps,
    ).toEqual([{ type: "text", text: "Some peace." }]);
  });
  it("keeps a reply with nothing in it, when that's all the run did", () => {
    expect(closingCall("run-1", [user, says("")])?.steps).toEqual([]);
    expect(closingCall("run-1", [user, acts, result, says("")])).toBe(
      undefined,
    );
  });
  it("skips silence after acting, a tool call and an older turn's reply", () => {
    expect(closing(user, acts, result, says("NO_REPLY"))).toBe(undefined);
    expect(closingCall("run-1", [user, acts])).toBe(undefined);
    expect(closingCall("run-1", [says("before"), user])).toBe(undefined);
  });
});

describe("registerClosings", () => {
  beforeEach(resetStateCaches);

  function setup() {
    const kept = new Map<string, readonly Closing[]>();
    let hook: (event: unknown, ctx: unknown) => Promise<void> = async () => {};
    const store = registerClosings({
      logger: { warn: vi.fn() },
      on: (_: string, handler: typeof hook) => (hook = handler),
      runtime: {
        state: {
          openKeyedStore: () => ({
            lookup: async (key: string) => kept.get(key),
            register: async (key: string, value: readonly Closing[]) => {
              // As the host's store does, refuse what JSON would drop.
              expect(JSON.parse(JSON.stringify(value))).toStrictEqual(value);
              kept.set(key, value);
            },
          }),
        },
      },
    } as unknown as OpenClawPluginApi);
    const end = (runId: string, text: string, success = true) =>
      hook(
        { runId, success, messages: [user, says(text)] },
        { sessionKey: "agent:alice:brain" },
      );
    return { store, end };
  }

  it("keeps the latest, one for each run", async () => {
    const { store, end } = setup();
    for (let run = 0; run < 45; run++) await end(`run-${run}`, "A note.");
    await end("run-44", "Tried again.");
    const closings = (await store.lookup("alice")) ?? [];
    expect(closings).toHaveLength(40);
    expect(closings.at(-1)?.call.steps).toEqual([
      { type: "text", text: "Tried again." },
    ]);
  });
  it("takes back what a run that then failed first wrote", async () => {
    const { store, end } = setup();
    await end("run-1", "A note.");
    await end("run-1", "", false);
    expect(await store.lookup("alice")).toEqual([]);
  });
});
