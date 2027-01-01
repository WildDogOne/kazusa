// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { CharacterSummary } from "@kazusa/client";
import { withNuqsTestingAdapter } from "nuqs/adapters/testing";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "@/lib/i18n/testing";
import { PeopleTab } from "./people-tab";

let canManage = true;
let starting = ["bo"];
let settled: string[] = [];
let ended: string[] = [];
const setStartingFriends = vi.fn(async (_payload: unknown) => {});
const people = ["ann", "bo", "cy"].map(
  (id) =>
    ({
      id,
      name: id,
      kind: "agent",
      aliases: [],
    }) as unknown as CharacterSummary,
);
const page = (id: string) => ({
  id,
  name: id,
  kind: "person",
  summary: `About ${id}.`,
  aliases: [],
});

vi.mock("@/hooks/use-access", () => ({ useAccess: () => ({ canManage }) }));
vi.mock("@/hooks/use-characters", () => ({
  useCharacters: () => ({
    characters: people,
    byId: new Map(people.map((one) => [one.id, one])),
  }),
}));
vi.mock("@/hooks/use-friends", () => ({
  useFriends: () => ({
    data: {
      friends: ["bo"],
      incoming: [],
      outgoing: [],
      starting,
      settled,
      ended,
    },
  }),
  useSetStartingFriends: () => setStartingFriends,
}));
vi.mock("@/hooks/use-stats", () => ({ useStats: () => ({}) }));
vi.mock("@/hooks/use-wiki", () => ({
  useWikiList: () => ({
    data: { pages: [page("bo"), page("cy"), page("dee")] },
  }),
  useWikiPage: () => ({}),
  usePageLookup: () => () => undefined,
}));
vi.mock("../wiki/who-knows", () => ({ WhoKnows: () => null }));
vi.mock("./character-avatar", () => ({ CharacterAvatar: () => null }));

afterEach(() => {
  cleanup();
  canManage = true;
  starting = ["bo"];
  settled = [];
  ended = [];
  setStartingFriends.mockClear();
});

const card = (name: string) =>
  screen.getByRole("button", { name: new RegExp(`^.*${name}`, "i") });
const show = () =>
  render(createElement(PeopleTab, { character: people[0] }), {
    wrapper: withNuqsTestingAdapter(),
  });

describe("PeopleTab", () => {
  it("says who is a friend, and nothing of who isn't simulated", () => {
    show();
    expect(card("About bo").textContent).toContain("Friends");
    expect(card("About cy").textContent).toContain("Not friends");
    expect(card("About dee").textContent).not.toMatch(/friends/i);
  });

  it("says whether two characters start as friends, for whoever runs the world", async () => {
    show();
    fireEvent.click(card("About bo"));
    const friends = screen.getByRole("switch", { name: "Friends by default" });
    expect(friends.getAttribute("aria-checked")).toBe("true");
    screen.getByText(/Affects this game/);
    await act(async () => void fireEvent.click(friends));
    expect(setStartingFriends).toHaveBeenCalledWith({
      pair: ["ann", "bo"],
      friends: false,
    });
  });

  it("shows how they started, and that play changed it", () => {
    starting = ["cy"];
    settled = ["bo", "cy"];
    ended = ["cy"];
    show();
    expect(card("About cy").textContent).toContain("No longer friends");
    expect(card("About bo").textContent).toContain("Now friends");
    fireEvent.click(card("About cy"));
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe(
      "true",
    );
    screen.getByText(/stopped being friends in this game/);
    fireEvent.click(card("About bo"));
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe(
      "false",
    );
    screen.getByText(/became friends in this game/);
  });

  it("says the default won't change them now while a request is open", () => {
    starting = ["bo", "cy"];
    settled = ["cy"];
    show();
    expect(card("About cy").textContent).toContain("Not friends");
    fireEvent.click(card("About cy"));
    screen.getByText(/friend request in this game/);
  });

  it("offers no switch to anyone else", () => {
    canManage = false;
    show();
    fireEvent.click(card("About bo"));
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
