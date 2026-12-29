# Chat quality

These tools measure how characters talk. Use them to check that a change to
prompts, skills or models keeps characters sounding like themselves: no slop, no
drift toward one house voice, and no assistant voice leaking in. Read this
before changing them or adding one.

Everything reads a world's databases read-only, so it is safe while its Gateway
runs. Everything writes under `exports/quality/` (gitignored), never into the
repo.

## The standard check

Run this before a release, and after any change to what characters read (skills,
context, tools) or to the model:

1. **Play a world from a clean start.** Use the template's opening, a fixed
   model, and the same clock speed every time. Note the run's opening sim time.
2. **Name the run** in `exports/quality/runs.json` (see `drift/runs.py`), next
   to the baseline runs to compare with.
3. **Watch it while it plays**, every 30 real minutes or after each sim hour:
   `exports/quality/.venv/bin/python tools/quality/drift/watch.py <run> --against <baseline>`
   This writes chat-drift for the latest lines and for the whole run, prompt
   sizes, the end-of-turn notes, and a per-sim-hour table comparing the
   baselines with this run.
4. **Judge** with the rules below, and write what you found and when you steered
   (the time of each skill edit) in a log next to the reports.
5. **Make the run a baseline** once it is accepted: keep its entry in
   `runs.json`. Its `hours/` are cached, so comparisons keep working after the
   world copy is deleted.

Compare runs only at the same sim hours from the same opening, and only on the
cast they share (`cast` in `runs.json`). Volumes differ between runs, so the
per-character metrics sample a fixed number of lines.

### What fails a check

A change fails if, on the shared cast and against its baseline:

- slop per 100 words goes up for more than two sim hours running;
- who-said-it attribution or distinct voices (Vendi/N) falls by a tenth or more;
- the scene pulls harder than the voice holds (scene pull above voice signal);
- self-repetition or echo goes up by a third;
- actions show up in phone chats (they belong in `speak`), or the turn notes
  turn into narration or speech;
- the brain turns talk about "the user", "in character" or roleplay.

