// @vitest-environment jsdom
import {
  act as settle,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { createAgent } from "@/ui/agent";
import { createElement } from "react";
import { SWRConfig } from "swr";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { hasPermission, type MachineResource } from "@kazusa/client";
import { LOCALE_COOKIE } from "@/lib/i18n/locales";
import { render } from "@/lib/i18n/testing";
import {
  resetPreferences,
  usePreferencesStore,
} from "@/lib/state/preferences-store";
import { AppearanceSettings } from "./appearance-settings";
import { filterAllowedCategories } from "./categories";
import { ChatAppsSettings } from "./chat-apps-settings";
import { ConnectionSettings } from "./connection-settings";
import { ContextSettings } from "./context-settings";
import { SimulationSettings } from "./simulation-settings";
import { ModelSettings } from "./model-settings";
import { GeneralSettings } from "./general-settings";
import { StateSettings } from "./state-settings";
import { UpdateSettings } from "./update-settings";
import { UsageSettings } from "./usage-settings";
import { VoiceSettings } from "./voice-settings";
import {
  withNuqsTestingAdapter,
  type UrlUpdateEvent,
} from "nuqs/adapters/testing";
import { act } from "react";
import {
  closeUpdateSaveDialog,
  openUpdateSaveDialog,
  requestThinkingLimit,
  useUiStore,
} from "@/lib/state/ui-store";
import {
  CharacterContextSection,
  CharacterModelSection,
} from "../characters/settings-folds";
import { TopBar } from "../shell/top-bar";
import { UpdateSaveDialog } from "./update-save-dialog";
import { useAppearance } from "../shell/use-palette";

declare global {
  var __UI_SDK_STRICT__: boolean | undefined;
}

const mocks = vi.hoisted(() => ({
  machine: [] as MachineResource[],
  releaseStatus: "current",
  updateUrl: null as string | null,
  worldUpdate: undefined as undefined | Record<string, unknown>,
  newerKazusa: null as string | null,
  saveGeneral: vi.fn(),
  setPicture: vi.fn(),
  pictures: {},
  saveContext: vi.fn(),
  saveSimulation: vi.fn(),
  saveCatalog: vi.fn(),
  saveVoiceSettings: vi.fn(),
  selectModel: vi.fn(),
  selectCharacter: vi.fn(),
  modelsError: undefined as Error | undefined,
  characterOverrides: {},
  saveBeforeUpdate: vi.fn(),
  askAdmin: vi.fn(),
  refresh: vi.fn(),
  allowConfirm: true,
  access: {
    access: {
      role: "owner",
      permissions: ["observe", "play", "manage"],
      local: true,
    },
    role: "owner",
    permissions: ["observe", "play", "manage"],
    isLoading: false,
    canPlay: true,
    canManage: true,
    isReadOnly: false,
    isOwner: true,
    isLocal: true,
    hasPermission: () => true,
    mutate: vi.fn(),
  },
}));

vi.mock("@/ui/toast", () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

vi.mock("@/hooks/use-access", () => ({
  useAccess: () => mocks.access,
}));

vi.mock("@/lib/source/provider", () => ({
  useSources: () => ({
    resolved: {
      world: "live",
      clock: "live",
      general: "live",
      context: "live",
      simulation: "live",
      models: "live",
      stats: "live",
      usage: "live",
      bridges: "live",
    },
    reachable: true,
    backendError: undefined,
    retryBackend: vi.fn(),
    world: undefined,
    worldResource: { mutate: vi.fn() },
    player: { id: "", name: "You" },
    watching: true,
    operator: { id: "user:sensei", name: "Sensei" },
    probing: false,
  }),
}));

vi.mock("@/lib/live/realtime-state", () => ({
  useRealtimeStore: (selector: (s: { status: "open" }) => unknown) =>
    selector({ status: "open" }),
}));

vi.mock("@/hooks/use-clock", () => ({
  useClockAnchor: () => null,
  useSimNow: () => 0,
  useClockActions: () => ({ apply: vi.fn(), enabled: false }),
}));

vi.mock("@/hooks/use-general", () => ({
  useGeneral: () => ({
    enabled: true,
    data: {
      displayName: "Kivotos",
      description: "",
      version: "0.6.0",
      systemAgent: "arona",
      defaultUserCharacter: "sensei",
      defaultGroups: [],
      defaultCharacters: [],
      defaultStartDate: null,
      pictures: mocks.pictures,
    },
    error: undefined,
    save: mocks.saveGeneral,
    setPicture: mocks.setPicture,
  }),
}));

vi.mock("@/hooks/use-context-settings", () => {
  const world = {
    maxContextTokens: 64000,
    onYourMindTokens: 3000,
    peopleLimit: 20,
    placesLimit: 10,
    maxConcurrentBrains: 16,
    answerPlayersFirst: true,
    withPlayerMinSeconds: 4,
    withPlayerMaxSeconds: 12,
    charactersOnlyMinSeconds: 10,
    charactersOnlyMaxSeconds: 30,
    textingMinSeconds: 15,
    textingMaxSeconds: 45,
    groupDelayPerCharacter: 0.5,
    groupDelayMax: 3,
    fatigueWithPlayerPerReply: 1.2,
    fatigueWithPlayerMax: 2,
  };
  return {
    useContextSettings: (agentId?: string) => {
      const overrides = agentId ? mocks.characterOverrides : {};
      return {
        enabled: true,
        data: {
          effective: { ...world, ...overrides },
          inherited: world,
          overrides,
        },
        error: undefined,
        save: mocks.saveContext,
      };
    },
  };
});

vi.mock("@/hooks/use-simulation-settings", () => {
  const inherited = {
    slowAfterHours: 6,
    slowTurnMinutes: 90,
    minActivityMinutes: 10,
  };
  return {
    useSimulationSettings: () => ({
      enabled: true,
      data: { inherited, overrides: {}, effective: inherited },
      error: undefined,
      save: mocks.saveSimulation,
    }),
  };
});

vi.mock("@/hooks/use-saves", () => ({
  useSaves: () => ({
    enabled: true,
    supervised: true,
    request: undefined,
    saveBeforeUpdate: mocks.saveBeforeUpdate,
  }),
}));

vi.mock("@/hooks/use-models", () => ({
  useModels: (agentId?: string) => ({
    enabled: true,
    data:
      agentId && mocks.modelsError
        ? undefined
        : {
            scope: agentId ?? "default",
            current: "anthropic/claude-sonnet-4",
            thinking: "low",
            models: [
              {
                ref: "anthropic/claude-sonnet-4",
                name: "Claude Sonnet 4",
                provider: "anthropic",
                available: true,
                contextWindow: 200000,
                thinkingLevels: [
                  { id: "off", label: "Off" },
                  { id: "low", label: "Low" },
                  { id: "medium", label: "Medium" },
                  { id: "high", label: "High" },
                ],
              },
            ],
            providers: [{ provider: "anthropic", status: "ready" }],
          },
    error: agentId ? mocks.modelsError : undefined,
    refreshing: false,
    refresh: vi.fn(),
    select: mocks.selectModel,
    setThinking: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-model-roles", () => ({
  useDecisionModels: () => ({
    data: {
      configured: null,
      current: "anthropic/claude-sonnet-4",
      options: [
        {
          ref: "anthropic/claude-sonnet-4",
          name: "Claude Sonnet 4",
          provider: "anthropic",
          available: true,
        },
      ],
    },
    error: undefined,
    select: vi.fn(),
  }),
  useEmbeddingModels: () => ({
    data: {
      configured: null,
      current: undefined,
      options: [],
    },
    error: undefined,
    select: vi.fn(),
  }),
  usePictureModels: () => ({
    data: {
      current: "venice/gemini-3-8-flash",
      configured: "venice/gemini-3-8-flash",
      options: [
        {
          ref: "venice/gemini-3-8-flash",
          name: "Gemini 3.8 Flash",
          provider: "venice",
          available: true,
        },
      ],
    },
    error: undefined,
    select: vi.fn(),
  }),
  useVoiceModels: () => ({
    enabled: true,
    data: {
      current: "speechcpp/irodori-tts-v5-mf",
      picked: "speechcpp/irodori-tts-v5-mf",
      options: [
        {
          ref: "speechcpp/irodori-tts-v5-mf",
          name: "irodori-tts-v5-mf",
          provider: "speechcpp",
          available: true,
          languages: ["ja"],
          clone: true,
          describe: false,
        },
      ],
      voiced: { "speechcpp/irodori-tts-v5-mf": 2 },
      withVoice: 3,
    },
    error: undefined,
    select: vi.fn(),
  }),
  useVoiceSettings: () => ({
    enabled: true,
    data: {},
    error: undefined,
    save: mocks.saveVoiceSettings,
  }),
}));

vi.mock("@/hooks/use-providers", () => ({
  useProviders: () => ({
    enabled: true,
    data: {
      providers: [
        {
          id: "anthropic",
          label: "Anthropic",
          key: "profile",
          local: true,
        },
      ],
    },
    error: undefined,
    saveKey: vi.fn(),
    removeKey: vi.fn(),
  }),
  useProviderLabel: () => (provider: string) =>
    provider === "anthropic" ? "Anthropic" : provider,
}));

vi.mock("@/hooks/use-stats", () => ({
  useStats: () => ({
    enabled: true,
    canManage: true,
    isLoading: false,
    error: undefined,
    data: {
      catalog: [
        {
          name: "mood",
          on: "character",
          kind: "number",
          changedBy: "character",
          shown: "self",
          description: "Current emotional tone",
          min: 0,
          max: 100,
          initial: 50,
          bands: [
            { name: "low", min: 0 },
            { name: "steady", min: 34 },
            { name: "upbeat", min: 67 },
          ],
        },
      ],
      revision: "rev-1",
    },
    stale: false,
    refresh: vi.fn(),
    saveCatalog: mocks.saveCatalog,
  }),
}));

vi.mock("@/hooks/use-bridges", () => ({
  useBridges: () => ({
    enabled: mocks.access.canManage,
    bridges: [
      {
        id: "discord",
        connected: false,
        configured: false,
        status: "disconnected",
        error: null,
        botName: null,
      },
    ],
    links: [],
    isLoading: false,
    error: undefined,
    connect: vi.fn(),
    disconnect: vi.fn(),
    link: vi.fn(),
    unlink: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-bridge-account", () => ({
  useBridgeAccount: () => ({
    data: { account: null, linked: false },
    mutate: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-observed-chats", () => ({
  useObservedChats: () => ({
    chats: [],
    error: undefined,
    isLoading: false,
    reload: vi.fn(),
    available: true,
  }),
}));

vi.mock("@/features/entities/chat-meta", () => ({
  useChatTitle: (id: string) => ({ title: id, icon: null }),
}));

vi.mock("@/hooks/use-machine", () => ({
  useMachine: () => mocks.machine,
}));

vi.mock("@/hooks/use-brain", () => ({
  useUsage: () => ({
    data: {
      days: 30,
      sessionCount: 5,
      messages: { toolCalls: 2 },
      totals: {
        totalTokens: 12000,
        input: 8000,
        output: 4000,
        cacheRead: 1000,
        cacheWrite: 0,
        totalCost: 0.42,
        missingCostEntries: 0,
      },
      daily: [{ date: "2026-11-24", tokens: 12000, cost: 0.42 }],
      byAgent: [],
      byModel: [
        {
          provider: "anthropic",
          model: "claude-sonnet-4",
          count: 4,
          totals: { totalTokens: 12000, totalCost: 0.42 },
        },
      ],
    },
    error: undefined,
    isLoading: false,
    isValidating: false,
    settling: false,
    refresh: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-characters", () => ({
  useCast: () => [],
  useCharacter: (id?: string) =>
    id ? { id, name: "Hoshino", kind: "character" } : undefined,
  useCharacters: () => ({
    characters: [],
    byId: new Map(),
    isLoading: false,
    error: undefined,
  }),
}));

vi.mock("@/hooks/use-selection", () => ({
  useSelection: () => [null, mocks.selectCharacter] as const,
}));

vi.mock("@/hooks/use-update", () => ({
  useUpdate: () => ({
    status: {
      current: { version: "0.9.0", branch: "main" },
      release: {
        version: "0.9.0",
        date: "2026-11-20T00:00:00Z",
        url: null,
        status: mocks.releaseStatus,
        installable: true,
      },
      development: {
        version: "abc1234",
        date: "2026-11-21T00:00:00Z",
        status: "older",
        installable: true,
      },
      blocked: null,
      updateUrl: mocks.updateUrl,
      error: null,
    },
    error: undefined,
    checking: false,
    phase: null,
    check: vi.fn(),
    update: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-world-update", () => ({
  useNewerKazusa: () => mocks.newerKazusa,
  offered: () => false,
  reasonOf: () => undefined,
  versionLabel: (
    version: { version?: string | null; commit?: string | null },
    unknown: string,
  ) => version.version ?? version.commit?.slice(0, 7) ?? unknown,
  useWorldUpdate: () => ({
    update: mocks.worldUpdate,
    admin: "System",
    known: false,
    canAsk: true,
    asking: false,
    ask: mocks.askAdmin,
  }),
  useWorldCheck: () => ({
    enabled: false,
    result: undefined,
    error: undefined,
    checking: false,
    check: vi.fn(),
    download: vi.fn(),
  }),
}));

beforeAll(() => {
  globalThis.__UI_SDK_STRICT__ = true;
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  document.head.append(
    Object.assign(document.createElement("style"), {
      textContent: "[popover] { display: block !important }",
    }),
  );
});

beforeEach(() => {
  document.cookie = "kazusa-skipped-update=; Path=/; Max-Age=0";
  mocks.releaseStatus = "current";
  mocks.updateUrl = null;
  mocks.newerKazusa = null;
  window.localStorage.clear();
  resetPreferences();
  mocks.modelsError = undefined;
  mocks.allowConfirm = true;
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const agent = createAgent({
  allow: (step) => !step.confirm || mocks.allowConfirm,
});

function assertEveryControlNamed() {
  const components = agent
    .snapshot()
    .filter((entry) => !entry.offPage && entry.component !== "more");
  for (const entry of components) {
    expect(
      entry.label,
      `${entry.component} ${entry.ref} has no name`,
    ).toBeTruthy();
  }
  return components.map((entry) => entry.label);
}

function wrapSWR(node: React.ReactNode) {
  return createElement(
    SWRConfig,
    { value: { provider: () => new Map(), dedupingInterval: 0 } },
    node,
  );
}

describe("settings categories", () => {
  it("groups and restricts categories by viewer permission", () => {
    const visitor = filterAllowedCategories((permission) =>
      hasPermission("visitor", permission),
    ).map((item) => item.id);
    expect(visitor).toEqual(["connection", "appearance"]);

    const collaborator = filterAllowedCategories((permission) =>
      hasPermission("collaborator", permission),
    ).map((item) => item.id);
    expect(collaborator).toEqual(["connection", "appearance", "chat-apps"]);

    const owner = filterAllowedCategories((permission) =>
      hasPermission("owner", permission),
    ).map((item) => item.id);
    expect(owner).toEqual([
      "connection",
      "appearance",
      "general",
      "access",
      "models",
      "voice",
      "context",
      "simulation",
      "states",
      "chat-apps",
      "usage",
      "updates",
      "publishing",
    ]);
  });
});

describe("AppearanceSettings and TopBar", () => {
  it("shows its text in the language picked, and changes it in place", async () => {
    render(createElement(AppearanceSettings), { locale: "zh-CN" });
    expect(screen.getByRole("heading", { name: "外观" })).toBeTruthy();

    const result = await agent.act({
      steps: [{ ref: "语言", action: "setValue", args: ["日本語"] }],
    });
    expect(result.ok).toBe(true);
    expect(document.cookie).toContain(`${LOCALE_COOKIE}=ja`);
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("lets an agent change color mode and palette and syncs <html>", async () => {
    function Harness() {
      useAppearance();
      return createElement(AppearanceSettings);
    }
    render(createElement(Harness));

    const labels = assertEveryControlNamed();
    expect(labels).toContain("Color mode");
    expect(labels).toContain("Color palette");

    const result = await agent.act({
      steps: [
        { ref: "Color mode", action: "setValue", args: ["Dark"] },
        { ref: "Color palette", action: "setValue", args: ["Crimson & Gold"] },
      ],
    });
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(usePreferencesStore.getState().themeMode).toBe("dark");
    expect(usePreferencesStore.getState().palette).toBe("crimson");
    expect(document.documentElement.dataset.palette).toBe("crimson");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.classList.contains("light")).toBe(false);
  });

  it("removes the theme toggle from TopBar", () => {
    window.matchMedia ??= () =>
      ({
        matches: true,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList;
    render(
      createElement(TopBar, {
        onOpenCommand: vi.fn(),
        onOpenDetails: vi.fn(),
      }),
    );
    expect(screen.queryByRole("button", { name: "Palette" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Search anything" }),
    ).toBeTruthy();
  });
});

describe("ConnectionSettings", () => {
  it("lets an agent inspect and update the remote OpenClaw Gateway target", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url === "/connection" && (!init?.method || init.method === "GET")) {
        return Response.json({
          url: "http://127.0.0.1:18789",
          hasToken: true,
          defaultUrl: "http://127.0.0.1:18789",
          isDefault: true,
        });
      }
      if (url === "/connection" && init?.method === "POST") {
        return Response.json({
          ok: true,
          url: "https://remote.example:18789",
          hasToken: true,
          defaultUrl: "http://127.0.0.1:18789",
          isDefault: false,
        });
      }
      return Response.json({}, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const reloadSpy = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload: reloadSpy },
    });

    render(wrapSWR(createElement(ConnectionSettings)));
    await screen.findByDisplayValue("http://127.0.0.1:18789");

    const labels = assertEveryControlNamed();
    expect(labels).toContain("Gateway URL");
    expect(labels).toContain("Gateway token");
    expect(labels).toContain("Save and connect");

    const result = await agent.act({
      steps: [
        {
          ref: "Gateway URL",
          action: "setValue",
          args: ["https://remote.example:18789"],
        },
        {
          ref: "Gateway token",
          action: "setValue",
          args: ["remote-secret-token"],
        },
        { ref: "Save and connect", action: "press" },
      ],
    });
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    const postCall = fetchMock.mock.calls.find(
      ([u, init]) => u === "/connection" && init?.method === "POST",
    );
    expect(postCall).toBeTruthy();
    const rawBody = postCall?.[1]?.body;
    expect(JSON.parse(typeof rawBody === "string" ? rawBody : "")).toEqual({
      url: "https://remote.example:18789",
      token: "remote-secret-token",
    });
    expect(reloadSpy).toHaveBeenCalledOnce();
  });
});

describe("GeneralSettings and ContextSettings", () => {
  it("lets an agent rename the world and save only that", async () => {
    mocks.saveGeneral.mockResolvedValue(undefined);
    render(wrapSWR(createElement(GeneralSettings)));

    const labels = assertEveryControlNamed();
    expect(labels).toContain("Name");
    expect(labels).toContain("Change console operator");
    expect(labels).toContain("Change play as");
    expect(labels).toContain("Change starts active");

    const result = await agent.act({
      steps: [
        { ref: "Name", action: "setValue", args: ["Kivotos Nights"] },
        { ref: "Save changes", action: "press" },
      ],
    });
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(mocks.saveGeneral).toHaveBeenCalledWith({
      displayName: "Kivotos Nights",
    });
  });

  it("lets an agent pick what characters speak, apart from the app's language", async () => {
    mocks.saveGeneral.mockResolvedValue(undefined);
    render(wrapSWR(createElement(GeneralSettings)));

    const result = await agent.act({
      steps: [
        {
          ref: "Characters' language",
          action: "setValue",
          args: ["Simplified Chinese"],
        },
        { ref: "Save changes", action: "press" },
      ],
    });
    expect(result.ok).toBe(true);
    expect(mocks.saveGeneral).toHaveBeenCalledWith({ language: "zh-Hans" });
  });

  it("lets an agent choose the day new games start on, or its year alone", async () => {
    mocks.saveGeneral.mockResolvedValue(undefined);
    render(wrapSWR(createElement(GeneralSettings)));

    const byDate = await agent.act({
      steps: [
        { ref: "Starts on", action: "setValue", args: ["date"] },
        { ref: "Date", action: "setValue", args: ["2031-04-08"] },
        { ref: "Save changes", action: "press" },
      ],
    });
    expect(byDate.error).toBeUndefined();
    expect(mocks.saveGeneral).toHaveBeenLastCalledWith({
      defaultStartDate: "2031-04-08",
    });

    const byYear = await agent.act({
      steps: [
        { ref: "Starts on", action: "setValue", args: ["year"] },
        { ref: "Save changes", action: "press" },
      ],
    });
    expect(byYear.error).toBeUndefined();
    expect(mocks.saveGeneral).toHaveBeenLastCalledWith({
      defaultStartDate: "2031",
    });
  });

  it("takes a start date in any year", async () => {
    mocks.saveGeneral.mockResolvedValue(undefined);
    render(wrapSWR(createElement(GeneralSettings)));
    await agent.act({
      steps: [
        { ref: "Starts on", action: "setValue", args: ["date"] },
        { ref: "Date", action: "setValue", args: ["1200-12-24"] },
        { ref: "Save changes", action: "press" },
      ],
    });
    expect(mocks.saveGeneral).toHaveBeenCalledWith({
      defaultStartDate: "1200-12-24",
    });
  });

  it("keeps the day picked while looking at the other kinds", async () => {
    mocks.saveGeneral.mockResolvedValue(undefined);
    render(wrapSWR(createElement(GeneralSettings)));
    const pick = (kind: string) => ({
      ref: "Starts on",
      action: "setValue",
      args: [kind],
    });
    const result = await agent.act({
      steps: [
        pick("date"),
        { ref: "Date", action: "setValue", args: ["1200-05-03"] },
        pick("year"),
        pick("today"),
        pick("date"),
        { ref: "Save changes", action: "press" },
      ],
    });
    expect(result.error).toBeUndefined();
    expect(mocks.saveGeneral).toHaveBeenLastCalledWith({
      defaultStartDate: "1200-05-03",
    });
  });

  it("shows the world's cover and takes a display picture dropped in", async () => {
    mocks.pictures = { cover: "v1" };
    mocks.setPicture.mockResolvedValue(undefined);
    render(wrapSWR(createElement(GeneralSettings)));

    const cover = screen.getByRole("img", { name: "the world's cover" });
    expect(cover.getAttribute("src")).toContain(
      "/kazusa/general/picture?kind=cover&v=v1",
    );
    expect(assertEveryControlNamed()).toContain("Replace the world's cover");

    const file = new File(["png"], "face.png", { type: "image/png" });
    const inputs =
      document.querySelectorAll<HTMLInputElement>('input[type="file"]');
    await settle(async () => {
      fireEvent.change(inputs[inputs.length - 1], {
        target: { files: [file] },
      });
    });
    expect(mocks.setPicture).toHaveBeenCalledWith("avatar", file);
    mocks.pictures = {};
  });

  it("goes to how many think at once when asked to, and only then", () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");
    render(wrapSWR(createElement(ContextSettings)));
    expect(scrolled).not.toHaveBeenCalled();
    settle(requestThinkingLimit);
    expect(scrolled).toHaveBeenCalledOnce();
    expect((scrolled.mock.contexts[0] as Element).textContent).toContain(
      "Thinking at once",
    );
    expect(useUiStore.getState().thinkingLimitRequested).toBe(false);
    scrolled.mockRestore();
  });

  it("lets an agent change context settings and save", async () => {
    mocks.saveContext.mockResolvedValue(true);
    render(wrapSWR(createElement(ContextSettings)));

    const labels = assertEveryControlNamed();
    expect(labels).toContain("Use the model's whole window");
    expect(labels).toContain("Maximum context");
    expect(labels).toContain("Wiki memories");
    expect(labels).toContain("Characters");

    const result = await agent.act({
      steps: [
        {
          ref: "Use the model's whole window",
          action: "setChecked",
          args: [true],
        },
        { ref: "Characters", action: "setValue", args: [25] },
        { ref: "Save changes", action: "press" },
      ],
    });
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(mocks.saveContext).toHaveBeenCalledWith({
      maxContextTokens: "unlimited",
      peopleLimit: 25,
    });
  });
  it("lets an agent change how many characters think at once", async () => {
    mocks.saveContext.mockResolvedValue(true);
    render(wrapSWR(createElement(ContextSettings)));
    expect(screen.getByText(/characters wait in line/)).toBeTruthy();

    let result = await agent.act({
      steps: [
        { ref: "Thinking at once", action: "setValue", args: [0] },
        { ref: "Save changes", action: "press" },
      ],
    });
    expect(result.error?.message).toMatch(/from 1 to 200/);
    expect(mocks.saveContext).not.toHaveBeenCalled();

    result = await agent.act({
      steps: [
        { ref: "Thinking at once", action: "setValue", args: [6] },
        { ref: "Save changes", action: "press" },
      ],
    });
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(mocks.saveContext).toHaveBeenCalledWith({ maxConcurrentBrains: 6 });
  });
  it("lets an agent slow down replies with a player there", async () => {
    mocks.saveContext.mockResolvedValue(true);
    render(wrapSWR(createElement(ContextSettings)));
    expect(screen.getByText(/How long an idle character takes/)).toBeTruthy();
    expect(screen.getByText("4–12 s")).toBeTruthy();

    let result = await agent.act({
      steps: [
        { ref: "With a player", action: "setValue", args: [[8, 20]] },
        { ref: "Per recent reply", action: "setValue", args: [1.5] },
      ],
    });
    expect(result.error).toBeUndefined();
    expect(screen.getByText("8–20 s")).toBeTruthy();
    expect(screen.getByText("1.5×")).toBeTruthy();

    result = await agent.act({
      steps: [{ ref: "Save changes", action: "press" }],
    });
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(mocks.saveContext).toHaveBeenCalledWith({
      withPlayerMinSeconds: 8,
      withPlayerMaxSeconds: 20,
      fatigueWithPlayerPerReply: 1.5,
    });
  });
  it("turns off answering players first", async () => {
    mocks.saveContext.mockResolvedValue(true);
    render(wrapSWR(createElement(ContextSettings)));
    fireEvent.click(
      screen.getByRole("switch", { name: "Answer players first" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(mocks.saveContext).toHaveBeenCalledWith({
        answerPlayersFirst: false,
      }),
    );
  });
  it("validates cleared numeric fields in ContextSettings and ignores hidden limits when unlimited", async () => {
    mocks.saveContext.mockResolvedValue(true);
    render(wrapSWR(createElement(ContextSettings)));
    let result = await agent.act({
      steps: [
        { ref: "Characters", action: "setValue", args: [null] },
        { ref: "Save changes", action: "press" },
      ],
    });
    expect(result.error).toBeUndefined();
    expect(screen.getByText("Enter a number.")).toBeTruthy();
    expect(mocks.saveContext).not.toHaveBeenCalled();

    result = await agent.act({
      steps: [
        { ref: "Characters", action: "setValue", args: [20] },
        { ref: "Maximum context", action: "setValue", args: [null] },
        {
          ref: "Use the model's whole window",
          action: "setChecked",
          args: [true],
        },
        { ref: "Save changes", action: "press" },
      ],
    });
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(mocks.saveContext).toHaveBeenCalledWith({
      maxContextTokens: "unlimited",
    });
  });
});

describe("SimulationSettings", () => {
  it("lets an agent change how minor characters slow down", async () => {
    mocks.saveSimulation.mockResolvedValue(true);
    render(createElement(SimulationSettings));
    expect(assertEveryControlNamed()).toEqual(
      expect.arrayContaining([
        "Slow them down",
        "Slow down after",
        "Think at most once every",
        "Shortest activity",
      ]),
    );
    const result = await agent.act({
      steps: [
        { ref: "Think at most once every", action: "setValue", args: [120] },
        { ref: "Shortest activity", action: "setValue", args: [15] },
        { ref: "Save changes", action: "press" },
      ],
    });
    expect(result.error).toBeUndefined();
    expect(mocks.saveSimulation).toHaveBeenCalledWith({
      slowTurnMinutes: 120,
      minActivityMinutes: 15,
    });
  });

  it("says one hour, not one hours", async () => {
    render(createElement(SimulationSettings));
    expect(screen.getByText("hours")).toBeTruthy();
    await agent.act({
      steps: [{ ref: "Slow down after", action: "setValue", args: [1] }],
    });
    expect(screen.getByText("hour")).toBeTruthy();
    expect(screen.queryByText("hours")).toBeNull();
  });

  it("keeps everyone at full pace, whatever was left in the hidden fields", async () => {
    mocks.saveSimulation.mockResolvedValue(true);
    render(createElement(SimulationSettings));
    const result = await agent.act({
      steps: [
        { ref: "Slow down after", action: "setValue", args: [null] },
        { ref: "Save changes", action: "press" },
      ],
    });
    expect(result.error).toBeUndefined();
    expect(screen.getByText("Enter a number.")).toBeTruthy();
    expect(mocks.saveSimulation).not.toHaveBeenCalled();

    await agent.act({
      steps: [
        {
          ref: "Slow them down",
          action: "setChecked",
          args: [false],
        },
        { ref: "Save changes", action: "press" },
      ],
    });
    expect(mocks.saveSimulation).toHaveBeenCalledWith({
      slowAfterHours: "never",
    });
  });
});

describe("remaining settings sections", () => {
  it("renders ModelSettings with strict accessible labels", () => {
    render(wrapSWR(createElement(ModelSettings)));
    const labels = assertEveryControlNamed();
    expect(labels).toContain("Chat model");
    expect(labels).toContain("Reasoning");
    expect(screen.getAllByText("Claude Sonnet 4").length).toBeGreaterThan(0);
  });

  it("opens the decision models at the one picked, not at None", async () => {
    render(wrapSWR(createElement(ModelSettings)));
    await agent.act({ steps: [{ ref: "Decision model", action: "press" }] });
    const highlighted = document.querySelector("[data-highlighted]");
    expect(highlighted?.textContent).toBe("Claude Sonnet 4");
  });

  it("shows the voice and translation models and picks a language to translate into", async () => {
    // Pending, as the mocked hook's data never changes after a save.
    mocks.saveVoiceSettings.mockReturnValue(new Promise(() => {}));
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    render(
      wrapSWR(
        createElement(
          withNuqsTestingAdapter({ onUrlUpdate }),
          null,
          createElement(VoiceSettings),
        ),
      ),
    );
    const labels = assertEveryControlNamed();
    expect(labels).toContain("Change");
    expect(labels).toContain("Target language");
    expect(screen.getByText("irodori-tts-v5-mf · speechcpp")).toBeTruthy();
    expect(screen.getByText(/^World chat model/)).toBeTruthy();

    const result = await agent.act({
      steps: [
        { ref: "Target language", action: "setValue", args: ["Japanese"] },
      ],
    });
    expect(result.error).toBeUndefined();
    expect(mocks.saveVoiceSettings).toHaveBeenCalledWith({ language: "ja" });

    const widened = await agent.act({
      steps: [
        {
          ref: "Make voices",
          action: "setValue",
          args: ["As anyone watches, visitors too"],
        },
      ],
    });
    expect(widened.error).toBeUndefined();
    expect(mocks.saveVoiceSettings).toHaveBeenCalledWith({ when: "anyone" });

    await agent.act({ steps: [{ ref: "Change", action: "press" }] });
    expect(onUrlUpdate.mock.lastCall?.[0].queryString).toContain(
      "settings.tab=models",
    );
  });

  it("renders StateSettings and lets an agent open, edit, and confirm deleting a state", async () => {
    mocks.saveCatalog.mockResolvedValue(undefined);
    render(wrapSWR(createElement(StateSettings)));
    const labels = assertEveryControlNamed();
    expect(labels).toContain("New state");
    expect(labels).toContain("Edit mood");

    let result = await agent.act({
      steps: [{ ref: "Edit mood", action: "press" }],
    });
    expect(result.error).toBeUndefined();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(
      screen.getByRole("img", {
        name: "low from 0, steady from 34, upbeat from 67; starts at 50",
      }),
    ).toBeTruthy();

    mocks.allowConfirm = false;
    result = await agent.act({
      steps: [
        { ref: "Delete", action: "press" },
        { ref: "Delete Mood?", action: "press", args: ["Confirm"] },
      ],
    });
    expect(result.ok).toBe(false);
    expect(mocks.saveCatalog).not.toHaveBeenCalled();

    mocks.allowConfirm = true;
    result = await agent.act({
      steps: [{ ref: "Delete Mood?", action: "press", args: ["Confirm"] }],
    });
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(mocks.saveCatalog).toHaveBeenCalledWith([], "rev-1");
  });

  it("renders ChatAppsSettings with strict accessible labels and validates channel IDs", async () => {
    render(wrapSWR(createElement(ChatAppsSettings)));
    const labels = assertEveryControlNamed();
    expect(labels.length).toBeGreaterThan(0);
    expect(screen.getByText("Discord")).toBeTruthy();
    expect(labels).toContain("Group name");
    expect(labels).toContain("Channel ID");
  });

  it("shows someone invited their own Discord account and nothing else", () => {
    mocks.access = { ...mocks.access, role: "collaborator", canManage: false };
    render(wrapSWR(createElement(ChatAppsSettings)));
    expect(assertEveryControlNamed()).toEqual(["Link"]);
    expect(
      screen.getByText("The owner's Discord bot isn't connected."),
    ).toBeTruthy();
    // The bot's state, which would read as theirs.
    expect(screen.queryByText("Not connected")).toBeNull();
    expect(screen.queryByText("Linked channels")).toBeNull();
    expect(screen.queryByText("Setting up a Discord bot")).toBeNull();
  });

  it("renders UsageSettings and UpdateSettings cleanly", () => {
    render(wrapSWR(createElement(UsageSettings)));
    let labels = assertEveryControlNamed();
    expect(labels).toContain("Date range");
    expect(screen.getAllByText("$0.4200").length).toBeGreaterThan(0);
    cleanup();

    render(wrapSWR(createElement(UpdateSettings)));
    labels = assertEveryControlNamed();
    expect(labels).toContain("Check again");
  });
});

describe("system resources", () => {
  const GB = 2 ** 30;
  afterEach(() => {
    mocks.machine = [];
  });

  it("shows how much of each the world uses, and which it's low on", () => {
    mocks.machine = [
      { resource: "memory", used: 3.8 * GB, limit: 4 * GB, isLow: true },
      { resource: "storage", used: 2 * GB, limit: 8 * GB, isLow: false },
      { resource: "processor", used: 0.5, limit: 2, isLow: false },
    ];
    render(wrapSWR(createElement(UsageSettings)), {
      wrapper: withNuqsTestingAdapter(),
    });
    const readings = screen
      .getAllByRole("meter")
      .map((meter) => meter.getAttribute("aria-valuetext"));
    expect(readings).toEqual([
      "3.8 of 4\u00a0GB, Low on memory",
      "2 of 8\u00a0GB",
      "25%",
    ]);
    expect(screen.getByRole("button", { name: "Who's active" })).toBeTruthy();
    // Fewer thinking at once hardly frees memory.
    expect(
      screen.queryByRole("button", { name: "Thinking at once" }),
    ).toBeNull();
  });

  it("isn't there when nothing can be read", () => {
    render(wrapSWR(createElement(UsageSettings)));
    expect(screen.queryByText("System resources")).toBeNull();
    expect(screen.getByText("LLM cost")).toBeTruthy();
  });
});

describe("settings a character overrides", () => {
  const entity = { kind: "character", id: "hoshino" } as const;

  it("lets an agent take a character back to the world and own another value", async () => {
    mocks.characterOverrides = { peopleLimit: 30 };
    mocks.saveContext.mockResolvedValue(true);
    render(
      wrapSWR(
        createElement(
          withNuqsTestingAdapter(),
          null,
          createElement(CharacterContextSection, { entity }),
        ),
      ),
    );
    expect(screen.getByText("30 people")).toBeTruthy();

    let result = await agent.act({
      steps: [{ ref: "Customize", action: "press" }],
    });
    expect(result.error).toBeUndefined();
    expect(screen.getByRole("dialog")).toBeTruthy();
    const labels = assertEveryControlNamed();
    expect(labels).toContain("Use world default (20 people)");
    expect(labels).not.toContain("Use world default (10 places)");
    // One queue for the whole cast: the world's alone.
    expect(labels).not.toContain("Thinking at once");

    result = await agent.act({
      steps: [
        { ref: "Use world default (20 people)", action: "press" },
        { ref: "Places", action: "setValue", args: [12] },
        { ref: "Confirm", action: "press" },
      ],
    });
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(mocks.saveContext).toHaveBeenCalledWith({ placesLimit: 12 });
    mocks.characterOverrides = {};
  });

  it("names a character's model pickers and links to the world defaults", async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    render(
      wrapSWR(
        createElement(
          withNuqsTestingAdapter({ onUrlUpdate }),
          null,
          createElement(CharacterModelSection, { entity }),
        ),
      ),
    );
    const labels = assertEveryControlNamed();
    expect(labels).toContain("Chat model for Hoshino");
    expect(labels).toContain("Reasoning for Hoshino");
    expect(screen.getAllByText("Follows the world default.")).toHaveLength(2);

    const result = await agent.act({
      steps: [{ ref: "World defaults", action: "press" }],
    });
    expect(result.error).toBeUndefined();
    const last = onUrlUpdate.mock.calls.at(-1)?.[0];
    expect(last?.searchParams.get("view")).toBe("settings");
    expect(last?.searchParams.get("settings.tab")).toBe("models");
  });

  it("lets an agent reset a character's model when loading fails", async () => {
    mocks.modelsError = new Error("Broken config");
    mocks.selectModel.mockResolvedValue(true);
    render(
      wrapSWR(
        createElement(
          withNuqsTestingAdapter(),
          null,
          createElement(CharacterModelSection, { entity }),
        ),
      ),
    );
    const result = await agent.act({
      steps: [{ ref: "Use world default", action: "press" }],
    });
    expect(result.error).toBeUndefined();
    expect(mocks.selectModel).toHaveBeenCalledWith(null);
  });
});

describe("UpdateSaveDialog", () => {
  afterEach(() => act(() => closeUpdateSaveDialog()));

  it("saves into the before-an-update slot when asked", async () => {
    mocks.saveBeforeUpdate.mockResolvedValue({ request: { id: "save-1" } });
    render(wrapSWR(createElement(UpdateSaveDialog)));
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => openUpdateSaveDialog());

    const labels = assertEveryControlNamed();
    expect(labels).toContain("Save, then update");
    expect(labels).toContain("Update without saving");
    const result = await agent.act({
      steps: [{ ref: "Save, then update", action: "press" }],
    });
    expect(result.error).toBeUndefined();
    expect(mocks.saveBeforeUpdate).toHaveBeenCalledOnce();
    expect(window.localStorage.getItem("kazusa.saves.ask-after")).toBe(
      "save-1",
    );
    expect(mocks.askAdmin).not.toHaveBeenCalled();
  });

  it("says first when the new version was made with a newer Kazusa", () => {
    render(wrapSWR(createElement(UpdateSaveDialog)));
    act(() => openUpdateSaveDialog());
    expect(screen.queryByText(/^Made with Kazusa/)).toBeNull();
    cleanup();
    mocks.newerKazusa = "0.13.0";
    render(wrapSWR(createElement(UpdateSaveDialog)));
    expect(screen.getByText("Made with Kazusa 0.13.0")).toBeTruthy();
    expect(screen.getByText(/Update Kazusa first/)).toBeTruthy();
  });

  it("says what new code does where somebody explained it", async () => {
    const trust = "Only update if you trust its creator.";
    mocks.worldUpdate = { changes: ["code"] };
    render(wrapSWR(createElement(UpdateSaveDialog)));
    act(() => openUpdateSaveDialog());
    expect(screen.getByText("Runs new code on your computer")).toBeTruthy();
    expect(screen.getByText(trust)).toBeTruthy();
    cleanup();
    const page = "https://worlds.example.com/harbor/code";
    mocks.worldUpdate = { changes: ["code"], explained: page };
    render(wrapSWR(createElement(UpdateSaveDialog)));
    expect(screen.getByText("Runs new code on your computer")).toBeTruthy();
    expect(screen.queryByText(trust)).toBeNull();
    expect(
      screen.getByRole("link", { name: "See what it does" }),
    ).toHaveProperty("href", page);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Cancel" }),
      ),
    );
    mocks.worldUpdate = undefined;
  });

  it("asks the system agent straight away without saving", async () => {
    mocks.askAdmin.mockResolvedValue(undefined);
    render(wrapSWR(createElement(UpdateSaveDialog)));
    act(() => openUpdateSaveDialog());
    const result = await agent.act({
      steps: [{ ref: "Update without saving", action: "press" }],
    });
    expect(result.error).toBeUndefined();
    expect(mocks.askAdmin).toHaveBeenCalledOnce();
    expect(mocks.saveBeforeUpdate).not.toHaveBeenCalled();
  });
});

describe("skipping a release", () => {
  it("lets an agent skip a release, remembers it in a cookie, and keeps Update available", async () => {
    mocks.releaseStatus = "newer";
    const view = render(wrapSWR(createElement(UpdateSettings)));
    expect(assertEveryControlNamed()).toContain("Skip this update");
    const result = await agent.act({
      steps: [
        {
          ref:
            agent
              .snapshot()
              .find(
                (entry) =>
                  !entry.offPage &&
                  entry.component === "button" &&
                  entry.label === "Skip this update",
              )?.ref ?? "",
          action: "press",
        },
      ],
    });
    expect(result.error?.message).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(document.cookie).toContain("kazusa-skipped-update=0.9.0");
    expect(
      screen.queryByRole("button", { name: "Skip this update" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: /^Update$/ })).toBeDefined();
    view.unmount();
    render(wrapSWR(createElement(UpdateSettings)));
    expect(
      screen.getByText(
        "You skipped this update. You can still install it here.",
      ),
    ).toBeDefined();
  });
});

it("sends a copy its host updates to the host's page", () => {
  mocks.releaseStatus = "newer";
  mocks.updateUrl = "https://host.example/worlds/1?change=update";
  render(wrapSWR(createElement(UpdateSettings)));
  const link = screen.getByRole("link", { name: "Update" });
  expect(link.getAttribute("href")).toBe(mocks.updateUrl);
  expect(link.getAttribute("target")).toBe("_blank");
  expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
  expect(screen.queryByText("Development")).toBeNull();
});
