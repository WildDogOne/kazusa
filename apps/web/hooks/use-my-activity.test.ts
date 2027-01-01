// @vitest-environment jsdom
import type { CharacterStatus } from "@kazusa/client";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { updateStatuses, useLiveStore } from "@/lib/live/state";
import { useMyActivity } from "./use-my-activity";

const idle: CharacterStatus = {
  brain: "idle",
  composingIn: [],
  queued: 0,
  onstage: true,
};
const eating: CharacterStatus = {
  ...idle,
  task: { id: "a1", type: "eating", description: "", startedAt: 0 },
};
const mocks = vi.hoisted(() => ({ meanwhile: () => {} }));

vi.mock("@/hooks/use-play", () => ({
  usePlay: () => ({ player: { id: "sensei" }, canAct: true }),
}));
vi.mock("@/lib/source/provider", () => ({
  useSources: () => ({ resolved: { status: "live" }, world: {} }),
}));
vi.mock("@/lib/source/player/http", () => ({
  setActivity: async () => {
    mocks.meanwhile();
    return { status: eating };
  },
}));

beforeEach(() => {
  mocks.meanwhile = () => {};
  useLiveStore.setState(useLiveStore.getInitialState(), true);
});
afterEach(cleanup);

it("shows the new activity at once", async () => {
  const { result } = renderHook(useMyActivity);
  await act(() => result.current.change!({ type: "eating", description: "" }));
  expect(result.current.activity?.type).toBe("eating");
});

it("keeps a newer status that came before the answer", async () => {
  mocks.meanwhile = () => updateStatuses([["sensei", idle]]);
  const { result } = renderHook(useMyActivity);
  await act(() => result.current.change!({ type: "eating", description: "" }));
  expect(result.current.activity).toBeUndefined();
});
