// @vitest-environment jsdom
import type {
  CharacterSummary,
  JournalEvent,
  JournalKind,
  Place,
} from "@kazusa/client";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { render } from "@/lib/i18n/testing";
import {
  withNuqsTestingAdapter,
  type UrlUpdateEvent,
} from "nuqs/adapters/testing";
import { createElement, type ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createAgent } from "@/ui/agent";
import {
  CharacterRecentSection,
  CharacterRecentSummary,
} from "../characters/recent";
import { TimelineSidebar } from "./timeline-sidebar";
import { TimelineStage } from "./timeline-stage";

declare global {
  var __UI_SDK_STRICT__: boolean | undefined;
}

const loadMore = vi.fn();
let mockWatchlist = ["airi"];
let mockTimelineEvents: JournalEvent[] = [];
let mockTimelineError: Error | undefined;
let mockTimelineHasMore = true;
let mockPreviousActors: readonly string[] | undefined;
const lastTimelineFilters = vi.fn();
let mockRecentEvents: JournalEvent[] = [];
const lastRecentKinds = vi.fn();

const airi: CharacterSummary = {
  id: "airi",
  name: "Airi Kurimura",
  kind: "agent",
  aliases: ["Airi"],
  groups: ["sweets_club"],
  status: {
    brain: "idle",
    composingIn: [],
    queued: 0,
    onstage: true,
  },
};

const natsu: CharacterSummary = {
  id: "natsu",
  name: "Natsu Yutori",
  kind: "agent",
  aliases: ["Natsu"],
  groups: ["sweets_club"],
  status: {
    brain: "idle",
    composingIn: [],
    queued: 0,
    onstage: true,
  },
};

const cafe: Place = {
  id: "cafe",
  name: "Sweet Cafe",
  aliases: [],
  summary: "",
  entryMinutes: 1,
  connections: [],
  bodyMarkdown: "",
};

const DAY_1 = Date.UTC(2026, 10, 25, 0, 0);

const sampleEvents: JournalEvent[] = [
  {
    id: "5",
    seq: 5,
    simTime: DAY_1 + 14 * 60 * 60_000,
    kind: "location.noticed",
    actors: ["airi"],
    payload: {
      subjects: ["natsu"],
      placeId: "cafe",
      moment: "arrive",
      word: "spotted",
      probability: 0.75,
      roll: 0.4,
      source: "test",
    },
  },
  {
    id: "4",
    seq: 4,
    simTime: DAY_1 + 11 * 60 * 60_000,
    kind: "task.started",
    actors: ["airi"],
    payload: {
      taskId: "t1",
      type: "eating",
      description: "Having parfaits",
      duration: 30,
      endAt: DAY_1 + 11 * 60 * 60_000 + 30 * 60_000,
      where: "cafe",
      monologue: "Best dessert in town.",
    },
  },
  {
    id: "3",
    seq: 3,
    simTime: DAY_1 + 9 * 60 * 60_000 + 15 * 60_000,
    kind: "task.started",
    actors: ["airi"],
    payload: {
      taskId: "t2",
      type: "studying",
      description: "Reviewing notes",
      duration: 30,
      endAt: DAY_1 + 9 * 60 * 60_000 + 45 * 60_000,
      where: "cafe",
    },
  },
  {
    id: "2",
    seq: 2,
    simTime: DAY_1 + 9 * 60 * 60_000,
    kind: "task.started",
    actors: ["natsu"],
    payload: {
      taskId: "t3",
      type: "studying",
      description: "Reading philosophy",
      duration: 45,
      endAt: DAY_1 + 9 * 60 * 60_000 + 45 * 60_000,
      where: "cafe",
    },
  },
  {
    id: "1",
    seq: 1,
    simTime: DAY_1 + 2 * 60 * 60_000,
    kind: "memory.consolidated",
    actors: ["natsu"],
    payload: {
      runId: "r1",
      from: DAY_1 - 24 * 60 * 60_000,
      to: DAY_1,
      pages: ["airi", "cafe"],
      newPages: ["cafe"],
      notes: 1,
      dream: "A quiet afternoon.",
    },
  },
];

