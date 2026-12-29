// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "@/lib/i18n/testing";
import { createAgent } from "@/ui/agent";
import { ListRow } from "@/ui/list";
import { ChatAvatars, chatFaces, chatRoster } from "./chat-avatars";

afterEach(cleanup);

const members = ["Ada", "Bea", "Cia", "Dee", "Eve"];
const byId = new Map(members.map((id) => [id, { id, name: id }]));

const operator = { id: "user:1", name: "Sam" };
const profiles = { byId, operator, isLoading: false };

describe("chat avatars", () => {
  it.each(["direct", "group"] as const)(
    "keeps the %s pair's existing faces",
    (type) => {
      const pair = { type, members: members.slice(0, 2) };
      const mine = chatFaces(pair, "Ada", profiles);
      expect(mine.grid).toBe(false);
      expect(mine.faces.map((face) => face.id)).toEqual(["Bea"]);
      expect(
        chatFaces(pair, "", profiles).faces.map((face) => face.id),
      ).toEqual(pair.members);
    },
  );

  it("shows the operator as a DM partner even outside the character roster", () => {
    const dm = { type: "direct" as const, members: ["Ada", operator.id] };
    expect(chatFaces(dm, "Ada", profiles).faces).toEqual([operator]);
    expect(chatFaces(dm, operator.id, profiles).faces).toEqual([
      byId.get("Ada"),
    ]);
  });

  it("keeps the name of someone deleted", () => {
    const dm = {
      type: "direct" as const,
      members: ["Ada", "x"],
      gone: { x: "Xia" },
    };
    expect(chatFaces(dm, "Ada", profiles).faces).toEqual([
      { id: "x", name: "Xia", gone: true },
    ]);
  });

  it.each([
    [2, 2, 0],
    [3, 3, 0],
    [4, 4, 0],
    [5, 3, 2],
    [13, 3, 10],
  ])(
    "represents %i other members the same way for a participant and an observer",
    (count, shown, more) => {
      const ids = Array.from(
        { length: count },
        (_, i) => members[i] ?? String(i),
      );
      const group = { type: "group" as const, members: ["me", ...ids] };
      const icon = chatFaces(group, "me", profiles);
      expect(icon).toEqual(
        chatFaces({ type: "group", members: ids }, "", profiles),
      );
      expect(icon.faces.map((face) => face.id)).toEqual(ids.slice(0, shown));
      expect(icon.grid).toBe(count >= 3);
      expect(icon.more).toBe(more);
      const roster = chatRoster(group, "me", profiles);
      expect(roster.members).toEqual(ids);
      expect(roster.members.slice(0, roster.limit)).toEqual(
        ids.slice(0, shown),
      );
    },
  );

  it("uses the operator's display name for the portrait and subtitle", () => {
    const group = {
      type: "group" as const,
      members: ["Ada", operator.id, "Bea"],
    };
    const icon = chatFaces(group, "Ada", profiles);
    expect(icon.faces.map((face) => face.name)).toEqual(["Sam", "Bea"]);
    const { members, profile } = chatRoster(group, "Ada", profiles);
    expect(members.map((id) => profile(id)?.name)).toEqual(["Sam", "Bea"]);
    expect(chatRoster(group, operator.id, profiles).members).toEqual([
      "Ada",
      "Bea",
    ]);
  });

  it("waits for profiles before showing group faces or overflow", () => {
    const group = { type: "group" as const, members: members.slice(0, 3) };
    const loading = { byId: new Map(), operator, isLoading: true };
    expect(chatFaces(group, "Ada", loading)).toMatchObject({
      faces: [],
      more: 0,
    });
    expect(chatRoster(group, "Ada", loading).pending).toBe(true);
  });

  it("keeps a missing profile's place and announces the overflow once", () => {
    const group = { type: "group" as const, members: ["unknown", ...members] };
    const icon = chatFaces(group, "Ada", profiles);
    expect(icon.faces[0]?.name).toBe("?");
    Element.prototype.checkVisibility = () => true;
    render(
      createElement(ListRow, {
        leading: createElement(ChatAvatars, icon),
        title: "Class",
        onClick: () => {},
      }),
    );
    const labels = createAgent()
      .snapshot()
      .filter((item) => !item.offPage)
      .map((item) => item.label?.replace(/\s/g, ""));
    expect(labels).toEqual(["?BeaCia+2Class"]);
  });
});
