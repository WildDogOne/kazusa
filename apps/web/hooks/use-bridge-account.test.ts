// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useBridgeAccount } from "./use-bridge-account";

const fetchBridgeAccount = vi.hoisted(() => vi.fn());
vi.mock("@/lib/source/bridges/http", () => ({
  BRIDGE_ACCOUNT_KEY: "account",
  fetchBridgeAccount,
}));
vi.mock("@/hooks/use-access", () => ({
  useAccess: () => ({ canManage: false, canPlay: true }),
}));

function Bot() {
  const { data } = useBridgeAccount();
  return createElement("p", null, data ? (data.bot ?? "no bot") : "loading");
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("shows someone invited the bot once it connects, then stops looking", async () => {
  fetchBridgeAccount
    .mockResolvedValueOnce({ account: null, bot: null })
    .mockResolvedValue({ account: null, bot: "Office Bot" });
  const wait = (seconds: number) =>
    act(() => vi.advanceTimersByTimeAsync(seconds * 1_000));

  render(
    createElement(
      SWRConfig,
      { value: { provider: () => new Map() } },
      createElement(Bot),
    ),
  );
  await wait(0);
  expect(screen.getByText("no bot")).toBeTruthy();
  await wait(6);
  expect(screen.getByText("Office Bot")).toBeTruthy();
  await wait(60);
  expect(fetchBridgeAccount).toHaveBeenCalledTimes(2);
});
