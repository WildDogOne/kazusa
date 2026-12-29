import type { DecisionBatch } from "openclaw/plugin-sdk/decisions";
import { describe, expect, it } from "vitest";
import { requestBody, systemOneUsage, toSystemOne } from "./formats.ts";

const batch: DecisionBatch = {
  state: { message: "Airi waves." },
  questions: {
    wake: {
      type: "choice",
      instructions: "Does she look?",
      criteria: { WAKE: "Looks", IGNORE: "Doesn't" },
    },
    latency: {
      type: "score",
      criteria: [
        { minutes: 0, description: "Now" },
        { minutes: 5, description: "Later" },
      ],
    },
    urgent: {
      type: "boolean",
      instructions: "Is it urgent?",
      criteria: { true: "Can't wait" },
    },
  },
};
const state = '{"message":"Airi waves."}';
const judge = "Judge this from the state.";

describe("Google's decisions", () => {
  it("are asked in its words, as text", () => {
    expect(requestBody("google", "gemini-decision-2", batch, true)).toEqual({
      model: "gemini-decision-2",
      input: state,
      questions: {
        wake: {
          type: "choice",
          instructions: "Does she look?",
          criteria: { WAKE: "Looks", IGNORE: "Doesn't" },
        },
        latency: {
          type: "score",
          instructions: judge,
          criteria: ["Now", "Later"],
        },
        urgent: {
          type: "noul",
          instructions: "Is it urgent?",
          criteria: { true_description: "Can't wait" },
        },
      },
    });
  });

  it("come back named and counted like the others", () => {
    const answers = { urgent: { type: "noul", noul: 0.99, confidence: 0.99 } };
    expect(
      toSystemOne("google", "gemini-decision-2", {
        answers,
        usage: { total_input_tokens: 100, total_output_tokens: 0 },
      }),
    ).toEqual({
      model: "gemini-decision-2",
      answers,
      usage: { input_tokens: 100, output_tokens: 0 },
    });
  });
});

it("leaves out what a provider declined to answer", () => {
  const wake = { type: "noul", noul: 0.4 };
  expect(
    toSystemOne(undefined, "clef-2", {
      model: "cloudflare/clef-2",
      answers: { wake, urgent: { type: "refusal" } },
    }),
  ).toMatchObject({ model: "cloudflare/clef-2", answers: { wake } });
  expect(() => toSystemOne(undefined, "clef-2", { error: "no" })).toThrow();
});

it("counts what was used even without answers", () => {
  const usage = { input_tokens: 9, output_tokens: 0 };
  expect(systemOneUsage("openai", { usage })).toEqual(usage);
  expect(
    systemOneUsage("google", { usage: { total_input_tokens: 9 } }),
  ).toEqual({ input_tokens: 9 });
  expect(systemOneUsage(undefined, null)).toBeUndefined();
});

describe("OpenAI's decisions", () => {
  it("are asked as a list", () => {
    expect(requestBody("openai", "gpt-6-luna", batch, true)).toEqual({
      model: "gpt-6-luna",
      input: state,
      questions: [
        {
          type: "choice",
          name: "wake",
          instructions: "Does she look?",
          choices: [
            { value: "WAKE", description: "Looks" },
            { value: "IGNORE", description: "Doesn't" },
          ],
        },
        {
          type: "score",
          name: "latency",
          instructions: judge,
          levels: [{ label: "Now" }, { label: "Later" }],
        },
        {
          type: "predicate",
          name: "urgent",
          instructions: "Is it urgent?\nTrue: Can't wait",
        },
      ],
    });
  });

  it("come back by name, without those it declined", () => {
    const usage = { input_tokens: 42, output_tokens: 0 };
    expect(
      toSystemOne("openai", "gpt-6-luna", {
        model: "gpt-6-luna",
        answers: [
          {
            type: "choice",
            name: "wake",
            choice: "WAKE",
            confidence: 0.8,
            probabilities: [
              { value: "WAKE", probability: 0.8 },
              { value: "IGNORE", probability: 0.2 },
            ],
          },
          {
            type: "score",
            name: "latency",
            score: 0.25,
            confidence: 0.75,
            probabilities: [
              { label: "Now", value: 0, probability: 0.75 },
              { label: "Later", value: 1, probability: 0.25 },
            ],
          },
          { type: "predicate", name: "urgent", probability: 0.2 },
          { type: "refusal", name: "other" },
        ],
        usage,
      }),
    ).toEqual({
      model: "gpt-6-luna",
      answers: {
        wake: {
          type: "choice",
          choice: "WAKE",
          confidence: 0.8,
          probabilities: { WAKE: 0.8, IGNORE: 0.2 },
        },
        latency: {
          type: "score",
          score: 0.25,
          confidence: 0.75,
          probabilities: { "0": 0.75, "1": 0.25 },
        },
        urgent: { type: "noul", noul: 0.2 },
      },
      usage,
    });
  });
});
