import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { writePerson } from "@kazusa/client";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendMessageParams } from "./conversations.ts";
import { registerMessagingHttp } from "./http.ts";
import type { Messaging } from "./messaging.ts";

type Route = Parameters<OpenClawPluginApi["registerHttpRoute"]>[0];

beforeEach(() => vi.stubEnv("KAZUSA_AUTH_MODE", "local"));
afterEach(() => vi.unstubAllEnvs());

const PICTURE = `${"a".repeat(64)}.png`;

function setup(earlier?: SendMessageParams, onSent?: () => Promise<void>) {
  const routes = new Map<string, Route>();
  const api = {
    config: { gateway: { auth: { token: "token" } } },
    runtime: { config: { current: () => ({}) } },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    registerHttpRoute: (route: Route) => routes.set(route.path, route),
  } as unknown as OpenClawPluginApi;
  const send = vi.fn(
    async (_sender: string, _name: string, params: SendMessageParams) => ({
      chatId: "group:abc",
      sessionKey: "agent:hina:chat:group:abc",
      message: { id: params.requestId, text: params.text },
      status: "delivered" as const,
    }),
  );
  const messaging = {
    send,
    acceptedSend: vi.fn(async () => earlier),
  } as unknown as Messaging;
  const playing = vi
    .fn()
    .mockResolvedValueOnce({ id: "hina", name: "Hina" })
    .mockResolvedValue({ id: "ako", name: "Ako" });
  const describe = vi.fn(async () => "A cat on a desk.");
  registerMessagingHttp(
    api,
    messaging,
    vi.fn(),
    {
      operator: { id: "operator", name: "Sensei" },
      of: () => ({ playing }),
    } as never,
    { pictures: { describe }, ...(onSent ? { onSent } : {}) },
  );
  const post = async (body: unknown, headers: Record<string, string> = {}) => {
    const route = routes.get("/kazusa/sent-picture/send");
    if (!route) throw new Error("No route.");
    const req = new IncomingMessage(new Socket());
    req.url = route.path;
    req.method = "POST";
    req.headers = {
      authorization: "Bearer token",
      "x-kazusa-role": "owner",
      "content-type": "application/json",
      ...headers,
    };
    req.push(JSON.stringify(body));
    req.push(null);
    const res = new ServerResponse(req);
    let sent = "";
    res.end = ((chunk?: unknown) => {
      sent = typeof chunk === "string" ? chunk : "";
      return res;
    }) as typeof res.end;
    await route.handler(req, res);
    return { status: res.statusCode, body: JSON.parse(sent) as unknown };
  };
  return { post, send, describe, playing };
}

describe("sent-picture/send", () => {
  it("says the caption after the picture, in the chat the picture made, as its sender", async () => {
    const h = setup();
    const { status, body } = await h.post({
      requestId: "r1",
      picture: PICTURE,
      caption: " my cat ",
      members: ["shiroko", "hoshino"],
    });
    expect(status).toBe(200);
    expect(h.playing).toHaveBeenCalledTimes(1);
    expect(
      h.send.mock.calls.map(([sender, , params]) => [sender, params]),
    ).toEqual([
      [
        "hina",
        {
          members: ["shiroko", "hoshino"],
          requestId: "r1",
          type: "picture",
          picture: { id: "a".repeat(64), ext: "png" },
          text: "A cat on a desk.",
        },
      ],
      [
        "hina",
        {
          sessionKey: "agent:hina:chat:group:abc",
          requestId: "r1:caption",
          text: "my cat",
        },
      ],
    ]);
    expect(body).toMatchObject({
      message: { id: "r1" },
      caption: { id: "r1:caption", text: "my cat" },
    });
  });

  it("sends nothing as someone a friend stopped playing while it was described", async () => {
    const h = setup();
    const { status } = await h.post(
      { requestId: "r1", picture: PICTURE, members: ["shiroko"] },
      {
        "x-kazusa-role": "collaborator",
        "x-kazusa-person": writePerson({ id: "user:mina", name: "Mina" }),
      },
    );
    expect(status).toBe(409);
    expect(h.describe).toHaveBeenCalledOnce();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("counts the picture as sent even when its words fail", async () => {
    const onSent = vi.fn(async () => {});
    const h = setup(undefined, onSent);
    const delivered = h.send.getMockImplementation();
    if (!delivered) throw new Error("No send.");
    h.send
      .mockImplementationOnce(delivered)
      .mockRejectedValueOnce(new Error("Not delivered."));
    await h
      .post({
        requestId: "r1",
        picture: PICTURE,
        caption: "my cat",
        members: ["shiroko"],
      })
      .catch(() => undefined);
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it("retries with the words it was first sent with, not a new description", async () => {
    const h = setup({
      requestId: "r1",
      type: "picture",
      picture: { id: "a".repeat(64), ext: "png" },
      text: "First words.",
    });
    await h.post({
      requestId: "r1",
      picture: PICTURE,
      sessionKey: "agent:hina:chat:group:abc",
    });
    expect(h.describe).not.toHaveBeenCalled();
    expect(h.send.mock.calls[0][2].text).toBe("First words.");
  });
});
