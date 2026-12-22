import { describe, expect, it } from "vitest";
import { SENTENCE, run, signs } from "./cla.mjs";

const alice = { login: "alice", id: 1, type: "User" };
const bob = { login: "bob", id: 2, type: "User" };
const owner = { login: "f1yingbanana", id: 3, type: "User" };
const robot = { login: "dependabot[bot]", id: 4, type: "Bot" };

/** A repository in memory, answering the routes the check uses. */
function repository(pulls) {
  const files = new Map();
  const comments = [];
  const statuses = {};
  const api = async (method, route, body) => {
    const [where] = route.split("?");
    const [kind, id, rest] = where.split("/");
    if (method === "GET" && where === "pulls") return pulls;
    if (method === "GET" && kind === "pulls")
      return rest
        ? pulls.find((pull) => pull.number === +id).commits
        : pulls.find((pull) => pull.number === +id);
    if (kind === "contents") {
      const file = where.slice("contents/".length);
      if (method === "GET") return files.get(file) ?? null;
      const text = Buffer.from(body.content, "base64").toString();
      files.set(file, { ...JSON.parse(text), branch: body.branch });
    } else if (kind === "statuses") statuses[id] = body;
    else if (method === "GET") return comments.filter((c) => c.issue === +id);
    else if (method === "PATCH")
      comments.find((c) => c.id === +rest).body = body.body;
    else
      comments.push({
        id: comments.length + 1,
        issue: +id,
        user: { login: "github-actions[bot]" },
        body: body.body,
      });
    return {};
  };
  const send = (name, event) => run({ api, repo: "o/r", name, event });
  return {
    files,
    comments,
    statuses,
    push: (pull) => send("pull_request_target", { pull_request: pull }),
    checkAll: () => send("workflow_dispatch", {}),
    say: (user, body, number = 1) =>
      send("issue_comment", {
        issue: { number, pull_request: {} },
        comment: { user, body, created_at: "now", html_url: "link" },
      }),
  };
}

const pull = (number, user, ...authors) => ({
  number,
  user,
  head: { sha: `sha${number}` },
  commits: authors.map((author) => ({ author })),
});

describe("signs", () => {
  it("takes the sentence on a line of its own", () => {
    expect(signs(SENTENCE)).toBe(true);
    expect(signs("Hi!\r\n\r\ni have read the CLA  and I agree to it\r\n")).toBe(
      true,
    );
  });

  it("takes nothing else", () => {
    expect(signs(`> ${SENTENCE}`)).toBe(false);
    expect(signs("I have read the CLA and I don't agree to it.")).toBe(false);
    expect(signs(`Do I just post "${SENTENCE}"?`)).toBe(false);
    expect(signs(null)).toBe(false);
  });
});

describe("the CLA check", () => {
  it("asks once, then passes when they sign", async () => {
    const first = pull(1, alice, alice);
    const repo = repository([first]);
    await repo.push(first);
    await repo.push(first);
    expect(repo.statuses.sha1.state).toBe("pending");
    expect(repo.comments).toHaveLength(1);
    expect(repo.comments[0].body).toContain("@alice");

    await repo.say(alice, SENTENCE);
    expect(repo.files.get("v1/1.json")).toMatchObject({
      login: "alice",
      comment: "link",
      branch: "cla-signatures",
    });
    expect(repo.statuses.sha1.state).toBe("success");
    expect(repo.comments).toHaveLength(1);
    expect(repo.comments[0].body).toContain("Everyone has signed");
  });

  it("waits for every author, and only takes their signatures", async () => {
    const first = pull(1, alice, alice, bob, null);
    const repo = repository([first]);
    await repo.say({ login: "eve", id: 9 }, SENTENCE);
    await repo.say(alice, SENTENCE);
    expect([...repo.files.keys()]).toEqual(["v1/1.json"]);
    expect(repo.statuses.sha1.description).toBe("Waiting for @bob to sign");
    await repo.say(bob, SENTENCE);
    expect(repo.statuses.sha1.state).toBe("success");
  });

  it("passes someone's other pull requests once they sign", async () => {
    const repo = repository([pull(1, alice, alice), pull(2, alice, alice)]);
    await repo.checkAll();
    expect(repo.statuses.sha2.state).toBe("pending");
    await repo.say(alice, SENTENCE, 1);
    expect(repo.statuses.sha2.state).toBe("success");
  });

  it("doesn't ask the owner or bots", async () => {
    const repo = repository([pull(1, owner, owner), pull(2, robot, robot)]);
    await repo.checkAll();
    expect(repo.statuses.sha1.state).toBe("success");
    expect(repo.statuses.sha2.state).toBe("success");
    expect(repo.comments).toEqual([]);
  });
});
