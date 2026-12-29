// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { CUSTOM_MODELS_MAX, type ProviderSummary } from "@kazusa/client";
import { createElement } from "react";
import { createTranslator } from "use-intl";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { andList } from "@/lib/format";
import { render } from "@/lib/i18n/testing";
import en from "@/messages/en.json";
import { createAgent } from "@/ui/agent";
import { hostOf, modelFacts } from "./custom-provider-dialog";
import { ModelSettings } from "./model-settings";
import { ProviderSettings, providerProblem } from "./provider-settings";
import { removalNote, runsLine, usesByProvider } from "./provider-uses";

declare global {
  var __UI_SDK_STRICT__: boolean | undefined;
}

const own: ProviderSummary = {
  id: "custom-1",
  label: "Desk box",
  keyName: "",
  key: "profile",
  address: "http://192.168.1.20:8000/v1",
  custom: {
    keyed: true,
    models: [{ id: "llama-3.3-70b", name: "llama-3.3-70b", use: "chat" }],
  },
};
const openai: ProviderSummary = {
  id: "openai",
  label: "OpenAI",
  keyName: "OPENAI_API_KEY",
  key: "none",
};

const mocks = vi.hoisted(() => ({
  providers: [] as unknown[],
  saveKey: vi.fn(),
  saveCustom: vi.fn(),
  removeKey: vi.fn(),
  lookUpModels: vi.fn(),
  character: undefined as string | undefined,
  catalogIn: true,
  byHand: false,
}));

