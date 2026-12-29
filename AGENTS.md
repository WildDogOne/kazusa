# Working on Kazusa

The skills in `.agents/skills` say how each part works: `kazusa` for the
backend, `kazusa-client` for anything people see.

## Every UI change

This covers everything people see, however small, wording included.

1. **Load the skills** `ui-sdk`, `design-council` and `avoid-ai-writing` before
   you design, and again after your context is compacted. If one isn't
   installed, get it first:
   [avoid-ai-writing](https://github.com/conorbronsdon/avoid-ai-writing) is the
   only one not in `.agents/skills`.
2. **Find the closest UI we already have**, here or in OpenRP, and screenshot it
   before you change anything. If you're reworking a component, that's the old
   one. If you're making a new screen, it's the nearest existing screen: a
   published Kazusa world's page goes beside OpenRP's ordinary world page. Copy
   what works there, and have a reason for each difference.
3. **Build it** with ui-sdk's components, and read their docs before adding one.
   Check every word, then cut: a label or one short sentence is usually enough.
4. **Iterate until the design council is happy.** Give a separate agent, one
   that didn't build it, screenshots of your UI beside the existing one, on
   desktop and phone, light and dark. It scores the five lenses, and says where
   the existing one is better. Fix what it finds, take new screenshots and ask
   again. Don't defend what you have. You're done when all of these are true:
   - every lens is at least 4 out of 5
   - nothing is worse than in the UI you compared with
   - the council has nothing left that's worth fixing

   There's no limit on rounds. If you're stuck, ask the owner.

Then show it in the pull request, with a row for every round:

```md
## Design

Compared with: the old voice bubble. Skills: ui-sdk, design-council,
avoid-ai-writing.

| Round | Ive | Rams | Hadid | Ingels | Norman | Fixed next            |
| ----- | --- | ---- | ----- | ------ | ------ | --------------------- |
| 1     | 4   | 3    | 4     | 3      | 4      | empty room under text |
| 2     | 4   | 4    | 4     | 4      | 4      |                       |

![Old and new, desktop and phone](…)
```

If people see no difference, that section is one line instead:
`No visible change: <why>`.

## Before you merge

- Run the `review` skill on every pull request, with everything committed and no
  stray files. Then add the line it prints, `Reviewed with /review at <commit>`.
  After any later commit, run it again.
- Merge with `gh pr merge <number> --repo f1yingbanana/kazusa --squash`.

`scripts/agent-rules.mjs` holds you to this. In Claude Code it refuses UI edits
without the skills and merges without the rest, and the `Agent rules` check
reads every pull request on GitHub. Don't work around it. If it's wrong, fix it
in a pull request or ask the owner.

## Branches and worktrees

- The main folder stays on `main`. Work in a worktree in `.claude/worktrees/`,
  never in a new folder beside the repository.
- Use one branch and one worktree for each open pull request.
- When it merges, remove its worktree and its branch, here and on GitHub, before
  you end your turn. Keep branches that hold a pull request's pictures.

## Review comments

Judge every comment yourself, from a person or a bot. Its label (minor, nit, low
value) is not a reason to skip it.

- Check it against the code first: how likely it is, what breaks, and what the
  fix costs. Measure when you can.
- Fix it when the impact is worth the complexity, however it is labelled.
- Fix a nit only when the fix is about one line.
- Otherwise leave it as it is, and reply with the reason.
- Put the fixes in one push, then reply to and resolve each comment.
