import { cacheLife } from "next/cache";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readShared } from "./visitor-read";

vi.mock("next/cache", () => ({ cacheLife: vi.fn() }));

beforeEach(() => vi.stubEnv("OPENCLAW_GATEWAY_TOKEN", "test"));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.mocked(cacheLife).mockClear();
});

/** A visitor's read, when the Gateway answers it with `status`. */
async function visit(path: string, status = 200): Promise<void> {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status })),
  );
  expect((await readShared(path, 7)).status).toBe(status);
}

/** How long that read is kept, as Next is told. */
const life = () => vi.mocked(cacheLife).mock.lastCall?.[0];

describe("what visitors share", () => {
  it("is kept for a second, and the wiki's problems for five minutes", async () => {
    await visit("stats");
    expect(life()).toMatchObject({ revalidate: 1 });
    await visit("wiki/lint");
    expect(life()).toMatchObject({ revalidate: 300 });
  });

  it("is the same answer for the wiki's problems, whatever is added to the address", async () => {
    await visit("wiki/lint?again=1");
    expect(life()).toMatchObject({ revalidate: 300 });
    const asked = vi.mocked(fetch).mock.lastCall?.[0] as URL;
    expect(asked.href).toMatch(/\/kazusa\/wiki\/lint$/);
  });

  it("never keeps a refusal", async () => {
    await visit("wiki/lint", 503);
    expect(life()).toMatchObject({ revalidate: 1 });
  });
});
