# Working on Kazusa

The skills in `.agents/skills` say how each part works: `kazusa` for the
backend, `kazusa-client` for anything people see.

## Review comments

Judge every comment yourself, from a person or a bot. Its label (minor, nit, low
value) is not a reason to skip it.

- Check it against the code first: how likely it is, what breaks, and what the
  fix costs. Measure when you can.
- Fix it when the impact is worth the complexity, however it is labelled.
- Fix a nit only when the fix is about one line.
- Otherwise leave it as it is, and reply with the reason.
- Put the fixes in one push, then reply to and resolve each comment.
