# Contributing to Kazusa

Thank you for helping! Bug reports, characters, small settings, translations,
and code are all welcome.

## Reporting a problem

[Open an issue](https://github.com/f1yingbanana/kazusa/issues) with what
happened and what you expected. If a character acted out of character, include
the lines around it.

## Sending a change

Open a pull request against `main` that says what you changed and how you tried
it, with a screenshot if people can see it. For something big, ask on
[Discord](https://discord.gg/wbNyB85V4X) first, so you don't spend time on
something we can't take.

For code, `npm test`, `npm run typecheck`, and `npm run fix` catch most problems
before we do.

Text in the app goes in `apps/web/messages/en.json`, in English. Your coding
agent can translate it: `npm run translate` says what is left, and the
`kazusa-client` skill says how. If you can't, say so in the pull request and
we'll do it. To correct a translation, edit its file there, such as
`zh-CN.json`.

The `Agent rules` check asks for design scores and a review. We add those before
we merge, so don't worry when it fails.

On your first pull request, a bot asks you to agree to a short
[contributor agreement](CLA.md) by posting one comment. You keep the copyright
in your work, and you only do it once.