vi.mock("@/lib/source/models/http", async (original) => ({
  ...(await original<object>()),
  lookUpModels: mocks.lookUpModels,
}));
vi.mock("@/lib/source/provider", () => ({
  useSources: () => ({ world: { console: { agent: "console" } } }),
}));
vi.mock("@/hooks/use-providers", () => ({
  useProviderLabel: () => (provider: string) => provider,
  useProviders: () => ({
    data: { providers: mocks.providers, pauseOnProblem: true },
    saveKey: mocks.saveKey,
    saveCustom: mocks.saveCustom,
    removeKey: mocks.removeKey,
    setPause: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-models", () => ({
  useModels: () => ({
    enabled: true,
    data: mocks.catalogIn
      ? {
          current: mocks.character,
          models: [
            {
              ref: "custom-1/llama-3.3-70b",
              name: "llama-3.3-70b",
              provider: "custom-1",
              available: mocks.providers.includes(own),
            },
            {
              ref: "vllm/qwen3",
              name: "qwen3",
              provider: "vllm",
              available: mocks.byHand,
            },
          ],
          providers: [],
        }
      : undefined,
    refresh: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-model-roles", () => {
  const none = () => ({ data: { options: [] } });
  return {
    useDecisionModels: none,
    useEmbeddingModels: none,
    useNightModels: none,
    usePictureModels: none,
    useVoiceModels: none,
    useVoiceSettings: () => ({ data: {} }),
  };
});

beforeAll(() => {
  globalThis.__UI_SDK_STRICT__ = true;
  document.head.append(
    Object.assign(document.createElement("style"), {
      textContent: "[popover] { display: block !important }",
    }),
  );
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  mocks.providers = [own, openai];
  mocks.character = undefined;
  mocks.catalogIn = true;
  mocks.byHand = false;
  mocks.lookUpModels.mockResolvedValue({
    address: "http://localhost:8000/v1",
    models: [
      { id: "qwen3-32b", name: "qwen3-32b", use: "chat" },
      { id: "bge-m3", name: "bge-m3", use: "memory" },
    ],
  });
  mocks.saveCustom.mockResolvedValue(own);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const type = (name: string, value: string) =>
  fireEvent.change(field(name), { target: { value } });

async function openCustomForm() {
  render(createElement(ProviderSettings));
  press("Add provider");
  fireEvent.click(
    await screen.findByRole("option", { name: /OpenAI-compatible provider/ }),
  );
  await screen.findByLabelText("Server address");
}

it("groups what each provider runs", () => {
  const tUses = createTranslator({
    locale: "en",
    messages: en,
    namespace: "settingsPages.providers.uses",
  });
  const list = (items: readonly string[]) => andList(items, "en");
  const runsFormat = {
    runs: (used: string) => tUses("runs", { uses: used }),
    notUsedYet: tUses("notUsedYet"),
    list,
  };
  const removalFormat = {
    removalRuns: (used: string) => tUses("removalRuns", { uses: used }),
    removalRunsOwn: (used: string) => tUses("removalRunsOwn", { uses: used }),
    removalUnused: tUses("removalUnused"),
    removalUnusedOwn: tUses("removalUnusedOwn"),
    list,
  };
  const uses = usesByProvider([
    ["characters", "custom-1/my-org/qwen"],
    ["console", undefined],
    ["decisions", "openrp/typesafe/jev"],
    ["memory search", "custom-1/bge-m3"],
  ]);
  expect(uses.get("custom-1")).toEqual(["characters", "memory search"]);
  expect(uses.get("openrp")).toEqual(["decisions"]);
  expect(runsLine(uses.get("custom-1"), runsFormat)).toBe(
    "Runs characters and memory search",
  );
  expect(runsLine(undefined, runsFormat)).toBe("Not used yet");
  expect(removalNote(uses.get("openrp"), false, removalFormat)).toBe(
    "It runs decisions, which will need another model. So will any character set to one of its models.",
  );
  expect(removalNote(undefined, true, removalFormat)).toContain(
    "model list are forgotten",
  );
});

it("says what is wrong with a provider", () => {
  const t = createTranslator({
    locale: "en",
    messages: en,
    namespace: "settingsPages.providers.problem",
  });
  const problemMessages = {
    authRejectedLabel: t("authRejectedLabel"),
    authRejectedDetail: t("authRejectedDetail"),
    unavailableLabel: t("unavailableLabel"),
    unavailableDetail: t("unavailableDetail"),
    unavailableDetailAt: (address: string) =>
      t("unavailableDetailAt", { address }),
    noModelsLabel: t("noModelsLabel"),
    noModelsLocal: (label: string) => t("noModelsLocal", { label }),
    noModelsLocalAt: (label: string, address: string) =>
      t("noModelsLocalAt", { label, address }),
    noModelsRemote: t("noModelsRemote"),
  };
  const row = { provider: own, models: 1, status: undefined };
  expect(providerProblem(row, problemMessages)).toBeUndefined();
  expect(
    providerProblem({ ...row, status: "auth-rejected" }, problemMessages)?.[0],
  ).toBe("Key rejected");
  expect(
    providerProblem({ ...row, status: "unavailable" }, problemMessages)?.[1],
  ).toBe("It didn't answer at 192.168.1.20:8000/v1.");
  expect(providerProblem({ ...row, models: 0 }, problemMessages)?.[0]).toBe(
    "No models",
  );
});

it("names a server by its host and sums a model up", () => {
  const tDialog = createTranslator({
    locale: "en",
    messages: en,
    namespace: "settingsPages.providers.customDialog",
  });
  expect(hostOf("http://localhost:8000/v1")).toBe("localhost:8000");
  expect(hostOf("localhost:8000/v1")).toBe("localhost:8000");
  expect(hostOf(`https://${"a".repeat(80)}.example`)).toHaveLength(60);
  expect(
    modelFacts(
      {
        id: "org/qwen",
        name: "qwen",
        use: "chat",
        contextWindow: 40_960,
        pictures: true,
      },
      {
        seesPictures: tDialog("factsSeesPictures"),
        reasons: tDialog("factsReasons"),
      },
    ),
  ).toBe("org/qwen · 41K · sees pictures");
});

it("adds a provider from its address, with the models it lists", async () => {
  await openCustomForm();
  type("Server address", "localhost:8000");
  press("Find models");
  await screen.findByRole("button", { name: "Details of bge-m3" });
  expect(field("Server address").value).toBe("http://localhost:8000/v1");
  expect(field("Provider name").value).toBe("localhost:8000");

  press("Remove qwen3-32b");
  press("Confirm");
  await waitFor(() =>
    expect(mocks.saveCustom).toHaveBeenCalledWith({
      address: "http://localhost:8000/v1",
      label: "localhost:8000",
      models: [{ id: "bge-m3", name: "bge-m3", use: "memory" }],
    }),
  );
  await waitFor(() =>
    expect(screen.queryByLabelText("Server address")).toBeNull(),
  );
});

async function addModel(id: string) {
  const input = field("Add a model");
  input.focus();
  fireEvent.change(input, { target: { value: id } });
  fireEvent.click(await screen.findByText(`Add “${id}”`));
  await screen.findByRole("button", { name: `Details of ${id}` });
}

it("names a server by its address when it has no name", async () => {
  await openCustomForm();
  type("Server address", "localhost:8000");
  await addModel("my-model");
  press("Confirm");
  await waitFor(() =>
    expect(mocks.saveCustom).toHaveBeenCalledWith(
      expect.objectContaining({ label: "localhost:8000" }),
    ),
  );
});

it("keeps a model added while the server is asked", async () => {
  const answer = Promise.withResolvers<unknown>();
  mocks.lookUpModels.mockReturnValue(answer.promise);
  await openCustomForm();
  type("Server address", "localhost:8000");
  press("Find models");
  await addModel("my-hidden");
  answer.resolve({
    address: "http://localhost:8000/v1",
    models: [{ id: "other", name: "other", use: "chat" }],
  });
  await waitFor(() =>
    expect(field("Server address").value).toBe("http://localhost:8000/v1"),
  );
  expect(
    screen.getByRole("button", { name: "Details of my-hidden" }),
  ).toBeTruthy();
});

it("stays open while it saves, to say how that went", async () => {
  const save = Promise.withResolvers<unknown>();
  mocks.saveCustom.mockReturnValue(save.promise);
  await openCustomForm();
  type("Server address", "localhost:8000");
  press("Find models");
  await screen.findByRole("button", { name: "Details of bge-m3" });
  press("Remove qwen3-32b");
  press("Remove bge-m3");
  await addModel("my-model");
  field("Provider name").focus();
  press("Confirm");
  await waitFor(() => expect(mocks.saveCustom).toHaveBeenCalled());
  // What is added now wouldn't be in what is being saved.
  expect(field("Add a model").disabled).toBe(true);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Add all 2" })
      .disabled,
  ).toBe(true);
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "Escape",
  });
  save.reject(new Error("Kazusa is too busy."));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Kazusa is too busy.",
  );
  fireEvent.keyDown(field("Server address"), { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByLabelText("Server address")).toBeNull(),
  );
});

it("offers a long list instead of adding all of it", async () => {
  mocks.lookUpModels.mockResolvedValue({
    address: "https://proxy.example/v1",
    models: Array.from({ length: 40 }, (_, i) => ({
      id: `model-${i}`,
      name: `model-${i}`,
      use: "chat",
    })),
  });
  await openCustomForm();
  type("Server address", "proxy.example");
  press("Find models");
  await screen.findByRole("button", { name: "Add all 40" });
  expect(screen.queryByRole("button", { name: /^Details of/ })).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Confirm" }).disabled,
  ).toBe(true);
  press("Add all 40");
  expect(screen.getAllByRole("button", { name: /^Details of/ })).toHaveLength(
    40,
  );
});

it("offers no more models than a provider holds", async () => {
  mocks.lookUpModels.mockResolvedValue({
    address: "https://proxy.example/v1",
    models: Array.from({ length: CUSTOM_MODELS_MAX + 1 }, (_, i) => ({
      id: `model-${i}`,
      name: `model-${i}`,
      use: "chat",
    })),
  });
  await openCustomForm();
  type("Server address", "proxy.example");
  press("Find models");
  expect(await screen.findByText(/holds up to 500 models/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Add all/ })).toBeNull();
  expect(field("Add a model").disabled).toBe(false);
});

it("says why the server wouldn't answer, and keeps what was typed", async () => {
  mocks.lookUpModels.mockRejectedValue(new Error("The server asks for a key."));
  await openCustomForm();
  type("Server address", "localhost:8000");
  press("Find models");
  expect((await screen.findByRole("alert")).textContent).toBe(
    "The server asks for a key.",
  );
  expect(field("Server address").value).toBe("localhost:8000");
});

it("edits a provider without asking for its key again", async () => {
  render(createElement(ProviderSettings));
  press("Desk box options");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
  await screen.findByLabelText("Server address");
  expect(field("Server API key").placeholder).toBe("Keep the key it has");
  type("Provider name", "Attic box");
  press("Confirm");
  await waitFor(() =>
    expect(mocks.saveCustom).toHaveBeenCalledWith({
      provider: "custom-1",
      address: own.address,
      label: "Attic box",
      models: own.custom?.models,
    }),
  );
});

it("opens the editor from the keyboard", async () => {
  render(createElement(ProviderSettings));
  press("Desk box options");
  await screen.findByRole("menu");
  const key = (name: string) =>
    fireEvent.keyDown(document.activeElement ?? document.body, { key: name });
  await waitFor(() => {
    key("ArrowDown");
    expect(document.activeElement?.textContent).toBe("Edit");
  });
  key("Enter");
  expect(await screen.findByLabelText("Server address")).toBeTruthy();
});

it("says what stops before removing a provider", async () => {
  mocks.character = "custom-1/llama-3.3-70b";
  render(createElement(ProviderSettings));
  press("Desk box options");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog.textContent).toContain("It runs characters and console");
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(mocks.removeKey).toHaveBeenCalledWith("custom-1"));
});

