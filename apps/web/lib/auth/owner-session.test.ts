import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST as PROXY_POST } from "../../app/kazusa/[...path]/route";
import { POST as CODE_POST } from "../../app/owner/code/route";
import { POST as HOST_POST } from "../../app/owner/route";
import { DELETE, POST } from "../../app/sign-in/route";
import {
  PrivateWorldError,
  requireLocalOwner,
  requireMaintainer,
  resolveViewer,
} from "./access";
import { OWNER_CODE_MS } from "./owner-code";
import { MAX_AGE_S, ownerCookie } from "./owner-session";

const TOKEN = "a".repeat(64);
const ORIGIN = "https://kazusa.example";
const upstream = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("KAZUSA_AUTH_MODE", "public");
  vi.stubEnv("KAZUSA_OWNER_SIGN_IN", "1");
  vi.stubEnv("OPENCLAW_GATEWAY_TOKEN", TOKEN);
  vi.stubGlobal("fetch", upstream);
  upstream.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function signIn(code: unknown, headers?: HeadersInit): Promise<Response> {
  return POST(
    new Request(`${ORIGIN}/sign-in`, {
      method: "POST",
      headers: { Origin: ORIGIN, Host: "kazusa.example", ...headers },
      body: JSON.stringify({ code }),
    }),
  );
}

/** The `name=value` a browser would send back. */
function sessionOf(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0];
}

function viewerWith(cookie: string) {
  return resolveViewer(new Headers({ cookie }));
}

