// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { createElement } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { render } from "@/lib/i18n/testing";
import type { SetupStatus, WorldOption } from "@/lib/setup/setup";
import { resetPreferences } from "@/lib/state/preferences-store";
import { createAgent } from "@/ui/agent";
import { AccessGate } from "./access-gate";
import { SetupGuide } from "./setup-guide";
import { StartOver } from "./start-over";

declare global {
  var __UI_SDK_STRICT__: boolean | undefined;
}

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
  resetPreferences();
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const WORLD_WITH_DEFAULT: WorldOption = {
  id: "kivotos",
  downloaded: true,
  title: "Kivotos",
  description: "Students and clubs.",
  includes: [],
  systemAgent: "arona",
  groupNames: {
    sweets: "After-School Sweets Club",
    trinity: "Trinity General School",
  },
  groups: [
    {
      field: "groups",
      groups: [
        { name: "After-School Sweets Club", ids: ["airi", "kazusa"] },
        { name: "Trinity General School", ids: ["airi", "kazusa", "hifumi"] },
      ],
    },
  ],
  defaultCast: ["airi", "kazusa"],
  defaultUserCharacter: "kazusa",
  startDate: "2027-04-08",
  characters: [
    {
      id: "airi",
      name: "Airi Kurimura",
      summary: "Loves mint-chocolate ice cream.",
      groups: ["sweets", "trinity"],
      aliases: ["mint"],
    },
    {
      id: "hifumi",
      name: "Hifumi Ajitani",
      summary: "Admires Peroro-sama.",
      groups: ["trinity"],
    },
    {
      id: "kazusa",
      name: "Kazusa Kyouyama",
      summary: "Cool and aloof sweets club member.",
      groups: ["sweets", "trinity"],
    },
  ],
};

function makeStatus(overrides: Partial<SetupStatus> = {}): SetupStatus {
  return {
    configured: false,
    worlds: [WORLD_WITH_DEFAULT],
    providers: [
      {
        id: "openrp",
        label: "OpenRP",
        keysUrl: "https://openrp.ai/settings/api-keys",
      },
      { id: "openrouter", label: "OpenRouter" },
    ],
    savedKey: null,
    preset: null,
    ...overrides,
  };
}

function urlOf(input: RequestInfo | URL): string {
  return typeof input === "string"
    ? input
    : input instanceof URL
      ? input.toString()
      : input.url;
}

function bodyJson<T>(init: RequestInit | undefined): T {
  if (typeof init?.body !== "string")
    throw new Error("Expected JSON string request body");
  return JSON.parse(init.body) as T;
}

