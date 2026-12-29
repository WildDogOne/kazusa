// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render as renderBare,
  screen,
  within,
} from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import pages from "../messages/en.json";
import { PageArticle, PageSummary } from "./article";
import { CastNav } from "./cast";
import { PageDetails, PageFacts } from "./facts";
import { buildIndex } from "./index-tree";
import { PageLinksProvider, plainText, type PageTarget } from "./links";
import { Looks } from "./looks";
import type { PageItem, PageText } from "./page";
import { PageColumns } from "./page-frame";
import { PageTree, ShelfTiles } from "./page-tree";
import { AcquaintanceCard, Opinion, Opinions } from "./people";
import { Prose } from "./prose";

afterEach(cleanup);

const PAGES: readonly PageItem[] = [
  { id: "hina", kind: "person", name: "Hina", aliases: [], summary: "" },
  {
    id: "gehenna",
    kind: "concept",
    name: "Gehenna",
    aliases: ["The Academy"],
    summary: "",
    place: true,
    group: true,
  },
  {
    id: "hq",
    kind: "concept",
    name: "Prefect HQ",
    aliases: [],
    summary: "",
    place: true,
    parent: "gehenna",
  },
];
const byRef = new Map(
  PAGES.flatMap((page) =>
    [page.id, page.name, ...page.aliases].map((ref) => [
      ref.toLowerCase(),
      page,
    ]),
  ),
);
const lookup = (ref: string) => byRef.get(ref.toLowerCase());

function render(
  ui: ReactNode,
  target = ({ id }: { id: string }): PageTarget => ({ href: `/${id}` }),
) {
  return renderBare(
    createElement(IntlProvider, {
      locale: "en",
      timeZone: "UTC",
      messages: { pages } as never,
      children: createElement(PageLinksProvider, {
        value: { lookup, target },
        children: ui,
      }),
    }),
  );
}

