// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { keepLook, openVoice, useOpenedVoices } from "./opened-voices";

const NAME = "kazusa-opened-voices";
const reload = async (state: unknown) => {
  localStorage.setItem(NAME, JSON.stringify({ state, version: 1 }));
  await useOpenedVoices.persist.rehydrate();
  return useOpenedVoices.getState();
};
const look = { bars: [0, 1], seconds: 3 };

describe("opened voices", () => {
  beforeEach(() => useOpenedVoices.setState({ ids: [], looks: {} }));

  it("keeps what was opened, and what it looked like, across a reload", async () => {
    openVoice("m1");
    keepLook("m1", look);
    const { state } = JSON.parse(localStorage.getItem(NAME) ?? "") as {
      state: unknown;
    };
    useOpenedVoices.setState({ ids: [], looks: {} });
    expect(await reload(state)).toEqual({ ids: ["m1"], looks: { m1: look } });
  });

  it("starts over from what it can't read", async () => {
    expect(await reload({ ids: null, looks: null })).toEqual({
      ids: [],
      looks: {},
    });
    expect(
      await reload({ ids: ["m1", 2], looks: { m1: look, m2: { bars: 1 } } }),
    ).toEqual({ ids: ["m1"], looks: { m1: look } });
    // Kept before voices had looks.
    expect(await reload({ ids: ["m1"] })).toEqual({ ids: ["m1"], looks: {} });
  });
});
