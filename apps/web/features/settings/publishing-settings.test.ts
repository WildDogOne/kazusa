// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createElement } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  PUBLISH_CHECK_KEY,
  type PublishCheck,
  type PublishState,
} from "@/lib/publish/publish";
import { render } from "../../lib/i18n/testing";
import { PublishingSettings } from "./publishing-settings";

const openSettings = vi.fn();
const setPicture = vi.fn(async () => {});
vi.mock("./search-params", () => ({ useOpenSettings: () => openSettings }));
vi.mock("nuqs", async (actual) => ({
  ...(await actual<object>()),
  useQueryState: () => [null, vi.fn()],
}));
vi.mock("@/hooks/use-general", () => ({
  useGeneral: () => ({
    data: { pictures: { cover: null, avatar: null } },
    setPicture,
  }),
}));

const CHECK: PublishCheck = {
  problem: null,
  limit: null,
  name: "Harbor Light",
  description: "A quiet harbor town.",
  page: null,
  version: null,
  next: "1.0.0",
  from: null,
  behind: null,
  characters: 1,
  pages: 5,
  pictures: 1,
  voices: 0,
  includes: [],
  slept: false,
  blank: [],
  skipped: [],
};

/** A version this world is behind, and what the page says of it. */
const newer = (version: string, changed: number | null = 12) =>
  ({
    problem: "behind",
    version,
    behind: { commit: version[0].repeat(40), changed },
  }) as const;
const isOut = (version: string) =>
  `Version ${version} is out, and yours doesn't have its changes.`;

let check: PublishCheck | { error: string } | { problem: "unavailable" };
/** What `GET /publish` answers next; the last one stays. */
let states: PublishState[];
let sent: { method: string; body: unknown }[];

beforeAll(() => {
  document.head.append(
    Object.assign(document.createElement("style"), {
      textContent: "[popover] { display: block !important }",
    }),
  );
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  openSettings.mockClear();
  check = CHECK;
  states = [{ publishing: null, last: null }];
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method) {
        sent.push({
          method: init.method,
          body:
            typeof init.body === "string"
              ? (JSON.parse(init.body) as unknown)
              : undefined,
        });
        states.shift();
        return Response.json({});
      }
      return url.includes("check")
        ? Response.json(check, { status: "error" in check ? 500 : 200 })
        : Response.json(states[0]);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = () =>
  render(
    createElement(
      SWRConfig,
      { value: { provider: () => new Map(), dedupingInterval: 0 } },
      createElement(PublishingSettings),
    ),
  );
const button = (name: string) => screen.findByRole("button", { name });

it.each([
  ["all", "bytes", 1024 ** 3, "This world is over the limit of 1 GB."],
  ["page", "files", 5000, "The wiki is over the limit of 5,000 pages."],
  ["voice", "bytes", 2e8, "The voices are over their limit of 190.7 MB."],
] as const)(
  "says what's too big for the registry: %s",
  async (of, unit, most, text) => {
    check = { ...CHECK, problem: "too-big", limit: { of, unit, most } };
    show();
    await screen.findByText(text);
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
  },
);

it("checks again each time it's opened", async () => {
  const cache = new Map();
  const open = () =>
    render(
      createElement(
        SWRConfig,
        { value: { provider: () => cache, dedupingInterval: 0 } },
        createElement(PublishingSettings),
      ),
    );
  check = { ...CHECK, ...newer("2.0.0") };
  open();
  await screen.findByText(isOut("2.0.0"));
  cleanup();
  check = { ...CHECK, version: "2.0.0", next: "2.0.1" };
  open();
  expect(await button("Publish update")).toBeTruthy();
});

it("publishes with the code from the page to confirm on", async () => {
  const publishing = {
    stage: "confirming",
    percent: 0,
    url: "https://harbor.example/publish/1",
  } as const;
  states.push(
    { publishing, last: null },
    { publishing: { ...publishing, wrong: true }, last: null },
    {
      publishing: null,
      last: {
        ok: true,
        version: "1.0.0",
        listed: false,
        page: "https://harbor.example/me/a",
      },
    },
  );
  show();
  expect(await screen.findByRole("heading", { name: CHECK.name })).toBeTruthy();
  expect(screen.getByText("Character")).toBeTruthy();
  expect(screen.getByText("Wiki pages")).toBeTruthy();
  expect(screen.queryByText("Voices")).toBeNull();
  const cover = new File(["a"], "cover.webp", { type: "image/webp" });
  fireEvent.drop(await button("Add a cover"), {
    dataTransfer: { files: [cover], types: ["Files"] },
  });
  await waitFor(() => expect(setPicture).toHaveBeenCalledWith("cover", cover));
  const publish = await button("Publish");
  await waitFor(() => expect(publish).toHaveProperty("disabled", false));
  fireEvent.click(publish);
  const link = await screen.findByRole("link", { name: "Open page" });
  expect(link.getAttribute("href")).toBe(publishing.url);
  // Leaving would lose the code.
  expect(screen.queryByRole("button", { name: "Add a cover" })).toBeNull();
  const type = async (value: string) => {
    fireEvent.change(screen.getByLabelText("Code"), { target: { value } });
    fireEvent.click(await button("Confirm"));
  };
  await type("ab21 ");
  expect(await screen.findByText("Wrong code.")).toBeTruthy();
  check = { ...CHECK, version: "1.0.0", next: "1.0.1" };
  await type("AB12");
  expect(await screen.findByText("Waiting for review")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "See page" }).getAttribute("href"),
  ).toBe("https://harbor.example/me/a");
  expect(await button("Publish update")).toBeTruthy();
  expect(sent).toEqual([
    { method: "POST", body: {} },
    { method: "PUT", body: { code: "ab21" } },
    { method: "PUT", body: { code: "AB12" } },
  ]);
});

