import { createServer } from "node:http";
import { createRequire } from "node:module";
import { type AddressInfo, connect } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { discordTransport } from "./discord.ts";

// The undici OpenClaw loads, which carries every request in the Gateway.
// Discord's library brings an older one, and the two don't mix for files.
const { Agent, getGlobalDispatcher, setGlobalDispatcher } = createRequire(
  import.meta.resolve("openclaw/plugin-sdk/core"),
)("undici");
const before = getGlobalDispatcher();

/** What the stand-in for Discord was asked to post. */
const posted: { type?: string; body: string }[] = [];
/** How many posts it hangs up on before it answers again. */
let drops = 0;
const discord = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  if (request.url?.includes("/webhooks/") && drops > 0) {
    drops -= 1;
    request.socket.resetAndDestroy();
    return;
  }
  if (request.url?.includes("/webhooks/"))
    posted.push({
      type: request.headers["content-type"],
      body: Buffer.concat(chunks).toString("latin1"),
    });
  response.setHeader("content-type", "application/json");
  response.end(
    JSON.stringify(request.method === "GET" ? [] : { id: "1", token: "t" }),
  );
});

beforeAll(async () => {
  await new Promise<void>((resolve) => discord.listen(0, "127.0.0.1", resolve));
  const { port } = discord.address() as AddressInfo;
  // Every connection goes to the stand-in, whatever its address says.
  setGlobalDispatcher(
    new Agent({
      connect: (
        _options: unknown,
        done: (error: Error | null, socket: unknown) => void,
      ) => {
        const socket = connect(port, "127.0.0.1", () => done(null, socket));
      },
    }),
  );
});

afterAll(async () => {
  await getGlobalDispatcher().destroy();
  setGlobalDispatcher(before);
  discord.close();
});

it("posts words and pictures through the Gateway's own undici", async () => {
  const transport = discordTransport("token");
  await transport.post("111", { name: "Hina", text: "Hello" });
  await transport.post("111", {
    name: "Hina",
    text: "",
    file: { name: "wave.webp", data: Buffer.alloc(20_000, "x") },
  });
  expect(posted).toHaveLength(2);
  expect(posted[0]?.body).toContain("Hello");
  expect(posted[1]?.type).toMatch(/^multipart\/form-data/);
  expect(posted[1]?.body).toContain('filename="wave.webp"');
  expect(posted[1]?.body).toContain("x".repeat(20_000));
});

it("posts a line again when the connection drops", async () => {
  posted.length = 0;
  drops = 1;
  await discordTransport("token").post("111", { name: "Hina", text: "Hello" });
  expect(drops).toBe(0);
  expect(posted).toHaveLength(1);
});
