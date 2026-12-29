/**
 * Holds agents to `AGENTS.md`: the design skills on every UI change, and
 * `/review` before a merge. It runs in three places:
 *
 * - `hook`: Claude Code calls it around tool calls (`.claude/settings.json`), and
 *   it refuses the ones that break a rule.
 * - `pr <number> <owner/repo>`: checks one pull request, in
 *   `.github/workflows/agent-rules.yml` or by hand.
 * - `review start` and `review finish <id>`: the `review` skill records what it
 *   finished on, which the hook looks for before a merge.
 *
 * The hook and the skill run the main folder's copy, so a branch is held to
 * `main` and can't vouch for itself. Kazusa and OpenRP each keep a copy: change
 * both. Its tests are in Kazusa.
 */
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const SKILLS = ["ui-sdk", "design-council", "avoid-ai-writing"];
const LENSES = ["ive", "rams", "hadid", "ingels", "norman"];
const PASS = 4;
/** The repositories that hold their pull requests to these rules. */
const REPOS = ["f1yingbanana/kazusa", "openrp-ai/openrp"];

/** Whether people see what's in a file: a component, a style or its words. */
export function isUi(file) {
  return (
    /(^|\/)(apps|packages)\/.+(\.(tsx|css|scss)|\/messages\/[^/]+\.json)$/.test(
      file,
    ) && !/\.(test|spec|test\.helper)\.tsx$/.test(file)
  );
}

// What a pull request has to say ---------------------------------------------

const cells = (row) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.replace(/[*_`]/g, "").trim());

/** The last row of each table of scores: the round the work ended on. */
export function finalScores(text) {
  const tables = [];
  let lens = null;
  for (const line of text.split("\n")) {
    if (!line.trim().startsWith("|")) {
      lens = null;
      continue;
    }
    const row = cells(line);
    const named = LENSES.map((name) =>
      row.findIndex((cell) => cell.toLowerCase().split(/\W+/).includes(name)),
    );
    if (named.every((at) => at >= 0)) {
      lens = named;
      tables.push(null);
    } else if (lens && !row.every((cell) => /^:?-*:?$/.test(cell))) {
      tables[tables.length - 1] = lens.map((at) =>
        /^\d(\.\d+)?(\s*(\/|out of)\s*5)?\D*$/.test(row[at] ?? "")
          ? Number.parseFloat(row[at])
          : Number.NaN,
      );
    }
  }
  return tables;
}

/** What's missing from the description of a pull request that changes UI. */
function designProblems(body) {
  const section = body.match(
    /^#+ Design:?[ \t]*$([\s\S]*?)(?=^##? |$(?![\s\S]))/im,
  )?.[1];
  if (section === undefined) {
    return [
      "It changes UI, so it needs a `## Design` section. If people see no difference, the section is one line: `No visible change: <why>`.",
    ];
  }
  if (/^\W*No visible changes?[^\w\n]*[:.—–-][^\w\n]*\w.{3,}/im.test(section))
    return [];

  const problems = [];
  const unnamed = SKILLS.filter(
    (skill) => !section.toLowerCase().replace(/ /g, "-").includes(skill),
  );
  if (unnamed.length > 0) {
    problems.push(
      `Design doesn't say these skills ran: ${unnamed.join(", ")}.`,
    );
  }
  if (!/\bCompared with\b\W*\w.{4,}/i.test(section)) {
    problems.push(
      "Design needs a `Compared with:` line naming the existing UI it was held against.",
    );
  }
  if (!/<img\s|!\[[^\]]*\]\(|github\.com\/user-attachments\//.test(body)) {
    problems.push(
      "Design needs screenshots of the new UI beside the existing one.",
    );
  }
  const tables = finalScores(section);
  if (tables.length === 0 || tables.includes(null)) {
    problems.push(
      "Design needs the council's scores: a table with a row for each round, and columns for Ive, Rams, Hadid, Ingels and Norman.",
    );
  } else if (
    tables.some((scores) => !scores.every((n) => n >= PASS && n <= 5))
  ) {
    problems.push(
      `The last row of scores has a lens under ${PASS}, or without a score. Fix it and ask the council again.`,
    );
  }
  return problems;
}