it("shows how far the upload is, and stops it", async () => {
  states = [
    { publishing: { stage: "sending", percent: 42 }, last: null },
    { publishing: null, last: null },
  ];
  show();
  expect(
    (await screen.findByRole("progressbar")).getAttribute("aria-valuenow"),
  ).toBe("42");
  fireEvent.click(await button("Cancel"));
  expect(await button("Publish")).toBeTruthy();
  expect(sent).toEqual([{ method: "DELETE", body: undefined }]);
  cleanup();

  // Nobody can say whether it's out while the registry takes it.
  states = [{ publishing: { stage: "checking", percent: 100 }, last: null }];
  show();
  expect(await screen.findByText("Checking")).toBeTruthy();
  expect(screen.getByText("You can leave this page.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
});

it("says why a world can't be published, and how one failed", async () => {
  check = { ...CHECK, problem: "unnamed" };
  show();
  expect(await screen.findByText(/^Rename this world/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Publish/ })).toBeNull();
  fireEvent.click(await button("Rename"));
  expect(openSettings).toHaveBeenCalledWith("general");
  cleanup();

  check = { ...CHECK, problem: "updating", version: "1.0.0" };
  show();
  expect(await screen.findByText("Finish the update first.")).toBeTruthy();
  fireEvent.click(await button("Open Updates"));
  expect(openSettings).toHaveBeenCalledWith("updates");
  cleanup();

  // Changed while it was going out, which doesn't stop it.
  states = [{ publishing: { stage: "sending", percent: 42 }, last: null }];
  show();
  expect(await button("Cancel")).toBeTruthy();
  expect(screen.queryByText(/^Rename this world/)).toBeNull();
  cleanup();

  // Found out while publishing: said once, with what to do about it.
  const about = { problem: "behind", version: "2.0.0" } as const;
  states = [{ publishing: null, last: { ok: false, error: "Raw", about } }];
  check = { ...CHECK, ...newer("2.0.0") };
  show();
  expect(await button("Update")).toBeTruthy();
  expect(screen.getAllByText(isOut("2.0.0"))).toHaveLength(1);
  expect(screen.queryByText("Couldn't publish")).toBeNull();
  cleanup();

  check = { error: "This world can't be read." };
  show();
  expect(await screen.findByText("This world can't be read.")).toBeTruthy();
  cleanup();

  check = CHECK;
  states = [
    {
      publishing: null,
      last: { ok: false, error: "Raw", about: { problem: "changed" } },
    },
  ];
  show();
  expect(await screen.findByText(/^This world changed while/)).toBeTruthy();
  expect(await button("Publish")).toBeTruthy();
  cleanup();

  const page = "https://harbor.example/me/a";
  check = { ...CHECK, page, version: "3.0.0", skipped: ["shared/theme.flac"] };
  states = [
    { publishing: null, last: { ok: false, error: "The line went down." } },
  ];
  show();
  expect(await screen.findByText("The line went down.")).toBeTruthy();
  expect(screen.getByText("Latest: 3.0.0")).toBeTruthy();
  expect(await screen.findByText("1 file left out")).toBeTruthy();
  expect(screen.getByText(/^Wrong type.*theme\.flac$/)).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "See page" }).getAttribute("href"),
  ).toBe(page);
  expect(await button("Publish update")).toBeTruthy();
});

