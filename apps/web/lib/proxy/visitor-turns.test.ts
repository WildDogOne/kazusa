import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Answer } from "./visitor-read";
import { readInTurn } from "./visitor-turns";
import { noteEvent, resetWorldChanges } from "./world-changes";

const answer = (body: string): Answer => ({
  status: 200,
  contentType: "application/json",
  body,
});

/** A Gateway that answers only when told to. */
function slowGateway() {
  const asked: Array<PromiseWithResolvers<Answer>> = [];
  const read = vi.fn((_path: string, _changes: number) => {
    const turn = Promise.withResolvers<Answer>();
    asked.push(turn);
    return turn.promise;
  });
  return { asked, read };
}

beforeEach(resetWorldChanges);

describe("readInTurn", () => {
  it("asks a slow Gateway once at a time, however many events pass", async () => {
    const { asked, read } = slowGateway();
    const first = readInTurn("timeline", read);
    const later = Array.from({ length: 50 }, () => {
      noteEvent("journal");
      return readInTurn("timeline", read);
    });
    expect(read).toHaveBeenCalledTimes(1);

    asked[0].resolve(answer("before"));
    expect((await first).body).toBe("before");
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    // Nobody who asked after a change gets the read from before it.
    expect(read).toHaveBeenLastCalledWith("timeline", 50);
    asked[1].resolve(answer("after"));
    for (const got of await Promise.all(later)) expect(got.body).toBe("after");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("shares the read running while nothing has changed", async () => {
    const { asked, read } = slowGateway();
    const both = [readInTurn("chats", read), readInTurn("chats", read)];
    asked[0].resolve(answer("same"));
    expect((await Promise.all(both)).map(({ body }) => body)).toEqual([
      "same",
      "same",
    ]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("reads different paths side by side, and goes on after a failure", async () => {
    const { asked, read } = slowGateway();
    const failing = readInTurn("wiki", read);
    void readInTurn("stats", read);
    expect(read).toHaveBeenCalledTimes(2);
    noteEvent("status");
    const next = readInTurn("wiki", read);
    asked[0].reject(new Error("timed out"));
    await expect(failing).rejects.toThrow("timed out");
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    asked[2].resolve(answer("back"));
    expect((await next).body).toBe("back");
    asked[1].resolve(answer(""));
  });
});