vi.mock("@/hooks/use-timeline", () => ({
  useRecentEvents: (
    _id: string,
    _limit: number,
    kinds: readonly JournalKind[],
  ) => {
    lastRecentKinds(kinds);
    return { events: mockRecentEvents, isLoading: false };
  },
  useTimeline: (filters: { enabled?: boolean }) => {
    lastTimelineFilters(filters);
    const events = filters.enabled === false ? [] : mockTimelineEvents;
    return {
      events,
      error: mockTimelineError,
      isLoading: false,
      isSwitching: mockPreviousActors !== undefined,
      previousActors: mockPreviousActors,
      hasMore: mockTimelineHasMore,
      isLoadingMore: false,
      loadMore,
      source: "live",
    };
  },
}));

vi.mock("@/hooks/use-characters", () => ({
  useCharacters: () => ({
    characters: [airi, natsu],
    byId: new Map([
      ["airi", airi],
      ["natsu", natsu],
    ]),
  }),
  useCharacter: (id: string) =>
    id === "airi" ? airi : id === "natsu" ? natsu : undefined,
  useCharacterStatus: () => undefined,
}));

vi.mock("@/hooks/use-location", () => ({
  usePlaces: () => ({
    places: [cafe],
    byId: new Map([["cafe", cafe]]),
    children: new Map(),
    times: [{ name: "Morning", from: "05:00" }],
    backdrops: {},
  }),
  usePlace: (id: string) => (id === "cafe" ? cafe : undefined),
}));

vi.mock("@/hooks/use-chats", () => ({
  useChats: () => ({ chats: [] }),
}));

vi.mock("@/hooks/use-observed-chats", () => ({
  useObservedChats: () => ({ chats: [], available: true }),
  useObservedChat: () => ({ chat: undefined }),
}));

vi.mock("@/hooks/use-clock", () => ({
  useSimNow: () => DAY_1 + 15 * 60 * 60_000,
  useClockAnchor: () => ({
    clock: {
      simTime: DAY_1 + 15 * 60 * 60_000,
      speed: 1,
      updatedAt: Date.now(),
    },
    offset: 0,
  }),
}));

vi.mock("@/hooks/use-wiki", () => ({
  usePageName: () => (id: string) =>
    ({
      airi: "Airi Kurimura",
      cafe: "Sweet Cafe",
      sweets_club: "After-School Sweets Club",
    })[id] ?? id,
}));

vi.mock("@/hooks/use-selection", () => ({
  useSelection: () => [null, vi.fn()],
}));

vi.mock("@/hooks/use-self", () => ({
  useSelfIn: () => () => "",
}));

vi.mock("@/lib/source/provider", () => ({
  useSources: () => ({
    player: { id: "", name: "" },
    operator: { id: "user:me", name: "Me" },
    watching: true,
    resolved: { timeline: "live" },
  }),
}));

vi.mock("@/lib/state/preferences-store", () => ({
  useWatchlist: () => mockWatchlist,
}));

beforeAll(() => {
  window.matchMedia ??= () =>
    ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
  globalThis.__UI_SDK_STRICT__ = true;
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.scrollTo ??= function () {};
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
  mockWatchlist = ["airi"];
  mockTimelineEvents = sampleEvents;
  mockTimelineError = undefined;
  mockTimelineHasMore = true;
  mockPreviousActors = undefined;
  loadMore.mockClear();
  lastTimelineFilters.mockClear();
});

afterEach(cleanup);

const agent = createAgent();

function TimelineHarness({
  searchParams = "?view=timeline",
  onUrlUpdate,
}: {
  searchParams?: string;
  onUrlUpdate?: (event: UrlUpdateEvent) => void;
}) {
  const Wrapper = withNuqsTestingAdapter({
    searchParams,
    onUrlUpdate,
    hasMemory: true,
  });
  return createElement(
    Wrapper as ({ children }: { children: ReactNode }) => ReactNode,
    null,
    createElement(
      "div",
      null,
      createElement(TimelineSidebar),
      createElement(TimelineStage),
    ),
  );
}