/** Everything that keeps a pull request from being merged. */
export function prProblems({ body, files, head }) {
  // Comments aren't shown, so what's in them wasn't said.
  const said = (body ?? "").replace(/<!--[\s\S]*?-->/g, "").replace(/\r/g, "");
  const problems = files.some(isUi) ? designProblems(said) : [];
  const reviewed = [
    ...said.matchAll(
      /^\W*Reviewed with\W+\/review\W+at\b[\s\S]{0,80}?\b([0-9a-f]{7,40})\b/gim,
    ),
  ].map((match) => match[1].toLowerCase());
  if (reviewed.length === 0) {
    problems.push("It needs the line `Reviewed with /review at <commit>`.");
  } else if (!reviewed.some((commit) => head.startsWith(commit))) {
    problems.push(
      `/review saw ${reviewed.at(-1).slice(0, 8)}, but the branch is now at ${head.slice(0, 8)}. Run it again.`,
    );
  }
  return problems;
}

// GitHub ----------------------------------------------------------------------

const QUERY = `query ($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      body
      headRefOid
      commits(last: 1) { nodes { commit { tree { oid } } } }
      files(first: 100, after: $after) {
        nodes { path }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

async function ask(variables) {
  const token =
    process.env.GITHUB_TOKEN ||
    execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch("https://api.github.com/graphql", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ query: QUERY, variables }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!response.ok) throw new Error(`GitHub said ${response.status}`);
      const { data, errors } = await response.json();
      if (errors) throw new Error(errors[0].message);
      return data.repository.pullRequest;
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

async function readPr(repo, number, after = null) {
  const [owner, name] = repo.split("/");
  const pr = await ask({ owner, name, number: Number(number), after });
  const { hasNextPage, endCursor } = pr.files.pageInfo;
  const rest = hasNextPage ? await readPr(repo, number, endCursor) : null;
  return {
    body: pr.body,
    files: [...pr.files.nodes.map((file) => file.path), ...(rest?.files ?? [])],
    head: pr.headRefOid,
    tree: pr.commits.nodes[0].commit.tree.oid,
  };
}

// Reviews ---------------------------------------------------------------------

/** One line for each finished review: the id of its files, when and where. */
const reviewLog = () => path.join(homedir(), ".agent-rules/reviews.log");

/** Whether `/review` finished on exactly these files. */
export function wasReviewed(tree) {
  const log = reviewLog();
  return (
    existsSync(log) &&
    readFileSync(log, "utf8")
      .split("\n")
      .some((line) => line.split(" ")[0] === tree)
  );
}

/**
 * The id git gives a folder's files as they are now, committed or not. A commit
 * of the same files has the same one.
 */
function filesId(root) {
  const scratch = mkdtempSync(path.join(tmpdir(), "agent-rules-"));
  const git = (...args) =>
    execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      env: { ...process.env, GIT_INDEX_FILE: path.join(scratch, "index") },
    }).trim();
  try {
    // A new index: the folder's own can be told to overlook changes, and what's
    // staged there stays as it is.
    git("read-tree", "HEAD");
    git("add", "--all");
    return git("write-tree");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Starts or finishes a review of the folder it's run in. */
export function review(step, started, cwd = process.cwd()) {
  const git = (...args) =>
    execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  const root = git("rev-parse", "--show-toplevel");
  const now = filesId(root);
  if (step === "start") return now;
  if (now !== started) {
    throw new Error(
      "The files changed since this review started, so it doesn't count. Commit, then start again.",
    );
  }
  mkdirSync(path.dirname(reviewLog()), { recursive: true });
  appendFileSync(reviewLog(), `${now} ${new Date().toISOString()} ${root}\n`);
  const head = git("rev-parse", "HEAD");
  return now === git("rev-parse", `${head}^{tree}`)
    ? `Reviewed with /review at ${head.slice(0, 8)}`
    : "Recorded. Some of these files aren't committed: commit them all, unchanged, before you merge.";
}

// The hook --------------------------------------------------------------------

const WRAPPERS =
  /^(if|then|else|elif|do|while|until|!|time|env|command|exec|nohup|export|timeout|xargs|-.*|\d+[smh]?)$/;

/**
 * The commands in a piece of shell, each as its words: without quotes, and
 * without what's only text, such as a heredoc. It follows simple variables.
 */
export function commands(shell) {
  const text = shell.replace(
    /(?<!<)<<-?[ \t]*(["']?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)??[ \t]*\2(?=[\s)]|$)/g,
    "$3",
  );
  const tokens =
    /#[^\n]*|((?:\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\$\{[^}]*\}|[^\s;&|(){}"'\\])+)|([\n;&|(){}])/g;
  const values = Object.create(null);
  const found = [[]];
  for (const [, raw, end] of text.matchAll(tokens)) {
    if (end) found.push([]);
    if (!raw || raw === "\\\n") continue;
    const word = raw
      .replace(
        /\\([\s\S])|"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'/g,
        (_, escaped, double, single) =>
          escaped === "\n" ? "" : (escaped ?? double ?? single),
      )
      .replace(/\$\{?(\w+)\}?/g, (name, key) => values[key] ?? name);
    const words = found.at(-1);
    const set = words.length === 0 && word.match(/^(\w+)=([\s\S]*)$/);
    if (set) values[set[1]] = set[2];
    else if (words.length > 0 || !WRAPPERS.test(word)) words.push(word);
  }
  return found.flatMap((words) => {
    if (words.length === 0) return [];
    const [program, ...args] = [path.basename(words[0]), ...words.slice(1)];
    const inner = /^(ba|z)?sh$/.test(program) && args.indexOf("-c") + 1;
    return inner ? commands(args[inner] ?? "") : [[program, ...args]];
  });
}

/** Each merge of a pull request, with what it says about which one. */
export function merges(shell) {
  const found = [];
  for (const [program, ...args] of commands(shell)) {
    if (program !== "gh") continue;
    let repo = null;
    const words = [];
    for (let at = 0; at < args.length; at += 1) {
      const flag = args[at].match(/^(?:-R|--repo)=?(.*)$/);
      if (flag) repo = flag[1] || args[(at += 1)];
      // What these say can look like a number or a flag.
      else if (
        /^(-[tbFA]|--(subject|body|body-file|author-email|match-head-commit))$/.test(
          args[at],
        )
      )
        at += 1;
      else words.push(args[at]);
    }
    if (words[0] === "api") {
      const said = args.join(" ");
      if (
        (/\/pulls\/\S+\/merge\b/.test(said) && /\bPUT\b/i.test(said)) ||
        /\b(mergePullRequest|enablePullRequestAutoMerge)\b/.test(said)
      )
        found.push({ number: null, repo: null });
      continue;
    }
    if (words[0] !== "pr" || words[1] !== "merge") continue;
    if (words.some((word) => /^(-h|--help|--disable-auto)$/.test(word)))
      continue;
    const which = words.slice(2).find((word) => !word.startsWith("-")) ?? "";
    const url = which.match(/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/);
    found.push({
      number: url?.[2] ?? which.match(/^#?(\d+)$/)?.[1] ?? null,
      repo:
        url?.[1] ??
        repo?.match(/^(?:.*github\.com\/)?([\w.-]+\/[\w.-]+)$/)?.[1] ??
        null,
    });
  }
  return found;
}

const HOW_TO_MERGE =
  "Merge with `gh pr merge <number> --repo <owner>/<name> --squash`, with the number and name written out, so AGENTS.md's rules can be checked first.";

async function mergeRefusal(command) {
  for (const { number, repo } of merges(command)) {
    if (repo && !REPOS.includes(repo.toLowerCase())) continue;
    if (!number || !repo) return HOW_TO_MERGE;
    let problems;
    try {
      const pr = await readPr(repo, number);
      problems = prProblems(pr);
      if (!wasReviewed(pr.tree)) {
        problems.push(
          `/review has no finished run on what's at ${pr.head.slice(0, 8)}. Commit everything, leave no stray files, then run the skill.`,
        );
      }
    } catch (error) {
      return `Couldn't check pull request ${number} against AGENTS.md (${error.message}). Try again.`;
    }
    if (problems.length > 0) {
      return [
        `Pull request ${number} isn't ready to merge. See "Every UI change" and "Before you merge" in AGENTS.md.`,
        ...problems.map((problem) => `- ${problem}`),
      ].join("\n");
    }
  }
  return null;
}