it("invites a first provider when there is none", () => {
  mocks.providers = [openai];
  render(createElement(ProviderSettings));
  expect(screen.getByText(/Characters need a model/)).toBeTruthy();
  expect(screen.queryByRole("switch")).toBeNull();
});

it("shows what uses models only once there is a provider", () => {
  const titles = () =>
    screen.getAllByRole("heading").map((heading) => heading.textContent);
  mocks.providers = [openai];
  const { rerender } = render(createElement(ModelSettings));
  expect(titles()).toContain("Providers");
  expect(titles()).not.toContain("Main models");
  expect(titles()).not.toContain("Helpers");

  mocks.providers = [own, openai];
  rerender(createElement(ModelSettings));
  expect(titles()).toEqual(
    expect.arrayContaining(["Providers", "Main models", "Helpers"]),
  );
});

it("keeps the model rows for a provider written into openclaw.json", () => {
  mocks.providers = [openai];
  mocks.byHand = true;
  render(createElement(ModelSettings));
  expect(screen.getByRole("heading", { name: "Main models" })).toBeTruthy();
  expect(screen.queryByText(/Characters need a model/)).toBeNull();
});

it("doesn't invite a first provider before it knows there is none", () => {
  mocks.providers = [openai];
  mocks.catalogIn = false;
  render(createElement(ModelSettings));
  expect(screen.getByText("Loading providers…")).toBeTruthy();
  expect(screen.queryByText(/Characters need a model/)).toBeNull();
});

it("lets an agent add a provider", async () => {
  await openCustomForm();
  const agent = createAgent();
  const typed = await agent.act({
    steps: [
      {
        ref: "Server address",
        action: "setValue",
        args: ["http://localhost:8000/v1"],
      },
      { ref: "Find models", action: "press" },
    ],
  });
  expect(typed.error).toBeUndefined();
  await screen.findByRole("button", { name: "Details of bge-m3" });
  const saved = await agent.act({
    steps: [{ ref: "Confirm", action: "press" }],
  });
  expect(saved.error).toBeUndefined();
  await waitFor(() => expect(mocks.saveCustom).toHaveBeenCalledOnce());
});
