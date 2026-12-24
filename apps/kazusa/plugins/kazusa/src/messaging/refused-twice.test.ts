import { describe, expect, it } from "vitest";
import { REFUSED_AGAIN_MS, refusedTwice } from "./refused-twice.ts";

const refuse = (message: string) => async () => {
  throw new Error(message);
};

describe("a call refused twice the same way", () => {
  it("ends the turn the second time, instead of failing it the third", async () => {
    let at = 0;
    const guard = refusedTwice(() => at);
    const input = { text: "Hi" };
    await expect(
      guard("a", "speak", input, refuse("Not here.")),
    ).rejects.toThrow("Not here.");
    expect(await guard("a", "speak", input, refuse("Not here."))).toMatchObject(
      {
        terminate: true,
        details: { status: "refused", ended: true },
      },
    );
    // Other arguments, another refusal, someone else, or later: refused again.
    await expect(
      guard("a", "speak", { text: "Yo" }, refuse("Not here.")),
    ).rejects.toThrow();
    await expect(
      guard("b", "speak", input, refuse("Not here.")),
    ).rejects.toThrow();
    at += REFUSED_AGAIN_MS;
    await expect(
      guard("b", "speak", input, refuse("Not here.")),
    ).rejects.toThrow();
  });

  it("forgets a refusal once a call gets through", async () => {
    const guard = refusedTwice(() => 0);
    const input = { text: "Hi" };
    await expect(guard("a", "speak", input, refuse("No."))).rejects.toThrow();
    expect(await guard("a", "speak", input, async () => "said")).toBe("said");
    await expect(guard("a", "speak", input, refuse("No."))).rejects.toThrow();
  });
});
