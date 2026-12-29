// @vitest-environment jsdom
import type { BrainCall, BrainTurn } from "@kazusa/client";
import { cleanup } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "@/lib/i18n/testing";
import { TurnCard } from "./brain-sheet";

const show = (turn: Partial<BrainTurn>): string =>
  render(
    createElement(TurnCard, {
      turn: { id: "t", prompts: ["wake up"], calls: [], ...turn },
    }),
  ).container.textContent ?? "";

afterEach(cleanup);

const speak = { type: "tool", id: "t", name: "speak", input: "{}" } as const;

describe("a turn with no model calls", () => {
  it("says it's waiting to start, and for how long", () => {
    const since = Date.now() - 125_000;
    expect(show({ run: { phase: "waiting", since } })).toBe(
      "wake upWaiting to start2m 5s",
    );
  });
  it("says it's getting ready", () => {
    expect(show({ run: { phase: "working" } })).toBe("wake upGetting ready");
  });
  it("names the model it waits for", () => {
    const run = {
      phase: "thinking",
      model: "gemma",
      since: Date.now(),
    } as const;
    expect(show({ run })).toBe("wake upWaiting for gemma0s");
  });
  it("says it ended once its run is over", () => {
    expect(show({})).toBe("Ended, nothing recordedwake up");
  });
  it("says why it failed", () => {
    expect(show({ error: "No API key" })).toBe("Failedwake upNo API key");
  });
});

describe("a turn with model calls", () => {
  it("counts them", () => {
    expect(show({ calls: [{ id: "c", steps: [speak] }] })).toContain(
      "1 model call",
    );
  });
  it("times the tool it's in, with no second row", () => {
    const text = show({
      calls: [{ id: "c", steps: [speak] }],
      run: { phase: "working", since: Date.now() - 9000 },
    });
    expect(text).toContain("speak9s");
    expect(text).not.toContain("Getting ready");
  });
  it("says what the text it ended on was", () => {
    const ended = (closing: BrainCall["closing"], text: string): string =>
      show({ calls: [{ id: "c", closing, steps: [{ type: "text", text }] }] });
    expect(ended("typed", "`speak` Hi!")).toContain(
      "Not run: tool call typed as text`speak` Hi!",
    );
    expect(ended("note", "Peace.")).toContain("Note to selfPeace.");
    expect(ended("silent", "NO_REPLY")).toMatch(/Chose to do nothing$/);
  });
  it("says when a call came back empty", () => {
    expect(show({ calls: [{ id: "c", steps: [] }] })).toContain(
      "The model's reply was empty",
    );
  });
});