describe("page text", () => {
  it("links the pages it names, and leaves a missing one as words", () => {
    render(
      createElement(Prose, {
        text: "At [[The Academy|school]] with [[hina]], not [[nobody]].",
      }),
    );
    expect(
      screen.getByRole("link", { name: "school" }).getAttribute("href"),
    ).toBe("/gehenna");
    expect(screen.getByRole("link", { name: "Hina" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "nobody" })).toBeNull();
    expect(screen.getByText("nobody")).toBeTruthy();
  });

  it("follows a link inside bold or slanted words", () => {
    render(
      createElement(Prose, { text: "**[[hina|Hina's day]]:** *with [[hq]]*" }),
    );
    expect(
      screen.getByRole("link", { name: "Hina's day" }).closest("strong"),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Prefect HQ" }).closest("em"),
    ).toBeTruthy();
  });

  it("opens a link in place, but leaves a press with a key to the browser", () => {
    const open = vi.fn();
    render(createElement(Prose, { text: "[[hina]]" }), ({ id }) => ({
      href: `#${id}`,
      open,
    }));
    const link = screen.getByRole("link", { name: "Hina" });
    expect(fireEvent.click(link)).toBe(false);
    expect(open).toHaveBeenCalledOnce();
    expect(fireEvent.click(link, { metaKey: true })).toBe(true);
    expect(open).toHaveBeenCalledOnce();
  });

  it("reads headings, wrapped bullets and quotes", () => {
    render(
      createElement(Prose, {
        text: "### Duties\nShe runs\nthe team.\n\n- One\n  goes on\n- Two\n\n> Quiet.",
      }),
    );
    expect(screen.getByRole("heading", { name: "Duties" })).toBeTruthy();
    expect(screen.getByText("She runs the team.")).toBeTruthy();
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(["One goes on", "Two"]);
    expect(screen.getByText("Quiet.").closest("blockquote")).toBeTruthy();
  });

  it("shows HTML and other addresses as the words they are", () => {
    const { container } = render(
      createElement(Prose, {
        text: '<img src=x onerror="alert(1)"> [out](https://example.com)',
      }),
    );
    expect(container.querySelector("img, a, script")).toBeNull();
  });

  // The text of a published page is a stranger's.
  it.each([
    ["unclosed links", "[[".repeat(25_000)],
    ["unclosed links with words", "[[a|".repeat(12_500)],
    ["unclosed emphasis", "**a ".repeat(12_500)],
    ["lone stars", "* a".repeat(16_000)],
    ["headings", "# a\n".repeat(12_500)],
    ["bullets", "- a\n".repeat(12_500)],
    ["blank lines", "\n \n".repeat(16_000)],
  ])("reads 50 KB of %s without stalling", (_, text) => {
    const start = performance.now();
    plainText(text, lookup);
    const { container } = renderBare(
      createElement(IntlProvider, {
        locale: "en",
        timeZone: "UTC",
        messages: { pages } as never,
        children: createElement(Prose, { text }),
      }),
    );
    expect(container.firstElementChild).toBeTruthy();
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe("PageArticle", () => {
  const page: PageText = {
    name: "Hina",
    summary: "Head of the team.",
    lead: "Head of the team. She is tired.",
    sections: [
      { title: "Work", text: "Long days.", knownBy: [] },
      { title: "Inner voice", text: "Sleep.", knownBy: ["hina"] },
    ],
    history: [{ date: "2026-01-02", text: "Met [[hq]]." }],
  };

  it("says the summary once, and marks what only she knows", () => {
    render(createElement(PageArticle, { page, subject: "hina" }));
    expect(screen.getAllByText(/Head of the team/)).toHaveLength(1);
    expect(screen.getByText("She is tired.")).toBeTruthy();
    const own = screen
      .getByRole("region", { name: "Inner voice" })
      .closest("[data-layer]");
    expect(own?.getAttribute("data-layer")).toBe("self");
    expect(within(own as HTMLElement).getAllByText(/Only Hina/)).not.toEqual(
      [],
    );
    expect(
      within(screen.getByRole("region", { name: "History" })).getByRole(
        "link",
        { name: "Prefect HQ" },
      ),
    ).toBeTruthy();
  });

  it("keeps back a layer its reader doesn't know", () => {
    render(
      createElement(PageArticle, {
        page,
        subject: "hina",
        wrap: (layer, content) => (layer === "self" ? "Hidden" : content),
      }),
    );
    expect(screen.getByText("Hidden")).toBeTruthy();
    expect(screen.queryByText("Sleep.")).toBeNull();
    expect(screen.getByText("Long days.")).toBeTruthy();
  });
});

describe("PageSummary", () => {
  it("has a rail only where it is asked for", () => {
    const { container } = render(
      createElement(PageSummary, { summary: "Strict.", rail: false }),
    );
    expect(container.querySelector("[aria-hidden]")).toBeNull();
  });
});

describe("the facts beside a page", () => {
  it("names what it stands with and leads to the lists under it", () => {
    render([
      createElement(PageFacts, {
        key: "facts",
        name: "Gehenna",
        person: false,
        aliases: ["Gehenna", "The Academy"],
        counts: { "places-inside": 1 },
        everyone: "Heard of it",
        knownBy: [{ id: "hq", note: "Knows it" }],
      }),
      createElement(PageDetails, {
        key: "details",
        inside: [{ id: "hq", note: "2 min on foot", text: "The office." }],
      }),
    ]);
    expect(screen.getByText("The Academy")).toBeTruthy();
    expect(screen.getByText("Everyone")).toBeTruthy();
    const count = screen.getByRole("link", { name: "1 place" });
    const list = screen.getByRole("region", { name: "Places inside" });
    expect(count.getAttribute("href")).toBe(`#${list.id}`);
  });

  it("has no box when there is nothing to say", () => {
    render(createElement(PageFacts, { name: "Rain", person: false }));
    expect(screen.queryByRole("complementary")).toBeNull();
  });
});

describe("CastNav", () => {
  const turner = (total: number, onTurn: (to: "previous" | "next") => void) =>
    createElement(CastNav, {
      back: "Back",
      previous: null,
      next: null,
      index: 0,
      total,
      onTurn,
    });

  it("turns with the arrow keys, except inside a control that uses them", () => {
    const onTurn = vi.fn();
    render([
      createElement("input", { key: "input" }),
      createElement("div", { key: "nav" }, turner(3, onTurn)),
    ]);
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    fireEvent.keyDown(document.body, { key: "ArrowLeft", metaKey: true });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "ArrowRight" });
    expect(onTurn.mock.calls).toEqual([["next"], ["previous"]]);
  });

  it("leaves the keys alone with nobody to turn to", () => {
    const onTurn = vi.fn();
    render(turner(1, onTurn));
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(onTurn).not.toHaveBeenCalled();
  });
});

describe("Looks", () => {
  it("puts the usual clothes first and tries a portrait on", () => {
    const onTry = vi.fn();
    render(
      createElement(Looks, {
        name: "Hina Sorasaki",
        looks: [
          { name: "dress-calm", mood: "calm", outfit: "dress", url: "/d.webp" },
          { name: "calm", mood: "calm", url: "/c.webp" },
        ],
        stickers: [],
        outfits: { dress: "For the party." },
        tried: "calm",
        onTry,
      }),
    );
    expect(
      screen.getAllByRole("heading").map((heading) => heading.textContent),
    ).toEqual(["Usual clothes", "Dress"]);
    const [usual, dress] = screen.getAllByRole("button");
    expect(usual.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(usual);
    fireEvent.click(dress);
    expect(onTry.mock.calls).toEqual([[null], ["dress-calm"]]);
  });

  it("puts stickers after the looks, by outfit only when they name one", () => {
    render(
      createElement(Looks, {
        name: "Hina Sorasaki",
        looks: [{ name: "calm", mood: "calm", url: "/c.webp" }],
        stickers: [
          { name: "dress-shy", mood: "shy", outfit: "dress", url: "/ds.webp" },
          { name: "shy", mood: "shy", look: "shy, blushing", url: "/s.webp" },
        ],
        tried: null,
        onTry: vi.fn(),
      }),
    );
    expect(
      screen
        .getAllByRole("heading")
        .map((heading) => [heading.tagName, heading.textContent]),
    ).toEqual([
      ["H3", "Usual clothes"],
      ["H3", "Stickers"],
      ["H4", "Dress"],
    ]);
    const list = (name: string) => within(screen.getByRole("list", { name }));
    expect(
      list("Stickers").getByRole("img", { name: "shy, blushing" }),
    ).toBeTruthy();
    expect(list("Dress").getAllByRole("img")).toHaveLength(1);
  });

  it("says nothing of clothes for someone with only stickers", () => {
    render(
      createElement(Looks, {
        name: "Hina Sorasaki",
        looks: [],
        stickers: [{ name: "shy", mood: "shy", url: "/s.webp" }],
        worn: null,
        tried: null,
        onTry: vi.fn(),
      }),
    );
    expect(
      screen.getAllByRole("heading").map((heading) => heading.textContent),
    ).toEqual(["Stickers"]);
  });
});

describe("PageTree", () => {
  it("opens to the current page, each row a link", () => {
    render(
      createElement(PageTree, {
        index: buildIndex(PAGES),
        pages: PAGES,
        label: "Pages",
        current: "hq",
        searching: false,
        target: (page: PageItem) => ({ href: `/${page.id}` }),
        face: (page: PageItem) => page.name[0],
      }),
    );
    const tree = screen.getByRole("tree", { name: "Pages" });
    const link = tree.querySelector('a[href="/hq"]');
    expect(link?.textContent).toContain("Prefect HQ");
    expect(link?.closest("[aria-current]")).toBeTruthy();
  });
});

describe("PageColumns", () => {
  const columns = (reading: boolean) =>
    render(
      createElement(PageColumns, {
        reading,
        summary: createElement(PageSummary, { summary: "Head of the team." }),
        facts: () => createElement("aside", null, "Facts"),
        children: "The rest",
      }),
    );

  it("says the summary first, and only with the page itself", () => {
    const { container } = columns(true);
    expect(container.textContent).toMatch(
      /Head of the team\..*The rest.*Facts/,
    );
    cleanup();
    columns(false);
    expect(screen.queryByText("Head of the team.")).toBeNull();
  });
});

describe("ShelfTiles", () => {
  const counts = { places: 2, people: 0, groups: 1, concepts: 0, days: 0 };

  it("leads to a shelf when it is told where", () => {
    const open = vi.fn();
    render(
      createElement(ShelfTiles, {
        counts,
        target: (shelf) => ({ href: `?shelf=${shelf}`, open }),
      }),
    );
    const places = screen.getByRole("link", { name: /Places/ });
    expect(places.getAttribute("href")).toBe("?shelf=places");
    fireEvent.click(places);
    expect(open).toHaveBeenCalledOnce();
    cleanup();
    render(createElement(ShelfTiles, { counts }));
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("PageTree shelves", () => {
  // jsdom has no animations to wait for.
  if (!("getAnimations" in Element.prototype)) {
    Object.assign(Element.prototype, { getAnimations: () => [] });
  }

  it("opens the shelf asked for in place of the last", () => {
    const tree = (shelf: "places" | "groups") =>
      createElement(PageTree, {
        index: buildIndex(PAGES, ""),
        pages: PAGES,
        label: "Pages",
        current: null,
        searching: false,
        unfolded: [shelf],
        target: ({ id }: PageItem) => ({ href: `#${id}` }),
        face: () => null,
      });
    const isOpen = (name: string) =>
      screen
        .getByRole("treeitem", { name: new RegExp(`^${name}`) })
        .getAttribute("aria-expanded");
    const { rerender } = renderBare(tree("places"), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(IntlProvider, {
          locale: "en",
          timeZone: "UTC",
          messages: { pages } as never,
          children,
        }),
    });
    expect([isOpen("Places"), isOpen("Groups")]).toEqual(["true", "false"]);
    rerender(tree("groups"));
    expect([isOpen("Places"), isOpen("Groups")]).toEqual(["false", "true"]);
  });
});

describe("AcquaintanceCard", () => {
  it("opens to how each sees the other", () => {
    const card = (open: boolean, onToggle = vi.fn()) =>
      createElement(AcquaintanceCard, {
        name: "Hina",
        face: null,
        take: "Works at [[hq]].",
        open,
        onToggle,
        children: createElement(
          Opinions,
          null,
          createElement(Opinion, {
            by: "Aru",
            about: "Hina",
            face: null,
            opinion: {
              relation: "Rival",
              summary: "Strict.",
              lead: "She guards [[gehenna]].",
              theyThinkOfMe: "A nuisance.",
              openThreads: ["Pay the fine."],
            },
          }),
          createElement(
            Opinion,
            { by: "Hina", about: "Aru", face: null, opinion: undefined },
            "Nothing yet.",
          ),
        ),
      });
    const onToggle = vi.fn();
    const { unmount } = render(card(false, onToggle));
    const closed = screen.getByRole("button", { expanded: false });
    expect(closed.textContent).toContain("“Works at Prefect HQ.”");
    expect(screen.queryByText("Aru on Hina")).toBeNull();
    fireEvent.click(closed);
    expect(onToggle).toHaveBeenCalledOnce();
    unmount();

    render(card(true));
    expect(screen.getByRole("button", { expanded: true })).toBeTruthy();
    const [mine, theirs] = screen.getAllByRole("figure");
    expect(mine.textContent).toContain("Rival");
    expect(within(mine).getByRole("link", { name: "Gehenna" })).toBeTruthy();
    expect(mine.textContent).not.toContain("Strict.");
    expect(within(mine).getByText("Aru guesses Hina thinks")).toBeTruthy();
    expect(within(mine).getByText("Pay the fine.")).toBeTruthy();
    expect(theirs.textContent).toContain("Nothing yet.");
  });
});
