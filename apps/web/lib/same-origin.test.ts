import { describe, expect, it } from "vitest";
import { isSameOrigin } from "./same-origin";

const request = (headers: Record<string, string>) =>
  new Request("http://localhost:3000/setup", { method: "POST", headers });

describe("isSameOrigin", () => {
  it("accepts a page on either loopback name", () => {
    expect(
      isSameOrigin(
        request({ origin: "http://127.0.0.1:3000", host: "127.0.0.1:3000" }),
      ),
    ).toBe(true);
    expect(
      isSameOrigin(
        request({ origin: "http://localhost:3000", host: "localhost:3000" }),
      ),
    ).toBe(true);
  });

  it("refuses another site or port", () => {
    expect(
      isSameOrigin(
        request({ origin: "https://evil.example", host: "127.0.0.1:3000" }),
      ),
    ).toBe(false);
    expect(
      isSameOrigin(
        request({ origin: "http://127.0.0.1:9", host: "127.0.0.1:3000" }),
      ),
    ).toBe(false);
    expect(
      isSameOrigin(request({ origin: "null", host: "127.0.0.1:3000" })),
    ).toBe(false);
  });

  it("allows callers that are not browsers", () => {
    expect(isSameOrigin(request({ host: "127.0.0.1:3000" }))).toBe(true);
  });

  it("refuses a link from another site, which sends no Origin", () => {
    const from = (site: string) =>
      isSameOrigin(request({ host: "127.0.0.1:3000", "sec-fetch-site": site }));
    expect(from("cross-site")).toBe(false);
    expect(from("same-site")).toBe(false);
    expect(from("same-origin")).toBe(true);
    // Typed into the address bar.
    expect(from("none")).toBe(true);
  });

  it("ignores a forwarded host, which anyone can send", () => {
    expect(
      isSameOrigin(
        request({
          origin: "https://evil.example",
          host: "127.0.0.1:3000",
          "x-forwarded-host": "evil.example",
        }),
      ),
    ).toBe(false);
  });
});
