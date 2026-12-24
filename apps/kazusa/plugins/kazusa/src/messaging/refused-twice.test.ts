import { describe, expect, it } from "vitest";
import { REFUSED_AGAIN_MS, refusedTwice } from "./refused-twice.ts";

const refuse = (message: string) => async () => {
  throw new Error(message);
};

describe("a call refused twice the same way", () => {
  it("ends the turn the second time, instead of failing it the third", async () => {
    let at = 0;
    const guard = refusedTwice(() => at);
    await expect(guard("a", "speak", refuse("Not here."))).rejects.toThrow(
      "Not here.",
    );
    expect(await guard("a", "speak", refuse("Not here."))).toMatchObject({
      terminate: true,
      details: { status: "refused", ended: true },
    });
    // Another refusal, someone else, or later: refused again.
    await expect(guard("a", "speak", refuse("Not there."))).rejects.toThrow();
    await expect(guard("b", "speak", refuse("Not here."))).rejects.toThrow();
    at += REFUSED_AGAIN_MS;
    await expect(guard("b", "speak", refuse("Not here."))).rejects.toThrow();
  });

  it("counts the same refusal of reworded calls", async () => {
    const guard = refusedTwice(() => 0);
    await expect(guard("a", "speak", refuse("Not here."))).rejects.toThrow();
    expect(await guard("a", "speak", refuse("Not here."))).toMatchObject({
      terminate: true,
    });
  });

  it("forgets a refusal once a call gets through", async () => {
    const guard = refusedTwice(() => 0);
    await expect(guard("a", "speak", refuse("No."))).rejects.toThrow();
    expect(await guard("a", "speak", async () => "said")).toBe("said");
    await expect(guard("a", "speak", refuse("No."))).rejects.toThrow();
  });
});
