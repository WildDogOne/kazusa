# Turn replay

Sends recorded brain turns to the world's model again, with one thing changed,
and keeps every tool call the model makes. Minutes and cents per question,
instead of a run.

A recorded turn is what the recorder (`KAZUSA_RECORD=1`) kept of a brain run's
first model call: system prompt, context messages, the stimulus and the tools,
in `.state/recorder/prompts/`. The runner sends it with the world's model and
reasoning effort (`replay.py`'s defaults, or `REPLAY_MODEL` and `REPLAY_EFFORT`)
and the provider's default temperature, answers each tool call with the
simulator, and asks again until the model stops calling tools or `--steps` model
calls are spent. Nothing reaches a world.

## Files

- `replay.py`: the runner. `--samples N` per turn, resumable (it skips rows
  already in the output), `--dry-run` shows sizes and one stimulus.
- `sim.py`: the tool simulator. Results are worded by the `kazusa-results` and
  `sleep-consolidation` skills of a repo (a variant's `REPO`, else `--repo`), so
  a skill change is tested by pointing at the worktree that has it. It keeps a
  sim clock per run (each spoken bubble advances it by a fixed step in `sim.py`,
  a rough stand-in for pacing), the activity chosen, whether they set off
  walking, and whether they sleep. Places and walking times come from the
  situation message.
- `variants/`: what changes. `main.py` is main at 55715e54 (the 2-minute gap,
  v6's texts); `pr2.py` is one choice a run with its texts.
- `sets.py`: builds sets from the v6 recorder. `chain` is 300 activity-choosing
  turns: 150 check-ins, 90 arrivals and 60 bedtime check-ins (20:00 to 02:00),
  spread over characters, each tagged with whether v6 chose again in that run.
- `score_chain.py`: per variant and kind, the share that chose, chose again
  after a success, refusals per 100 turns, speech refused as on the way, model
  calls, and runs that hit the step cap.
- `provider-key.mjs`: prints the Venice key from a world's auth profiles for the
  runner (`--key-world`); never printed or written by the runner.

## Run

```bash
R=tools/quality/labs/turn-replay
python3 $R/replay.py $R/sets/chain.jsonl out/main.jsonl --variant $R/variants/main.py --samples 2 --key-world <a lab world>
python3 $R/replay.py $R/sets/chain.jsonl out/pr2.jsonl --variant $R/variants/pr2.py --samples 2 --key-world <a lab world>
python3 $R/score_chain.py out/main.jsonl out/pr2.jsonl
```

`--key-world` must be a lab copy, never the live world: the key script opens
that world's state database.

Recorded bedtime turns, `score_sleep.py` and the simulator's `reflect` are from
before stories (memory.md §7.8), when a character went over the day in the turn
that goes to bed. The skills are read from this checkout, so replay those turns
in one from before stories.

## Limits

- The recorder kept rendered text, so a change to how context is built is
  emulated on the text; only a live window confirms it.
- Only a run's first call was recorded. What happens later in a run comes from
  the simulator, which knows nothing of other characters: nobody answers, nobody
  arrives, no news reaches the run.
- A variant writes its own `tool_result` for anything the simulator doesn't
  model.

## Variant interface

A variant is a Python file that may define `system(text)`, `tools(list)`,
`messages(list, row)`, `prompt(text, row)`, `tool_result(name, args, state)`
(return `None` to fall back to the simulator), `RULE` (`"gap"` or `"turn"`) and
`REPO`.
