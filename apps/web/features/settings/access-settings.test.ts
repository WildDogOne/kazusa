// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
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
import { render } from "@/lib/i18n/testing";
import type { WorldAccess } from "@/lib/source/access/http";
import { createAgent } from "@/ui/agent";
import { AccessSettings } from "./access-settings";

const mocks = vi.hoisted((): { signIn?: boolean } => ({ signIn: true }));
vi.mock("@/hooks/use-access", () => ({
  useAccess: () => ({ access: { role: "owner", signIn: mocks.signIn } }),
}));
vi.mock("@/ui/toast", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

const agent = createAgent({ allow: () => true });
const copied = vi.fn(async (_text: string) => undefined);
let world: WorldAccess;
let sent: unknown[];

beforeAll(() => {
  // jsdom doesn't draw the top layer: what a dialog shows stays hidden.
  document.head.append(
    Object.assign(document.createElement("style"), {
      textContent: "[popover] { display: block !important }",
    }),
  );
  Element.prototype.getAnimations = () => [];
});
beforeEach(() => {
  mocks.signIn = true;
  world = { public: false, members: [] };
  sent = [];
  copied.mockClear();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: copied },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const change = JSON.parse(init.body as string) as Record<string, never>;
        sent.push(change);
        if ("public" in change) world = { ...world, public: change.public };
        if ("add" in change) {
          const { add: name, role } = change;
          const added = { id: name, name, role, code: "c0de" };
          world = { ...world, members: [...world.members, added] };
        }
        const { member, role, remove } = change;
        world = {
          ...world,
          members: world.members
            .filter(({ id }) => id !== remove)
            .map((one) => (one.id === member ? { ...one, role } : one)),
        };
      }
      return Response.json(world);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show() {
  render(
    createElement(
      SWRConfig,
      { value: { provider: () => new Map() } },
      createElement(AccessSettings),
    ),
  );
}

describe("AccessSettings", () => {
  it("adds someone, copies their link, lets them only view, and removes them", async () => {
    show();
    await screen.findByText(/Only you and the people below/);
    const added = await agent.act({
      steps: [
        { ref: "Add person", action: "press" },
        { ref: "Name", action: "setValue", args: ["Mina"] },
        { ref: "Confirm", action: "press" },
      ],
    });
    expect(added.ok).toBe(true);
    const copy = await screen.findByRole("button", {
      name: "Copy Mina's link",
    });
    await waitFor(() => expect(document.activeElement).toBe(copy));
    copy.click();
    await waitFor(() =>
      expect(copied).toHaveBeenCalledWith(
        `${window.location.origin}/#code=c0de`,
      ),
    );

    const changed = await agent.act({
      steps: [{ ref: "Mina's role", action: "setValue", args: ["Can view"] }],
    });
    expect(changed.error).toBeUndefined();
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Mina's role" }).textContent,
      ).toBe("Can view"),
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove Mina" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(screen.queryByText("Mina")).toBeNull());
    expect(sent).toEqual([
      { add: "Mina", role: "play" },
      { member: "Mina", role: "view" },
      { remove: "Mina" },
    ]);
  });

  it("adds someone who may only view", async () => {
    show();
    await screen.findByText(/Only you and the people below/);
    const added = await agent.act({
      steps: [
        { ref: "Add person", action: "press" },
        { ref: "Name", action: "setValue", args: ["Tomo"] },
        { ref: "Role", action: "setValue", args: ["Can view"] },
        { ref: "Confirm", action: "press" },
      ],
    });
    expect(added.error).toBeUndefined();
    await screen.findByRole("combobox", { name: "Tomo's role" });
    expect(sent).toEqual([{ add: "Tomo", role: "view" }]);
  });

  it("moves to the newest person's link, and back to the button on Cancel", async () => {
    show();
    await screen.findByText("No one yet.");
    const add = (name: string) =>
      agent.act({
        steps: [
          { ref: "Add person", action: "press" },
          { ref: "Name", action: "setValue", args: [name] },
          { ref: "Confirm", action: "press" },
        ],
      });
    const focused = (name: string) =>
      waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("button", { name }),
        ),
      );
    await add("Mina");
    await focused("Copy Mina's link");
    world.members.push({ id: "Rin", name: "Rin", role: "play", code: "r1n" });
    await add("Tomo");
    await focused("Copy Tomo's link");
    expect(document.querySelectorAll("[data-new-link]")).toHaveLength(1);

    const trigger = screen.getByRole("button", { name: "Add person" });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await focused("Add person");
  });

  it("makes the world public, and says so", async () => {
    show();
    const toggle = await screen.findByRole("switch", { name: "Public" });
    toggle.click();
    await screen.findByText("Anyone with the address can view this world.");
    expect(sent).toEqual([{ public: true }]);
  });

  it("says how to let friends in when only this computer can open it", () => {
    mocks.signIn = undefined;
    show();
    expect(screen.getByText("npm run public")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