describe("Timeline feature", () => {
  it("defaults to Activity and switches Highlights to starts, delays, and sleep", async () => {
    render(createElement(TimelineHarness));

    const activityKinds = [
      "task.started",
      "task.delayed",
      "chat.created",
      "chat.renamed",
      "chat.members_changed",
      "attention.decided",
      "memory.consolidated",
      "message.spoken",
      "message.texted",
    ];
    expect(lastTimelineFilters).toHaveBeenLastCalledWith(
      expect.objectContaining({ kinds: activityKinds }),
    );

    const result = await agent.act({
      steps: [{ ref: "Show", action: "setValue", args: ["Highlights"] }],
    });
    expect(result.ok).toBe(true);
    await waitFor(() => {
      expect(lastTimelineFilters).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kinds: ["task.started", "task.delayed", "memory.consolidated"],
        }),
      );
    });

    await agent.act({
      steps: [{ ref: "Show", action: "setValue", args: ["Activity"] }],
    });
    await waitFor(() => {
      expect(lastTimelineFilters).toHaveBeenLastCalledWith(
        expect.objectContaining({ kinds: activityKinds }),
      );
    });
  });

  it("narrows to what was said aloud or texted in one step", async () => {
    render(createElement(TimelineHarness));
    for (const [name, kind] of [
      ["Spoken", "message.spoken"],
      ["Texted", "message.texted"],
    ] as const) {
      fireEvent.click(screen.getByRole("radio", { name }));
      await waitFor(() => {
        expect(lastTimelineFilters).toHaveBeenLastCalledWith(
          expect.objectContaining({ kinds: [kind] }),
        );
      });
      expect(
        screen.getByRole("radio", { name }).getAttribute("aria-checked"),
      ).toBe("true");
    }
  });

  it("exposes named stage and sidebar controls to an agent and collapses routine bursts", async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    render(createElement(TimelineHarness, { onUrlUpdate }));

    expect(screen.getByText("Several people studying")).toBeDefined();
    // Accent thought is visible inline without a dropdown wrapper.
    expect(screen.getByText("Best dessert in town.")).toBeDefined();

    const entries = agent
      .snapshot()
      .filter((entry) => !entry.offPage && entry.component !== "more");
    for (const entry of entries) {
      expect(entry.label).toBeTruthy();
    }

    const labels = entries.map((entry) => entry.label);
    for (const expected of [
      "Search cast and clubs",
      "Search events",
      "Show",
      "Event types",
      "Show studying notes",
      "Encounter roll",
      "Memories updated",
      "Load earlier events",
    ]) {
      expect(labels).toContain(expected);
    }

    fireEvent.click(screen.getByRole("button", { name: /Favorites/ }));

    const result = await agent.act({
      steps: [
        { ref: "Show", action: "setValue", args: ["Everything"] },
        { ref: "Show studying notes", action: "open" },
        { ref: "Encounter roll", action: "open" },
      ],
    });
    expect(result.error?.message).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(screen.getByText(/75% chance/)).toBeDefined();
    expect(screen.getByText("Reviewing notes")).toBeDefined();

    const searchRes = await agent.act({
      steps: [{ ref: "Search events", action: "setValue", args: ["parfaits"] }],
    });
    expect(searchRes.error?.message).toBeUndefined();
    expect(searchRes.ok).toBe(true);
    expect(screen.getByText(/Having parfaits/)).toBeDefined();
    expect(screen.queryByText(/dreamed overnight/i)).toBeNull();

    const lastSearch = onUrlUpdate.mock.calls.at(-1)?.[0].searchParams;
    expect(lastSearch?.get("tl.watch")).toBe("1");
    expect(lastSearch?.get("tl.q")).toBe("parfaits");
    expect(lastSearch?.get("tl.kinds")).toContain("message.spoken");
  });

  it("shows what a followed character said, and folds what they only heard", async () => {
    const said = (
      seq: number,
      senderId: string,
      chatId: string,
      preview: string,
    ): JournalEvent => ({
      id: String(seq),
      seq,
      simTime: DAY_1 + 9 * 60 * 60_000 + seq * 60_000,
      kind: "message.sent",
      actors: ["airi", "natsu"],
      chatId,
      payload: { messageId: `m${seq}`, sequence: seq, senderId, preview },
    });
    mockTimelineEvents = [
      said(6, "natsu", "huddle:b", "Anyone awake?"),
      said(5, "natsu", "huddle:a", "The oven is still warm."),
      said(4, "airi", "huddle:a", "I saved you a parfait."),
      said(3, "natsu", "huddle:a", "What did you bring?"),
      said(2, "natsu", "huddle:c", "Practice starts late."),
      said(1, "natsu", "huddle:d", "Bring an umbrella."),
    ];
    const { unmount } = render(
      createElement(TimelineHarness, {
        searchParams: "?view=timeline&tl.actors=airi",
      }),
    );
    expect(screen.getByText("I saved you a parfait.")).toBeDefined();
    expect(screen.queryByText("What did you bring?")).toBeNull();
    // Two chats without a word of Airi's are one row; so is the one above.
    expect(screen.getByText("Others talked in 2 chats")).toBeDefined();
    expect(screen.getByText("Others talked")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Show conversation" }));
    expect(await screen.findByText("What did you bring?")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Show 2 messages" }));
    expect(await screen.findByText("Bring an umbrella.")).toBeDefined();
    unmount();

    mockTimelineEvents = [
      said(5, "airi", "direct:a", "On my way."),
      said(4, "natsu", "group:b", "Who has the key?"),
      said(3, "airi", "direct:a", "Two minutes."),
      said(2, "natsu", "group:b", "Found it."),
      said(1, "natsu", "group:c", "Practice is off."),
    ];
    const texts = render(
      createElement(TimelineHarness, {
        searchParams: "?view=timeline&tl.actors=airi",
      }),
    );
    expect(screen.getByText("Others texted")).toBeDefined();
    expect(screen.getByText("Others texted in 2 chats")).toBeDefined();
    texts.unmount();

    // Following nobody, every chat is a row of its own, as before.
    render(createElement(TimelineHarness));
    expect(screen.queryByText(/Others (talked|texted)/)).toBeNull();
  });

  it("keeps an unfolded row open as a new message joins it", async () => {
    const heard = (seq: number, chatId: string): JournalEvent => ({
      id: String(seq),
      seq,
      simTime: DAY_1 + 9 * 60 * 60_000 + seq * 60_000,
      kind: "message.sent",
      actors: ["airi", "natsu"],
      chatId,
      payload: {
        messageId: `m${seq}`,
        sequence: seq,
        senderId: "natsu",
        preview: `Line ${seq}`,
      },
    });
    const older = [heard(2, "huddle:a"), heard(1, "huddle:a")];
    // The heard row of someone followed, and a burst while following nobody.
    for (const [searchParams, button, joining] of [
      ["?view=timeline&tl.actors=airi", /^Show \d messages$/, "huddle:b"],
      ["?view=timeline", "Show conversation", "huddle:a"],
    ] as const) {
      // One adapter for both renders: `TimelineHarness` makes its own each time.
      const Wrapper = withNuqsTestingAdapter({
        searchParams,
        hasMemory: true,
      }) as ({ children }: { children: ReactNode }) => ReactNode;
      const stage = () =>
        createElement(Wrapper, null, createElement(TimelineStage));
      mockTimelineEvents = older;
      const { rerender, unmount } = render(stage());
      fireEvent.click(screen.getByRole("button", { name: button }));
      expect(await screen.findByText("Line 1")).toBeDefined();
      mockTimelineEvents = [heard(3, joining), ...older];
      rerender(stage());
      expect(await screen.findByText("Line 3")).toBeDefined();
      expect(
        screen
          .getByRole("button", { name: button })
          .getAttribute("aria-expanded"),
      ).toBe("true");
      unmount();
    }
  });

  it("doesn't fold away what the last person said while the next one's history loads", () => {
    mockTimelineEvents = [
      {
        id: "1",
        seq: 1,
        simTime: DAY_1 + 9 * 60 * 60_000,
        kind: "message.sent",
        actors: ["airi", "natsu"],
        chatId: "huddle:a",
        payload: {
          messageId: "m1",
          sequence: 1,
          senderId: "natsu",
          preview: "The oven is still warm.",
        },
      },
    ];
    mockPreviousActors = ["natsu"];
    render(
      createElement(TimelineHarness, {
        searchParams: "?view=timeline&tl.actors=airi",
      }),
    );
    expect(screen.queryByText("Others talked")).toBeNull();
    expect(screen.getByText("The oven is still warm.")).toBeDefined();
  });

  it("keeps what it has when a later read fails", () => {
    mockTimelineError = new Error("Request failed (502)");
    const { unmount } = render(createElement(TimelineHarness));
    expect(screen.queryByText(/Couldn't load the timeline/)).toBeNull();
    expect(screen.getByText("Best dessert in town.")).toBeDefined();
    unmount();
    mockTimelineEvents = [];
    render(createElement(TimelineHarness));
    expect(screen.getByText(/Couldn't load the timeline/)).toBeDefined();
  });

  it("says a history that failed didn't load, never that it is the beginning", () => {
    mockTimelineError = new Error("Request failed (502)");
    mockTimelineHasMore = false;
    render(createElement(TimelineHarness));
    expect(screen.queryByText("Beginning of the world")).toBeNull();
    expect(screen.getByText(/Couldn't load earlier events/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(loadMore).toHaveBeenCalledTimes(1);
  });

  it("says a history didn't load when a search finds nothing in what did", async () => {
    mockTimelineError = new Error("Request failed (502)");
    mockTimelineHasMore = false;
    render(
      createElement(TimelineHarness, {
        searchParams: "?view=timeline&tl.q=nothing-says-this",
      }),
    );
    expect(await screen.findByText(/Nothing matches/)).toBeDefined();
    expect(screen.getByText(/Couldn't load earlier events/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(loadMore).toHaveBeenCalledTimes(1);
  });

  it("lets a person follow an entire club, pick individuals inside it, and open the filter popover", async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    render(createElement(TimelineHarness, { onUrlUpdate }));

    fireEvent.click(
      screen.getByRole("button", { name: /^After-School Sweets Club/ }),
    );
    await waitFor(() => {
      expect(
        onUrlUpdate.mock.calls.at(-1)?.[0].searchParams.get("tl.actors"),
      ).toBe("airi,natsu");
    });

    fireEvent.click(
      screen.getByRole("button", {
        name: "Show people in After-School Sweets Club",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Stop following Natsu Yutori" }),
    );
    await waitFor(() => {
      expect(
        onUrlUpdate.mock.calls.at(-1)?.[0].searchParams.get("tl.actors"),
      ).toBe("airi");
    });

    const popover = agent
      .snapshot()
      .find(
        (entry) =>
          !entry.offPage &&
          entry.component === "popover" &&
          entry.label === "Event types",
      );
    expect(popover?.ref).toBeTruthy();
    const openPopover = await agent.act({
      steps: [{ ref: popover!.ref, action: "open" }],
    });
    expect(openPopover.error?.message).toBeUndefined();
    expect(openPopover.ok).toBe(true);
    await screen.findByRole("checkbox", { name: "Spoken" });

    const loadRes = await agent.act({
      steps: [{ ref: "Load earlier events", action: "press" }],
    });
    expect(loadRes.error?.message).toBeUndefined();
    expect(loadRes.ok).toBe(true);
    expect(loadMore).toHaveBeenCalledOnce();
  });

  it("opens event type filters as a bottom drawer sheet on phones", async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === "(max-width: 767px)",
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    try {
      render(createElement(TimelineHarness));
      fireEvent.click(screen.getByRole("button", { name: "Event types" }));
      const dialog = await screen.findByRole("dialog", { name: "Event types" });
      expect(dialog.dataset.slot).toBe("drawer-content");
      expect(
        within(dialog).getByRole("checkbox", { name: "Spoken" }),
      ).toBeDefined();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("keeps existing favorites when co-following someone else from Favorites", async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    render(
      createElement(TimelineHarness, {
        searchParams: "?view=timeline&tl.watch=1",
        onUrlUpdate,
      }),
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Show people in After-School Sweets Club",
      }),
    );
    expect(
      screen.getByRole("button", { name: "Stop following Airi Kurimura" }),
    ).toBeDefined();

    fireEvent.click(
      screen.getByRole("button", { name: "Also follow Natsu Yutori" }),
    );
    await waitFor(() => {
      const last = onUrlUpdate.mock.calls.at(-1)?.[0].searchParams;
      expect(last?.get("tl.actors")).toBe("airi,natsu");
      expect(last?.get("tl.watch")).toBeNull();
    });
  });

  it("shows empty favorites and disables timeline fetching when watchlist is empty", () => {
    mockWatchlist = [];
    render(
      createElement(TimelineHarness, {
        searchParams: "?view=timeline&tl.watch=1",
      }),
    );

    expect(screen.getByText("No favorites yet")).toBeDefined();
    expect(screen.queryByText(/Having parfaits/)).toBeNull();
    expect(lastTimelineFilters).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: false }),
    );
  });

  it("resets viewport hold-back when actor or kind filters change", async () => {
    render(createElement(TimelineHarness, { searchParams: "?view=timeline" }));

    const viewport = document.querySelector(
      '[role="region"][aria-label="Events"]',
    );
    expect(viewport).toBeTruthy();
    Object.defineProperty(viewport, "scrollTop", {
      value: 160,
      writable: true,
      configurable: true,
    });
    fireEvent.scroll(viewport!);

    // Simulate a newer event arriving for a newly selected character after scroll hold-back (seenSeq=5).
    mockTimelineEvents = [
      {
        id: "12",
        seq: 12,
        simTime: DAY_1 + 15 * 60 * 60_000,
        kind: "task.started",
        actors: ["natsu"],
        payload: {
          taskId: "t12",
          type: "studying",
          description: "Fresh event after filter switch",
          duration: 20,
          endAt: DAY_1 + 15 * 60 * 60_000 + 20 * 60_000,
          where: "cafe",
        },
      },
    ];

    const clubs = screen.getByRole("list", { name: "Clubs and groups" });
    fireEvent.click(
      within(clubs).getByRole("button", {
        name: "Show people in After-School Sweets Club",
      }),
    );
    fireEvent.click(
      within(clubs).getByRole("button", { name: "Natsu Yutori" }),
    );

    await waitFor(() => {
      expect(screen.getByText("Fresh event after filter switch")).toBeDefined();
    });
  });

  it("marks as new what comes in later, not what other filters load", async () => {
    mockTimelineEvents = [];
    render(createElement(TimelineHarness));
    const markers = () =>
      document.querySelectorAll(
        '[data-slot="timeline-item"] [class*="animate-ui-ping"]',
      ).length;

    mockTimelineEvents = sampleEvents;
    fireEvent.click(screen.getByRole("button", { name: /Favorites/ }));
    await waitFor(() =>
      expect(lastTimelineFilters).toHaveBeenLastCalledWith(
        expect.objectContaining({ actors: ["airi"] }),
      ),
    );
    expect(screen.getByText("Best dessert in town.")).toBeDefined();
    expect(markers()).toBe(0);

    const latest = sampleEvents.find(({ kind }) => kind === "task.started")!;
    mockTimelineEvents = [{ ...latest, id: "9", seq: 9 }, ...sampleEvents];
    const search = await agent.act({
      steps: [{ ref: "Search events", action: "setValue", args: ["a"] }],
    });
    expect(search.error).toBeUndefined();
    expect(markers()).toBe(1);
  });
});

describe("character recent activities", () => {
  const ignored: JournalEvent = {
    id: "80",
    seq: 80,
    simTime: DAY_1 + 14 * 60 * 60_000,
    kind: "attention.decided",
    actors: ["airi"],
    payload: {
      outcome: "ignored",
      lines: [
        {
          messageId: "m1",
          chatId: "direct:test",
          sender: "natsu",
          excerpt: "Meet me at the cafe?",
        },
      ],
    },
  };

  it("requests actual attention decisions and shows the action, sender and excerpt", async () => {
    mockRecentEvents = [ignored];
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const Wrapper = withNuqsTestingAdapter({ onUrlUpdate, hasMemory: true });
    render(
      createElement(
        Wrapper,
        null,
        createElement(CharacterRecentSection, {
          entity: { kind: "character", id: "airi" },
        }),
      ),
    );
    expect(lastRecentKinds).toHaveBeenLastCalledWith(
      expect.arrayContaining(["attention.decided"]),
    );
    expect(screen.getByText("Ignored a message")).toBeDefined();
    expect(
      screen.getByText("Natsu Yutori: “Meet me at the cafe?”"),
    ).toBeDefined();
    const result = await agent.act({
      steps: [{ ref: "Open in Timeline", action: "press" }],
    });
    expect(result.error?.message).toBeUndefined();
    expect(
      onUrlUpdate.mock.calls.at(-1)?.[0].searchParams.get("tl.actors"),
    ).toBe("airi");
  });

  it("uses the meaningful action in the folded summary too", () => {
    mockRecentEvents = [ignored];
    render(
      createElement(CharacterRecentSummary, {
        entity: { kind: "character", id: "airi" },
      }),
    );
    expect(screen.getByText("Ignored a message at 14:00")).toBeDefined();
  });

  it("shows who was encountered and where, instead of a bare Noticed", () => {
    mockRecentEvents = [sampleEvents[0]];
    const Wrapper = withNuqsTestingAdapter();
    render(
      createElement(
        Wrapper,
        null,
        createElement(CharacterRecentSection, {
          entity: { kind: "character", id: "airi" },
        }),
      ),
    );
    expect(screen.queryByText("Noticed", { exact: true })).toBeNull();
    expect(screen.getByText("Walked in on Natsu Yutori")).toBeDefined();
    expect(screen.getByText("At Sweet Cafe")).toBeDefined();
  });

  it("says ignored in the full Timeline rather than left unread", () => {
    mockTimelineEvents = [ignored];
    const { container } = render(
      createElement(TimelineHarness, {
        searchParams: "?view=timeline&tl.kinds=attention.decided",
      }),
    );
    expect(container.textContent).toContain("ignored");
    expect(container.textContent).toContain("message");
    expect(container.textContent).not.toContain("unread");
  });
});
