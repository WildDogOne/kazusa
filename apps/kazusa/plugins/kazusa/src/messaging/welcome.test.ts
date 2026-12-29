import { describe, expect, it, vi } from "vitest";
import { sendWelcome } from "./welcome.ts";

const welcome = {
  agentId: "arona",
  agentName: "ARONA",
  userId: "user:player",
  messages: ["Welcome!", "Ask me anything."],
  agents: () => new Set(["arona"]),
};

function fakeMessaging(chats: readonly { kind: string }[]) {
  return {
    listChats: vi.fn(async () => chats),
    speak: vi.fn(async () => ({})),
  } as unknown as Parameters<typeof sendWelcome>[0] & {
    speak: ReturnType<typeof vi.fn>;
    listChats: ReturnType<typeof vi.fn>;
  };
}

describe("sendWelcome", () => {
  it("opens the direct chat with the world's words", async () => {
    const messaging = fakeMessaging([]);
    expect(await sendWelcome(messaging, welcome)).toBe(true);
    expect(messaging.listChats).toHaveBeenCalledWith("user:player");
    expect(messaging.speak).toHaveBeenCalledWith(
      "arona",
      "ARONA",
      {
        members: ["user:player"],
        messages: ["Welcome!", "Ask me anything."],
        requestId: "welcome",
      },
      undefined,
      welcome.agents,
      true,
    );
  });

  it("says nothing once the operator has any chat", async () => {
    // One with someone the console wore before counts: the words are for the
    // world's first start.
    const messaging = fakeMessaging([{ kind: "direct" }]);
    expect(await sendWelcome(messaging, welcome)).toBe(false);
    expect(messaging.speak).not.toHaveBeenCalled();
  });
});
