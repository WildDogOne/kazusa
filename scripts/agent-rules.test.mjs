import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  commands,
  finalScores,
  isUi,
  merges,
  onHook,
  prProblems,
  review,
  SKILLS,
  wasReviewed,
} from "./agent-rules.mjs";

const HEAD = "2627e41266a5a5d3e0c6e1f0f0a1b2c3d4e5f607";
const REVIEWED = "Reviewed with `/review` at 2627e412.";
const design = (last) => `Draws the bars like speech.

## Design

Compared with: the old voice bubble. Skills: ui-sdk, design-council,
avoid-ai-writing.

| Round | Ive | Rams | Hadid | Ingels | Norman | Fixed next |
| ----- | --- | ---- | ----- | ------ | ------ | ---------- |
| 1     | 4   | 3    | 4     | 3      | 4      | empty room |
${last}

![Old and new](https://example.com/a.png)

## Review

${REVIEWED}
`;
const GOOD = design("| 2 | 4 | 4 | 4.5 | **4** | 5/5 | |");
const ui = ["apps/web/ui/voice-message.tsx"];
const check = (body, files = ui) => prProblems({ body, files, head: HEAD });

describe("isUi", () => {
  it("covers components, styles and words, but not tests or logic", () => {
    for (const file of [
      "apps/web/ui/button.tsx",
      "/Users/me/openrp/apps/web/app/(next)/globals.css",
      "apps/web/messages/en.json",
      "packages/pages/src/avatar.tsx",
    ])
      expect(isUi(file), file).toBe(true);
    for (const file of [
      "apps/web/ui/button.test.tsx",
      "apps/web/lib/voice/player.ts",
      "apps/web/package.json",
      "exports/launch/src/film.tsx",
    ])
      expect(isUi(file), file).toBe(false);
  });
});

