// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ProviderSummary } from "@kazusa/client";
import { createElement, type ReactNode } from "react";
import { SWRConfig } from "swr";
import { IntlProvider } from "use-intl";
import { expect, it, vi } from "vitest";
import { messagesFor } from "@/lib/i18n/messages";
import { useModels } from "./use-models";
import { useProviders, withProvider } from "./use-providers";

const mocks = vi.hoisted(() => ({ starting: "old", saved: "old" }));

vi.mock("@/hooks/use-access", () => ({
  useAccess: () => ({ canManage: true }),
}));
vi.mock("@/lib/source/provider", () => ({
  useSources: () => ({ resolved: { models: "live" } }),
}));
vi.mock("@/lib/source/models/http", async (original) => ({
  ...(await original<object>()),
  fetchProviders: async () => ({ providers: [], pauseOnProblem: true }),
  saveCustomProvider: async () => {
    mocks.saved = "new";
    return own;
  },
  // As the Gateway does: only the world's read works out the starting model.
  fetchModels: async ({ agentId }: { agentId?: string }) => {
    if (agentId) return { models: [], providers: [], current: mocks.starting };
    await new Promise((resolve) => setTimeout(resolve, 5));
    mocks.starting = mocks.saved;
    return { models: [], providers: [], current: mocks.starting };
  },
}));

const listed: ProviderSummary = {
  id: "openai",
  label: "OpenAI",
  keyName: "OPENAI_API_KEY",
  key: "profile",
};
const own: ProviderSummary = {
  id: "custom-1",
  label: "Desk box",
  keyName: "",
  key: "profile",
  custom: { keyed: false, models: [] },
};

it("adds a new provider, replaces a known one and drops a removed own one", () => {
  expect(withProvider([listed], own)).toEqual([own, listed]);
  const renamed = { ...own, label: "Attic box" };
  expect(withProvider([own, listed], renamed)).toEqual([renamed, listed]);
  expect(withProvider([own, listed], { ...own, key: "none" })).toEqual([
    listed,
  ]);
  const keyless: ProviderSummary = { ...listed, key: "none" };
  expect(withProvider([own, listed], keyless)).toEqual([own, keyless]);
});

it("shows the console the model a first provider brings", async () => {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(IntlProvider, {
      locale: "en",
      messages: messagesFor("en"),
      timeZone: "UTC",
      children: createElement(
        SWRConfig,
        { value: { provider: () => new Map(), dedupingInterval: 0 } },
        children,
      ),
    });
  const { result } = renderHook(
    () => ({ providers: useProviders(), console: useModels("console") }),
    { wrapper },
  );
  await waitFor(() => expect(result.current.console.data?.current).toBe("old"));
  await act(async () => {
    await result.current.providers.saveCustom({
      label: "Desk box",
      address: "http://127.0.0.1:8000/v1",
      models: [],
    });
  });
  expect(result.current.console.data?.current).toBe("new");
});
