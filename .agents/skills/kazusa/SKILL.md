---
name: kazusa
description:
  Master architectural guide for developing the Kazusa multi-agent society
  simulation framework on top of OpenClaw (`@openrp-ai/kazusa` and
  `@kazusa/plugin`). Always trigger this skill whenever designing, building,
  modifying, debugging, or testing anything in Kazusa—including the unified
  `@kazusa/plugin` (`src/clock`, `src/taskman`, `src/desires`,
  `src/context-engine`, `src/perception`), stimulus admission and routing,
  `agent:ID:brain` steer routing, `start_task`/`delay_task` leases, `clock_*`
  tools and Gateway RPCs, the 3-Tier `assemble()` retrieval pipeline, World Wiki
  (`shared/wiki/`) vs. Personal Wiki (`workspaces/ID/wiki/`) schemas, desire
  states and task effects, or OpenClaw session and cron integrations, even if
  the user only mentions a single module, tool, or character file.
---

# Kazusa

Kazusa simulates persistent characters on OpenClaw. Apply this skill to Kazusa
architecture, runtime operations, debugging and tests. Read only the subsystem
references needed for the task. Keep maintained engineering guidance here and
under `references/`, not in an application `docs/` folder.

## Design method: simulation → player → prompt

Work in this order before changing code or instructions:

1. **Simulation:** what would a person notice, remember, forget or choose?
   Separate deterministic time/state from character judgment. A missing fact in
   a prompt is not evidence of deliberate forgetting or refusal.
2. **Player:** what behavior is meaningful to discover, and where does the
   player see it? Keep fallibility grounded in character and situation.
3. **Prompt:** inspect exactly what this character receives now. Keep relevant
   world knowledge, personal beliefs and ongoing concerns available together;
   use concise in-world wording and preserve a stable prefix for caching.

**What a turn reads is short and sounds like a person.** Every line of
scaffolding a character reads, it writes back in kind: a time on every chat line
made clerks of them, guidance on every busy turn made them linger, and `·` or
`—` notation turned up in their speech. Give the moment, what bears on it, and
their own card's voice last (`voice-anchor`); leave out what the tools and the
system prompt already say. No em dashes or centre dots in anything they read.
Measure a change to what they read with `tools/quality` before and after.

Words a character reads belong in shared/world/character skills, not code. Use
`skill-text.ts` sections for tools, results and deliveries. A section never goes
inside another: placeholders hold data only (a name, a time, what someone
wrote), and code puts sections one after another. A character's skills override
the world's, which override Kazusa defaults; watchers and `refresh_skills`
invalidate cached bodies. World procedures belong in known concepts and
locations when appropriate, rather than every character's global instructions.
Knowledge eligibility does not guarantee retrieval.

## Architectural invariants

- **One consciousness:** all admitted character work targets `agent:<id>:brain`.
  Chat/task sessions are passive ledgers, not other brains. Perception owns
  admission; Taskman owns activity leases and wakes; OpenClaw owns execution and
  canonical transcript persistence.
- **Native contracts:** inspect installed SDK declarations and effective config.
  Perception currently calls the Jev provider directly using the Decision Model
  contract, then hands brains to the public channel reply dispatcher with native
  adoption lifecycle. Do not introduce private-controller or compatibility
  facades, legacy queue calls, or raw transcript writes.
- **Tool-grounded facts:** prose never moves anyone, creates a task or delivers
  speech. Model judgment chooses actions; deterministic tools apply them.
- **Knowledge boundaries:** world wiki is objective canon; personal wiki is the
  character's beliefs and experiences. Retrieve world facts only at their
  knowledge depth, plus their own notes. Character identity comes from their
  World Wiki page; `MEMORY.md` holds qualitative goals/plans. Never create
  `AGENTS.md` in a character workspace.
