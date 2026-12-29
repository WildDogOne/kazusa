// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { createElement } from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "@/lib/i18n/testing";
import { setEntry } from "@/lib/state/ui-store";
import { createAgent } from "@/ui/agent";
import { AccessGate } from "./access-gate";

const agent = createAgent({ allow: () => true });

afterEach(() => {
  cleanup();
  setEntry(null);
  vi.unstubAllGlobals();
});

const box = () => screen.getByLabelText<HTMLInputElement>("Access code");

describe("AccessGate", () => {
  it("takes a code, or the whole link it came in, and says when it's wrong", async () => {
    const sent: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        sent.push(JSON.parse(init?.body as string));
        return new Response(null, { status: 401 });
      }),
    );
    render(createElement(AccessGate));
    screen.getByRole("heading", { name: "This world is private" });
    for (const typed of [" abc ", "https://kazusa.example/#code=abc"]) {
      const result = await agent.act({
        steps: [
          { ref: "Access code", action: "setValue", args: [typed] },
          { ref: "Enter", action: "press" },
        ],
      });
      expect(result.ok).toBe(true);
      await screen.findByText("This code doesn't work.");
      screen.getByText(/Ask the owner for a link/);
    }
    expect(sent).toEqual([{ code: "abc" }, { code: "abc" }]);
  });

  it("fills in the code a link carries", () => {
    render(createElement(AccessGate));
    act(() => setEntry({ code: "abc", state: "entering" }));
    expect(box().value).toBe("abc");
    expect(box().disabled).toBe(true);
    act(() => setEntry({ code: "abc", state: "unreachable" }));
    expect(box().disabled).toBe(false);
    screen.getByText("Couldn't reach Kazusa. Try again.");
  });

  it("sends a hosted world's owner where they sign in", () => {
    const signInUrl = "https://host.example/worlds";
    render(createElement(AccessGate, { signInUrl }));
    expect(box()).toBeTruthy();
    expect(screen.queryByText(/Gateway token/)).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Sign in at host.example" })
        .getAttribute("href"),
    ).toBe(signInUrl);
    cleanup();
    // A server with no world yet lets in only its owner, by the token.
    render(createElement(AccessGate, { setup: true }));
    screen.getByLabelText("Gateway token");
    cleanup();
    // A hosted one's owner was never given a token.
    render(createElement(AccessGate, { setup: true, signInUrl }));
    expect(screen.queryByLabelText("Gateway token")).toBeNull();
    screen.getByRole("link", { name: "Sign in at host.example" });
  });
});
