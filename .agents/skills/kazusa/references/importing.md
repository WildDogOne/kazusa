# Importing a world's art and voices

A world made from a game, an anime or a wiki can take its pictures and voices
from that source. Kazusa ships no importer. Every source lays its pages out
differently, so a script written for one doesn't carry to another, and Kazusa
reads only the files the import leaves behind. This guide covers what those
files are, where a world keeps its import tools, and what earlier imports
learned. The Kivotos template is the worked example: its `tools/README.md` is
how it was built from bluearchive.wiki.

Writing a world's lore from a source is the system agent's job, in the
`world-project` and `world-building` skills, and isn't covered here.

## 1. What Kazusa reads

| What      | Files                                                                                              | Spec                                                                |
| --------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Avatar    | `workspaces/<id>/avatar.webp` (or `.png`, `.jpg`), square                                          | `world-building` skill                                              |
| Stickers  | `workspaces/<id>/stickers/<[outfit-]mood>.webp`, `stickers.json`; none needed for packed portraits | [Messaging](messaging.md#stickers)                                  |
| Portraits | `workspaces/<id>/portraits/<same names>.webp`, `portraits.json`                                    | [Visual novel](../../kazusa-client/references/visual-novel.md) §8.1 |
| Backdrops | `shared/backdrops/<set>/<[state-]time>.webp`, a place's `backdrop:` line                           | [Visual novel](../../kazusa-client/references/visual-novel.md) §8.2 |
| Voice     | `workspaces/<id>/voice/reference.wav`, `voice.json`                                                | [Voices](voices.md)                                                 |

What the import must get right:

- **Names.** A sticker and a portrait with the same name are the same look. A
  name starts with an outfit only when `stickers.json` declares that outfit.
  Moods come from the shared vocabulary in Messaging.
- **Portrait scale.** Scale lives in the pixels: scale every picture by one
  factor relative to its source canvas, and never trim the canvas bottom,
  because that is the floor. `portraits.json` placement (`centre`, `floor`,
  `eyes`, `scale`) is written per outfit. `scale` makes a character as tall as
  they are: `8.11 px/cm × height ÷ the pixels from floor to eyes`. That rule
  only holds for standing figures, so set the others by hand.
- **Backdrops.** One shared library of sets, 16:9, about 1920 wide. Times of day
  are the world's `scene.times`. A room inherits its building's set unless it
  names its own.
- **Recording.** One speaker, a few seconds to about 15, in their usual voice,
  mono 16-bit WAV. `voice.json` is
  `{ style?, recording: { source: "recording", file }, voices: { <provider>: { id, name, source: "preset" } } }`.
  `style` is the character's own cue, read before every line in a provider's
  voice, so describe the voice in it, not a mood. Lines in their recording get
  the mood alone. Keep the clip's words (original and translation) beside it: a
  voice that will say those same words is how you compare candidates.

## 2. Where the tools live: the world's repository

```text
<world>/
  tools/            committed: the scripts, their tests, a README with the recipe,
                    package.json / requirements.txt for their dependencies
  art-sources/      git-ignored: plans, labels and picks made by hand
  story-sources/    git-ignored: the lore job's record
  .cache/           git-ignored: downloads, models, environments
  shared/  workspaces/  package.json      the world itself
```

- **`tools/` is committed.** The recipe survives the machine that ran it, and
  whoever updates the world next finds it. The folder reaches players' copies,
  but Kazusa never reads it.
- **Sorted by what they build:** `tools/art/`, `tools/voices/`, `tools/story/`.
  Every command runs from the world folder. A tool finds the world from its own
  location (two levels up), never from a path written for one machine.
- **The README is the recipe:** the source and its licence, setup, each command
  in order, what each file made by hand means, and what the last run produced
  and left out.
- **Working material stays git-ignored.** Plans and picks made by hand go in
  `art-sources/`, as JSON with a `why` for each, so a re-run keeps every
  judgment. Originals are cached by host outside git and never fetched twice.

## 3. How to import well

**Reading a source.**

- Choose one main source and use its API. On a MediaWiki, `api.php` has
  `action=parse&prop=wikitext` for a page, `prop=imageinfo&iiprop=url` for a
  file and `list=categorymembers` for a category. Pages are often blocked where
  the API isn't.
- Send a generic User-Agent, fetch one file at a time with a pause between, and
  retry 429 and 5xx responses with backoff.
- Fandom's file host answers scripts with a bot check (403). Don't get around
  it: put the file in the cache by hand.

**Stage, judge, place.**

- Every tool works in three steps. Staging downloads and writes candidates plus
  a contact sheet. Judging is done by eye, by a person or an agent that can see.
  Placing writes only the final files, and nothing outside its own folder.
- A match that is unsure is left out and listed with the reason. It is never
  guessed.
- End with a check that reads the files the way Kazusa does and reports
  problems, such as a place naming a set that doesn't exist.
- Test the cutting and matching against a fake source: a local server with
  pictures drawn in the test.

**Stickers and portraits.**

- Game expression portraits are whole figures where only the face changes. Find
  the face from where a set's pictures differ, and crop one square for the whole
  set.
- Pictures that are already stickers only need trimming and fitting.
- Label moods by eye from the contact sheet.
- Portraits are the same pictures whole. Name each one by cutting the sticker it
  would give and matching that against the stickers.
- Place portraits first. Write the square you cropped for each outfit as its
  `placement.<outfit>.sticker`, in the placed portrait's pixels, then run
  `node ../../../scripts/picture.mjs pack` from the world folder. It keeps what
  an outfit's portraits share once (a tenth of the size for game art), and
  deletes the sticker files they give. Without a square or sticker files it
  finds one from where the faces differ. Run it again after every import. It
  redraws nothing it has packed, so don't compress portraits first.
- Keep a sticker file where the portrait can't give it: other art, or a painted
  background the sticker doesn't have.
- That match looks only at the face, so a series in other clothes can pass.
  Check each outfit's clothes by eye.
- Check head sizes with heads side by side as drawn.

**Backdrops.** Group a source's background pictures into sets by eye, naming
each picture by its state and time of day. Give each place its set in a list
that records why.

**Voices.**

- Take a line in the character's usual voice, at least 5 s long. Judge it by the
  subtitles: skip sung, flustered, sound-effect and inner-thought lines.
- To pick a voice from a provider's library, compare each candidate saying the
  clip's own line. Previews say other words on other equipment, so ranking by
  them is unreliable.
- Speaker embeddings help rank candidates. Pitch matters most to the ear, and
  library voices often sit lower than game voices.
- An audio model that listens to each clip writes better style cues than numbers
  do. Strip its absolute pitch words before adding your own relative ones, or
  the two fight.
- End with a listening page: the clip, the pick and the runner-ups, with
  verdicts to copy back. Mark each pick chosen by ear, and let re-runs change
  only automatic picks.