describe("prProblems", () => {
  it("passes a UI change with its last round at 4 and a review of its tip", () => {
    expect(check(GOOD)).toEqual([]);
    expect(check(GOOD.replaceAll("\n", "\r\n"))).toEqual([]);
  });

  it("asks only for a review when no UI changed", () => {
    expect(check(REVIEWED, ["scripts/dev.mjs"])).toEqual([]);
    expect(check("", ["scripts/dev.mjs"])).toHaveLength(1);
    expect(check(null, ["scripts/dev.mjs"])).toHaveLength(1);
  });

  it("refuses a last round under 4, or with a lens left out", () => {
    expect(check(design("| 2 | 4 | 4 | 3 | 4 | 4 | |"))[0]).toMatch(/under 4/);
    expect(check(design("| 2 | 4 | 4 | | 4 | 4 | |"))[0]).toMatch(/under 4/);
    expect(check(design(""))[0]).toMatch(/under 4/);
  });

  it("refuses scores past 5, so a 45 for 4.5 is seen", () => {
    expect(check(design("| 2 | 4 | 4 | 6 | 4 | 4 | |"))).toHaveLength(1);
  });

  it("holds every table to it, one for each screen", () => {
    const two = GOOD.replace(
      "## Review",
      "| Round | Ive | Rams | Hadid | Ingels | Norman |\n| - | - | - | - | - | - |\n| 1 | 4 | 4 | 4 | 3 | 4 |\n\n## Review",
    );
    expect(finalScores(two)).toHaveLength(2);
    expect(check(two)[0]).toMatch(/under 4/);
  });

  it("names each thing that's missing", () => {
    expect(check(REVIEWED)).toEqual([expect.stringMatching(/## Design/)]);
    expect(
      check(
        GOOD.replace(/^Compared with:.*$/m, "Skills: ui-sdk, design-council,"),
      )[0],
    ).toMatch(/Compared with/);
    expect(check(GOOD.replace(/^!\[.*$/m, ""))[0]).toMatch(/screenshots/);
    expect(check(GOOD.replace("avoid-ai-writing", ""))[0]).toMatch(
      /avoid-ai-writing/,
    );
    expect(check(GOOD.replace(/^\|.*$/gm, ""))[0]).toMatch(/scores/);
  });

  it("takes a reason instead when nothing people see changed", () => {
    const body = (line) => `## Design\n\n${line}\n\n${REVIEWED}`;
    expect(check(body("No visible change: only moves the file."))).toEqual([]);
    expect(check(body("- **No visible changes:** refactor"))).toEqual([]);
    expect(check(body("No visible change: "))).not.toEqual([]);
    // This says that something did change.
    expect(
      check(body("No visible change on phones. The desktop is rebuilt.")),
    ).not.toEqual([]);
    expect(check(REVIEWED)[0]).toMatch(/No visible change/);
  });

  it("wants the review to have seen the last commit", () => {
    expect(check(GOOD.replace("2627e412", "ac070ab9"))[0]).toMatch(
      /Run it again/,
    );
    expect(check(`${GOOD}\nReviewed with /review at ac070ab9`)).toEqual([]);
  });

  it("isn't fussy about how it's written", () => {
    const loose = GOOD.replace("## Design", "## design:")
      .replace(
        "Skills: ui-sdk, design-council",
        "Skills: UI-SDK, Design Council",
      )
      .replace("| Ive |", "| Ive (care) |")
      .replace("**4**", "4 ✅")
      .replace("5/5", "5 out of 5")
      .replace(
        REVIEWED,
        `- Reviewed with /review at commit https://github.com/a/b/commit/${HEAD}`,
      );
    expect(check(loose)).toEqual([]);
  });

  it("doesn't count what is only in a comment", () => {
    expect(check(`<!-- ${REVIEWED} -->`, ["a.ts"])).toHaveLength(1);
  });
});

describe("review", () => {
  it("counts only when it ends on the files it started on", () => {
    const home = mkdtempSync(path.join(tmpdir(), "home-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home); // Windows
    const repo = mkdtempSync(path.join(tmpdir(), "reviewed-"));
    const git = (...args) =>
      execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
    const write = (text) => writeFileSync(path.join(repo, "a.ts"), text);
    git("init", "-q");
    git("config", "user.email", "a@b.c");
    git("config", "user.name", "a");
    write("one");
    git("add", ".");
    git("commit", "-qm", "one");
    const tree = git("rev-parse", "HEAD^{tree}");

    const started = review("start", undefined, repo);
    expect(started).toBe(tree);
    expect(wasReviewed(tree)).toBe(false);
    git("update-index", "--assume-unchanged", "a.ts");
    write("two");
    expect(() => review("finish", started, repo)).toThrow(/files changed/);
    expect(wasReviewed(tree)).toBe(false);

    write("one");
    expect(review("finish", started, repo)).toBe(
      `Reviewed with /review at ${git("rev-parse", "--short=8", "HEAD")}`,
    );
    expect(wasReviewed(tree)).toBe(true);

    // A new file counts too, before it's committed and after.
    writeFileSync(path.join(repo, "b.ts"), "new");
    const more = review("start", undefined, repo);
    expect(git("status", "--porcelain")).toBe("?? b.ts");
    expect(review("finish", more, repo)).toMatch(/aren't committed/);
    git("add", ".");
    git("commit", "-qm", "two");
    expect(wasReviewed(git("rev-parse", "HEAD^{tree}"))).toBe(true);
  });
});

describe("merges", () => {
  it("finds a merge wherever it is in a command", () => {
    const one = { number: "218", repo: "f1yingbanana/kazusa" };
    for (const command of [
      "gh pr merge 218 --repo f1yingbanana/kazusa --squash",
      "cd /x || exit 1\ngh pr merge 218 -R f1yingbanana/kazusa",
      "true && GH_TOKEN=x gh pr merge 218 --squash \\\n  --repo=f1yingbanana/kazusa",
      "gh pr merge https://github.com/f1yingbanana/kazusa/pull/218",
      "for i in 1; do gh pr merge 218 -R f1yingbanana/kazusa; done",
      "x=$(gh pr merge 218 -R f1yingbanana/kazusa)",
      "gh -R f1yingbanana/kazusa pr merge 218",
      "timeout 60 gh pr merge 218 --repo github.com/f1yingbanana/kazusa",
      "if ! /opt/homebrew/bin/gh pr merge 218 -R f1yingbanana/kazusa; then exit 1; fi",
      "bash -c 'gh pr merge 218 -R f1yingbanana/kazusa'",
      "gh pr merge 218 --subject 'Fix a & b; see --help' --repo f1yingbanana/kazusa",
      "gh pr merge -t 5 218 -R f1yingbanana/kazusa",
      "n=218; gh pr merge $n -R f1yingbanana/kazusa",
      "# it's ready\ngh pr merge 218 -R f1yingbanana/kazusa",
    ])
      expect(merges(command), command).toEqual([one]);
  });

  it("can't tell which one from a variable, a bare number or the API", () => {
    for (const command of [
      'gh pr merge "$n" --repo a/b',
      "gh pr merge 218 --squash",
      "gh pr merge",
      "gh api -X PUT repos/a/b/pulls/218/merge",
      "gh api graphql -f query='mutation {\n mergePullRequest(input: {}) }'",
    ]) {
      const [found] = merges(command);
      expect(found && (!found.number || !found.repo), command).toBe(true);
    }
  });

  it("leaves everything else alone", () => {
    for (const command of [
      "gh pr view 218",
      "git commit -m 'Explain gh pr merge'",
      "gh pr merge --help",
      "gh api repos/a/b/pulls/218",
      "git merge --ff-only origin/main",
      "gh api repos/a/b/pulls/218/merge",
      "rg 'foo|gh pr merge 5'",
      "gh pr create --body 'First\ngh pr merge 5 then'",
      "cat > body.md <<'EOF'\ngh pr merge 5\nEOF\ngh pr edit 5 -F body.md",
    ])
      expect(merges(command), command).toEqual([]);
  });
});

describe("commands", () => {
  it("carries on after a heredoc, and leaves an empty one out", () => {
    expect(commands("cat <<E > a\nit's\nE\ngit commit -m x")).toEqual([
      ["cat", ">", "a"],
      ["git", "commit", "-m", "x"],
    ]);
    expect(commands("cat <<'E'\nE\nls")).toEqual([["cat"], ["ls"]]);
  });
  it("copes with nothing, and with a quote left open", () => {
    expect(commands("")).toEqual([]);
    expect(commands("echo 'a\ngit status")).toContainEqual(["git", "status"]);
  });
});

describe("the hook", () => {
  afterEach(() => vi.unstubAllGlobals());
  let count = 0;
  const session = () => `test-${process.pid}-${(count += 1)}`;
  const edit = (session_id, more = {}) =>
    onHook({
      hook_event_name: "PreToolUse",
      tool_name: "Edit",
      tool_input: { file_path: "/r/apps/web/ui/button.tsx" },
      session_id,
      cwd: "/",
      ...more,
    });
  const load = (session_id, skill, more = {}) =>
    onHook({
      hook_event_name: "PostToolUse",
      tool_name: "Skill",
      tool_input: { skill },
      session_id,
      ...more,
    });
  const loadAll = async (id, more) => {
    for (const skill of ["openrp:ui-sdk", "design-council", "avoid-ai-writing"])
      await load(id, skill, more);
  };
  const reason = (output) =>
    output?.hookSpecificOutput.permissionDecision === "deny" &&
    output.hookSpecificOutput.permissionDecisionReason;

  it("refuses a UI edit until all three skills are loaded", async () => {
    const id = session();
    expect(reason(await edit(id))).toMatch(/ui-sdk, design-council, avoid-ai/);
    await load(id, "ui-sdk");
    await onHook({
      hook_event_name: "UserPromptExpansion",
      command_name: "design-council",
      session_id: id,
    });
    expect(reason(await edit(id))).toMatch(/first: avoid-ai-writing\./);
    await load(id, "avoid-ai-writing");
    expect(await edit(id)).toBe(null);
    expect(
      await edit(session(), {
        tool_input: { file_path: "/r/scripts/dev.mjs" },
      }),
    ).toBe(null);
  });

  it("asks again after compaction, and of each subagent", async () => {
    const id = session();
    await loadAll(id);
    expect(reason(await edit(id, { agent_id: "helper" }))).toBeTruthy();
    const compacted = await onHook({
      hook_event_name: "SessionStart",
      source: "compact",
      session_id: id,
    });
    expect(compacted.hookSpecificOutput.additionalContext).toMatch(/again/);
    expect(reason(await edit(id))).toBeTruthy();
  });

  it("catches UI written another way when it is committed", async () => {
    const repo = mkdtempSync(path.join(tmpdir(), "agent-rules-"));
    const git = (...args) =>
      execFileSync("git", [
        "-C",
        repo,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        ...args,
      ]);
    git("init", "-q");
    mkdirSync(path.join(repo, "apps/web"), { recursive: true });
    writeFileSync(path.join(repo, "apps/web/a.tsx"), "1");
    git("add", ".");
    const commit = (command, id = session()) =>
      onHook({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command },
        session_id: id,
        cwd: "/",
      });
    expect(
      reason(await commit(`cd ${repo} || exit 1; git commit -qm x`)),
    ).toMatch(/a\.tsx is UI/);
    expect(reason(await commit(`git -C "${repo}" commit -qm x`))).toMatch(
      /is UI/,
    );
    expect(await commit(`cd ${repo} && git status`)).toBe(null);
    expect(
      reason(await commit(`W=${repo}; cd "$W" && git commit -qm x`)),
    ).toMatch(/is UI/);
    for (const other of [
      "log --grep commit",
      "cat-file commit HEAD",
      "commit-tree x",
    ])
      expect(await commit(`git -C ${repo} ${other}`), other).toBe(null);
    const id = session();
    await loadAll(id);
    expect(await commit(`cd ${repo} && git commit -qm x`, id)).toBe(null);
    git("commit", "-qm", "x");
    writeFileSync(path.join(repo, "apps/web/new.tsx"), "1");
    expect(
      reason(await commit(`cd ${repo} && git add -A && git commit -qm x`)),
    ).toMatch(/new\.tsx/);
    expect(reason(await commit(`cd ${repo} && git commit -am x`))).toMatch(
      /new\.tsx/,
    );
    expect(reason(await commit(`cd ${repo} && git commit -qam x`))).toMatch(
      /new\.tsx/,
    );
    expect(
      reason(
        await commit(`cd ${repo} && git add -A 2>/dev/null && git commit -m x`),
      ),
    ).toMatch(/new\.tsx/);
    // Only what's named goes in, whatever else has changed.
    writeFileSync(path.join(repo, "a.ts"), "1");
    expect(await commit(`cd ${repo} && git add a.ts && git commit -m x`)).toBe(
      null,
    );
    expect(
      await commit(`cd ${repo} && git commit -m "Let people add a file"`),
    ).toBe(null);
    expect(
      reason(await commit(`cd ${repo}/apps && git add . && git commit -m x`)),
    ).toMatch(/new/);
    git("add", "-A");
    writeFileSync(path.join(repo, ".git/MERGE_HEAD"), "x");
    expect(await commit(`cd ${repo} && git commit --no-edit`)).toBe(null);

    expect(await commit(`cd ${repo} && git commit --amend`)).toBe(null);
  });

  it("remembers skills that load at the same moment", async () => {
    const id = session();
    await Promise.all(SKILLS.map((skill) => load(id, skill)));
    expect(await edit(id)).toBe(null);
  });

  it("refuses a merge it can't check, or that breaks a rule", async () => {
    const merge = (command) =>
      onHook({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command },
        session_id: session(),
        cwd: "/",
      });
    expect(reason(await merge("gh pr merge 5 --squash"))).toMatch(/--repo/);
    expect(await merge("gh pr merge 5 -R f1yingbanana/nakedclaw")).toBe(null);

    vi.stubEnv("GITHUB_TOKEN", "t");
    const answers = (body) => async () => ({
      ok: true,
      json: async () => ({
        data: {
          repository: {
            pullRequest: {
              body,
              headRefOid: HEAD,
              commits: {
                nodes: [{ commit: { tree: { oid: "no-such-tree" } } }],
              },
              files: {
                nodes: [{ path: ui[0] }],
                pageInfo: { hasNextPage: false },
              },
            },
          },
        },
      }),
    });
    vi.stubGlobal("fetch", answers("Fixes it."));
    expect(reason(await merge("gh pr merge 5 -R f1yingbanana/kazusa"))).toMatch(
      /## Design[\s\S]*Reviewed with/,
    );
    // The description says so, but no review of these files was ever logged.
    vi.stubGlobal("fetch", answers(GOOD));
    expect(reason(await merge("gh pr merge 5 -R f1yingbanana/kazusa"))).toMatch(
      /no finished run/,
    );
    vi.stubGlobal("fetch", async () => {
      throw new Error("offline");
    });
    expect(reason(await merge("gh pr merge 5 -R f1yingbanana/kazusa"))).toMatch(
      /Couldn't check/,
    );
    vi.unstubAllEnvs();
  });
});