it("says who goes out with no memories, before it's published", async () => {
  const blank = ["Mika", "Ren"];
  check = { ...CHECK, blank };
  show();
  const title = "2 characters will start knowing nobody";
  expect(await screen.findByText(title)).toBeTruthy();
  expect(screen.getByText("Mika and Ren")).toBeTruthy();
  cleanup();

  // They go out as empty without the newer version.
  check = { ...CHECK, ...newer("2.0.0"), blank: ["Mika"] };
  show();
  expect(
    await screen.findByText("1 character will start knowing nobody"),
  ).toBeTruthy();
  expect(await button("Publish anyway")).toBeTruthy();
  cleanup();

  // Nothing goes out while there's a problem to solve first.
  check = { ...CHECK, blank, problem: "unnamed" };
  show();
  expect(await button("Rename")).toBeTruthy();
  expect(screen.queryByText(title)).toBeNull();
});

it("sends what characters know now only when told to", async () => {
  const label = "Publish current memories";
  show();
  await button("Publish");
  expect(screen.queryByRole("switch", { name: label })).toBeNull();
  cleanup();

  const title = "1 character will start knowing nobody";
  check = { ...CHECK, slept: true, blank: ["Mika"] };
  show();
  const choice = await screen.findByRole("switch", { name: label });
  expect(choice.getAttribute("aria-checked")).toBe("false");
  expect(screen.getByText(title)).toBeTruthy();
  expect(screen.getByText(/and memories from playing\.$/)).toBeTruthy();
  fireEvent.click(choice);
  expect(screen.getByText(/goes public for good\.$/)).toBeTruthy();
  expect(screen.queryByText(title)).toBeNull();
  expect(screen.queryByText(/memories from playing/)).toBeNull();
  const publish = await button("Publish");
  await waitFor(() => expect(publish).toHaveProperty("disabled", false));
  fireEvent.click(publish);
  await waitFor(() =>
    expect(sent).toEqual([{ method: "POST", body: { current: true } }]),
  );
  cleanup();

  // Off again for the version after it.
  check = { ...CHECK, slept: true, version: "1.0.0", next: "1.0.1" };
  const page = "https://harbor.example/me/a";
  const out = { ok: true, version: "1.0.1", listed: true, page } as const;
  states = [
    { publishing: null, last: null },
    { publishing: null, last: out },
  ];
  show();
  fireEvent.click(await screen.findByRole("switch", { name: label }));
  const update = await button("Publish update");
  await waitFor(() => expect(update).toHaveProperty("disabled", false));
  check = { ...check, version: "1.0.1", next: "1.0.2" };
  fireEvent.click(update);
  expect(await screen.findByText("Published")).toBeTruthy();
  expect(screen.queryByRole("switch", { name: label })).toBeNull();
  fireEvent.click(await button("Publish update"));
  const again = await screen.findByRole("switch", { name: label });
  expect(again.getAttribute("aria-checked")).toBe("false");
  cleanup();

  // So too once a later one is out from elsewhere.
  check = { ...CHECK, slept: true, version: "1.0.0", next: "1.0.1" };
  states = [
    { publishing: null, last: null },
    { publishing: null, last: out },
  ];
  show();
  fireEvent.click(await screen.findByRole("switch", { name: label }));
  const next = await button("Publish update");
  await waitFor(() => expect(next).toHaveProperty("disabled", false));
  fireEvent.click(next);
  expect(await screen.findByText("Published")).toBeTruthy();
  check = { ...check, version: "1.1.0", next: "1.1.1" };
  await lookUpAgain();
  const later = await screen.findByRole("switch", { name: label });
  expect(later.getAttribute("aria-checked")).toBe("false");
  // One chosen since stays, whatever is looked up again.
  fireEvent.click(later);
  await lookUpAgain();
  expect(later.getAttribute("aria-checked")).toBe("true");
});

