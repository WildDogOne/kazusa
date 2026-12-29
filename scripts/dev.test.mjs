import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** Starts Kazusa with a port it refuses, so nothing is installed or run. */
function start(args, port = "") {
  const { status, stderr } = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "dev.mjs"), ...args],
    { encoding: "utf8", env: { ...process.env, KAZUSA_PORT: port } },
  );
  return { status, stderr };
}

const refused = {
  status: 1,
  stderr: expect.stringContaining("port must be a number from 1 to 65535"),
};

describe("the frontend's port", () => {
  it.each([["0"], ["65536"], ["web"], ["18789"]])("can't be %s", (port) => {
    expect(start(["--port", port])).toEqual(refused);
    expect(start([], port)).toEqual(refused);
  });

  it("is the option's when both are given", () => {
    expect(start(["--public", "--port=web"], "4000")).toEqual(refused);
  });

  it("isn't left out after --port", () => {
    expect(start(["--port"])).toEqual(refused);
  });
});