describe("SetupGuide", () => {
  it("pre-selects defaultUserCharacter, and submits who to play and when it starts", async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        if (urlOf(input) === "/setup") {
          return Response.json({ ok: true });
        }
        return Response.json({ chats: [] });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 28, 7, 30) });

    render(createElement(SetupGuide, { status: makeStatus(), intro: false }));

    // Step 1: World (the cast's own steps come with a world that has one)
    expect(
      screen
        .getByRole("button", { name: "World" })
        .getAttribute("aria-current"),
    ).toBe("step");
    expect(screen.queryByRole("button", { name: "Onstage" })).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: /Kivotos/ }));
    expect(screen.getByRole("button", { name: "Characters" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    // Step 2: Characters (CastPicker with shared ClubGroupItem + Character Card)
    expect(screen.getByText("Who starts active?")).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Show people in After-School Sweets Club",
      }),
    ).toBeTruthy();
    expect(screen.queryByText("2/2")).toBeNull();
    expect(
      screen.getByRole("region", { name: "Airi Kurimura" }).textContent,
    ).toContain("Loves mint-chocolate ice cream.");

    // Preview Hifumi by expanding Trinity General School and clicking her row, then toggle via card button.
    fireEvent.click(
      screen.getByRole("button", {
        name: "Show people in Trinity General School",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Hifumi Ajitani" }));
    expect(
      screen.getByRole("region", { name: "Hifumi Ajitani" }).textContent,
    ).toContain("Admires Peroro-sama.");
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByText("3 characters selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByText("0 characters selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Recommended" }));
    expect(screen.getByText("2 characters selected")).toBeTruthy();

    // Toggle Trinity General School group via its + button.
    fireEvent.click(
      screen.getByRole("button", {
        name: "Select Trinity General School",
      }),
    );
    expect(screen.getByText("3 characters selected")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    // Step 3: Your role (pre-selected to world.defaultUserCharacter = kazusa)
    expect(screen.getByText("Choose your role")).toBeTruthy();
    const kazusaCard = screen.getByRole("region", {
      name: "Kazusa Kyouyama",
    });
    expect(kazusaCard.textContent).toContain(
      "Cool and aloof sweets club member.",
    );
    expect(kazusaCard.textContent).toContain(
      "After-School Sweets Club · Trinity General School",
    );

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    // Step 4: Time (the world's own day at the player's own time)
    expect(screen.getByText("When does the story begin?")).toBeTruthy();
    const sun = screen.getByRole("slider", { name: "Time of day" });
    expect(sun.getAttribute("aria-valuetext")).toBe("07:30");
    expect(screen.getByText("Morning")).toBeTruthy();
    fireEvent.keyDown(sun, { key: "PageUp" });
    expect(sun.getAttribute("aria-valuetext")).toBe("08:30");
    expect(screen.getByRole("grid", { name: "April 2027" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    fireEvent.click(
      screen.getByRole("gridcell", { name: "Thursday, May 20, 2027" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    // Step 5: Connect a model provider (skip key)
    expect(screen.getByText("Connect a model provider")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Skip for now",
      }),
    );
    expect(screen.getByText("Characters can't think yet")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Start" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/setup",
        expect.objectContaining({ method: "POST" }),
      );
    });
    const setupCall = fetchMock.mock.calls.find(
      ([url]) => urlOf(url) === "/setup",
    );
    const body = bodyJson<{
      world: string;
      cast: string[];
      play?: string;
      startAt?: string;
    }>(setupCall?.[1]);
    expect(body.world).toBe("kivotos");
    expect(body.cast.sort()).toEqual(["airi", "hifumi", "kazusa"]);
    expect(body.play).toBe("kazusa");
    expect(body.startAt).toBe("2027-05-20T08:30");
  });

  it("applies defaultUserCharacter after downloading a fresh world", async () => {
    const undownloaded: WorldOption = {
      id: "kivotos",
      downloaded: false,
      title: "Kivotos",
      description: "Students and clubs.",
      includes: [],
      systemAgent: "arona",
      characters: [],
      groups: [],
      defaultCast: [],
    };
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        if (urlOf(input) === "/setup/world") {
          return Response.json(WORLD_WITH_DEFAULT);
        }
        if (urlOf(input) === "/setup") {
          return Response.json({ ok: true });
        }
        return Response.json({ progress: null });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({
          worlds: [undownloaded],
          savedKey: { id: "openrp", label: "OpenRP" },
        }),
      }),
    );

    fireEvent.click(screen.getByRole("radio", { name: /Kivotos/ }));
    await screen.findByRole("button", { name: "Characters" });
    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Continue" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(
      screen.getByRole("region", { name: "Kazusa Kyouyama" }),
    ).toBeTruthy();

    // Switch to Observer and verify play is omitted on submit.
    fireEvent.click(screen.getByRole("option", { name: /Observer/ }));
    expect(screen.getByRole("region", { name: "Observer" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    // The key is saved: no model step, the time is the last.
    expect(screen.queryByRole("button", { name: /Model/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));

    await waitFor(() => {
      const setupCall = fetchMock.mock.calls.find(
        ([url]) => urlOf(url) === "/setup",
      );
      expect(setupCall).toBeTruthy();
      const body = bodyJson<{ play?: string; key?: unknown }>(setupCall?.[1]);
      expect(body.play).toBeUndefined();
      expect(body.key).toBeUndefined();
    });
  });

  it("opens on a year long past when the creator chose one", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ progress: null })),
    );
    render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({
          worlds: [
            {
              ...WORLD_WITH_DEFAULT,
              characters: [],
              startDate: "1200-12-24",
            },
          ],
        }),
      }),
    );
    fireEvent.click(screen.getByRole("radio", { name: /Kivotos/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("grid", { name: /December 1200/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("says a picked world was made with a newer Kazusa, and lets it start", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ progress: null })),
    );
    render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({
          worlds: [
            { ...WORLD_WITH_DEFAULT, id: "Harbor", title: "Harbor" },
            {
              ...WORLD_WITH_DEFAULT,
              id: "Inland",
              title: "Inland",
              newerKazusa: "0.13.0",
            },
          ],
        }),
      }),
    );
    fireEvent.click(screen.getByRole("radio", { name: /Harbor/ }));
    expect(screen.queryByText(/^Made with Kazusa/)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Inland/ }));
    expect(screen.getByText("Made with Kazusa 0.13.0")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Update Kazusa" }).getAttribute("href"),
    ).toMatch(/releases\/latest$/);
    expect(
      screen.getByRole("button", { name: /Continue/ }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("warns of a version nobody explained, though the list had one that was", async () => {
    const listed: WorldOption = {
      ...WORLD_WITH_DEFAULT,
      id: "Bay",
      title: "Bay",
      downloaded: false,
      includes: ["code"],
      explained: "https://worlds.example.com/bay/code",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
        Response.json(
          init?.method === "POST"
            ? { ...listed, downloaded: true, explained: null }
            : { progress: null },
        ),
      ),
    );
    render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({ worlds: [listed] }),
      }),
    );
    fireEvent.click(screen.getByRole("radio", { name: /Bay/ }));
    await waitFor(() =>
      expect(
        screen.getByText("Only start it if you trust its creator."),
      ).toBeTruthy(),
    );
    expect(screen.queryByRole("link", { name: "See what it does" })).toBeNull();
  });

  it("warns of a world with code or skills of its own once it's picked", () => {
    const world = (
      id: string,
      includes: WorldOption["includes"],
      explained?: string,
    ) => ({
      ...WORLD_WITH_DEFAULT,
      id,
      title: id,
      includes,
      explained,
    });
    const page = "https://worlds.example.com/bay/code";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ progress: null })),
    );
    render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({
          worlds: [
            world("Harbor", ["code", "skills"]),
            world("Inland", ["skills"]),
            world("Bay", ["code"], page),
            world("Plain", []),
          ],
        }),
      }),
    );
    const trust = "Only start it if you trust its creator.";
    expect(screen.queryByText(trust)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Harbor/ }));
    expect(screen.getByText("Runs code on your computer")).toBeTruthy();
    expect(screen.getByText(trust)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Inland/ }));
    expect(screen.getByText("Uses its creator's AI skills")).toBeTruthy();
    // It says so still, but nobody has to go by trust.
    fireEvent.click(screen.getByRole("radio", { name: /Bay/ }));
    expect(screen.getByText("Runs code on your computer")).toBeTruthy();
    expect(screen.queryByText(trust)).toBeNull();
    expect(
      screen.getByRole("link", { name: "See what it does" }),
    ).toHaveProperty("href", page);
    fireEvent.click(screen.getByRole("radio", { name: /Plain/ }));
    expect(screen.queryByText(trust)).toBeNull();
    expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("opens on a world picked before the guide and downloads it unasked", async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        if (urlOf(input) === "/setup/world")
          return Response.json(WORLD_WITH_DEFAULT);
        return Response.json({ progress: null });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({
          worlds: [
            {
              ...WORLD_WITH_DEFAULT,
              downloaded: false,
              characters: [],
              groups: [],
              defaultCast: [],
            },
          ],
          preset: WORLD_WITH_DEFAULT.id,
        }),
      }),
    );
    await waitFor(() => {
      const download = fetchMock.mock.calls.find(
        ([url]) => urlOf(url) === "/setup/world",
      );
      expect(bodyJson<{ id: string }>(download?.[1])).toEqual({
        id: WORLD_WITH_DEFAULT.id,
      });
    });
    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Continue" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(screen.getByRole("button", { name: "Characters" })).toBeTruthy();
  });

  /** Setup's server: `download` answers each world asked for, by its id. */
  function serve(
    download: (id: string) => Response | Promise<Response>,
    progress: () => unknown = () => null,
  ) {
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (urlOf(input) !== "/setup/world" || init?.method !== "POST")
          return Response.json({ progress: progress() });
        const { id } = bodyJson<{ id: string }>(init);
        asked.push(id);
        return download(id);
      }),
    );
    return asked;
  }
  const continues = () =>
    waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Continue" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
  const HARBOR = "https://registry.example/me/harbor";

  it("shows the world it was given alone, by its name, and asks for no other", async () => {
    const other = { ...WORLD_WITH_DEFAULT, id: "other", title: "Other" };
    const asked = serve(() => Response.json(WORLD_WITH_DEFAULT));
    const { container } = render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({
          worlds: [
            other,
            {
              ...WORLD_WITH_DEFAULT,
              downloaded: false,
              characters: [],
              cover: "https://registry.example/cover.webp",
            },
          ],
          preset: WORLD_WITH_DEFAULT.id,
        }),
      }),
    );
    screen.getByRole("heading", { name: "Start exploring from Kivotos" });
    expect(screen.queryByRole("radio")).toBeNull();
    await continues();
    // Its cover stays once it's downloaded, for the step that follows.
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "https://registry.example/cover.webp",
    );
    expect(asked).toEqual([WORLD_WITH_DEFAULT.id]);
  });

  it("names a world given by an address as soon as it's known", async () => {
    let finish = (_: Response) => {};
    const asked = serve(
      () => new Promise((resolve) => (finish = resolve)),
      () => ({
        stage: "preparing",
        percent: 0,
        startedAt: 0,
        updatedAt: 0,
        world: {
          id: HARBOR,
          page: HARBOR,
          title: "Harbor",
          description: "By the sea.",
        },
      }),
    );
    const { container } = render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({ preset: HARBOR }),
      }),
    );
    screen.getByRole("heading", { name: "Start exploring from a world" });
    screen.getByText("Downloading");
    expect(container.textContent).not.toContain("https://");
    await screen.findByRole("heading", { name: "Start exploring from Harbor" });
    finish(Response.json({ ...WORLD_WITH_DEFAULT, id: "harbor" }));
    await continues();
    expect(asked).toEqual([HARBOR]);
    screen.getByRole("heading", { name: "Start exploring from Kivotos" });
  });

  it("tries the world it was given again, or offers the others", async () => {
    const gone = "https://registry.example/me/gone";
    const asked = serve((id) =>
      id === gone
        ? Response.json({ error: "That world is gone." }, { status: 502 })
        : Response.json(WORLD_WITH_DEFAULT),
    );
    render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({
          worlds: [{ ...WORLD_WITH_DEFAULT, downloaded: false }],
          preset: gone,
        }),
      }),
    );
    await screen.findByText("That world is gone.");
    screen.getByRole("heading", { name: "Couldn't download your world" });
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(asked).toEqual([gone, gone]));
    fireEvent.click(
      await screen.findByRole("button", { name: "Pick another world" }),
    );
    expect(screen.queryByText("That world is gone.")).toBeNull();
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    fireEvent.click(screen.getByRole("radio", { name: "Kivotos" }));
    await continues();
    expect(asked).toEqual([gone, gone, WORLD_WITH_DEFAULT.id]);
  });

  it("offers a world once after its download fails, though it's listed too", async () => {
    const link = "https://registry.example/start/3";
    const page = "https://registry.example/me/lore";
    let finish = (_: Response) => {};
    serve(
      () => new Promise((resolve) => (finish = resolve)),
      () => ({
        stage: "preparing",
        percent: 0,
        startedAt: 0,
        updatedAt: 0,
        world: { id: link, page, title: "Kivotos", description: "" },
      }),
    );
    render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({
          worlds: [{ ...WORLD_WITH_DEFAULT, id: page, downloaded: false }],
          preset: link,
        }),
      }),
    );
    await screen.findByRole("heading", {
      name: "Start exploring from Kivotos",
    });
    finish(Response.json({ error: "Lost it." }, { status: 502 }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Pick another world" }),
    );
    expect(screen.getAllByRole("radio", { name: "Kivotos" })).toHaveLength(1);
  });

  it("never names a world by the git URL it's downloaded from", async () => {
    const url = "https://git.example/me/harbor.git";
    let finish = (_: Response) => {};
    serve(() => new Promise((resolve) => (finish = resolve)));
    const { container } = render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({ worlds: [] }),
      }),
    );
    fireEvent.click(screen.getByRole("radio", { name: "From a link" }));
    fireEvent.input(screen.getByRole("textbox", { name: "Address" }), {
      target: { value: url },
    });
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await screen.findByRole("radio", { name: /^Your link/ });
    screen.getByText("Downloading");
    screen.getByRole("heading", { name: "Start exploring from a link" });
    expect(container.textContent).not.toContain(url);
    finish(Response.json({ ...WORLD_WITH_DEFAULT, id: url }));
    await screen.findByRole("radio", { name: /^Kivotos/ });
    expect(screen.queryByRole("radio", { name: /^Your link/ })).toBeNull();
  });

  it("shows a listed world once when it's pasted as a link", async () => {
    const link = "https://registry.example/start/2";
    const listed = { ...WORLD_WITH_DEFAULT, id: "https://registry.example/a" };
    serve(
      () => new Promise(() => {}),
      () => ({
        stage: "preparing",
        percent: 0,
        startedAt: 0,
        updatedAt: 0,
        world: { id: link, page: listed.id, title: "Kivotos", description: "" },
      }),
    );
    render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({ worlds: [{ ...listed, downloaded: false }] }),
      }),
    );
    fireEvent.click(screen.getByRole("radio", { name: "From a link" }));
    fireEvent.input(screen.getByRole("textbox", { name: "Address" }), {
      target: { value: link },
    });
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await screen.findByRole("heading", {
      name: "Start exploring from Kivotos",
    });
    expect(screen.getAllByRole("radio", { name: "Kivotos" })).toHaveLength(1);
  });

  it("draws a pattern where a cover won't load", () => {
    const cover = "https://harbor.example/cover.webp";
    const { container } = render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({ worlds: [{ ...WORLD_WITH_DEFAULT, cover }] }),
      }),
    );
    fireEvent.error(container.querySelector(`img[src="${cover}"]`)!);
    expect(container.querySelector(`img[src="${cover}"]`)).toBeNull();
    expect(screen.getByRole("radio", { name: "Kivotos" })).toBeTruthy();
  });

  it("says why Start failed when a key saved already leaves no key step", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        urlOf(input) === "/setup"
          ? Response.json(
              { error: "The world couldn't be read." },
              { status: 500 },
            )
          : Response.json({ progress: null }),
      ),
    );
    render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({
          savedKey: { id: "openrp", label: "OpenRP" },
        }),
      }),
    );
    fireEvent.click(screen.getByRole("radio", { name: /Kivotos/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));
    expect(await screen.findByText("The world couldn't be read.")).toBeTruthy();
  });

  it("asks again when a proxy in front cuts the download off", async () => {
    let asked = 0;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (urlOf(input) === "/setup/world" && init?.method === "POST") {
          asked += 1;
          // The tunnel's own page, not Kazusa's JSON.
          return asked === 1
            ? new Response("A timeout occurred", { status: 524 })
            : Response.json(WORLD_WITH_DEFAULT);
        }
        return Response.json({ progress: null });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({
          worlds: [
            {
              ...WORLD_WITH_DEFAULT,
              downloaded: false,
              characters: [],
              groups: [],
              defaultCast: [],
            },
          ],
          preset: WORLD_WITH_DEFAULT.id,
        }),
      }),
    );
    await vi.waitFor(() => expect(asked).toBe(1));
    await vi.advanceTimersByTimeAsync(2_000);
    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Continue" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(asked).toBe(2);
    expect(screen.queryByText(/Download failed/)).toBeNull();
    vi.useRealTimers();
  });

  it("keeps the world's system agent in the cast, whatever is cleared", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ progress: null })),
    );
    const arona = {
      id: "arona",
      name: "ARONA",
      summary: "The Shittim Chest's OS.",
      groups: ["schale"],
    };
    render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({
          worlds: [
            {
              ...WORLD_WITH_DEFAULT,
              characters: [...WORLD_WITH_DEFAULT.characters, arona],
              defaultCast: [...WORLD_WITH_DEFAULT.defaultCast, "arona"],
            },
          ],
        }),
      }),
    );
    fireEvent.click(screen.getByRole("radio", { name: /Kivotos/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("3 characters selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByText("1 character selected")).toBeTruthy();
    if (!screen.queryByRole("button", { name: "ARONA" }))
      fireEvent.click(
        screen.getByRole("button", { name: "Show people in schale" }),
      );
    // Focusable while disabled, as ui-sdk's buttons are: clicking does nothing.
    const fixed = screen.getByRole("button", {
      name: "ARONA is always active",
    });
    expect(fixed.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(fixed);
    expect(screen.getByText("1 character selected")).toBeTruthy();
  });

  it("lets an agent inspect and operate SetupGuide controls", async () => {
    const agent = createAgent();
    render(createElement(SetupGuide, { status: makeStatus(), intro: false }));

    const checkLabels = () => {
      const entries = agent
        .snapshot()
        .filter((entry) => !entry.offPage && entry.component !== "more");
      for (const entry of entries) {
        expect(entry.label).toBeTruthy();
      }
      return entries.map((entry) => entry.label);
    };

    expect(checkLabels()).toContain("World");
    const chooseWorld = await agent.act({
      steps: [
        { ref: "World", action: "setValue", args: ["kivotos"] },
        { ref: "Continue", action: "press" },
      ],
    });
    expect(chooseWorld.error).toBeUndefined();
    expect(chooseWorld.ok).toBe(true);

    const castLabels = checkLabels();
    expect(castLabels).toContain("Search characters and groups");
    expect(castLabels).toContain("Remove After-School Sweets Club");
    expect(castLabels).toContain("Remove Airi Kurimura");

    const toggleMember = await agent.act({
      steps: [
        { ref: "Remove Airi Kurimura", action: "press" },
        { ref: "Continue", action: "press" },
      ],
    });
    expect(toggleMember.error).toBeUndefined();
    expect(toggleMember.ok).toBe(true);

    const playLabels = checkLabels();
    expect(playLabels).toContain("Who to play");
    const pickObserver = await agent.act({
      steps: [
        { ref: "Who to play", action: "setValue", args: [":observer"] },
        { ref: "Continue", action: "press" },
      ],
    });
    expect(pickObserver.error).toBeUndefined();
    expect(pickObserver.ok).toBe(true);

    const timeLabels = checkLabels();
    expect(timeLabels).toContain("Date");
    const pickTime = await agent.act({
      steps: [
        { ref: "Date", action: "setValue", args: ["2027-05-20"] },
        { ref: "Time of day", action: "setValue", args: [18 * 60] },
        { ref: "Continue", action: "press" },
      ],
    });
    expect(pickTime.error).toBeUndefined();
    expect(pickTime.ok).toBe(true);

    const keyLabels = checkLabels();
    expect(keyLabels).toContain("Model provider");
    expect(keyLabels).toContain("OpenRP API key");
    const enterKey = await agent.act({
      steps: [
        { ref: "Model provider", action: "setValue", args: ["openrouter"] },
        { ref: "OpenRouter API key", action: "setValue", args: ["sk-or-test"] },
      ],
    });
    expect(enterKey.error).toBeUndefined();
    expect(enterKey.ok).toBe(true);
    expect(
      screen.getByLabelText<HTMLInputElement>("OpenRouter API key").value,
    ).toBe("sk-or-test");
  });

  it("renders StartOver and AccessGate with accessible controls", async () => {
    const agent = createAgent();
    render(createElement(StartOver));
    expect(
      screen.getByRole("button", { name: "Start a new world" }),
    ).toBeTruthy();
    cleanup();

    render(createElement(AccessGate, { setup: true }));
    const labels = agent
      .snapshot()
      .filter((entry) => !entry.offPage && entry.component !== "more")
      .map((entry) => entry.label);
    expect(labels).toContain("Gateway token");
    expect(labels).toContain("Enter");

    await act(async () => {
      const res = await agent.act({
        steps: [
          { ref: "Gateway token", action: "setValue", args: ["tok-123"] },
        ],
      });
      expect(res.error).toBeUndefined();
      expect(res.ok).toBe(true);
    });
    expect(screen.getByLabelText<HTMLInputElement>("Gateway token").value).toBe(
      "tok-123",
    );
  });

  it("asks confirmation before switching away from an active download", async () => {
    let abortFirst: (() => void) | undefined;
    const deleted: string[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const target = urlOf(input);
      if (target === "/setup/world" && init?.method === "DELETE") {
        deleted.push("DELETE");
        abortFirst?.();
        return Promise.resolve(Response.json({ ok: true }));
      }
      if (target === "/setup/world" && init?.method === "POST") {
        return new Promise<Response>((_resolve, reject) => {
          abortFirst = () => reject(new DOMException("Aborted", "AbortError"));
          init.signal?.addEventListener("abort", () => abortFirst?.());
        });
      }
      return Promise.resolve(Response.json({ progress: null }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const starter: WorldOption = {
      id: "starter",
      downloaded: true,
      title: "Start from scratch",
      description: "Empty starter world.",
      includes: [],
      systemAgent: "arona",
      characters: [],
      groups: [],
      defaultCast: [],
    };
    const remote: WorldOption = {
      id: "kivotos",
      downloaded: false,
      title: "Kivotos",
      description: "Students and clubs.",
      includes: [],
      systemAgent: "arona",
      characters: [],
      groups: [],
      defaultCast: [],
    };

    render(
      createElement(SetupGuide, {
        intro: false,
        status: makeStatus({ worlds: [remote, starter] }),
      }),
    );

    fireEvent.click(screen.getByRole("radio", { name: /Kivotos/ }));
    expect(
      screen
        .getByRole("radio", { name: /Start from scratch/ })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");

    fireEvent.click(screen.getByRole("radio", { name: /Start from scratch/ }));
    expect(screen.getByText("Switch world?")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => {
      expect(deleted).toEqual(["DELETE"]);
      expect(
        screen
          .getByRole("radio", { name: /Start from scratch/ })
          .getAttribute("aria-checked"),
      ).toBe("true");
    });
  });

  it("shows a busy status instead of an indeterminate progress bar while starting", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(Response.json({ ok: true }))),
    );

    render(createElement(SetupGuide, { status: makeStatus(), intro: false }));

    fireEvent.click(screen.getByRole("radio", { name: /Kivotos/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Skip for now",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Start" }));

    await waitFor(() => {
      expect(screen.getByText("Start building your world")).toBeTruthy();
    });
    expect(screen.queryByRole("progressbar")).toBeNull();
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-busy")).toBe("true");
    expect(status.querySelector("canvas")).toBeTruthy();
  });
});