/** The skills this agent has loaded and still has in its context. */
function loadedFile({ session_id: session, agent_id: agent }) {
  const dir = path.join(tmpdir(), "agent-rules");
  mkdirSync(dir, { recursive: true });
  return path.join(
    dir,
    `${session}-${agent ?? "main"}`.replace(/[^\w.-]/g, "_"),
  );
}

function loadedSkills(input) {
  try {
    return [
      ...new Set(readFileSync(loadedFile(input), "utf8").trim().split("\n")),
    ];
  } catch {
    return [];
  }
}

function noteSkill(input, name) {
  const skill = (name ?? "").split(":").at(-1);
  // Added to, never rewritten: several can load at once.
  if (SKILLS.includes(skill)) appendFileSync(loadedFile(input), `${skill}\n`);
}

/** UI files that a command is about to commit. */
function uiToCommit(shell, cwd) {
  let folder = cwd;
  const added = [];
  for (const [program, ...args] of commands(shell)) {
    const at = (file) => path.resolve(folder, file.replace(/^~/, homedir()));
    if (program === "cd" && args[0]) folder = at(args[0]);
    if (program !== "git") continue;
    let dir = folder;
    while (/^-[cC]$/.test(args[0])) {
      const [flag, value = "."] = args.splice(0, 2);
      if (flag === "-C") dir = at(value);
    }
    const [action, ...rest] = args;
    const all = rest.some(
      (arg) =>
        /^(-[a-zA-Z]*a|-[Au]|--all|--update)$/.test(arg) ||
        /^-[qsvn]*a/.test(arg),
    );
    if (action === "add") {
      const files = rest
        .filter((arg) => !/^(-|\d*[<>])/.test(arg))
        .flatMap((arg) => arg.split(" "));
      // A pattern counts as the folder it starts in.
      for (const file of files)
        added.push(path.resolve(dir, file.replace(/[^/]*[*?[].*$/, "")));
      if (all && files.length === 0) added.push("/");
    } else if (action === "commit" && existsSync(dir)) {
      const named = rest.filter(isUi).map((file) => path.resolve(dir, file));
      const ui = uiChanges(dir, all ? ["/"] : [...added, ...named]);
      if (ui.length > 0) return ui;
    }
  }
  return [];
}

/** Changed UI files in a repository: the staged ones, and those in `within`. */
function uiChanges(dir, within) {
  const git = (...args) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trimEnd();
  try {
    // Finishing a merge brings in work that was checked on its own branch.
    if (
      existsSync(
        path.resolve(dir, git("rev-parse", "--git-path", "MERGE_HEAD")),
      )
    )
      return [];
    const root = git("rev-parse", "--show-toplevel");
    const real = within.map((file) => file.replace(dir, realpathSync(dir)));
    return git("status", "--porcelain", "--untracked-files=all")
      .split("\n")
      .map((line) => ({
        staged: /^[^ ?]/.test(line),
        file: line.slice(3).split(" -> ").at(-1).replace(/"/g, ""),
      }))
      .filter(({ staged, file }) => {
        const full = path.join(root, file);
        return (
          isUi(file) &&
          (staged ||
            real.some(
              (from) =>
                from === "/" || full === from || full.startsWith(`${from}/`),
            ))
        );
      })
      .map(({ file }) => file);
  } catch {
    return [];
  }
}

function designRefusal(input) {
  const { tool_name: tool, tool_input: call = {} } = input;
  const files =
    tool === "Bash"
      ? uiToCommit(call.command ?? "", input.cwd)
      : [call.file_path ?? ""].filter(isUi);
  if (files.length === 0) return null;
  const loaded = loadedSkills(input);
  const missing = SKILLS.filter((skill) => !loaded.includes(skill));
  if (missing.length === 0) return null;
  return `${files[0]} is UI. Load these skills with the Skill tool first: ${missing.join(", ")}. Then find the closest UI we already have and compare with it. See "Every UI change" in AGENTS.md.`;
}

/** What to print for a hook event, or null to let it through. */
export async function onHook(input) {
  const event = input.hook_event_name;
  const say = (fields) => ({
    hookSpecificOutput: { hookEventName: event, ...fields },
  });
  if (event === "PostToolUse" && input.tool_name === "Skill") {
    noteSkill(input, input.tool_input?.skill);
  } else if (event === "UserPromptExpansion") {
    noteSkill(input, input.command_name);
  } else if (event === "SessionStart") {
    const had = loadedSkills(input);
    rmSync(loadedFile(input), { force: true });
    if (input.source === "compact" && had.length > 0) {
      return say({
        additionalContext: `Your context was compacted, so load ${had.join(", ")} again before you change any more UI.`,
      });
    }
  } else if (event === "PreToolUse") {
    const refusal =
      designRefusal(input) ??
      (input.tool_name === "Bash"
        ? await mergeRefusal(input.tool_input?.command ?? "")
        : null);
    if (refusal) {
      return say({
        permissionDecision: "deny",
        permissionDecisionReason: refusal,
      });
    }
  }
  return null;
}

// Running it ------------------------------------------------------------------

async function main([mode, ...args]) {
  if (mode === "hook") {
    const output = await onHook(JSON.parse(readFileSync(0, "utf8")));
    if (output) console.log(JSON.stringify(output));
  } else if (
    mode === "review" &&
    (args[0] === "start" || (args[0] === "finish" && args[1]))
  ) {
    console.log(review(...args));
  } else if (mode === "pr" && args.length === 2) {
    const [number, repo] = args;
    const problems = prProblems(await readPr(repo, number));
    for (const problem of problems) {
      console.log(process.env.CI ? `::error::${problem}` : `- ${problem}`);
    }
    if (problems.length === 0) console.log("It follows AGENTS.md.");
    else process.exitCode = 1;
  } else {
    throw new Error(
      "Usage: agent-rules.mjs hook | pr <number> <owner/repo> | review start | review finish <id>",
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main(process.argv.slice(2));
}
