import { expect, it } from "vitest";
import { failureText } from "./failure-text";

const label = (id: string) =>
  ({ openrp: "OpenRP", venice: "Venice" })[id] ?? id;

it("says a provider is out of credit, in Diamonds on OpenRP", () => {
  expect(
    failureText(
      {
        error:
          'Auth profile "openrp:manual" is temporarily unavailable for openrp/venice/google-gemma-4-31b-it.',
        reason: "billing",
        provider: "openrp",
      },
      label,
    ),
  ).toEqual({
    cause: "OpenRP is out of Diamonds.",
    fix: "Add more, or pick another model.",
  });
  expect(
    failureText({ error: "x", reason: "billing", provider: "venice" }, label)
      .cause,
  ).toBe("Venice is out of credit.");
});

it("gives a passing problem no fix", () => {
  expect(
    failureText(
      {
        error: "LLM request timed out.",
        reason: "timeout",
        provider: "venice",
      },
      label,
    ),
  ).toEqual({ cause: "Venice took too long or dropped the connection." });
});

it("never sends a player to OpenClaw's own tools", () => {
  expect(
    failureText(
      {
        error:
          "⚠️ OpenClaw couldn't finish this reply. For details, open Settings → Logs in the Control UI or run `openclaw logs --follow` in your terminal.",
        provider: "venice",
      },
      label,
    ),
  ).toEqual({ cause: "Venice couldn't finish the turn." });
});

it("hides the host's workings when there's no reason", () => {
  expect(
    failureText(
      {
        error:
          "Prepared direct auth fallback cannot bypass unavailable profiles for openrp/venice/google-gemma-4-31b-it.",
      },
      label,
    ).cause,
  ).toBe("The AI service couldn't finish the turn.");
});

it("says the AI service while a provider's name isn't known", () => {
  expect(
    failureText({ error: "x", reason: "overloaded", provider: "kilo" }, label)
      .cause,
  ).toBe("The AI service is overloaded.");
});

it("keeps a text it has no reason for", () => {
  expect(failureText({ error: "Brain stuck." }, label)).toEqual({
    cause: "Brain stuck.",
  });
});
