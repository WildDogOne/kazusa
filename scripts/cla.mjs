/**
 * Checks that everyone who wrote a pull request has signed `CLA.md`, and
 * records those who do (`.github/workflows/cla.yml`). Signing is a comment with
 * `SENTENCE` in it. Each signature is a file on the `cla-signatures` branch,
 * named for the account's number, which stays when its username changes.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Raise it when `CLA.md` changes in substance: everyone then signs again. */
export const VERSION = 1;
export const SENTENCE = "I have read the CLA and I agree to it.";
const BRANCH = "cla-signatures";
const MARKER = "<!-- kazusa-cla -->";
/** The owner, and Claude, whose commits are the pull request author's. */
const EXEMPT = new Set(["f1yingbanana", "claude"]);

const plain = (text) =>
  text.trim().replace(/\s+/g, " ").replace(/\.$/, "").toLowerCase();

/** Whether a comment is the sentence, on a line of its own. */
export function signs(body) {
  return (body ?? "")
    .split("\n")
    .some((line) => plain(line) === plain(SENTENCE));
}

const signatureFile = (user) => `v${VERSION}/${user.id}.json`;

async function pages(api, route) {
  const all = [];
  for (let page = 1; ; page++) {
    const join = route.includes("?") ? "&" : "?";
    const items = await api("GET", `${route}${join}per_page=100&page=${page}`);
    all.push(...items);
    if (items.length < 100) return all;
  }
}

/**
 * The people who have to sign: whoever opened it, and the authors of its
 * commits. A commit whose email belongs to no account is covered by whoever
 * opened it (`CLA.md` §4).
 */
async function signers(api, pull) {
  const commits = await pages(api, `pulls/${pull.number}/commits`);
  const people = new Map();
  for (const user of [pull.user, ...commits.map((commit) => commit.author)])
    if (user?.id && user.type !== "Bot" && !EXEMPT.has(user.login))
      people.set(user.id, user);
  return [...people.values()];
}

async function unsigned(api, people) {
  const missing = [];
  for (const user of people)
    if (!(await api("GET", `contents/${signatureFile(user)}?ref=${BRANCH}`)))
      missing.push(user);
  return missing;
}

/** Sets a pull request's `CLA` check, and asks for what's missing once. */
async function check(api, repo, pull) {
  const missing = await unsigned(api, await signers(api, pull));
  const names = missing.map((user) => `@${user.login}`).join(", ");
  await api("POST", `statuses/${pull.head.sha}`, {
    context: "CLA",
    state: missing.length ? "pending" : "success",
    description: missing.length
      ? `Waiting for ${names} to sign`.slice(0, 140)
      : "Everyone has signed",
    target_url: `https://github.com/${repo}/blob/main/CLA.md`,
  });

  const comments = await pages(api, `issues/${pull.number}/comments`);
  const asked = comments.find(
    (comment) =>
      comment.user?.login === "github-actions[bot]" &&
      comment.body.includes(MARKER),
  );
  if (!missing.length && !asked) return;
  const body = missing.length
    ? `${MARKER}\nThank you for the pull request! ${names}, if you're happy with our short [contributor agreement](https://github.com/${repo}/blob/main/CLA.md), please post this as a comment. You keep the copyright in your work, and you only do it once.\n\n\`\`\`\n${SENTENCE}\n\`\`\`\n`
    : `${MARKER}\nEveryone has signed the [Contributor License Agreement](https://github.com/${repo}/blob/main/CLA.md). Thank you!\n`;
  if (!asked) await api("POST", `issues/${pull.number}/comments`, { body });
  else if (asked.body.trim() !== body.trim())
    await api("PATCH", `issues/comments/${asked.id}`, { body });
}

async function checkAll(api, repo) {
  for (const pull of await pages(api, "pulls?state=open"))
    await check(api, repo, pull);
}

/** Handles one event of the workflow's. */
export async function run({ api, repo, name, event }) {
  if (name === "pull_request_target")
    return check(api, repo, event.pull_request);
  if (name === "workflow_dispatch") return checkAll(api, repo);

  const { issue, comment } = event;
  if (!issue.pull_request || !signs(comment.body)) return;
  const pull = await api("GET", `pulls/${issue.number}`);
  const missing = await unsigned(api, await signers(api, pull));
  // Only someone this pull request waits for: anyone can comment.
  if (!missing.some((user) => user.id === comment.user.id)) return;
  const signature = {
    version: VERSION,
    login: comment.user.login,
    id: comment.user.id,
    signedAt: comment.created_at,
    comment: comment.html_url,
    text: comment.body,
  };
  await api("PUT", `contents/${signatureFile(comment.user)}`, {
    branch: BRANCH,
    message: `${comment.user.login} signed the CLA (version ${VERSION})`,
    content: Buffer.from(`${JSON.stringify(signature, null, 2)}\n`).toString(
      "base64",
    ),
  });
  // They may have others open.
  await checkAll(api, repo);
}

/** GitHub's API for one repository. What a GET can't find is null. */
function github(repo, token) {
  return async (method, route, body) => {
    const response = await fetch(
      `https://api.github.com/repos/${repo}/${route}`,
      {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "x-github-api-version": "2022-11-28",
        },
        body: body && JSON.stringify(body),
      },
    );
    if (method === "GET" && response.status === 404) return null;
    if (!response.ok)
      throw new Error(
        `${method} ${route}: ${response.status} ${await response.text()}`,
      );
    return response.json();
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_EVENT_NAME } = process.env;
  await run({
    api: github(GITHUB_REPOSITORY, GITHUB_TOKEN),
    repo: GITHUB_REPOSITORY,
    name: GITHUB_EVENT_NAME,
    event: JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")),
  });
}
