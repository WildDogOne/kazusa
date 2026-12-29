// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import useSWR, { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vitest";
import { CHARACTERS_KEY } from "../lib/source/provider";
import { useCastChange } from "./use-characters";

afterEach(cleanup);

it("is done once the cast is read again, when it fails too", async () => {
  const cast = vi.fn(async () => ["amy"]);
  const { result } = renderHook(
    () => ({ change: useCastChange(), cast: useSWR(CHARACTERS_KEY, cast) }),
    {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(
          SWRConfig,
          { value: { provider: () => new Map(), dedupingInterval: 0 } },
          children,
        ),
    },
  );
  await waitFor(() => expect(result.current.cast.data).toEqual(["amy"]));

  let read = (_: string[]) => {};
  cast.mockReturnValueOnce(new Promise((resolve) => (read = resolve)));
  const done = vi.fn();
  await act(async () => {
    const changed = result.current.change(async () => "bea").then(done);
    await vi.waitFor(() => expect(cast).toHaveBeenCalledTimes(2));
    expect(done).not.toHaveBeenCalled();
    read(["amy", "bea"]);
    await changed;
  });
  expect(done).toHaveBeenCalledWith("bea");
  expect(result.current.cast.data).toEqual(["amy", "bea"]);

  await act(async () => {
    await expect(
      result.current.change(() => Promise.reject(new Error("disk full"))),
    ).rejects.toThrow("disk full");
  });
  expect(cast).toHaveBeenCalledTimes(3);
});
