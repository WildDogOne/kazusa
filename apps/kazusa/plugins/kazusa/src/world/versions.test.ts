import { describe, expect, it } from "vitest";
import {
  compareVersions,
  kazusaRelease,
  newerKazusa,
  nextVersion,
  WORLD_VERSION,
} from "./versions.ts";

const files = (...paths: string[]) => paths.map((path) => ({ path }));

describe("newerKazusa", () => {
  it.each([
    ["0.12.0", "0.12.0"],
    ["v0.12.0", "0.12.0"],
    ["0.12.0-3-g5a32cac", "0.12.0"],
    ["5a32cac", null],
    ["1.2", null],
    [null, null],
    [12, null],
  ])("reads the release of %s", (version, release) => {
    expect(kazusaRelease(version)).toBe(release);
  });

  it.each([
    ["0.12.0", "0.11.2", "0.12.0"],
    ["0.10.0", "0.9.0", "0.10.0"],
    ["0.12.0", "0.11.2-57-g5a32cac", "0.12.0"],
    ["0.12.0", "0.12.0", null],
    ["0.12.0", "0.12.0-3-g5a32cac", null],
    ["0.11.2", "0.12.0", null],
    ["0.12.0", null, null],
    [undefined, "0.11.2", null],
  ])("made with %s, running %s: %s", (made, running, newer) => {
    expect(newerKazusa(made, running)).toBe(newer);
  });
});

describe("nextVersion", () => {
  const amy = "shared/wiki/characters/amy.md";
  const pier = "shared/wiki/concepts/pier.md";
  const memory = "workspaces/amy/MEMORY.md";
  const before = files(amy, pier, memory);

  it("starts at 1.0.0", () => {
    expect(nextVersion(null, [], before)).toBe("1.0.0");
  });

  it.each([
    ["someone is gone", files(pier, memory), "2.0.0"],
    [
      "a place is renamed",
      files(amy, "shared/wiki/concepts/dock.md", memory),
      "2.0.0",
    ],
    [
      "a page is new",
      files(...before.map(({ path }) => path), "shared/wiki/concepts/fog.md"),
      "1.10.0",
    ],
    ["the pages are the same", before, "1.9.4"],
    [
      "only pictures came and went",
      files(amy, pier, "workspaces/amy/stickers/wave.webp"),
      "1.9.4",
    ],
  ])("when %s", (_, now, next) => {
    expect(nextVersion("1.9.3", before, now)).toBe(next);
  });
});

it("compares versions as numbers, not as text", () => {
  expect(compareVersions("1.10.0", "1.9.0")).toBe(1);
  expect(compareVersions("1.9.0", "1.10.0")).toBe(-1);
  expect(compareVersions("v1.2", "1.2.0")).toBe(0);
});

it.each([
  ["1.2.0", true],
  ["0.0.1", true],
  ["1.2", false],
  ["1.2.0.1", false],
  ["v1.2.0", false],
  ["1.02.0", false],
  ["1.2.0-beta", false],
  ["1.2.1234567890", false],
])("%s can be published: %s", (version, taken) => {
  expect(WORLD_VERSION.test(version)).toBe(taken);
});
