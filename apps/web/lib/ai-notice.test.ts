import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { showsAiNotice } from "./ai-notice";

beforeEach(() => {
  vi.stubEnv("KAZUSA_AI_NOTICE", undefined);
  vi.stubEnv("KAZUSA_SIGN_IN_URL", undefined);
});
afterEach(() => vi.unstubAllEnvs());

it("is off in a world people run themselves", () => {
  expect(showsAiNotice()).toBe(false);
});

it("is on when they ask for it", () => {
  vi.stubEnv("KAZUSA_AI_NOTICE", "1");
  expect(showsAiNotice()).toBe(true);
});

it("is on in a hosted world, whatever it asks for", () => {
  vi.stubEnv("KAZUSA_SIGN_IN_URL", "https://host.example/worlds/1/open");
  expect(showsAiNotice()).toBe(true);
  vi.stubEnv("KAZUSA_AI_NOTICE", "0");
  expect(showsAiNotice()).toBe(true);
});
