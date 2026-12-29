import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureInOwnCatalog } from "./own-catalog.ts";

type Load = NonNullable<Parameters<typeof ensureInOwnCatalog>[2]>;

const KNOWN = {
  id: "zai/glm-5.3-flash",
  name: "GLM 5.3 Flash",
  provider: "openrp",
};

const loader = () => vi.fn<Load>(async () => [KNOWN]);

afterEach(() => {
  vi.useRealTimers();
});

describe("ensureInOwnCatalog", () => {
  it("only reads the catalog when it has the model", async () => {
    const load = loader();
    await ensureInOwnCatalog("airi", "openrp/zai/glm-5.3-flash", load);
    expect(load.mock.calls).toEqual([[{ agentId: "airi", readOnly: true }]]);
  });

  it("asks a missing model's provider again, for that character only", async () => {
    const load = loader();
    await ensureInOwnCatalog("airi", "openrp/venice/mistral-5-nano", load);
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenLastCalledWith({
      agentId: "airi",
      refreshFullCatalog: true,
      providerDiscoveryProviderIds: ["openrp"],
    });
  });

  it("asks for a model the provider doesn't list once a minute, not every turn", async () => {
    vi.useFakeTimers();
    const load = loader();
    const refreshes = () =>
      load.mock.calls.filter(([params]) => params?.refreshFullCatalog).length;
    const turn = () => ensureInOwnCatalog("momoi", "openrp/venice/gone", load);
    await turn();
    await turn();
    expect(refreshes()).toBe(1);
    // Another character's catalog is their own.
    await ensureInOwnCatalog("midori", "openrp/venice/gone", load);
    expect(refreshes()).toBe(2);
    vi.advanceTimersByTime(60_000);
    await turn();
    expect(refreshes()).toBe(3);
  });
});