it("warns that a newer version is out, and publishes without it if told to", async () => {
  const page = "https://harbor.example/me/a";
  check = { ...CHECK, ...newer("2.0.0"), page };
  states = [
    {
      publishing: null,
      last: { ok: true, version: "1.0.0", listed: true, page },
    },
  ];
  show();
  expect(await screen.findByText(isOut("2.0.0"))).toBeTruthy();
  expect(screen.queryByText("Published")).toBeNull();
  expect(screen.queryByLabelText("Version")).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(await button("Update"));
  expect(openSettings).toHaveBeenCalledWith("updates");

  const anyway = async () => {
    const open = await button("Publish anyway");
    await waitFor(() => expect(open).toHaveProperty("disabled", false));
    fireEvent.click(open);
  };
  const answer = async (name: string) =>
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name,
      }),
    );
  await anyway();
  expect(
    await screen.findByText("Publish without version 2.0.0?"),
  ).toBeTruthy();
  expect(screen.getByText("This undoes its changes to 12 files.")).toBeTruthy();
  await answer("Cancel");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(sent).toEqual([]);

  // Another one came out meanwhile, and that's another warning.
  states.push({
    publishing: null,
    last: {
      ok: false,
      error: "Raw",
      about: { problem: "behind", version: "3.0.0" },
    },
  });
  await anyway();
  check = { ...check, ...newer("3.0.0", null) };
  await answer("Confirm");
  expect(await screen.findByText(isOut("3.0.0"))).toBeTruthy();
  expect(sent).toEqual([{ method: "POST", body: { over: "2".repeat(40) } }]);
  await waitFor(() =>
    expect(screen.queryByText("Couldn't publish")).toBeNull(),
  );
  await anyway();
  expect(
    await screen.findByText("Publish without version 3.0.0?"),
  ).toBeTruthy();
  expect(screen.getByText("This undoes its changes.")).toBeTruthy();
  cleanup();

  // Updated since: the last one published from here is an old one.
  states = [
    {
      publishing: null,
      last: { ok: true, version: "1.0.0", listed: true, page },
    },
  ];
  check = { ...CHECK, page, version: "2.0.0" };
  show();
  expect(await screen.findByText("Latest: 2.0.0")).toBeTruthy();
  expect(screen.queryByText("Published")).toBeNull();
});

it("publishes as the version typed, when that's one and higher", async () => {
  const page = "https://harbor.example/me/a";
  check = { ...CHECK, page, version: "1.9.0", next: "1.9.1" };
  show();
  const field = await screen.findByLabelText<HTMLInputElement>("Version");
  expect(field.value).toBe("1.9.1");
  const publish = await button("Publish update");
  await waitFor(() => expect(publish).toHaveProperty("disabled", false));
  const type = (value: string) => {
    fireEvent.change(field, { target: { value } });
    fireEvent.click(publish);
  };
  const low = "The version must be higher than 1.9.0.";
  type("1.8.5");
  expect(await screen.findByText(low)).toBeTruthy();
  type("v2");
  expect(await screen.findByText(/^Use three numbers/)).toBeTruthy();
  expect(screen.queryByText(low)).toBeNull();
  expect(sent).toEqual([]);

  const last = { ok: true, version: "1.10.0", listed: true, page } as const;
  states.push({ publishing: null, last });
  type(" 1.10.0 ");
  check = { ...check, version: "1.10.0", next: "1.10.1" };
  expect(await screen.findByText("Published")).toBeTruthy();
  expect(sent).toEqual([{ method: "POST", body: { version: "1.10.0" } }]);
});

