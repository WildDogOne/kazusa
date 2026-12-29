import type {
  DecisionBatch,
  DecisionQuestion,
} from "openclaw/plugin-sdk/decisions";
import { z } from "zod";

/**
 * Google's and OpenAI's Decisions APIs, turned to and from TypeSafe's System
 * One, which everyone else speaks: Google's differs in a few names, OpenAI's
 * has lists where System One has records. Both take text only where ours may be
 * an object.
 */
export type DecisionFormat = "google" | "openai";

const DEFAULT_INSTRUCTIONS = "Judge this from the state.";

/** Text as it is, a score's level by its description, the rest as JSON. */
export const asText = (value: unknown): string => {
  if (typeof value === "string") return value;
  const { description } = (value ?? {}) as { description?: unknown };
  return typeof description === "string" ? description : JSON.stringify(value);
};

const inputText = (state: DecisionBatch["state"]): string =>
  typeof state === "string" ? state : JSON.stringify(state);

const instructionsOf = ({ instructions }: DecisionQuestion): string =>
  instructions == null ? DEFAULT_INSTRUCTIONS : asText(instructions);

function systemOneQuestion(question: DecisionQuestion, plain: boolean) {
  return {
    ...question,
    // OpenRouter requires non-empty `instructions`.
    instructions: question.instructions ?? DEFAULT_INSTRUCTIONS,
    ...(question.type === "boolean" ? { type: "noul" } : {}),
    ...(question.type === "score" && plain
      ? { criteria: question.criteria.map(asText) }
      : {}),
  };
}

function googleQuestion(question: DecisionQuestion) {
  const instructions = instructionsOf(question);
  if (question.type === "choice")
    return {
      type: "choice",
      instructions,
      criteria: Object.fromEntries(
        Object.entries(question.criteria).map(([id, when]) => [
          id,
          asText(when),
        ]),
      ),
    };
  if (question.type === "score")
    return {
      type: "score",
      instructions,
      criteria: question.criteria.map(asText),
    };
  const { true: yes, false: no } = question.criteria ?? {};
  return {
    type: "noul",
    instructions,
    ...(yes == null && no == null
      ? {}
      : {
          criteria: {
            ...(yes == null ? {} : { true_description: asText(yes) }),
            ...(no == null ? {} : { false_description: asText(no) }),
          },
        }),
  };
}

function openaiQuestion(name: string, question: DecisionQuestion) {
  const instructions = instructionsOf(question);
  if (question.type === "choice")
    return {
      type: "choice",
      name,
      instructions,
      choices: Object.entries(question.criteria).map(([value, when]) => ({
        value,
        description: asText(when),
      })),
    };
  if (question.type === "score")
    return {
      type: "score",
      name,
      instructions,
      levels: question.criteria.map((level) => ({ label: asText(level) })),
    };
  // A predicate has no criteria: what yes and no mean goes in the question.
  const { true: yes, false: no } = question.criteria ?? {};
  return {
    type: "predicate",
    name,
    instructions: [
      instructions,
      ...(yes == null ? [] : [`True: ${asText(yes)}`]),
      ...(no == null ? [] : [`False: ${asText(no)}`]),
    ].join("\n"),
  };
}

/** What to send for a batch; `plain` when score levels must be text. */
export function requestBody(
  format: DecisionFormat | undefined,
  model: string,
  { state, questions }: DecisionBatch,
  plain: boolean,
): unknown {
  const entries = Object.entries(questions);
  if (format === "openai")
    return {
      model,
      input: inputText(state),
      questions: entries.map(([id, question]) => openaiQuestion(id, question)),
    };
  if (format === "google")
    return {
      model,
      input: inputText(state),
      questions: Object.fromEntries(
        entries.map(([id, question]) => [id, googleQuestion(question)]),
      ),
    };
  return {
    model,
    state,
    questions: Object.fromEntries(
      entries.map(([id, question]) => [id, systemOneQuestion(question, plain)]),
    ),
  };
}

const GoogleUsage = z.object({
  total_input_tokens: z.number().optional(),
  total_output_tokens: z.number().optional(),
});

/** A response's `usage` as System One would give it, whatever its answers. */
export function systemOneUsage(
  format: DecisionFormat | undefined,
  body: unknown,
): unknown {
  const { usage } = (body ?? {}) as { usage?: unknown };
  if (format !== "google") return usage;
  const google = GoogleUsage.safeParse(usage).data;
  return (
    google && {
      input_tokens: google.total_input_tokens,
      output_tokens: google.total_output_tokens,
    }
  );
}

/** Answers without those a provider declined, which are missed like any other. */
const given = (answers: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(
    Object.entries(answers).filter(
      ([, answer]) => (answer as { type?: unknown } | null)?.type !== "refusal",
    ),
  );

const RecordResponse = z.looseObject({
  answers: z.record(z.string(), z.unknown()),
});

const OpenAiResponse = z.looseObject({
  answers: z.array(
    z.looseObject({
      type: z.string(),
      name: z.string().nullish(),
      probability: z.number().optional(),
      probabilities: z
        .array(
          z.object({
            value: z.union([z.string(), z.number(), z.boolean()]),
            probability: z.number(),
          }),
        )
        .optional(),
    }),
  ),
});

/** A response as System One would give it. Throws on one that isn't. */
export function toSystemOne(
  format: DecisionFormat | undefined,
  model: string,
  body: unknown,
): unknown {
  if (format !== "openai") {
    const { answers, ...rest } = RecordResponse.parse(body);
    return {
      // Google doesn't say which model answered.
      model,
      ...rest,
      answers: given(answers),
      usage: systemOneUsage(format, body),
    };
  }
  const { answers, ...rest } = OpenAiResponse.parse(body);
  return {
    ...rest,
    answers: given(
      Object.fromEntries(
        answers
          .filter(({ name }) => name)
          .map(({ name, probability, probabilities, ...answer }) => [
            String(name),
            answer.type === "predicate"
              ? { type: "noul", noul: probability }
              : {
                  ...answer,
                  probabilities: Object.fromEntries(
                    (probabilities ?? []).map((each) => [
                      String(each.value),
                      each.probability,
                    ]),
                  ),
                },
          ]),
      ),
    ),
  };
}
