// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@/lib/i18n/testing";
import { FriendGate } from "./friend-gate";

const manage = vi.fn(async (_payload: unknown) => "asked");
let canPlay = true;

vi.mock("@/hooks/use-access", () => ({ useAccess: () => ({ canPlay }) }));
vi.mock("@/hooks/use-friends", () => ({ useManageFriend: () => manage }));

beforeEach(() => {
  canPlay = true;
  manage.mockClear();
});
afterEach(cleanup);

const onAsked = vi.fn();
const gate = (friendship: "none" | "incoming" | "outgoing") =>
  render(
    createElement(FriendGate, {
      id: "sena",
      name: "Sena Himuro",
      called: "Doc",
      friendship,
      onAsked,
    }),
  );
const click = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

describe("the friend gate", () => {
  it("asks someone new, with a few words", async () => {
    gate("none");
    expect(screen.getByText("You and Doc aren't friends")).toBeTruthy();
    expect(
      screen.getByText("You can text once Doc accepts your request."),
    ).toBeTruthy();
    fireEvent.change(
      screen.getByRole("textbox", { name: "A message with your request" }),
      { target: { value: " It's Reisa! " } },
    );
    await click("Add friend");
    expect(manage).toHaveBeenCalledWith({
      action: "add",
      who: "sena",
      message: "It's Reisa!",
    });
    expect(onAsked).toHaveBeenCalled();
  });

  it("takes a request back", async () => {
    gate("outgoing");
    await click("Cancel request");
    expect(manage).toHaveBeenCalledWith({ action: "delete", who: "sena" });
  });

  it("answers theirs", async () => {
    gate("incoming");
    expect(screen.getByText("Doc wants to be friends")).toBeTruthy();
    await click("Accept Sena Himuro");
    await click("Decline Sena Himuro");
    expect(manage.mock.calls.map(([payload]) => payload)).toEqual([
      { action: "add", who: "sena" },
      { action: "delete", who: "sena" },
    ]);
  });

  it("only shows how things stand to someone who can't play", () => {
    canPlay = false;
    gate("incoming");
    expect(
      screen.getByRole("button", { name: "Accept Sena Himuro" }),
    ).toHaveProperty("disabled", true);
  });
});
