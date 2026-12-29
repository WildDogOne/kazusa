import { createTranslator } from "use-intl";
import { expect, it } from "vitest";
import en from "@/messages/en.json";
import {
  formatDecisionFailureText,
  formatFailureText,
  groupFailures,
} from "./failure-text";

const t = createTranslator({
  locale: "en",
  messages: en,
  namespace: "shell.status.failures",
});

const label = (id: string) =>
  ({ openrp: "OpenRP", venice: "Venice", ollama: "Ollama" })[id] ?? id;

const failureText = (failure: Parameters<typeof formatFailureText>[0]) =>
  formatFailureText(failure, label, t);

it("says a provider is out of credit, in Diamonds on OpenRP", () => {
  expect(
    failureText({
      error:
        'Auth profile "openrp:manual" is temporarily unavailable for openrp/venice/google-gemma-4-31b-it.',
      reason: "billing",
      provider: "openrp",
    }),
  ).toEqual({
    cause: "OpenRP is out of Diamonds.",
    fix: "Add more, or pick another model.",
  });
  expect(
    failureText({ error: "x", reason: "billing", provider: "venice" }).cause,
  ).toBe("Venice is out of credit.");
});

it("gives a passing problem no fix", () => {
  expect(
    failureText({
      error: "LLM request timed out.",
      reason: "timeout",
      provider: "venice",
    }),
  ).toEqual({ cause: "Venice took too long or dropped the connection." });
});

it("never sends a player to OpenClaw's own tools", () => {
  expect(
    failureText({
      error:
        "⚠️ OpenClaw couldn't finish this reply. For details, open Settings → Logs in the Control UI or run `openclaw logs --follow` in your terminal.",
      provider: "venice",
    }),
  ).toEqual({ cause: "Venice couldn't finish the turn." });
});

it("hides the host's workings when there's no reason", () => {
  expect(
    failureText({
      error:
        "Prepared direct auth fallback cannot bypass unavailable profiles for openrp/venice/google-gemma-4-31b-it.",
    }).cause,
  ).toBe("The AI service couldn't finish the turn.");
});

it("says the AI service while a provider's name isn't known", () => {
  expect(
    failureText({ error: "x", reason: "overloaded", provider: "kilo" }).cause,
  ).toBe("The AI service is overloaded.");
});

it("keeps a text it has no reason for", () => {
  expect(failureText({ error: "Brain stuck." })).toEqual({
    cause: "Brain stuck.",
  });
});

it("says it was a decision, and what to change when it doesn't fit", () => {
  const decision = (reason: string) =>
    formatDecisionFailureText(
      { error: "x", reason, provider: "venice" },
      label,
      t,
    );
  expect(decision("timeout")).toEqual({
    cause: "Decisions: Venice took too long or dropped the connection.",
    decision: true,
  });
  expect(decision("context_overflow")).toEqual({
    cause: "Decisions: There was more to read than the model can take at once.",
    fix: "Raise its context length where it runs, or pick another model.",
    decision: true,
  });
});

it("asks for a player's own server to be started, never a hosted one", () => {
  const down = (provider: string) =>
    failureText({ error: "x", reason: "unreachable", provider });
  expect(down("ollama")).toEqual({
    cause: "Ollama couldn't be reached.",
    fix: "Check that it's running.",
  });
  expect(down("custom-1").fix).toBeDefined();
  expect(down("venice").fix).toBeUndefined();
});

it("names someone for every cause, however many one of them stopped", () => {
  const credit = { cause: "No credit.", fix: "Add more." };
  const down = { cause: "Decisions: down.", fix: "Start it." };
  const slow = { cause: "Slow." };
  const groups = groupFailures(
    [
      { id: "slow", text: slow },
      ...Array.from({ length: 25 }, (_, i) => ({ id: `c${i}`, text: credit })),
      { id: "c0", text: down },
    ],
    20,
  );
  expect(groups.map(({ text, ids }) => [text.cause, ids.length])).toEqual([
    ["No credit.", 20],
    ["Decisions: down.", 1],
    ["Slow.", 1],
  ]);
});