it("shows what just went out until its creator goes on to the next", async () => {
  const page = "https://harbor.example/me/a";
  check = { ...CHECK, page, version: "1.0.0", next: "1.0.1" };
  const last = { ok: true, version: "1.0.0", listed: true, page } as const;
  states = [{ publishing: null, last }];
  show();
  expect(await screen.findByText("Version 1.0.0")).toBeTruthy();
  expect(screen.queryByLabelText("Version")).toBeNull();

  fireEvent.click(await button("Publish update"));
  const field = await screen.findByLabelText<HTMLInputElement>("Version");
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe("1.0.1");
  expect(screen.queryByText("Version 1.0.0")).toBeNull();
  // Enter still held from that press would publish.
  expect(fireEvent.keyDown(field, { key: "Enter", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(true);
  expect(sent).toEqual([]);

  // Emptied, it's worked out as if nothing was typed.
  fireEvent.change(field, { target: { value: "" } });
  states.push({
    publishing: null,
    last: { ok: true, version: "1.0.1", listed: true, page },
  });
  fireEvent.click(await button("Publish update"));
  expect(await screen.findByText("Version 1.0.1")).toBeTruthy();
  expect(sent).toEqual([{ method: "POST", body: {} }]);

  // The page still knows the number before, and looks up the next one first.
  check = { ...check, version: "1.0.1", next: "1.0.2" };
  fireEvent.click(await button("Publish update"));
  expect(
    (await screen.findByLabelText<HTMLInputElement>("Version")).value,
  ).toBe("1.0.2");
});

/** Looks the world up again, as SWR does when the connection is back. */
async function lookUpAgain() {
  const looked = vi.mocked(fetch).mock.calls.length;
  window.dispatchEvent(new Event("online"));
  await waitFor(() =>
    expect(
      vi
        .mocked(fetch)
        .mock.calls.slice(looked)
        .some(([url]) => url === PUBLISH_CHECK_KEY),
    ).toBe(true),
  );
}

it("goes on from a typed version with the next, though it was looked up first", async () => {
  const page = "https://harbor.example/me/a";
  check = { ...CHECK, page, version: "1.0.0", next: "1.0.1" };
  states.push({ publishing: { stage: "sending", percent: 9 }, last: null });
  show();
  fireEvent.change(await screen.findByLabelText("Version"), {
    target: { value: "1.5.0" },
  });
  const publish = await button("Publish update");
  await waitFor(() => expect(publish).toHaveProperty("disabled", false));
  fireEvent.click(publish);
  await screen.findByRole("progressbar");
  check = { ...check, version: "1.5.0", next: "1.5.1" };
  await lookUpAgain();
  const last = { ok: true, version: "1.5.0", listed: true, page } as const;
  states = [{ publishing: null, last }];
  await screen.findByText("Version 1.5.0", undefined, { timeout: 3000 });
  fireEvent.click(await button("Publish update"));
  expect(
    (await screen.findByLabelText<HTMLInputElement>("Version")).value,
  ).toBe("1.5.1");
});

it("goes on without what was wrong with the version typed before", async () => {
  const page = "https://harbor.example/me/a";
  check = { ...CHECK, page, version: "1.0.0", next: "1.0.1" };
  show();
  fireEvent.change(await screen.findByLabelText("Version"), {
    target: { value: "v2" },
  });
  const publish = await button("Publish update");
  await waitFor(() => expect(publish).toHaveProperty("disabled", false));
  fireEvent.click(publish);
  await screen.findByText(/^Use three numbers/);
  check = { ...check, ...newer("2.0.0") };
  await lookUpAgain();
  fireEvent.click(await button("Publish anyway"));
  const last = { ok: true, version: "2.0.1", listed: true, page } as const;
  states.push({ publishing: null, last });
  const asking = await screen.findByRole("alertdialog");
  check = { ...CHECK, page, version: "2.0.1", next: "2.0.2" };
  fireEvent.click(within(asking).getByRole("button", { name: "Confirm" }));
  fireEvent.click(await button("Publish update"));
  expect(
    (await screen.findByLabelText<HTMLInputElement>("Version")).value,
  ).toBe("2.0.2");
  // Screen readers may still be hearing it.
  const ignore = "[data-ui-sdk-announcer]";
  expect(screen.queryByText(/^Use three numbers/, { ignore })).toBeNull();
});

it("says so where no registry takes worlds", async () => {
  check = { problem: "unavailable" };
  show();
  expect(
    await screen.findByText("Publishing isn't available right now."),
  ).toBeTruthy();
});

it("asks whether a world from elsewhere is theirs, and still publishes it", async () => {
  check = {
    ...CHECK,
    from: "https://github.com/me/harbor",
    includes: ["code"],
  };
  states.push({
    publishing: { stage: "confirming", percent: 0 },
    last: null,
  });
  show();
  expect(
    await screen.findByText("This world came from github.com/me/harbor"),
  ).toBeTruthy();
  expect(screen.getByText("Includes code")).toBeTruthy();
  expect(screen.queryByText(/^Move your players/)).toBeNull();
  const publish = await button("Publish");
  await waitFor(() => expect(publish).toHaveProperty("disabled", false));
  fireEvent.click(publish);
  await waitFor(() => expect(sent).toHaveLength(1));
});

it("says how the players it had elsewhere follow it, once it's published", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  check = {
    ...CHECK,
    page: "https://harbor.example/me/a",
    version: "1.0.0",
    from: "https://github.com/me/harbor",
    includes: ["code", "skills"],
  };
  show();
  expect(await screen.findByText("Move your players from GitHub")).toBeTruthy();
  expect(screen.queryByText(/^This world came from/)).toBeNull();
  expect(screen.getByText("Includes code and AI skills")).toBeTruthy();
  fireEvent.click(await button("Copy"));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith(
      '"movedTo": "https://harbor.example/me/a"',
    ),
  );
  fireEvent.click(await button("Done"));
  expect(screen.queryByText(/^Move your players/)).toBeNull();
});
