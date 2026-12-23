import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { worldLoad } from "./load.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;

function world() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE chats (n INTEGER PRIMARY KEY, chat_id TEXT NOT NULL UNIQUE);
    CREATE TABLE messages (n INTEGER PRIMARY KEY, chat INTEGER NOT NULL,
      sender TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE received (participant TEXT NOT NULL, chat INTEGER NOT NULL,
      n INTEGER NOT NULL, own INTEGER NOT NULL);
  `);
  const chats = new Map<string, number>();
  const say = (
    chatId: string,
    sender: string,
    ago: number,
    heardBy: string[],
  ) => {
    if (!chats.has(chatId)) {
      db.prepare("INSERT INTO chats (chat_id) VALUES (?)").run(chatId);
      chats.set(chatId, chats.size + 1);
    }
    const chat = chats.get(chatId)!;
    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO messages (chat, sender, created_at) VALUES (?, ?, ?)",
      )
      .run(chat, sender, NOW - ago);
    const insert = db.prepare(
      "INSERT INTO received (participant, chat, n, own) VALUES (?, ?, ?, ?)",
    );
    insert.run(sender, chat, lastInsertRowid, 1);
    for (const who of heardBy) insert.run(who, chat, lastInsertRowid, 0);
  };
  return { db, say };
}

const characters = new Set(["arona", "hina", "serika", "momoi", "midori"]);
const load = (db: DatabaseSync) =>
  worldLoad({
    db,
    now: NOW,
    isCharacter: (id) => characters.has(id),
    runs: { runs: 3, thinking: 1 },
  });

describe("world load", () => {
  it("sizes chats by who heard them, and leaves out the player", () => {
    const { db, say } = world();
    const office = ["arona", "hina", "serika", "momoi", "sensei"];
    say("huddle:office", "sensei", 1 * MIN, [
      "arona",
      "hina",
      "serika",
      "momoi",
    ]);
    say(
      "huddle:office",
      "arona",
      1 * MIN,
      office.filter((id) => id !== "arona"),
    );
    say(
      "huddle:office",
      "hina",
      2 * MIN,
      office.filter((id) => id !== "hina"),
    );
    say("direct:dm", "midori", 3 * MIN, ["sensei"]);
    // older than the window: not counted
    say("huddle:old", "serika", 10 * MIN, ["momoi"]);

    const result = load(db);
    expect(result).toMatchObject({
      lines_per_min: 0.8,
      character_lines_per_min: 0.6,
      // 4 + 3 + 3 character listeners (sensei never counted)
      audience_per_min: 2,
      characters_active: 5,
      characters_speaking: 3,
      chats_active: 2,
      huddles_active: 1,
      largest_huddle: 4,
      largest_chat: 4,
      runs_now: 3,
      thinking_now: 1,
    });
    expect(result.chats[0]).toEqual({
      kind: "huddle",
      characters: 4,
      lines: 3,
    });
    expect(result.chats[1]).toEqual({
      kind: "direct",
      characters: 1,
      lines: 1,
    });
  });

  it("is all zeros for a quiet world", () => {
    const { db } = world();
    expect(load(db)).toMatchObject({
      lines_per_min: 0,
      characters_active: 0,
      largest_huddle: 0,
      chats: [],
    });
  });
});
