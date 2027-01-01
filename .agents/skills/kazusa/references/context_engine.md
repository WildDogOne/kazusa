# Character Context Engine

Perception is a separate in-process attention gate using the Decision Model API,
not a second generative session or a context-engine profile. Its steering
transport still needs a supported host entry point. See
[Perception](perception.md).

Implemented in `plugins/kazusa/src/context-engine/`, registered through native
`api.registerContextEngine("kazusa", ...)`, selected by
`plugins.slots.contextEngine: "kazusa"`. It assembles context; it does not route
stimuli or own brain admission. See [Perception](perception.md).

## Roleplay-first world brains (current)

A turn carries a small dialogue layer, described below. A character looks up
older dialogue with `recall` ([chat search](messaging.md#chat-search)), and
earlier episodes come to mind by themselves inside On your mind
([prefetch](memory.md#72-retrieval-prefetch)).

World-character brain turns with a wiki card return a complete
`AssembleResult.systemPrompt`. NakedClaw advertises `owned-system-prompt` and
preserves it at the native model boundary: no host system boilerplate, late
model identity, generic inbound metadata or automatic timezone stamps. The old
`host-prompt.ts` regex handler is removed. A brain turn without a card, which
only an agent with no wiki page has, keeps the host's prompt. The host budgets
for its own prompt before assembly, and Kazusa charges the replacement text once
when packing.

The system text contains the stable `roleplay-conventions` skill and the full
authored character wiki page. For the console it is the page of who it wears (or
`kazusa-deliveries#console-nobody`, with no roleplay skill), then
`#console-wearing` and `#console`. The worn character's own brain gets
`#console-face` after their page. The first context message contains the full
authored `MEMORY.md`, including its dated plans. Only wiki-link markup is
replaced with resolved page names. Frontmatter, private sections, and custom
authored text stay in place. Character/world skill overrides still take
precedence over base defaults.

After `MEMORY.md`, from slower to faster changing: recent activities (the task
ledger), other chats (an inbox glance), the active chat's tail, the situation,
and what comes to mind, then any transcript summaries and the native
assistant/tool-result exchange. NakedClaw appends the stimulus after them. See
[What a turn sends](#what-a-turn-sends). There is no tool-call digest. Idle,
deadline, chat, sighting, sleep review, look-back, and steer inputs remain
native brain-channel deliveries. The channel allows `NO_REPLY`. Human CLI
requests follow their own reply policy.

Guidance for the moment (`task-lifecycle`) is not assembled here. Perception
writes it into the delivery itself, after what happened, chosen from the
character's activity and company (`guidanceFor`). It inlines the skill body: no
marker is expanded, so chat text cannot select instructions. A steer carries
only guidance its turn was not given yet.

Kazusa freezes the whole scene at the first assembly of a run. This includes the
card, `MEMORY.md`, simulation time, activity, location, presence, desires,
states, inbox, chat tail, recall, and recent activities. The opening context
remains a record of what the character saw when the turn began. Current actions
and new stimuli arrive through native tool receipts and adopted steers. A new
run reads the resulting world state. A smaller continuation budget may trim
older tail lines and activities from the frozen source. Each continuation keeps
the most recent activities start while those records fit.

NakedClaw supplies `assemble.runId` at turn start and omits it on the
tool-result continuation path. That later assembly uses the ID of the run
executing in the brain session, recorded by `model_call_started`. A steer can
register a separate delivery ID while it waits for the host to adopt it into
that same running turn. Picking the latest registered delivery would mistake the
waiting steer for a new run and reread history. Preferring the executing run
preserves its snapshot through the tool loop and any adopted steer.

World brains use the native tool surface and addresses. `speak` says lines aloud
where they are and joins or starts the in-person conversation; `send_message`
only texts, into a chat by its address.

The sections below also describe the shared assembly and the admin prompt path.

## Memory layers and session convention

| Purpose                                   | Session key                           |
| ----------------------------------------- | ------------------------------------- |
| Single execution lane                     | `agent:<owner>:brain`                 |
| Task experiences (monologues in metadata) | `agent:<owner>:tasks`                 |
| Direct conversation                       | `agent:<owner>:chat:direct:<peer-id>` |
| Group conversation                        | `agent:<owner>:chat:group:<group-id>` |

IDs are stable lowercase `[a-z0-9][a-z0-9_-]*`, not display names. Use canonical
keys; do not guess ambiguous legacy `:chat:<id>` keys. Alice and Bob own
separate views of their dialogue; a group's stable ID is shared across its
members' private views. Only record events a character could perceive.

Outgoing chat records use `assistant`, incoming records `user`, including
messages sent by another LLM character. `send_message` owns these writes and
native `__openclaw` sender attribution, derived from the tool caller. See
[the messaging contract](messaging.md) for the exact metadata shape. Perception
and its claiming hook never write chat transcripts.

Every ledger message contains one text block with all readable content and media
summaries, so one native catalog text item equals one experience. All chat
authorship comes exclusively from `__openclaw` metadata projected as
`sender.identity.id`. Self requires that ID to match the owner; native role does
not establish authorship. Missing attribution is `unknown`, including outgoing
items whose metadata OpenClaw 2026.10.5 omits from the catalog. Body prefixes
and direct-chat keys never establish authorship. Task monologues stay in the
ledger's metadata, not its text; no `:thoughts` stream. Chat/task ledgers are
not execution sessions. `sessions_send` to a ledger would start an unwanted run.
Perception targets `:brain` when appropriate; inbound chat notifications enter
through the claiming hook after their producer has persisted the chat. OpenClaw
2026.10.5 ignores `session.mainKey`, so it cannot rename the default `main`
session into `brain`.

- A world-character brain reads identity from its World Wiki card and puts
  curated long-term `MEMORY.md` at the start of turn context. On the native
  bootstrap path, `characters/card.ts` supplies the World Wiki card in place of
  `IDENTITY.md` and drops `SOUL.md` for world characters.
- `memory/`: tool-recalled archive, not another eagerly loaded context stream.
  Native `/new` and `/reset` may load daily notes; we do not override that.
  Shared recall configuration lives under `memory.search`.
- Taskman's `tasks` keyed store: scheduling truth and the source of the pinned
  current-activity view. Inject type, description, start, check-in, and status;
  omit internal IDs. Null explicitly means no activity was chosen. Task history
  still comes from the task ledger.
- The owner's personal wiki: retrieve relevant impressions using the pending
  perception, preserve recorded dates, and inject bounded whole cards as
  subjective recollections. No world-wiki or other-character private retrieval.
- The turn under way (`brainHistory`), and no past brain turns. With `prompt`
  set, `messages` holds only history from before this turn, and the host appends
  the turn itself after what `assemble` returns, on every model call. Without
  it, the turn is cut from `messages` at the last user message.

  Past turns are in the ledgers, which record settled actions; they are never
  replayed. Replaying them cost 66k tokens a call against 13k and doubled sends
  (18 of 24 runs against 3), since the model copies its recent tool calls.

## Time convention

All Kazusa experience/chat **message timestamps are simulation milliseconds**.
Capture `clock.time()` when the event occurs and pass it as the native
`message.timestamp`. Task transitions/delays and `send_message` follow this
contract. Deferring admission must not change an event's occurrence time.

OpenClaw session `updatedAt`, transcript envelope creation time, and cron `at`
schedules remain wall-clock. Do not replace `Date.now()` globally or alter host
bookkeeping. Read the inner message timestamp, not the envelope timestamp. There
is no reliable conversion of old wall-clock messages using today's clock speed:
pauses, speed changes, and advances destroy that assumption. Existing
untimestamped records are omitted; old wall-clock records are not migrated or
silently retimed. A real migration requires historical clock mapping.

Native brain-run transcript timestamps remain operational host data; the
simulation timestamp contract applies to the character's experience/chat
ledgers, not a global rewrite of every OpenClaw-generated message.

At assembly, capture one simulation instant. Activities (the task ledger) are
those from `ledgerCutoff(now, 16, 4)` on: 16 sim hours back, floored to a 4-hour
grid, so they reach 16 to 20 hours back and their start moves once a step. The
active chat's tail is described below (step 3). Both are fixed (`DIALOGUE` in
`config.ts`), not settings. Pausing the world freezes these windows; an explicit
clock advance moves them. Gateway downtime does not advance the saved simulation
clock.

Times are shown the way a chat app shows them, not on every line: a chat's
records carry `HH:mm` on its first line, on a new day (under a
`# ddd YYYY-MM-DD` heading) and after 15 quiet minutes
(`DIALOGUE.recordGapMinutes`), and the inbox says how long ago (`just now`,
`12 min ago`, `3 h ago`, `yesterday`). Tool results give an end as a clock time
(`Until about 16:14`), with the day only when it isn't today, and no minute
counts. The current activity reads `Since 11:02, until about 11:30`. Timed on
every line, the prompt read like a log, and characters answered in a clerk's
voice ("noted, seven-eleven", "eleven-oh-two on the clock") on the 2026-12-01
run.

A task can outlive the window or lose its ledger start to budget selection. The
pinned current-activity view independently preserves the current commitment. Its
check-in is a cue to reassess progress, not evidence of completion. A later
successful task-tool result supersedes the snapshot.

## Selection and token budgets

What each setting does and where it is stored: [Settings](#settings).

1. Parse the native assembly `params.sessionKey` for the owner and `:brain`
   suffix. This is the authoritative identity, including tool continuations. Do
   not consult `runtimeContext.sessionTarget` or its store path: the harness may
   omit it. Resolve the owner's store/workspace through native config helpers;
   other sessions receive no private ledger injection.
2. Read only that owner's task ledger, for recent activities. Read native
   `readSessionTranscriptCatalogPage` pages (`limit: 200`, the host's page
   maximum) newest-first; there is no total history count cap. Follow opaque
   cursors, including across empty pages containing only omitted activity. Stop
   when a dated entry is older than the cutoff. This requires writers to append
   in nondecreasing simulation-time order. Skip undated/invalid timestamps and
   future items; reverse into append order so equal-time records remain ordered.
   Keep visible text, including authored monologues; exclude tool internals,
   hidden reasoning, and `NO_REPLY`.
3. Read chats from Messaging's canonical store, not the catalog: it has stable
   ids, sequence, sender identity and read receipts. The tail covers the chats
   the turn was handed (`Perception.runInput`) and the huddle the character is
   in, then every other chat of theirs with a line in the last hour and every
   huddle they said or heard a line in within it, over or not
   (`Messaging.talkedInPerson`: a huddle that has ended is no chat of theirs any
   more, and what they said a minute ago is still what just happened). It holds
   what the character said and read there (`Messaging.recentLines`, `tailOf`):
   the open chunk, which no index holds yet; the conversation's last 2 closed
   chunks (`tailStart`), which carry a slow conversation; and its lines from the
   last 10 sim minutes, which carry a fast one. Face to face the walk back stops
   at a silence, which began a new conversation; in a text chat it doesn't, as a
   phone shows the history. Unread lines and the stimuli the turn carries are
   left out, by key. Quiet chunks are closed by the turn's sim time first. The
   inbox (`Messaging.inbox`) lists their other chats.
4. Budget the owned prompt for card-backed characters or the native memory
   addition for host-composed runs, then `MEMORY.md`, the situation, what comes
   to mind, the inbox and the turn under way. Simulation time leads the
   situation message. Fail clearly if the system prompt, memory and situation do
   not fit; do not silently clip instructions. Host handling of assembly errors
   remains native.
5. Each line has one home: every line before the tail is in a closed chunk and
   comes back only by relevance, as an earlier episode in On your mind (by its
   words or vector, through a wiki page the turn names, or with its neighbour)
   or through `recall`, both of which leave out the tail's lines.
6. The tail gets 2,000 tokens of its own (`DIALOGUE.tailTokens`), less the
   stimulus's, newest first. It keeps a contiguous newest run of whole lines; an
   oversized stimulus leaves no tail but still arrives whole.
7. Activities take what is left: whole records only, an oversized one skipped
   rather than cut. When they outgrow their room they are cut back to 75% of it
   and keep that start (`recordsFrom`) while they fit, so the provider's cache
   holds.

The engine calls OpenClaw's public `agent-core.estimateTokens` directly. It is a
character-weighted heuristic (including non-Latin text), not a downloaded
model-specific tokenizer. The installed 2026.10.5 runtime omits declarations for
this public export and the transcript runtime; narrowly scoped `.d.ts` shims
describe only the used surfaces and should go when upstream fixes them. Do not
import hashed internal bundles or copy their estimation algorithm.

The host's `tokenBudget` supplies the authoritative assembly budget and performs
final request admission, factoring in model context windows, completion
reserves, prompt overhead, and provider usage. Keep native
`agents.defaults.contextTokens`, `bootstrapMaxChars`, and
`bootstrapTotalMaxChars` for their respective limits. Kazusa caps a turn at
`maxContextTokens` ([Settings](#settings)) and partitions what is left of the
host's `tokenBudget` across mandatory system additions and the current activity,
what comes to mind, the inbox, the chat tail and recent activities. The first
build of each run logs each part's estimated tokens
(`Context <id>: system=… memory=… activities=… inbox=… tail=… situation=… mind=… turn=… total=…`).
New tool results can grow the active turn after initial assembly; this is not a
hard per-request token guarantee.

## Settings

Every time a character thinks, Kazusa sends their model one request: who they
are, how they behave, where they are and what's on their mind, what happened to
them lately, and what just reached them. That request is their **context**. This
section explains what fills it and what the settings in **Settings → Context**
(and each character's **Memory and context** section) change.

### What a turn sends

In order, from what never changes to what changes every turn:

1. **Who they are**: their World Wiki page and stable roleplay conventions.
2. **What they carry forward**: full authored `MEMORY.md` and dated plans.
3. **What they did lately**: their activities of the last 16 to 20 hours
   (starts, check-ins, what they saw and thought), oldest first.
4. **Their other chats**: one line each, newest first, at most 8: who is in it,
   who spoke last and when, and the start of that line if they have read it
   (otherwise how many are unread), marked when someone awaits their reply. A
   chat stays listed for 16 hours after its last message, or 1 hour when they
   sent it.
5. **The conversation so far**: of the chat that woke them, and of the
   conversation they are in face to face, what isn't saved as a closed chunk
   yet, the last two closed chunks before it and the last ten minutes, up to
   2,000 tokens (read lines only, the stimulus left out); earlier lines come
   back by relevance.
6. **The situation**: the time, their activity, where they are, how they feel.
7. **What comes to mind**: what they know about the people, places and things in
   the moment, the people they know, and earlier moments of their chats that
   bear on it.
8. **Who they are, again**: "Now, with everything above in mind, think and act
   as …", with their page's inner voice and its quoted voice lines
   (`kazusa-deliveries#voice-anchor`, about 500 tokens). Read last, it weighs
   most against the verbatim lines above, which pull a character toward what the
   room says and toward the model's own habits. It comes after any summary the
   host left of an earlier part of the turn, and is left out when the turn
   leaves it no room.

   Right after it, `voice-tools` says that they speak, text and act only through
   tool calls, which the roleplay conventions already say. The repeat is on
   purpose: smaller models read that far above and still end some turns on
   speech typed as plain text, which nobody hears.

   A world can pick the language its characters speak (`kazusa.language`). Then
   `language-header` follows the roleplay conventions, and `language-footer`
   ends this message and the nightly text. A model may still slip.

9. **What just happened**, the reason they're thinking now, with the guidance
   for it (choosing an activity, or being interrupted in one; being with someone
   in person).

Anything older, or in a chat not shown, comes back only in part: what bears on
the moment comes to mind by itself (item 7); the rest they remember when they
think back (`recall` searches their chats as well as their wiki), or from what
their nightly sleep wrote into `MEMORY.md` and their wiki.

The order matters for cost. Model providers keep the start of a request they
have just seen and charge much less to read it again, but only up to the first
thing that changed. Kazusa keeps everything that is the same from turn to turn
at the front, so only the new end costs full price.

### The settings

They are grouped as on the page: the size of a turn, what comes to mind, and how
many characters think at once. How much of the last while a turn shows is fixed
(see above).

#### Turn size: maximum context

The upper limit of one turn, everything included (default 64,000 tokens): their
identity files, rules and tools, what comes to mind, their memory, the
situation, and room for the reply. Models often allow far more (some a million
tokens), and a busy character's day can reach 100,000 tokens or more, so this is
what keeps a turn's cost in check. If the model's own limit is smaller, that one
applies.

**Use the model's whole window** removes the limit: a turn may then send
everything the model allows. A character's settings show what their model
allows.

Everything else shares this limit. The parts with their own limits take what
they need first, and recent activities get the rest.

#### What comes to mind

Brought up from their wiki and surroundings each turn, by what is going on:

- **Wiki memories** (default 8000 tokens): how much of what they know about the
  people, places and things in the moment comes to mind (the "On your mind" part
  of a turn), from their own wiki and what the World Wiki says they would know.
  The people and places lists below are counted on their own.
- **People they know** (default 20): the people most in their life, listed so
  they can reach them. "Most in their life" is what they have done together,
  recently and often (talking, texting), so a friend they talk to every day
  stays on the list and someone met once drifts off it.
- **Places** (default 16): their home, then places named in what just happened
  or in their plans, then the places they go to most; and, separately, as many
  of the places around them.

What brings memories up is what they notice: what was just said to them, who is
there, where they are. When an activity ends and nothing else is going on, they
think of what they just did and what they planned for today, so the end of class
brings up the friend they promised to meet. Of what comes up, the people and
places they know best come first.

Nothing is listed twice: someone in front of them, or already in what they
recall, isn't repeated among the people they know, and the same goes for places.
To start an activity somewhere, a character can name a place, or use their own
words for one they know; if the words could mean several, they are asked which.

#### Model requests: thinking at once

How many characters may think at the same time, across the cast (default 16, or
the plugin config's `perception.maxConcurrentBrains`). A thinking character
waits on one chat model request at a time, so this is the most chat model
requests in flight. The quick decision-model checks on whether to respond, and
memory embeddings, are not counted.

When every place is taken, characters wait in line. A waiting character holds
nothing: what reaches them meanwhile joins the one turn they take when their
place opens. A line said to a character who is already thinking steers that turn
and needs no place.

A change applies at once. Raising it lets those waiting start now; lowering it
lets turns already thinking finish, and nobody new starts until fewer than the
new limit are thinking.

#### Model requests: answer players first

On by default (or the plugin config's `perception.answerPlayersFirst`). A
character about to answer a player goes ahead in line: ten minutes ahead when it
was said to them alone, two when others were there. A player is someone playing
a character, in Kazusa or from their linked Discord account. Discord guests
don't count, and neither do texts between characters.

The ten minutes put a one-to-one message next in practice. The head start is
finite, so nobody in line is passed by someone who was written to more than ten
minutes after they got there, however many are playing. It isn't free: when many
characters in a group answer a player, the rest of the cast waits longer. If
they were already in line, they move up. It never stops a turn or goes over the
limit, and it doesn't change whether they choose to answer. Off, everyone goes
in the order they first asked. Switching it applies to whoever joins the line
next; those already in it keep their place.

#### Reply timing

How long an idle character takes to react to what they chose to attend to, in
seconds: a random time between the shortest and longest, with a player in the
conversation in person, with no player there, and texting (there a floor under
the model's own delay). Each character beyond two in the conversation adds
**Per extra character** of that delay, up to **Group slowdown at most** times;
players don't count. With a player there, each recent reply of the character in
that conversation multiplies their next delay by **Per recent reply**, up to
**Tiring at most** times. Defaults are the plugin config's
`perception.reactionDelayMs` (4-12 s, 10-30 s, 15-45 s),
`perception.groupReactionScale` (0.5, 3) and
`perception.conversationFatigue.attended` (1.2, 2). Fatigue among characters
only stays the config's. A change applies from the next reaction; replies
already waiting keep their time.

### World and character settings

The world's settings apply to everyone. Any character can override any of them
but **Thinking at once**, **Answer players first** and **Reply timing**, which
are the world's alone (Customize in their inspector); each override is independent, and **Use
world default** puts it back. Settings are saved in the world's state, not in
OpenClaw's config file, so changing them never restarts anything; the next turn
uses them.

The plugin config in `openclaw.json` can set the starting values the world's
settings fall back to: under `plugins.entries.kazusa.config`, `contextEngine`
(`maxContextTokens`; `shortTermHours` is deprecated, read and ignored), `memory`
(`maxTokens`, `rosterLimit`), `location` (`listLimit`) and `perception`
(`maxConcurrentBrains`, `answerPlayersFirst`, `reactionDelayMs`,
`groupReactionScale`, `conversationFatigue.attended`).

## Skill resolution (SkillLoader)

`roleplay-conventions` belongs to the owned prompt for characters with a wiki
card, including the system agent. It is the only skill the context engine loads.
The guidance skill (`task-lifecycle`) travels in Perception's deliveries (see
above); incoming chat content never chooses instructions. Skills are full
injected bodies, not a hint to read a file.

- **Only Kazusa's own skills**: the loader serves the engine's skills, rubrics
  and wording, nothing else; OpenClaw loads every skill characters can read.
  Each is `<place>/<name>/SKILL.md` in one of three places, the first found
  winning: the character's `<workspace>/skills`, the world's `shared/skills`
  (under the Gateway's cwd), Kazusa's `apps/kazusa/shared/skills` (beside the
  plugin's `rootDir`). No other OpenClaw tier, grouped layout or name
  normalization.
- **Frontmatter Parsing & Stripping**: Skills use standard YAML frontmatter
  delimited by `--- ... ---`. The loader parses frontmatter using the `yaml`
  library and strips it from the injected body so that the LLM receives only
  clean Markdown instructions.
- **Caching**: one process-wide cache of parsed files, shared by every
  registration, cleared by `clearSkillCaches()` when the skills watcher sees a
  change or ARONA runs `refresh_skills`.

## Other chats (the "phone glance")

The inbox message lists the character's chats other than those in the tail and
those whose latest line a recalled excerpt already shows (unless it waits on
their reply; in v4 a third of turns showed that line twice), newest first, at
most 8 (`Messaging.inbox`, `kazusa-deliveries#inbox-row`): address, group title,
the others in it, who spoke last and when, and up to about 50 tokens of that
line. A chat is listed while its last message is under 16 sim hours old, or 1
hour when the character sent it, so a chat they are waiting on doesn't stay on
their mind all day. Only a line they have read shows its words; an unread one
shows how many are unread (`inbox-unread`), so the glance never shows what
Perception has not let through: `IGNORE`d stimuli were never shown and waiting
(`DEFER`, delayed `WAKE`) ones are unread. In a text chat, showing one message
reads everything above it, as opening the chat would.

A row is marked `(unreplied)` when someone spoke after the character's latest
line there and they read it, the newest such message. This is how a character
notices a conversation they read but forgot to answer; those senders also seed
what comes to mind (`unanswered`). Messaging answers from its canonical store,
never catalog attribution (outgoing catalog records can lack sender metadata).

## Chat tail and activities as records

The tail and activities are laid out alike (`ledgerRenderer`): each chat, and
`### tasks`, whole under its address, never interleaved by time, ordered by its
latest record, so the chat being talked in is last. Each group dates its first
line and every new day; a time shows only when the minute changes within the
group. People are their ids (`[bob 12:00]`, `[you]`), never display names; a
guest's name comes beside their id. Tail lines come from Messaging with their
sender; task records need none.

Why grouped: interleaved by time, a busy character's 30k tokens of records
scattered a conversation through a day of every other chat. Live (2026-11-13,
GLM-5.3-flash), characters kept restating demands and plans they had made
minutes earlier in the same conversation.

Stream keys are formatted via `formatSessionHeader(sessionKey)` by stripping
`agent:<id>:` (e.g. `agent:alice:tasks` becomes `tasks`,
`agent:alice:chat:direct:bob` becomes `chat:direct:bob`).

## Tier 3 memory guidance (`buildMemorySystemPromptAddition`)

`buildMemorySystemPromptAddition` from `openclaw/plugin-sdk/core` is included in
`systemPromptAddition`. It does **not** inject raw memory entries. Instead, it
injects procedural tool-use instructions for OpenClaw's native Tier 3 archival
retrieval tools (`memory_search`, `memory_get`). If these tools are not present
in `run.availableTools`, the helper evaluates to `undefined` and costs 0 tokens.

## Multi-media and visual perception architecture

OpenClaw supports native multi-media understanding (`tools.media`) and image
inspection (`view_image`). In Kazusa's multi-agent simulation, multi-media
operates under a **grounded semantic preflight + on-demand inspection** model.
Until it is built, characters are not offered `view_image` (their own deny,
`CHARACTER_DENIED_TOOLS` in `scripts/plugin-startup.mjs`): it cost every turn
about 170 tokens and they are never handed an image.

1. **Context-Engine Informed Preflight**:
   - When an incoming chat or environmental stimulus contains multi-media (e.g.
     an image attachment `[attachment: id=<uuid> type=image/jpeg]`), the media
     understanding processor must receive the full context assembled by the
     Context Engine (current simulation time, participant identities, spatial
     location, and recent conversation thread).
   - Grounding the vision prompt in the agent's situation ensures semantic
     descriptions capture narrative-relevant details (e.g. "A map of Kivotos
     District 7 with a red marker on Abydos High" rather than generic OCR "A map
     with text").
2. **Text-Only Ledger Representation**:
   - The resulting semantic summary is stored directly in the recipient's
     `:chat:*` ledger as an inline block: `[Image: <description>]` along with
     the attachment identifier/file path, preserving any accompanying user text.
   - Raw image bytes/vision tokens are **never** injected into the character's
     `:brain` context during normal turn assembly. This saves ~1,600–2,000
     tokens per image and keeps context assembly within token budgets.
3. **On-Demand Re-Examination via `view_image`**:
   - If an agent or interlocutor later refers back to the image (e.g. "Wait,
     zoom in on that marker" or "Look at the image again!"), the agent's system
     prompt and available tools provide OpenClaw's canonical
     `view_image(path, prompt)` tool.
   - The agent invokes `view_image` with the cached image path and a specific
     query prompt to inspect the high-resolution image on demand, paying vision
     tokens only during active examination turns.

This is not yet implemented and is planned for future work.

## Tier 2 Social Salience and Eager Contact Roster

In addition to Tier 3 session stream tails (`:tasks`, `:chat:direct:*`,
`:chat:group:*`), the target context engine design incorporates Tier 2 social
salience:

1. **Eager Compact Contact Roster (Working Social Cache)**:
   - **Discovery**: Automatically identifies the most recent $K$ unique
     individuals (configurable via `contextEngine.contactRosterLimit`, default
     `20`) with whom the character has sent or received messages across their
     private direct and group ledgers, or had recorded encounters.
   - **Personal Wiki Resolution**: For each identified peer, looks up the
     subjective card at
     `workspaces/<agentId>/wiki/entities/characters/<peerId>.md`.
   - **Extraction**: Reads YAML frontmatter `name`, `peer_id`, `relation_type`,
     and the concise 1-line `summary` (e.g.,
     `"Music student at Oak Hill Dorm and fellow composer."`).
   - **Context Section**: Injects a compact, high-density roster into the
     prompt:
     ```markdown
     ### Known Contacts (Recent)

     - Bob Moreno (@bob, close_friend): Music student at Oak Hill Dorm.
       [chat:direct:bob]
     - Hifumi Ajitani (@hifumi, acquaintance): Trinity library committee member.
       [chat:direct:hifumi]
     - Sensei (@sensei, mentor): SCHALE Advisor who guides students across
       Kivotos. [chat:direct:sensei]
     ```
   - Contacts are characters, Sensei included (played or not); the operator,
     outside the world, is never one.
   - **Economics & Performance**: A 20-contact list costs only ~150 tokens. This
     completely eliminates the double-turn latency penalty of an agent calling
     `list_chats` or `wiki_search` before sending a message, avoids ID
     hallucinations, and stimulates spontaneous in-character outreach.
   - **Strict Epistemic Isolation**: Contacts are resolved exclusively from the
     agent's **Personal Wiki**, never the omniscient World Wiki
     (`shared/wiki/`), guaranteeing agents never leak awareness of strangers
     they have never met.

2. **Active Peer Impressions**:
   - For the active interlocutor in a 1-on-1 direct chat, the context engine
     eagerly injects their full `## Quick Impression` block (emotional
     sentiment, open conversational threads).
   - In group chats or crowded rooms, the engine calculates salience ($S =
     \text{affinity} + \text{familiarity} + \text{recency}$) and injects
     `## Quick Impression` for only the Top-3 members.
   - Full historical entries (`## Interaction Log`) remain lazy and are
     retrieved only on demand via agent wiki tools.

## Compaction and lifecycle

Windowing selects context without modifying stored history. Kazusa owns the
context lifecycle (`ownsCompaction: true`) and no character's turn is ever
summarized; only the console's can be
([below](#a-console-run-that-outgrows-its-window)). World config also keeps
`agents.defaults.compaction.enabled: false` to disable optional host
maintenance. Assembly uses the native token budget and supplies the
authoritative prompt; a long day of activities or a long stimulus may
legitimately produce an expensive request.

OpenClaw can still invoke `compact()` for reply preflight, manual `/compact` or
provider overflow recovery. Return
`{ ok: true, compacted: false, reason: "Nothing to compact: Kazusa selects context during assembly." }`.
The host recognizes "nothing to compact" as a benign skip, allowing preflight to
continue without a summary, transcript rewrite or fabricated token reduction. An
unexplained no-op reason can instead make required preflight fail. A character's
overflow is not repaired by summarizing the brain: fix the assembly or active
turn that exceeded its budget. Raw transcripts and separate task/chat ledgers
remain intact and keep growing on disk. Memory consolidation into `MEMORY.md` is
a separate future workflow, not a compaction side effect we rely on.

### A console run that outgrows its window

The system agent's console works through long jobs, and all of a job is one
turn's own tool calls, which windowing cannot cut. So:

1. **No 64k cap.** Its turns take the whole model window
   (`maxContextTokens: "unlimited"`), whatever the setting says.
2. **Save and continue.** At 80% of the first build's token budget, or 200,000
   tokens if that is less, every tool but speech, `write`, `edit`, `apply_patch`
   and memory is refused with `kazusa-results#context-full`: save the project
   file, call `continue_work`, end the turn (`noteContextUse` in
   `perception/run-limits.ts`). Three builds in a row are told so; then the run
   goes on, so a model that never listens reaches step 3.
3. **Compaction.** On overflow, found by the provider, OpenClaw or our own
   budget check (its error starts with "Context overflow", which OpenClaw looks
   for), the host calls `compact()` with trigger `overflow` or
   `timeout_recovery`. For the console only, that is
   `delegateCompactionToRuntime` with `kazusa-deliveries#console-compaction` as
   extra instructions. OpenClaw then retries in the same run with a prompt that
   only says to go on, so the turn shows what is newer than the run's start: the
   summary and the calls kept after it (`runSince` in `brainHistory`). The next
   run shows none of it.

If too little fits beside the summary (several big reads in one step), OpenClaw
shortens the tool results in the transcript instead, and retries with those.

OpenClaw's own calls for a summary come under `<run>:compaction:<id>`. They
count towards the run they compact (`runCalling`); taken for a new run, that one
would own the brain and the retry would lose its work.

OpenClaw persists native agent transcripts, including each character's private
copies of canonical messages; the canonical messages themselves are in Kazusa's
message database. The context engine creates no additional database or mirror.
`ingest`/`commitTurn` have no side effects. Declare the native current-turn
fence and idempotent advancement contract; the host appends the pending turn
after assembled history. Never persist synthetic memory views back into the
source ledgers.

### A turn's builds

OpenClaw assembles before submitting the stimulus and can assemble again when
the tool exchange grows. For Kazusa's admitted turns it appends the pending
stimulus, tool calls, tool results, and adopted steers after the assembled
context. Kazusa keeps one prepared snapshot per character and reuses it when the
run ID matches. The model window is cached separately per character and model.
Continuations pack the snapshot against their own remaining budget.

Guidance comes with each delivery, not the snapshot. A steer adds only what its
run was not given yet: a task started or delayed by a tool, or a deadline
passing, can bring `task-lifecycle` with it. Within this run, tool results and
new stimuli carry those developments.

If a future evaluation shows that a steer needs extra context, send the relevant
changed items as a delta with the steer bundle. Keep the original snapshot in
place so the model can tell which facts came from the opening scene and which
arrived later.

## Skill expansion and future scope

Use `pluginSkillLoader` for names, not ad-hoc paths in routing code. Behavioral
prose belongs in shared skills. Native tool schemas remain tools, not
`kazusa:tool` prose substitutions. Never expand historical conversation markers.
Perception sends trusted task markers; classifier-generated summary text escapes
marker syntax before joining a trusted wake.

Perception compiles its own Decision Model inputs, including current task and
relevant stimuli. It does not use a second context-engine assembly branch. See
[Perception](perception.md) for admission and configuration.

No incognito feature or external chat adapters. Location, desires, grounded
media, social context, and read-receipt sampling remain future work. Keep
routing and stimulus production outside context assembly.

## SDK references

- [Context-engine contract](https://docs.openclaw.ai/concepts/context-engine)
- [Compaction configuration and recovery](https://docs.openclaw.ai/concepts/compaction)
- [Native memory layers](https://docs.openclaw.ai/concepts/memory)
- [Session runtime](https://docs.openclaw.ai/plugins/sdk-runtime/agent)
- [Media overview](https://docs.openclaw.ai/tools/media-overview)
- [Media understanding](https://docs.openclaw.ai/nodes/media-understanding)
- [Chat History RPC](https://docs.openclaw.ai/gateway/protocol/rpc-session-control)