describe("owner sign-in on a public frontend", () => {
  it("lets nobody in until they sign in", () => {
    expect(() => resolveViewer(new Headers())).toThrow(PrivateWorldError);
  });

  it("stays shut when its own token is missing", () => {
    vi.stubEnv("OPENCLAW_GATEWAY_TOKEN", undefined);
    expect(() => resolveViewer(new Headers())).toThrow(PrivateWorldError);
  });

  it("signs in with the Gateway token into an HttpOnly, same-site cookie", async () => {
    const response = await signIn(TOKEN, { "x-forwarded-proto": "https" });
    expect(response.status).toBe(204);
    const header = response.headers.get("set-cookie") ?? "";
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain("Secure");
    // The cookie is a signature, never the token.
    expect(header).not.toContain(TOKEN);
    const viewer = viewerWith(sessionOf(response));
    expect(viewer.role).toBe("owner");
    expect(viewer.local).toBe(false);
  });

  it("signs in the server that hosts it, as Kazusa Cloud asks", async () => {
    // A server's request has no Origin.
    const ask = (token: unknown) =>
      HOST_POST(
        new Request(`${ORIGIN}/owner`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        }),
      );
    const response = await ask(TOKEN);
    expect(response.ok).toBe(true);
    expect(sessionOf(response)).toMatch(/^kazusa_owner=/);
    expect(viewerWith(sessionOf(response)).role).toBe("owner");
    expect((await ask("b".repeat(64))).status).toBe(401);
    expect((await ask(undefined)).headers.get("set-cookie")).toBeNull();
  });

  it("refuses a wrong, missing, oversized or cross-site sign-in", async () => {
    expect((await signIn("b".repeat(64))).status).toBe(401);
    expect((await signIn(undefined)).status).toBe(401);
    expect((await signIn(`${TOKEN} `.repeat(30))).status).toBe(413);
    const crossSite = await signIn(TOKEN, {
      Origin: "https://evil.example",
    });
    expect(crossSite.status).toBe(403);
    expect(crossSite.headers.get("set-cookie")).toBeNull();
  });

  it("stops reading a sign-in body once it is too long", async () => {
    // Chunked, with no Content-Length, and endless.
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(512).fill(32));
      },
    });
    const response = await POST(
      new Request(`${ORIGIN}/sign-in`, {
        method: "POST",
        headers: { Origin: ORIGIN },
        body,
        duplex: "half",
      } as RequestInit),
    );
    expect(response.status).toBe(413);
    expect(pulls).toBeLessThan(10);
    const declared = await POST(
      new Request(`${ORIGIN}/sign-in`, {
        method: "POST",
        headers: { Origin: ORIGIN, "Content-Length": "999999" },
        body: "{}",
      }),
    );
    expect(declared.status).toBe(413);
  });

  it("trusts no forged, stale, doubled or old-token session", async () => {
    const good = sessionOf(await signIn(TOKEN));
    const [name, value] = good.split("=");
    const [issued] = value.split(".");
    expect(() => viewerWith(`${name}=${issued}.forged`)).toThrow(
      PrivateWorldError,
    );
    expect(() =>
      viewerWith(`${name}=${Number(issued) - 10}.${value.split(".")[1]}`),
    ).toThrow(PrivateWorldError);
    expect(() => viewerWith(`${good}; ${good}`)).toThrow(PrivateWorldError);
    const old = ownerCookie(
      new Request(ORIGIN),
      Date.now() - (MAX_AGE_S + 60) * 1000,
    ).split(";")[0];
    expect(() => viewerWith(old)).toThrow(PrivateWorldError);
    vi.stubEnv("OPENCLAW_GATEWAY_TOKEN", "c".repeat(64));
    expect(() => viewerWith(good)).toThrow(PrivateWorldError);
  });

  it("is off unless the launcher turned it on", async () => {
    const good = sessionOf(await signIn(TOKEN));
    vi.stubEnv("KAZUSA_OWNER_SIGN_IN", undefined);
    expect(viewerWith(good)).toEqual({
      role: "visitor",
      permissions: ["observe"],
      local: false,
    });
    expect((await signIn(TOKEN)).status).toBe(404);
    vi.stubEnv("KAZUSA_OWNER_SIGN_IN", "1");
    vi.stubEnv("KAZUSA_AUTH_MODE", "local");
    expect((await signIn(TOKEN)).status).toBe(404);
  });

  it("signs out by clearing the cookie", () => {
    const response = DELETE(
      new Request(`${ORIGIN}/sign-in`, {
        method: "DELETE",
        headers: { Origin: ORIGIN, Host: "kazusa.example" },
      }),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("forwards a signed-in owner as owner, and nobody else", async () => {
    const good = sessionOf(await signIn(TOKEN));
    upstream.mockResolvedValue(Response.json({ ok: true }));
    const call = (cookie: string) =>
      PROXY_POST(
        new Request(`${ORIGIN}/kazusa/wiki/save`, {
          method: "POST",
          headers: { cookie, Origin: ORIGIN, Host: "kazusa.example" },
          body: "{}",
        }),
        { params: Promise.resolve({ path: ["wiki", "save"] }) },
      );
    expect((await call("")).status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
    expect((await call(good)).status).toBe(200);
    const headers = new Headers(upstream.mock.calls[0][1]?.headers);
    expect(headers.get("x-kazusa-role")).toBe("owner");
    expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    const access = await GET(
      new Request(`${ORIGIN}/kazusa/access`, { headers: { cookie: good } }),
      { params: Promise.resolve({ path: ["access"] }) },
    );
    expect(await access.json()).toMatchObject({ role: "owner", signIn: true });
  });

  it("lets the signed-in owner set up and update, but not reveal files", async () => {
    const good = sessionOf(await signIn(TOKEN));
    const request = (cookie: string) =>
      new Request(`${ORIGIN}/setup`, {
        method: "POST",
        headers: { cookie, Origin: ORIGIN },
      });
    expect(requireMaintainer(request(""))?.status).toBe(401);
    expect(requireMaintainer(request(good))).toBeUndefined();
    expect(requireLocalOwner(request(good))?.status).toBe(403);
    // A read-only demo never maintains this machine.
    vi.stubEnv("KAZUSA_OWNER_SIGN_IN", undefined);
    expect(requireMaintainer(request(good))?.status).toBe(403);
  });
});

describe("a code that signs the owner in once", () => {
  /** As a host's server asks: with a cookie, and no Origin. */
  const ask = (headers?: HeadersInit) =>
    CODE_POST(new Request(`${ORIGIN}/owner/code`, { method: "POST", headers }));

  async function createCode(): Promise<string> {
    const cookie = sessionOf(await signIn(TOKEN));
    const response = ask({ cookie });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { code } = (await response.json()) as { code: string };
    expect(code).toMatch(/^[\w-]{32}$/);
    return code;
  }

  it("works once, then is refused like any wrong code", async () => {
    const code = await createCode();
    const first = await signIn(code);
    expect(first.status).toBe(204);
    expect(viewerWith(sessionOf(first)).role).toBe("owner");
    const second = await signIn(code);
    const wrong = await signIn("b".repeat(32));
    expect(second.status).toBe(401);
    expect(second.headers.get("set-cookie")).toBeNull();
    expect(await second.json()).toEqual(await wrong.json());
  });

  it("lets in only one of two browsers that use it together", async () => {
    const code = await createCode();
    const answers = await Promise.all([signIn(code), signIn(code)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([204, 401]);
  });

  it("works until its minute is up, and not after", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const [early, late] = [await createCode(), await createCode()];
    vi.advanceTimersByTime(OWNER_CODE_MS - 1);
    expect((await signIn(early)).status).toBe(204);
    vi.advanceTimersByTime(1);
    expect((await signIn(late)).status).toBe(401);
  });

  it("isn't used up by another site's page", async () => {
    const code = await createCode();
    const elsewhere = await signIn(code, { Origin: "https://evil.example" });
    expect(elsewhere.status).toBe(403);
    expect((await signIn(code)).status).toBe(204);
  });

  it("opens a session as old as the one that asked for it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const day = 24 * 60 * 60 * 1000;
    const cookie = sessionOf(await signIn(TOKEN));
    vi.advanceTimersByTime(29 * day);
    const { code } = (await ask({ cookie }).json()) as { code: string };
    const next = sessionOf(await signIn(code));
    expect(viewerWith(next).role).toBe("owner");
    vi.advanceTimersByTime(2 * day);
    expect(() => viewerWith(next)).toThrow(PrivateWorldError);
    expect(ask({ cookie: next }).status).toBe(401);
  });

  it("is made only for the owner's server, never for a page", async () => {
    expect(ask().status).toBe(401);
    expect(ask({ cookie: "kazusa_owner=1.forged" }).status).toBe(401);
    // The token alone reads a world as its host does; it doesn't sign in.
    expect(ask({ Authorization: `Bearer ${TOKEN}` }).status).toBe(401);
    const cookie = sessionOf(await signIn(TOKEN));
    for (const Origin of [ORIGIN, "https://evil.example"])
      expect(ask({ cookie, Origin }).status).toBe(403);
    vi.stubEnv("KAZUSA_AUTH_MODE", "local");
    expect(ask().status).toBe(404);
  });

  it("works for the route that takes it, loaded apart from this one", async () => {
    const code = await createCode();
    vi.resetModules();
    const { spendOwnerCode } = await import("./owner-code");
    expect(spendOwnerCode(code)).toBeDefined();
    expect((await signIn(code)).status).toBe(401);
  });
});
