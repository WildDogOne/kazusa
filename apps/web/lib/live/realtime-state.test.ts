// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TypingStreamEvent } from "@kazusa/client";
import {
  applyTyping,
  clearTypist,
  expireTyping,
  loadUnread,
  receiveMessage,
  reconcileUnread,
  retainMembers,
  seeActiveChat,
  setActiveChat,
  useRealtimeStore,
  useTyping,
} from "./realtime-state";

const typing = (
  chatId: string,
  senderId = "alice",
  expiresAt = 100,
): TypingStreamEvent => ({
  type: "typing",
  chatId,
  senderId,
  senderName: senderId,
  isTyping: true,
  mode: "typing",
  expiresAt,
});
beforeEach(() =>
  useRealtimeStore.setState(useRealtimeStore.getInitialState(), true),
);
afterEach(cleanup);

describe("realtime state", () => {
  it("isolates each chat's typing and unread selectors from unrelated updates", () => {
    const render = vi.fn();
    const { result } = renderHook(() => {
      render();
      return {
        typing: useTyping("one"),
        unread: useRealtimeStore((state) => state.unreadByChat.one ?? 0),
      };
    });
    const empty = result.current.typing;
    act(() => {
      applyTyping(typing("two"));
      receiveMessage("two", true);
    });
    expect(result.current.typing).toBe(empty);
    expect(render).toHaveBeenCalledOnce();
    act(() => applyTyping(typing("one")));
    expect(result.current.typing.map((t) => t.senderId)).toEqual(["alice"]);
    act(() => receiveMessage("one", true));
    expect(result.current.unread).toBe(1);
    act(() => setActiveChat("one"));
    expect(result.current.unread).toBe(0);
    act(() => {
      receiveMessage("one", true);
      receiveMessage("one", false);
    });
    expect(result.current.unread).toBe(0);
    expect(render).toHaveBeenCalledTimes(4);
  });

  it("expires typing without changing other chats' references, and respects membership", () => {
    applyTyping(typing("one"));
    applyTyping(typing("two", "bob", 200));
    const bob = useRealtimeStore.getState().typingByChat.two;
    expireTyping(100);
    expect(useRealtimeStore.getState().typingByChat.one).toBeUndefined();
    expect(useRealtimeStore.getState().typingByChat.two).toBe(bob);
    applyTyping(typing("observed"));
    retainMembers([{ id: "two", members: [] }]);
    expect(useRealtimeStore.getState().typingByChat.two).toBeUndefined();
    expect(useRealtimeStore.getState().typingByChat.observed).toHaveLength(1);
    clearTypist("observed", "alice");
    expect(useRealtimeStore.getState().typingByChat.observed).toBeUndefined();
  });

  describe("unread badges", () => {
    const chat = (id: string, sequence: number, senderId = "toki") => ({
      id,
      lastMessage: { text: "hi", timestamp: 0, sequence, senderId },
    });
    const unread = () => useRealtimeStore.getState().unreadByChat;
    const hidden = (value: boolean) =>
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => (value ? "hidden" : "visible"),
      });
    beforeEach(() => {
      window.localStorage.clear();
      hidden(false);
    });

    it("counts nothing already there the first time, then badges what came while away", () => {
      loadUnread("sensei");
      reconcileUnread([chat("dm", 5), chat("mine", 7, "sensei")], ["sensei"]);
      expect(unread()).toEqual({});
      loadUnread("sensei");
      reconcileUnread(
        [chat("dm", 9), chat("mine", 10, "sensei"), chat("new", 11)],
        ["sensei"],
      );
      expect(unread()).toEqual({ dm: 1, new: 1 });
    });

    it("keeps live counts over a reload, per player", () => {
      loadUnread("sensei");
      reconcileUnread([], ["sensei"]);
      receiveMessage("dm", true, 3);
      receiveMessage("dm", true, 4);
      loadUnread("arona");
      expect(unread()).toEqual({});
      loadUnread("sensei");
      reconcileUnread([chat("dm", 4)], ["sensei"]);
      expect(unread()).toEqual({ dm: 2 });
      setActiveChat("dm");
      loadUnread("sensei");
      reconcileUnread([chat("dm", 4)], ["sensei"]);
      expect(unread()).toEqual({});
    });

    it("reads nothing in a hidden tab until it is shown again", () => {
      loadUnread("sensei");
      reconcileUnread([], ["sensei"]);
      setActiveChat("dm");
      hidden(true);
      receiveMessage("dm", true, 3);
      expect(unread()).toEqual({ dm: 1 });
      hidden(false);
      seeActiveChat();
      expect(unread()).toEqual({});
      loadUnread("sensei");
      reconcileUnread([chat("dm", 3)], ["sensei"]);
      expect(unread()).toEqual({});
    });
  });
});
