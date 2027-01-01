import type {
  DecisionAnswer,
  DecisionBatch,
  DecisionQuestion,
} from "openclaw/plugin-sdk/decisions";
import { z } from "zod";
import type { ParsedSkillDocument } from "../context-engine/skill-loader.ts";
import { type Answers, QUESTIONS } from "./stories.ts";

/**
 * What the decision model is asked about one look back (memory.md §7.8), all in
 * one call: the plain questions about each story, and whether each new line of
 * a page is about what that page is about.
 */

const TEXT = z.string().min(1);
const LEVELS = 5;
/** `shared/skills/story-judgment/SKILL.md` frontmatter. */
const RUBRIC = z.object({
  metadata: z.object({ rubricVersion: z.string() }),
  rubric: z.object({
    instructions: TEXT,
    questions: z.record(
      z.enum(QUESTIONS),
      z.object({ description: TEXT, levels: z.array(TEXT).length(LEVELS) }),
    ),
    belongs: TEXT,
  }),
});

/** A story to judge: all that is told of it, and what was just said in it. */
export interface Unjudged {
  readonly told: string;
  readonly lines: string;
}

/** A new line on a page about a whole kind of thing. */
export interface NewLine {
  /** What the page is called, and what it says the kind is. */
  readonly page: string;
  readonly is: string;
  readonly name: string;
  readonly text: string;
}

/** Characters of one story's lines that are judged. */
const LINES_CHARS = 14_000;
/** Less likely than this, it plainly isn't: right on 28 of 31. */
const FOREIGN = 0.2;

/** What a story is called in the call, by its place. */
const nameOf = (i: number): string => String.fromCharCode(97 + i);

const fill = (text: string, values: Readonly<Record<string, string>>): string =>
  text.replace(/\{(\w+)\}/g, (all, name: string) => values[name] ?? all);

/** The one call, and the rubric's version. */
export function questionsAbout(
  stories: readonly Unjudged[],
  lines: readonly NewLine[],
  me: string,
  skill: ParsedSkillDocument,
): { readonly batch: DecisionBatch; readonly version: string } {
  const { rubric, metadata } = RUBRIC.parse(skill.frontmatter);
  const scores = stories.flatMap((_, i) =>
    QUESTIONS.map((of): [string, DecisionQuestion] => {
      const { description, levels } = rubric.questions[of];
      return [
        `${of}_${nameOf(i)}`,
        {
          type: "score",
          instructions: fill(`${rubric.instructions}\n\n${description}`, {
            me,
            story: nameOf(i),
          }),
          criteria: levels,
        },
      ];
    }),
  );
  const belongs = lines.map(
    ({ page, is, name, text }, i): [string, DecisionQuestion] => [
      `belongs_${i}`,
      {
        type: "boolean",
        instructions: fill(rubric.belongs, { page, is, name, text }),
      },
    ],
  );
  return {
    version: metadata.rubricVersion,
    batch: {
      state: {
        stories: Object.fromEntries(
          stories.map(({ told, lines: from }, i) => [
            nameOf(i),
            { told, lines: from.slice(0, LINES_CHARS) },
          ]),
        ),
      },
      questions: Object.fromEntries([...scores, ...belongs]),
    },
  };
}

/** What was answered: nothing of a story that a score was left out of. */
export function judgedIn(
  said: Readonly<Record<string, DecisionAnswer>>,
  stories: number,
  lines: number,
): {
  readonly stories: readonly (Answers | undefined)[];
  /** The lines that plainly belong on another page, by their place. */
  readonly foreign: ReadonlySet<number>;
} {
  return {
    stories: Array.from({ length: stories }, (_, i) => {
      const answers: Partial<Record<keyof Answers, number>> = {};
      for (const of of QUESTIONS) {
        const answer = said[`${of}_${nameOf(i)}`];
        if (answer?.type !== "score") return undefined;
        answers[of] = answer.score;
      }
      return answers as Answers;
    }),
    foreign: new Set(
      Array.from({ length: lines }, (_, i) => i).filter((i) => {
        const answer = said[`belongs_${i}`];
        return answer?.type === "boolean" && answer.probabilityTrue < FOREIGN;
      }),
    ),
  };
}