Seeded words (words a prompt's examples use) rising is a warning, not a failure:
the examples in shipped skills are varied on purpose. If one family comes to
dominate, the examples need changing.

## Tools

`drift/` holds the per-run metrics. The Python needs 3.14 or later
(`compression.zstd`) and numpy:
`python3 -m venv exports/quality/.venv && exports/quality/.venv/bin/pip install -r tools/quality/requirements.txt`

| Tool                                                                                     | What it measures                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `drift/chat-drift.mjs`                                                                   | Slop families per 100 words, self-repetition (5-grams), line length, and cosine to the opening lines and to the card. Per character and per sim hour. Node, tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `drift/persona_metrics.py`                                                               | One sim window. **Who-said-it**: leave-one-out speaker attribution on line embeddings, top-1 at a fixed 20 speakers. **Distinct voices**: Vendi of character centroids ÷ N, line Vendi and effective rank at 400 lines. **Self-diversity**: Vendi of a character's own 12 lines. **Voice signal vs scene pull**: same speaker in another chat, against another speaker in the same chat, both minus a baseline. **Card fidelity**: the rank of their own card's voice lines. **Echo** of a partner's 4-grams and **contagion** of 5-grams across the cast. **Register** per 100 words: hostile, agree, apology, shouting, and the words the prompts seed. |
| `drift/tx_metrics.py`                                                                    | Brain turns from transcripts: tool mix, delay share, bubbles per send, how turns end, and thinking that calls the turn "the user" or talks about roleplay.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `drift/endings.py`                                                                       | How turns end, per run: a note to self, a note that is speech or a gesture, NO_REPLY, or nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `drift/run_metrics.py`                                                                   | Prompt size per section by sim hour, from the Gateway log's `Context <id>:` lines. The end-of-turn notes kept now. Duty-roster adherence for a world with one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `drift/lexical_hours.py`, `emoji_hours.py`, `huddles.py`, `social_day.py`, `journeys.py` | Exploration: vocabulary by hour, emoji habits, who talks with whom, a day's social graph, and one character's day block by block.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `drift/hours.py`, `compare.py`, `watch.py`                                               | Per-sim-hour caching, the comparison table, and one watch check.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `drift/embed.mjs`                                                                        | Embeds lines with the world's own embedding key into a cache (`exports/quality/vectors.sqlite`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Each script's docstring has its usage. Times passed to them need a `Z`: a bare
time is read as local.

`capture/` holds the inputs for everything else:

- `llm-capture.mjs` logs every model request the Gateway sends, exactly as sent:
  `NODE_OPTIONS="--import ./tools/quality/capture/llm-capture.mjs" npm run dev`.
- `export-chats.mjs` exports a world's chats as text and JSONL for reading.
- The plugin's recorder (`apps/kazusa/plugins/kazusa/src/recorder/`) keeps what
  a run needs for measuring it later: `KAZUSA_RECORD=1 npm run dev`. It writes
  under `.state/recorder/` (or `KAZUSA_RECORD_DIR`) and changes nothing a
  character sees. OpenClaw's own trace keeps only the newest 10 MB per
  character, and none in the Docker image unless started with
  `-e OPENCLAW_TRAJECTORY=1`, so turn this on before a run you will measure.
  - `prompts/<day>.jsonl.gz`: every model input of every run (system prompt,
    history, prompt, tools, the turn's stimuli), with its sim time and purpose.
    Each distinct system prompt is in `prompts/system/<sha256>.txt.gz`.
  - `calls.jsonl`: a line per model call (`call`) and per run with its token
    usage (`run`), each with its purpose (`chat`, `task`, `night`, `idle`), plus
    every Jev decision (`decision`, with the questions asked) and embedding
    request (`embed`). Every line has `simTime` and `wallTime`.
  - `replies.jsonl`: for each send, its message ids, the lines in that chat that
    woke or steered the turn (`replyTo`), and the latest line by someone else
    they had read (`lastRead`).
  - `memory.jsonl` and `memory/<sha256>.md.gz`: every version of every
    `MEMORY.md`, personal wiki page and World Wiki page, from start-up on,
    nightly pruning included. Kazusa's own writes (memory tools, nightly
    pruning, the Wiki editor) are kept as written; a change by anything else is
    read 300 ms after it settles, so two such writes closer than that keep only
    the last.

`labs/` replay one part of the simulation offline, from real captured prompts:

- `state-lab/` checks whether states (mood, regard) move the right way over
  days, and whether a state changes what a character does. See its README.
- `night-replay/` replays real nights with `reflect` and `remember` applied by
  the plugin's own write functions to the pages as they were. Use it to try
  night wording before it ships. `extract.py` cuts the nights out of a world,
  and `replay.mts` runs them, with variants of the tool and result texts.

## Judging

Numbers find where to look; reading lines decides. When a metric moves:

- Read 20 to 40 lines of the characters it moved for, beside the same
  characters' lines in the baseline.
- For a judgement that needs a judge (fun, caricature, caving in a
  disagreement), use fresh blind judges that see only shuffled snippets from
  both runs. Calibrate them on a small hand-labelled set first: an uncalibrated
  judge flags too much.
- Keyword lists swing ±10 points on a few hundred lines, and two lists can
  disagree. Trust per-character comparisons over the cast average, because some
  characters' canon is legitimately high on a register.

## Traps

- **Confounds.** A run that changed prompts, cards and cast together can't blame
  any one of them. Change one at a time, or say which.
- **Live edits.** Skill edits reach a running Gateway within a second. Log the
  time of every steer.
- **Sexual content.** Never send it to a judge or an outside model. Filter it
  out of snippets first. Embeddings go only to the provider the world's memory
  already uses.
- **Model-specific word lists.** The slop families are the tics found on
  DeepSeek V4.1 Flash (lamps, clocks, clerks, ledgers, counting, detective
  diction). A new model has its own tics: find them by reading, then add a
  family.
- **Prompt-specific word lists.** The seeded-word lists (`EXAMPLES`,
  `prompt_v4`, `prompt_v5` in `persona_metrics.py`) follow the prompts. Update
  them when the prompt's examples change.
