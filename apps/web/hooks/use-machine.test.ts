// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useMachine } from "./use-machine";

const fetchMachine = vi.hoisted(() => vi.fn());
vi.mock("@/lib/source/machine/http", () => ({
  MACHINE_KEY: "machine",
  fetchMachine,
}));
vi.mock("@/hooks/use-access", () => ({
  useAccess: () => ({ canManage: true }),
}));

function Used() {
  return createElement("p", null, `used ${useMachine()[0]?.used ?? "?"}`);
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("keeps looking after one look fails", async () => {
  const reading = (used: number) => [
    { resource: "memory", used, limit: 4, isLow: false },
  ];
  fetchMachine
    .mockResolvedValueOnce(reading(1))
    .mockRejectedValueOnce(new Error("Gateway restarting"))
    .mockResolvedValue(reading(2));
  const wait = (minutes: number) =>
    act(() => vi.advanceTimersByTimeAsync(minutes * 60_000));

  render(
    createElement(
      SWRConfig,
      { value: { provider: () => new Map() } },
      createElement(Used),
    ),
  );
  await wait(0);
  expect(screen.getByText("used 1")).toBeTruthy();
  await wait(3);
  expect(screen.getByText("used 2")).toBeTruthy();
});
