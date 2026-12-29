import { describe, expect, it } from "vitest";
import { formatTalkTitle, type TalkTitleLabels } from "./talk-title";

const labels: TalkTitleLabels = {
  talkingAt: (place) => `在 ${place} 聊天`,
  onTheWayTo: (place) => `前往 ${place} 的路上`,
};

describe("formatTalkTitle", () => {
  it("translates Talking at titles while preserving the place name", () => {
    expect(formatTalkTitle("Talking at SCHALE Office", labels)).toBe(
      "在 SCHALE Office 聊天",
    );
  });

  it("translates On the way to titles while preserving the place name", () => {
    expect(formatTalkTitle("On the way to Seminar Office", labels)).toBe(
      "前往 Seminar Office 的路上",
    );
  });

  it("leaves custom chat titles untouched", () => {
    expect(formatTalkTitle("After-School Sweets Club", labels)).toBe(
      "After-School Sweets Club",
    );
    expect(formatTalkTitle("Talking at ", labels)).toBe("Talking at ");
    expect(formatTalkTitle("On the way to ", labels)).toBe("On the way to ");
  });
});
