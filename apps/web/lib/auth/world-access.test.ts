import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  readPerson,
  VIEWER_PERSON_HEADER,
  type WorldAccess,
} from "@kazusa/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as read, POST as change } from "../../app/access/route";
import { GET as proxy, POST as play } from "../../app/kazusa/[...path]/route";
import { POST as createCode } from "../../app/owner/code/route";
import { POST as signIn } from "../../app/sign-in/route";
import { PrivateWorldError, resolveViewer } from "./access";
import { ownerCookie } from "./owner-session";
import { readWorldAccess } from "./world-access";

const TOKEN = "a".repeat(64);
const ORIGIN = "https://kazusa.example";
const upstream = vi.fn<typeof fetch>();
let world: string;
let owner: string;

beforeEach(() => {
  world = mkdtempSync(path.join(tmpdir(), "kazusa-access-"));
  vi.stubEnv("KAZUSA_AUTH_MODE", "public");
  vi.stubEnv("KAZUSA_OWNER_SIGN_IN", "1");
  vi.stubEnv("OPENCLAW_GATEWAY_TOKEN", TOKEN);
  vi.stubEnv("KAZUSA_WORLD_DIR", world);
  vi.stubGlobal("fetch", upstream);
  upstream.mockReset();
  upstream.mockImplementation(() => Promise.resolve(Response.json({})));
  owner = ownerCookie(new Request(ORIGIN)).split(";")[0];
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(world, { recursive: true, force: true });
});

function post(
  handler: (request: Request) => Promise<Response>,
  body: unknown,
  headers: HeadersInit = {},
): Promise<Response> {
  return handler(
    new Request(`${ORIGIN}/`, {
      method: "POST",
      headers: { Origin: ORIGIN, Host: "kazusa.example", ...headers },
      body: JSON.stringify(body),
    }),
  );
}

async function asOwner(body: unknown): Promise<WorldAccess> {
  const response = await post(change, body, { cookie: owner });
  expect(response.status).toBe(200);
  return (await response.json()) as WorldAccess;
}

/** Enters someone's code, as the cookie the browser sends from then on. */
async function open(code: string): Promise<string> {
  const response = await post(signIn, { code });
  expect(response.status).toBe(204);
  return (response.headers.get("set-cookie") ?? "").split(";")[0];
}

const viewer = (cookie: string) => resolveViewer(new Headers({ cookie }));

function events(cookie: string): Promise<Response> {
  upstream.mockImplementationOnce((_url, init) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        init?.signal?.addEventListener("abort", () =>
          controller.error(new Error("aborted")),
        );
      },
    });
    return Promise.resolve(
      new Response(body, { headers: { "content-type": "text/event-stream" } }),
    );
  });
  return proxy(
    new Request(`${ORIGIN}/kazusa/events`, { headers: { cookie } }),
    {
      params: Promise.resolve({ path: ["events"] }),
    },
  );
}

/** Whether the stream is still open a moment later. */
function stillOpen(response: Response): Promise<boolean> {
  const reader = response.body!.getReader();
  return Promise.race([
    reader.read().then(
      () => false,
      () => false,
    ),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 20)),
  ]);
}

