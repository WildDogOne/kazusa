import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import { StatDefinitionSchema } from "@kazusa/client";
import en from "@/messages/en.json";
import {
  EMPTY_DRAFT,
  STAT_EXAMPLES,
  editConflict,
  fromDraft,
  withLinesKept,
  statsCharactersSee,
  toDraft,
  type DraftErrorMessages,
} from "./draft";

const tErrors = createTranslator({
  locale: "en",
  messages: en,
  namespace: "settingsPages.states.errors",
});

const none = new Set<string>();
const draftMessages: DraftErrorMessages = {
  fields: {
    name: tErrors("name"),
    description: tErrors("description"),
    values: tErrors("values"),
    initial: tErrors("initial"),
    min: tErrors("min"),
    max: tErrors("max"),
    bands: tErrors("bands"),
    step: tErrors("step"),
  },
  nameTaken: tErrors("nameTaken"),
  nameOutfit: tErrors("nameOutfit"),
};

describe("state drafts", () => {
  it("every example is a valid state and survives the form", () => {
    for (const { stat } of STAT_EXAMPLES) {
      expect(StatDefinitionSchema.safeParse(stat).success).toBe(true);
      expect(fromDraft(toDraft(stat), none, draftMessages).stat).toEqual(stat);
    }
  });

  it("reads lists a line at a time", () => {
    const { stat } = fromDraft(
      {
        ...EMPTY_DRAFT,
        name: "hp",
        description: "Health.",
        kind: "number",
        min: "0",
        max: "20",
        initial: "20",
        changedBy: "reviewed",
        bands: "weak: 0\n\n ok : 10: Fine: mostly",
        step: "2",
      },
      none,
      draftMessages,
    );
    expect(stat).toMatchObject({
      changedBy: "reviewed",
      bands: [
        { name: "weak", min: 0 },
        { name: "ok", min: 10, description: "Fine: mostly" },
      ],
      step: 2,
    });
  });

  it("keeps a meaning written over several lines as one, and a step without words", () => {
    const mood = StatDefinitionSchema.parse({
      name: "mood",
      description: "Mood.",
      on: "character",
      kind: "choice",
      values: [
        { name: "calm", description: "Settled.\nNothing weighs on you." },
        { name: "down" },
      ],
      initial: "calm",
      changedBy: "character",
      shown: "self",
    });
    // Never a third value called "Nothing weighs on you.".
    expect(fromDraft(toDraft(mood), none, draftMessages).stat).toMatchObject({
      values: [
        { name: "calm", description: "Settled. Nothing weighs on you." },
        { name: "down" },
      ],
    });
    const coins = StatDefinitionSchema.parse({
      name: "coins",
      description: "Coins.",
      on: "character",
      kind: "number",
      min: 0,
      max: 10,
      initial: 5,
      step: 0.5,
      changedBy: "character",
      shown: "self",
    });
    expect(fromDraft(toDraft(coins), none, draftMessages).stat).toEqual(coins);
  });

  it("keeps colons in what a value means", () => {
    const { stat } = fromDraft(
      {
        ...EMPTY_DRAFT,
        name: "mood",
        description: "Mood.",
        values: "calm: Settled: nothing weighs\ndown",
        initial: "calm",
      },
      none,
      draftMessages,
    );
    expect(stat).toMatchObject({
      values: [
        { name: "calm", description: "Settled: nothing weighs" },
        { name: "down" },
      ],
    });
  });

  it("says what is wrong by field", () => {
    const { errors } = fromDraft(
      { ...EMPTY_DRAFT, name: "Mood", values: "calm", initial: "" },
      new Set(["Mood"]),
      draftMessages,
    );
    expect(Object.keys(errors ?? {}).sort()).toEqual([
      "description",
      "initial",
      "name",
      "values",
    ]);
    expect(
      fromDraft(
        {
          ...EMPTY_DRAFT,
          kind: "number",
          name: "x",
          description: "y",
          initial: "",
        },
        none,
        draftMessages,
      ).errors,
    ).toHaveProperty("initial");
  });

  it("counts the states that reach a character", () => {
    const [mood] = STAT_EXAMPLES.map(({ stat }) => stat);
    expect(statsCharactersSee(STAT_EXAMPLES.map(({ stat }) => stat))).toBe(5);
    expect(
      statsCharactersSee([
        { ...mood, changedBy: "manual", shown: "nobody" },
        { ...mood, name: "b", changedBy: "character", shown: "nobody" },
      ]),
    ).toBe(1);
  });

  it("sees that the state a form was opened on has changed or gone", () => {
    const [mood, warmth] = STAT_EXAMPLES.map(({ stat }) => stat);
    expect(editConflict([mood, warmth], mood)).toBeUndefined();
    // Someone else's change to another state is not this form's conflict.
    expect(
      editConflict([mood, { ...warmth, description: "Changed." }], mood),
    ).toBeUndefined();
    expect(
      editConflict([{ ...mood, description: "Changed." }, warmth], mood),
    ).toBe("changed");
    expect(editConflict([warmth], mood)).toBe("deleted");
  });

  it("saves a state it did not touch exactly as it was, line breaks and all", () => {
    const choice = StatDefinitionSchema.parse({
      name: "mood",
      description: "How they feel.",
      on: "character",
      kind: "choice",
      values: [
        { name: "calm", description: "At ease.\nNothing pressing." },
        { name: "tense" },
      ],
      initial: "calm",
      changedBy: "character",
      shown: "self",
    });
    const number = StatDefinitionSchema.parse({
      name: "trust",
      description: "How far they rely on them.",
      on: "pair",
      kind: "number",
      min: 0,
      max: 40,
      initial: 12,
      step: 1,
      bands: [
        { name: "wary", min: 0, description: "Keeps them\n  at arm's length." },
        { name: "sure", min: 20 },
      ],
      changedBy: "reviewed",
      shown: "self",
    });
    for (const stat of [choice, number]) {
      const made = fromDraft(toDraft(stat), none, draftMessages).stat;
      expect(made).not.toEqual(stat);
      expect(withLinesKept(made!, stat)).toEqual(stat);
    }
    // What a form drops altogether comes back too when nothing was changed.
    const bare = StatDefinitionSchema.parse({
      ...number,
      bands: [],
    });
    const blank = StatDefinitionSchema.parse({
      ...choice,
      values: [{ name: "calm", description: "" }, { name: "tense" }],
    });
    for (const stat of [bare, blank]) {
      const made = fromDraft(toDraft(stat), none, draftMessages).stat;
      expect(made).not.toEqual(stat);
      expect(withLinesKept(made!, stat)).toBe(stat);
    }
    // A meaning the form did change is the form's.
    const draft = toDraft(choice);
    const edited = fromDraft(
      {
        ...draft,
        values: draft.values.replace("Nothing pressing.", "Nothing at all."),
      },
      none,
      draftMessages,
    ).stat;
    expect(withLinesKept(edited!, choice)).toEqual(edited);
  });
});