- **Concurrent concerns:** retrieve perception, ongoing activity and today's
  plans independently. Fuse knowledge-filtered candidates and associations;
  render full accessible entries within the budget. Do not reinstate graph-only
  summary restrictions or replay past assistant/tool turns as memory. See
  [memory §7.2](references/memory.md#72-retrieval-prefetch).
- **One world per process:** core modules stay inside `@kazusa/plugin`, composed
  by callbacks. Repeated registration/reload must share process-owned state and
  side effects; durable machine state belongs in native retained keyed stores.
  Separate world-owned extension plugins are supported; see
  [worlds](references/worlds.md#world-local-openclaw-plugins).
- **Owned background work:** timers retain their caller's async authority. Use
  the owning instance's background context and detached Gateway work; use native
  service schedulers for extension lifetimes. Never capture request authority at
  module load. Paused simulation must freeze world actions and speech; shutdown
  must release paused waits and drain safely.
- **Speech and attention:** sends serialize per character. Only a `STEER`
  interrupts unsent speech; `QUEUE_NEXT` lets it finish before queued review.
  Jev judges `currentSpeech` (medium, state, said/unsaid), including arrivals in
  the text chat being composed in. Typing indicates composition, not thinking.
  Preserve native sender identity, audience boundaries and delivery custody.
- **Human client:** browser → same-origin Next proxy → authorized plugin routes
  and SSE. Gateway credentials stay server-side. Route policy and feature
  capability are separate. Use the `kazusa-client` skill for human-facing work.

## Working and validation

- Work in the relevant module; preserve dependency direction and unrelated
  workspace edits. Follow the TypeScript skill when editing TypeScript.
- Before changing runtime behavior, read effective configuration, retained state
  and full relevant brain/tool records. Trace the path from admitted stimulus to
  prompt, tool result, durable state and player-visible behavior.
- Distinguish query inputs, ranking, knowledge eligibility, rendered context and
  model choice. Compare context cost with measured ledgers, not diagnostic
  redactions or a larger token ceiling alone.
- Markdown writes use a same-directory temporary file plus atomic rename. Keep
  repeatable migrations/imports with source mappings and clear ownership.
- Run focused tests and root `npm run typecheck`; use targeted lint/format
  checks, since root fix commands rewrite a dirty workspace. After changing
  routes/providers/shared skills or plugin code, reload the appropriate runtime
  before claiming live behavior. Read applicable auth policy before exposing a
  diagnostic: even GET can spend model quota or write state.
- State evidence precisely: local unit/replay checks, native Gateway execution,
  and real Next/browser/desktop proof are different. Do not treat old acceptance
  notes or a provider status check as current live proof.

## Reference map

| Work                                                                                       | Read                                                                                                                |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| SDK lifecycle, setup/provider loading, process ownership, storage layout and module wiring | [Implementation guide](references/implementation.md), then the relevant subsystem section                           |
| Context assembly, native ledger reads, compaction ownership, budgets and caching           | [Context engine](references/context_engine.md)                                                                      |
| Knowledge depth, concurrent retrieval, memory tools, sleep and measured budget evidence    | [Memory](references/memory.md)                                                                                      |
| Markdown/frontmatter and wiki schemas                                                      | [File schemas](references/file_schemas.md)                                                                          |
| Stimulus routing, adoption, coalescing, busy brains and recovery                           | [Perception](references/perception.md)                                                                              |
| Send/delivery identity, passive chat projections, typing, stickers and media               | [Messaging](references/messaging.md), [client wire contract](references/client.md)                                  |
| Spoken floor and interruptions; forming/leaving in-person conversations                    | [Floor](references/floor.md), [conversations](references/conversations.md)                                          |
| Map, travel, presence, place knowledge and arrival context                                 | [Location](references/location.md)                                                                                  |
| Clock/desire math and task horizons                                                        | [Mathematics](references/mathematics.md), [runtime module contracts](references/implementation.md#module-contracts) |
| Characters' voices: speech.cpp worker, profiles, who hears lines                           | [Voices](references/voices.md)                                                                                      |
| A world's art and voices from a game or wiki: the files, the world's own `tools/`, lessons | [Importing](references/importing.md)                                                                                |
| Stats, mood, outfit and character/pair/world state                                         | [States](references/status.md)                                                                                      |
| Template manifests/plugins, setup, updates, saves, publishing and migrations               | [Worlds](references/worlds.md)                                                                                      |
| World registries: their protocol, and what a published world may have                      | [Registry](references/registry.md)                                                                                  |
| Browser auth, roles, server modes, Cloud boundary and recorded acceptance                  | [Auth](references/auth.md)                                                                                          |
| Measuring chat quality: slop, drift, voice, turn endings, replays                          | [`tools/quality/README.md`](../../../tools/quality/README.md)                                                       |
| OpenClaw primitive mapping                                                                 | [Primitives](references/primitives_mapping.md)                                                                      |

Read the implementation guide only for the relevant module/operating detail; it
is not an additional mandatory read for every Kazusa task. For creating
characters, lore or places, also use `world-building`; for a whole world use
`world-project`. Do not add setting-specific behavior to the framework.