describe("who may enter a world", () => {
  it("is private, and shut when its file can't be read", async () => {
    expect(readWorldAccess()).toEqual({ public: false, members: [] });
    await asOwner({ public: true });
    expect(viewer("").role).toBe("visitor");
    writeFileSync(path.join(world, ".state/kazusa/access.json"), "{ broken");
    expect(() => viewer("")).toThrow(PrivateWorldError);
  });

  it("lets someone added to view only watch from the start", async () => {
    const { members } = await asOwner({ add: "Tomo", role: "view" });
    expect(viewer(await open(members[0].code)).role).toBe("visitor");
  });

  it("lets someone in to play with their code, under their own name", async () => {
    const { members } = await asOwner({ add: "  Mina  ", role: "play" });
    const [mina] = members;
    expect(mina.name).toBe("Mina");
    const cookie = await open(mina.code);
    expect(viewer(cookie)).toMatchObject({
      role: "collaborator",
      local: false,
      person: { id: `user:invited-${mina.id}`, name: "Mina" },
    });
    expect((await post(change, { public: true }, { cookie })).status).toBe(403);
    // Codes are the owner's: a friend can't read the others'.
    expect(
      read(new Request(`${ORIGIN}/access`, { headers: { cookie } })).status,
    ).toBe(403);
  });

  it("makes a one-time owner code for no friend, and leaves theirs working", async () => {
    const { members } = await asOwner({ add: "Mina", role: "play" });
    const cookie = await open(members[0].code);
    const ask = (from: string) =>
      createCode(
        new Request(`${ORIGIN}/owner/code`, {
          method: "POST",
          headers: { cookie: from },
        }),
      );
    expect(ask(cookie).status).toBe(401);
    const { code } = (await ask(owner).json()) as { code: string };
    expect(viewer(await open(code)).role).toBe("owner");
    // A friend's code isn't used up.
    expect(viewer(await open(members[0].code)).role).toBe("collaborator");
  });

  it("asks the world for a friend's own chats, never the visitors' copy", async () => {
    const { members } = await asOwner({ add: "Mina", role: "play" });
    const cookie = await open(members[0].code);
    upstream.mockClear();
    upstream.mockImplementation(async () => new Response("{}"));
    for (let i = 0; i < 2; i++)
      await proxy(
        new Request(`${ORIGIN}/kazusa/chats`, { headers: { cookie } }),
        { params: Promise.resolve({ path: ["chats"] }) },
      );
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(
      new Headers(upstream.mock.calls[1][1]?.headers).get("x-kazusa-role"),
    ).toBe("collaborator");
  });

  it("keeps the codes where nobody else on the machine reads them", async () => {
    await asOwner({ add: "Mina", role: "play" });
    const file = path.join(world, ".state/kazusa/access.json");
    expect(readFileSync(file, "utf8")).toContain("Mina");
    if (process.platform !== "win32")
      // eslint-disable-next-line vitest/no-conditional-expect
      expect(statSync(file).mode & 0o077).toBe(0);
  });

  it("refuses a made-up, doubled or cross-site code", async () => {
    const { members } = await asOwner({ add: "Mina", role: "play" });
    expect((await post(signIn, { code: "nope" })).status).toBe(401);
    expect((await post(signIn, {})).status).toBe(401);
    const crossSite = await post(
      signIn,
      { code: members[0].code },
      { Origin: "https://evil.example" },
    );
    expect(crossSite.status).toBe(403);
    expect(crossSite.headers.get("set-cookie")).toBeNull();
    const cookie = await open(members[0].code);
    expect(() => viewer(`${cookie}; ${cookie}`)).toThrow(PrivateWorldError);
  });

  it("leaves the owner the owner when they try a friend's code", async () => {
    const { members } = await asOwner({ add: "Mina", role: "play" });
    const response = await post(
      signIn,
      { code: members[0].code },
      { cookie: owner },
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("cuts a removed friend off at once and hands back who they played", async () => {
    await asOwner({ add: "Mina", role: "play" });
    const { members } = await asOwner({ add: "Ren", role: "play" });
    const [mina, ren] = await Promise.all(members.map((i) => open(i.code)));
    const minaStream = await events(mina);
    const renStream = await events(ren);
    const ownerStream = await events(owner);
    upstream.mockClear();
    const left = await asOwner({ remove: members[0].id });
    expect(left.members.map(({ name }) => name)).toEqual(["Ren"]);
    expect(() => viewer(mina)).toThrow(PrivateWorldError);
    expect((await post(signIn, { code: members[0].code })).status).toBe(401);
    expect(await stillOpen(minaStream)).toBe(false);
    expect(await stillOpen(renStream)).toBe(true);
    expect(await stillOpen(ownerStream)).toBe(true);
    expect(upstream).toHaveBeenCalledTimes(1);
    const [url, init] = upstream.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:18789/kazusa/player");
    expect(init?.body).toBe('{"characterId":null}');
    expect(
      readPerson(new Headers(init?.headers).get(VIEWER_PERSON_HEADER) ?? ""),
    ).toEqual({ id: `user:invited-${members[0].id}`, name: "Mina" });
  });

  it("lets someone only view a private world", async () => {
    const { members } = await asOwner({ add: "Ren", role: "play" });
    const cookie = await open(members[0].code);
    await asOwner({ member: members[0].id, role: "view" });
    expect(viewer(cookie)).toEqual({
      role: "visitor",
      permissions: ["observe"],
      local: false,
      signIn: true,
      person: { id: `user:invited-${members[0].id}`, name: "Ren" },
    });
    expect(() => viewer("")).toThrow(PrivateWorldError);
    upstream.mockClear();
    const response = await post(
      (request) =>
        play(request, { params: Promise.resolve({ path: ["player"] }) }),
      { characterId: "hina" },
      { cookie },
    );
    expect(response.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("stops someone playing once they may only view, but keeps them in", async () => {
    await asOwner({ add: "Mina", role: "play" });
    const { members } = await asOwner({ add: "Ren", role: "play" });
    const [mina, ren] = await Promise.all(members.map((i) => open(i.code)));
    const minaStream = await events(mina);
    const renStream = await events(ren);
    upstream.mockClear();
    await asOwner({ member: members[0].id, role: "view" });
    expect(await stillOpen(minaStream)).toBe(false);
    expect(await stillOpen(renStream)).toBe(true);
    expect(upstream).toHaveBeenCalledTimes(1);
    const [url, init] = upstream.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:18789/kazusa/player");
    expect(
      readPerson(new Headers(init?.headers).get(VIEWER_PERSON_HEADER) ?? "")
        ?.name,
    ).toBe("Mina");
    expect(viewer(mina).role).toBe("visitor");

    // And back: nobody's play ends for it.
    upstream.mockClear();
    await asOwner({ member: members[0].id, role: "play" });
    expect(viewer(mina).person?.name).toBe("Mina");
    expect(upstream).not.toHaveBeenCalled();
  });

  it("makes whoever enters the Gateway token the owner, a friend included", async () => {
    const { members } = await asOwner({ add: "Mina", role: "play" });
    const mina = await open(members[0].code);
    const response = await post(signIn, { code: TOKEN }, { cookie: mina });
    const cookie = (response.headers.get("set-cookie") ?? "").split(";")[0];
    expect(viewer(`${mina}; ${cookie}`).role).toBe("owner");
  });

  it("tells a visitor where a host signs its owner in", async () => {
    vi.stubEnv("KAZUSA_SIGN_IN_URL", "https://host.example/worlds");
    await asOwner({ public: true });
    const response = await proxy(new Request(`${ORIGIN}/kazusa/access`), {
      params: Promise.resolve({ path: ["access"] }),
    });
    expect(await response.json()).toMatchObject({
      role: "visitor",
      signInUrl: "https://host.example/worlds",
    });
  });

  it("refuses what a removed friend was still sending", async () => {
    const { members } = await asOwner({ add: "Mina", role: "play" });
    const cookie = await open(members[0].code);
    let finish = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"characterId":'));
        finish = () => {
          controller.enqueue(new TextEncoder().encode('"hina"}'));
          controller.close();
        };
      },
    });
    const sending = play(
      new Request(`${ORIGIN}/kazusa/player`, {
        method: "POST",
        headers: { Origin: ORIGIN, Host: "kazusa.example", cookie },
        body,
        duplex: "half",
      } as RequestInit),
      { params: Promise.resolve({ path: ["player"] }) },
    );
    await asOwner({ remove: members[0].id });
    upstream.mockClear();
    finish();
    expect((await sending).status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("changes nothing when the people there can't be read", async () => {
    await asOwner({ add: "Mina", role: "play" });
    const file = path.join(world, ".state/kazusa/access.json");
    const damaged = readFileSync(file, "utf8").replace('"Mina"', '""');
    writeFileSync(file, damaged);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await post(
      change,
      { add: "Ren", role: "play" },
      { cookie: owner },
    );
    expect(response.status).toBe(500);
    expect(readFileSync(file, "utf8")).toBe(damaged);
  });

  it("removes a friend even while the Gateway is down", async () => {
    const { members } = await asOwner({ add: "Mina", role: "play" });
    upstream.mockRejectedValue(new Error("down"));
    expect((await asOwner({ remove: members[0].id })).members).toEqual([]);
  });

  it("ends every visitor's stream when the world stops being public", async () => {
    const { members } = await asOwner({ add: "Mina", role: "play" });
    await asOwner({ public: true });
    const mina = await events(await open(members[0].code));
    const watcher = await events("");
    await asOwner({ public: false });
    expect(await stillOpen(watcher)).toBe(false);
    expect(await stillOpen(mina)).toBe(true);
    expect(() => viewer("")).toThrow(PrivateWorldError);
  });

  it("lets whoever hosts it look in with its token, and only look", () => {
    const look = (bearer: string) =>
      resolveViewer(new Headers({ authorization: `Bearer ${bearer}` }));
    expect(look(TOKEN)).toMatchObject({ role: "visitor" });
    expect(() => look("b".repeat(64))).toThrow(PrivateWorldError);
  });

  it("refuses a change that isn't one", async () => {
    for (const body of [
      null,
      {},
      { public: "yes" },
      { add: "", role: "play" },
      { public: true, add: "Mina", role: "play" },
      { add: "Mina" },
      { member: "nobody", role: "play" },
      { member: "00000000-0000-4000-8000-000000000000", role: "owner" },
    ])
      expect((await post(change, body, { cookie: owner })).status).toBe(400);
    expect(readWorldAccess()).toEqual({ public: false, members: [] });
  });
});
