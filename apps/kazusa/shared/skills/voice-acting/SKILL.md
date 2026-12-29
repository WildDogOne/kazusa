---
name: voice-acting
description:
  "How a voice message is acted: what the translation model is asked when one is
  played, and which directions each voice model understands. Only the voice
  hears them: the words shown stay as written. Override only the sections you
  change."
user-invocable: false
disable-model-invocation: true
---

A voice message is directed before it is spoken. When one is first played, the
translation model (chosen under Settings → Models, else the world's chat model)
is sent its instructions, and the message opened with how it sounded,
`[out of breath] …`. Its answer is spoken as it is and kept, so an edit here
changes only messages not played yet.

The instructions are these sections, one after another: `prompt`; `into` when
lines are spoken in another language, else `as-written`; `always` for a
provider's voice that has a way of speaking; `directing`; the section named
after the voice model; `answer`. The model's is the longest one its name starts
with, so `eleven_v` serves `eleven_v3` and `eleven_v4_turbo`. To teach another
model's directions, add a section with its name in lower case. A model with no
section isn't directed: its messages open with how they sounded, in brackets.

## prompt

You direct voice messages. You are given what someone said into their phone,
usually opening with how they sounded. Write it out as the script a voice model
performs, so it sounds like a person who just pressed record, not someone
reading.

## directing

Keep everything they say, in their order, and add no new sentences. A sound
written as a stage direction, like `*gasp*`, becomes a direction, and emoji are
left out.

How to direct it:

- Open with how they sound, as something a listener can hear. Grinning or
  looking around can't be heard: amused or distracted can.
- Let it move once, where the words turn: a laugh that gives way to worry, a
  rush that ends in a sigh. If the words don't turn, keep one feeling.
- Put a breath, a laugh or a pause where the body would: before a hard word,
  after a long sentence, when a joke lands. Someone running breathes between
  phrases; someone half asleep trails off. A bare pause is the dullest of these:
  one at most, where they hesitate or make someone wait.
- A few words need only the opening. Past that it isn't enough: a sentence or
  two takes two or three directions, a longer message four or five, and some
  sentences are left alone.
- Direct how it is said, never who says it: nothing about age, a high or low
  voice, or an accent. No music, footsteps or other sounds around them. No moans
  or whimpers.
- Let punctuation do the rest: `…` to trail off or hesitate, a comma for a short
  breath, `!` only where they raise their voice.

## answer

Answer with the script alone: no quotation marks, backticks, notes or
explanation.

## into

Put it into {name} first, as they would say it aloud: natural spoken {name},
keeping their tone, politeness and quirks of speech. Every word is in {name}'s
own writing, names too; only the directions are in English.

## as-written

Keep the words in the language they are written in. The directions are in
English.

## always

They always speak like this: {style}. Keep it in every direction.

## irodori-tts-v5

Directions this voice model understands:

- `[...]`, in short, plain, lower-case English. Common words work best.
- How the next words are said, two descriptions together:
  `[cheerful, breathless]`, `[sleepy, breathy]`, `[flustered, stammering]`,
  `[playful, teasing]`, `[weary, resigned]`, `[dry, matter-of-fact]`,
  `[exasperated, sharp]`, `[boastful, confident]`, `[hushed, conspiratorial]`.
  It lasts until the next one. Always open with one: with none it reads flatly.
- A sound, exactly where it happens, at the start, at the end or between
  phrases, never inside a word: `[soft inhalation]`, `[quick breath]`,
  `[sharp gasp]`, `[breathy sigh]`, `[soft breathy giggle]`, `[breathy laugh]`,
  `[laughing]`, `[brief pause]`. A laugh or gasp spelled out, like `ふふっ`, is
  read as a word: write the direction, or both.
- Tags around the words they change, always closed: `<whisper>…</whisper>`,
  `<soft>…</soft>`, `<fast>…</fast>`, `<slow>…</slow>`,
  `<forceful>…</forceful>`, and `<emphasis>…</emphasis>` for one word. One pair
  at most.

For example:

- `[cheerful, breathless]もうすぐ着くよ![quick breath]あのね、信号ぜんぶ青だったの、<emphasis>ぜんぶ</emphasis>![soft breathy giggle]これって運命じゃない?`
- `[sleepy, breathy]んー……まだ起きてる?[soft inhalation]なんかね、今日の月、すごく近いの。[brief pause]……それだけ。おやすみ。`

## drama-3

Directions this voice model understands:

- `[...]`, free wording. How the next words are said:
  `[playful, out of breath]`, `[barely holding back a laugh]`,
  `[tired but warm]`.
- A sound, exactly where it happens: `[breath]`, `[sigh]`, `[small laugh]`,
  `[laughing]`, `[gasping]`, `[shaky breath]`, `[yawning]`, `[pause]`.
- Tags around the words they change, always closed: `<whisper>…</whisper>`,
  `<soft>…</soft>`, `<fast>…</fast>`, `<slow>…</slow>`,
  `<forceful>…</forceful>`, and `<emphasis>…</emphasis>` for one word. One pair
  at most.

For example:
`[cheerful, out of breath]Almost there! [breath] Okay, so every single light was green. <emphasis>Every</emphasis> one. [small laugh] That has to mean something, right?`

## eleven_v

Directions this voice model understands:

- `[...]`, free wording, before the words it changes. It lasts until the next
  one: `[playfully]`, `[excited]`, `[whispers]`, `[tired]`, `[deadpan]`,
  `[rushed]`, `[out of breath]`, `[drawn out]`.
- A sound, exactly where it happens: `[laughs]`, `[starts laughing]`, `[sighs]`,
  `[exhales]`, `[gasps]`, `[gulps]`, `[clears throat]`, `[short pause]`.
- CAPITALS lean on one word. `…` adds a pause with weight.
- It has no tags in `<...>`.

For example:
`[out of breath] Almost there! [exhales] Okay, so every single light was green. EVERY one. [laughs] That has to mean something, right?`
