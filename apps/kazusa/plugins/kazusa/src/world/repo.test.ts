import { expect, it } from "vitest";
import { publicAddress } from "./repo.ts";

it.each([
  ["https://me:key@github.com/me/a.git?token=k#k", "https://github.com/me/a"],
  ["git@github.com:me/a.git", "https://github.com/me/a"],
  ["ssh://git@github.com/me/a.git", "https://github.com/me/a"],
  ["https://NOTGITHUB.com/me/a.git", "https://notgithub.com/me/a.git"],
  [
    "https://example.com/github.com/me/a",
    "https://example.com/github.com/me/a",
  ],
  ["https://me:key@example.com/a.git?token=k", "https://example.com/a.git"],
  ["/home/me/a", undefined],
])("gives out %s without anyone's sign-in", (url, address) => {
  expect(publicAddress(url)).toBe(address);
});
