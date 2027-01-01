# Runtime implementation guide

Load only the section needed for the task. Subsystem references own their
contracts; this guide holds composition, setup, SDK integration and operating
detail. Retrieval selection is defined in
[memory §7.2](memory.md#72-retrieval-prefetch); auth status is in
[auth](auth.md#implementation-status-and-acceptance).

- [Storage and setup](#state-storage-and-setup)
- [Module contracts](#module-contracts): clock, tasks, context, Perception,
  desires, locations, stage, scene, states and player control.
- [Engineering and runtime operation](#engineering-and-runtime-operation):
  migrations, lifecycle ownership, skills, provider loading and validation.

## State storage and setup

High-frequency machine state is strictly separated from qualitative Markdown
files so `<workspace>/MEMORY.md` never suffers from mechanical diff churn or
file-parsing overhead.

| State Category                        | Canonical Storage Location                                                                                 | Purpose & Mutation Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| :------------------------------------ | :--------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Machine Working State**             | `api.runtime.state.openKeyedStore` (`"clock"`, `"tasks"`, `"desires"`, `"stats"`, `"location"`, `"inbox"`) | Virtual clock state/speed, active task leases, desire anchors, positions and trips (one record per character or player), and Perception's inbox/custody state, one per character (key `<agentId>`). Attention decisions are in Kazusa's own `<stateDir>/kazusa/decisions.sqlite`, uncapped. Each store belongs to one module: tasks to Taskman, stimuli and attention to Perception. Never store in Markdown.                                                                                 |
| **Cognitive Brain Queue**             | OpenClaw Session `agent:<id>:brain`                                                                        | Single-threaded execution; Perception gates explicitly submitted stimuli before wake/steer.                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Chat Membership & Canonical Store** | `api.runtime.state.openKeyedStore` (`"chats"`); Kazusa's own `kazusa/messages.sqlite`                      | Group chat memberships and titles (keyed store), and canonical messages with frozen audiences (Kazusa's database, indexed by who received what). Serves human chat queries and cursor pagination via Gateway HTTP endpoints (`/kazusa/messages`, `/kazusa/chats`, `/kazusa/send`). Session-orchestration tools are denied (`tools.deny: ["group:sessions", "message"]`).                                                                                                                      |
| **Stream Ledgers**                    | OpenClaw Sessions `agent:<id>:tasks`, `agent:<id>:chat:direct:*`, `agent:<id>:chat:group:*`                | Append-only chronological transcripts of settled/started tasks, thoughts, and chats. Maintained for AI agents to feed the 3-Tier Context Engine. Egress tools (`send_message`, `start_task`) project copies to agent ledgers. Peers are characters; the only `user:` peer is the operator, in the system agent's console (§3.10). `before_dispatch` claims messages (`{ handled: true }`) to prevent raw auto-replies and forwards stimuli to Perception without performing duplicate writes. |
| **Agent Identity & Memory**           | `shared/wiki/characters/<id>.md`, `workspaces/<id>/MEMORY.md` + `wiki/`                                    | Who they are is their World Wiki page, read whole at the start of their turns (an `agent:bootstrap` hook, `characters/card.ts`); only the system agent keeps `IDENTITY.md`/`SOUL.md`; `MEMORY.md` holds who they are lately, plans and what they learned about themselves; their wiki the rest (memory.md). **Strict Invariant**: Never place `AGENTS.md` in character workspaces; behavior is injected purely via Skills.                                                                    |
| **Objective Canon**                   | `shared/wiki/`                                                                                             | Ground-truth places, character roster (the person at the keyboard plays one of them, or none: §3.10), world rules, and compiled global reports.                                                                                                                                                                                                                                                                                                                                               |
| **Subjective Beliefs**                | `workspaces/<id>/wiki/`                                                                                    | Agent-specific impressions of peers/places, personal theories, syntheses, and contradiction reports. Relationships live only here, one page per person, never in `IDENTITY.md` or `SOUL.md`.                                                                                                                                                                                                                                                                                                  |

### Directory Map (`apps/kazusa/`)

```text
apps/kazusa/
├── package.json                        # @openrp-ai/kazusa
├── plugins/kazusa/                     # @kazusa/plugin — unified zero-build TypeScript plugin
│   ├── openclaw.plugin.json
│   ├── package.json                    # "openclaw": { "extensions": ["./src/index.ts"] }
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts                    # Composes Clock, Taskman, Desires, Location, ContextEngine, Perception
│       ├── ledger.ts                   # appendLedgerEntry: strict appends to the :tasks ledger
│       ├── realtime.ts                 # Process-shared SSE broadcaster + journal seq
│       ├── timeline/                   # GET /kazusa/timeline from ledger metadata
│       ├── clock/                      # Formula clock, "clock" store, clock_* tools & RPCs
│       ├── taskman/                    # "tasks" leases, :tasks ledger, wake timer, tools
│       ├── desires/                    # "desires" anchors, task `afterwards`, desires.* RPCs, GET /kazusa/desires
│       ├── stats/                      # States: shared/stats.json, "stats" store, task `changes`, change_state, sleep review, outfit, GET /kazusa/stats
│       ├── location/                   # World map, "location" store, task `where`, location.* RPCs, GET /kazusa/places|locations
│       ├── context-engine/             # Brain context, skill resolution, assemble()
│       ├── decisions/                  # `kazusa/jev`: the picked decision model, and which each provider has
│       ├── perception/                 # Text ingress, retained inbox, bounded attention admission
│       ├── stickers/                   # Per-character sticker sets, GET /kazusa/sticker
│       ├── scene/                      # Scene art: portraits, backdrop sets, scene.times, GET /kazusa/portraits|portrait|backdrop
│       ├── bridges/                    # Group and direct chats linked to Discord channels (references/messaging.md, Guests and linked channels)
│       └── messaging/                  # Chat discovery/management, attributed ledgers, retained delivery
├── shared/skills/<skill_name>/SKILL.md # Default behavioral workflows; a world's own shared/skills wins
├── worlds/                             # Read-only templates: base.json, <id>/{package.json,shared,workspaces}
└── world/                              # Git-ignored live world copied by the setup guide; the Gateway's cwd
    ├── openclaw.json                   # Written last by the guide; its existence means setup is done
    ├── shared/backdrops/<set>/         # <[state-]time>.webp + backdrops.json, named by places' `backdrop`
    ├── shared/wiki/                    # WORLD WIKI (objective truth)
    │   ├── INDEX.md                    # Front page for humans and the system agent; not a page
    │   ├── characters/<id>.md          # The cast: one page each, who they are
    │   └── concepts/<id>.md            # Lore, groups (`group: true`), places (`place_id`)
    ├── workspaces/<agent_id>/          # Per-agent workspace
    │   ├── MEMORY.md   (who they are: shared/wiki/characters/<id>.md)
    │   ├── stickers/                   # <[outfit-]mood>.webp + stickers.json (references/messaging.md)
    │   ├── portraits/                  # Whole figures under the stickers' names + portraits.json
    │   └── wiki/                       # PERSONAL WIKI (subjective beliefs)
    │       ├── characters/<id>.md, concepts/<id>.md
    │       ├── concepts/<id>.md | syntheses/ | reports/
    └── .state/                         # SQLite backing for keyed stores; .env holds the Gateway token

```

### Worlds, Setup and Providers

- **Worlds and the live world**: each world is its own repository. Kazusa comes
  with the empty `starter` alone; `apps/kazusa/world-sources.json` names the
  registries whose first worlds setup lists, and can list repositories too,
  which it peeks at by `package.json`. It clones only the one picked;
  `apps/kazusa/base.json` is the config every world shares. A world's
  `package.json` is npm's (`name` a lasting slug, `displayName`, semver
  `version` raised with each release, `author`, `homepage`, `repository`,
  `private: true`) with Kazusa's under `kazusa`: `title` (the setup guide's
  label, else `displayName`), `systemAgent`, `defaultGroup`,
  `defaultUserCharacter` (who the setup guide picks for the person to play;
  saved as `config.user.defaultCharacter`, played on the world's first start),
  `renames`, and `config` (merged into the plugin's config at setup; it must
  name the operator, `config.user`, which has no default). Schema:
  `WorldPackageSchema` in `@kazusa/client`; the plugin reads it in
  `src/world/package.ts` (the credit on `GET /kazusa/world`). Field rules:
  [worlds](worlds.md). The setup guide (`apps/web/lib/setup/setup.ts`) clones
  the picked world's newest release into the git-ignored `world/`
  (`scripts/world.mjs clone`, over `src/world/repo.ts`; git shipped in `git/`),
  which is the Gateway's cwd, so playing never touches the Kazusa repo. A
  repository listed there that was picked and then swapped waits in the
  git-ignored `library/<id>/`. Before 0.12 Kazusa listed Kivotos and fetched it
  there ahead of the pick, so older installs may still have it. **Nothing from
  an older Kazusa is migrated**: a set-up world that isn't a clone never starts,
  and the frontend offers Start a new world, which moves it to `old-worlds/`
  (worlds §3). A new world, or a change to one, goes in its own repository;
  worlds hold no SQLite.
- **Canon, play, checkpoints, saves and updates** (design agreed 2026-11-05,
  repositories, saves and updates redesigned 2026-11-14; worlds as clones and
  updates built for `main`, the rest not: [worlds](worlds.md) §2, §4, status in
  §4.10). Creators make worlds, playtest, cut checkpoints (chapter starts) and
  release; players pick a start, play, and take updates. Truth is timeless canon
  (from the beginning, `main`), story canon (from a checkpoint on) or play (one
  playthrough), using memory's retcon/event rules. Everything pushed is text;
  SQLite never leaves the machine. **A world is a plain git clone, and git's own
  pieces do the work**: the remote has `main`, releases as annotated version
  tags on it (notes in the tag's message), and `checkpoint/<id>` branches the
  creator rebases onto each release. Setup `git clone`s the newest release;
  `play` points at the creator's commit the world stands on and **the game is
  the uncommitted changes on top**, so an update's base is simply `HEAD`.
  Checking is `ls-remote` (a newer tag than `git describe`; the size alone from
  GitHub's API, display only), the download a `git fetch` of that tag once the
  player says so, with git's own progress as the bar, and the update
  (`world_update`, the system agent) is `git pull --rebase --autostash` in
  effect, with the page-by-page merge doing the pop: merge the release in with
  `HEAD` as base, move `play` to the release last, resolve, finish. Its only
  undo is the player's before-update save. No snapshot, cache, lock or progress
  files of our own. The clone tracks only the creator's files; `openclaw.json`
  and `.state/` are ignored locally. Saves (built, `src/world/saves.ts`): a
  commit on `refs/saves/*` whose parent is `HEAD`, holding the world folders
  plus `openclaw.json` and the databases (added explicitly), made with the
  Gateway stopped by `scripts/dev.mjs`, which owns it; loading puts the files
  and databases back, moves `play` to the save's release and keeps this
  machine's keys and settings. Autosave slots: the last clean stop
  (`refs/saves/autosave`) and before an update (`refs/saves/before-update`, when
  the player asks). See worlds.md §4.6.
- **World update merge rules** (`src/world-update/`: `tree.ts`, `plan.ts`,
  `merge.ts`, `apply.ts`): pages merge three-way per part (each frontmatter key,
  the lead, each `##` section, in the creator's order with a part only play has
  kept after the one it follows): a side's unchanged part yields to the other's
  change; `## Notes` and `## History` union by line; a character's own fields
  win on her pages, and a card's `name` follows the world; `map` follows the
  user's `layout` choice where both moved it; both-changed parts keep the live
  side and are reported. A card for a place gone everywhere is dropped if it
  holds nothing the character wrote, otherwise orphaned for the system agent to
  re-home. `kazusa.renames` in the creator's `package.json` carry place and
  concept ids, with every card and position. `apply` needs a paused clock;
  `finish` refuses a map that doesn't load and re-places characters stranded on
  a missing place (or everyone, with `rehome: all`). A rename reaches every page
  that names the place, those the merge otherwise leaves alone included (a home,
  a parent, a link in a memory), and `apply` announces renames to the map
  watcher (`LocationService.expectRenames`) so whoever stands there follows the
  place rather than being moved off it. `openclaw.json` is never touched: new
  characters are reported for registering. Every `apply` and `finish` sends SSE
  `world`, so clients refetch the world's version.
- **Repo search and the repository boundary** (`src/repo-search/`): the system
  agent's `grep` searches text files line by line for a regular expression
  (literal text when the pattern isn't valid), read-only, inside the repository
  root (outside is refused, symlinks never followed). Paths in and out are
  relative to the Gateway's cwd, the live world, so results feed `read` and
  `edit`; the default is the live world. It skips secrets (`.env*`, keys),
  dependencies, build output, databases and binaries (so `.state` yields only
  its text files: game state itself is SQLite), the client asset cache and files
  over 2 MB. OpenClaw's own file tools (`read`, `write`, `edit`, `ls`,
  `view_image`, `apply_patch`) otherwise reach anywhere the Gateway can, so a
  `before_tool_call` guard holds every agent to the same boundary: paths resolve
  against the agent's `cwd` (else its workspace) and through links, and anything
  outside the repository or named `.env*` is refused with
  `kazusa-results#outside-repository` / `#secret-file`. No repository found
  means refusal, not access.
- **`npm run dev`** (`scripts/dev.mjs`) installs what's missing and runs the
  frontend. The guide only asks what's missing and writes `world/openclaw.json`
  last, so its existence means setup is done; that is what starts the Gateway.
  It stops the Gateway by closing its stdin (`OPENCLAW_GATEWAY_HOST_LIFELINE`),
  which drains turns like Ctrl+C even on Windows, where `kill()` can't. It also
  applies updates staged by Settings → Updates (`scripts/update.mjs`,
  `.update/pending.json`): stop everything, apply, start the new version in the
  same terminal. Never change files from inside a running copy instead. The
  frontend's port is 3000 unless `--port` or `KAZUSA_PORT` says otherwise; the
  Gateway's is always 18789.
- **Provider keys** are OpenClaw auth profiles named `<provider>:manual`, in the
  shared auth store (`.state/state/openclaw.sqlite`; `src/providers/keys.ts`,
  SDK `openclaw/plugin-sdk/provider-auth`). A profile is the only place a key
  reaches live model discovery: a secret store reference reaches it only as a
  placeholder (no models), and a store reference whose entry is gone makes the
  provider `unavailable` even beside a profile. Settings → Models saves with
  `upsertAuthProfileWithLock`, removes Kazusa's own profile with
  `removeProviderAuthProfilesWithLock({ profileIds })`, then calls
  `models.authRefresh` (admin scope, so `callGatewayFromCli` with the token,
  like Usage). Nothing touches `openclaw.json`, so nothing reloads. Never use
  `models.authSetApiKey`, `models.authLogout`, `paste-api-key` or `paste-token`:
  each also rewrites `openclaw.json` (`auth.profiles`,
  `models.providers.<id>.apiKey`), which reloads every plugin. A key written
  into `openclaw.json` by hand reports as `config` and can't be changed from
  Settings. TypeSafe has no plugin; Jev reads its `typesafe:manual` profile with
  `resolveApiKeyForProvider`. `apps/kazusa/base.json` has no key references. The
  setup guide offers the providers in Kazusa's `models.providers`
  (`apps/kazusa/base.json`; labels and key links from the shared catalog,
  `PROVIDERS` in `@kazusa/client`) and saves the picked one's key as its profile
  through the SDK in a child Node process before the Gateway exists. It writes
  no model: the plugin works out the starting model from the keys there are.
  OpenRP has no plugin from OpenClaw; OpenRP publishes its own,
  `@openrp-ai/openclaw-provider` (from the openrp repo), a dependency of
  `apps/kazusa` loaded by path from `base.json` like the official
  `@openclaw/*-provider` packages. Servers on the user's computer (Ollama, LM
  Studio) are OpenClaw's bundled plugins, which list a server's live models at
  its usual port once any key is saved; their key may be left empty, which saves
  the word `local` (`LOCAL_KEY`). Not the plugin's own marker, `ollama-local`:
  as a profile it leaves the models unavailable. Another address for one of
  these (the form's address field) is a `models.providers.<id>.baseUrl` in
  `openclaw.json`, and writing it reloads every plugin.
  `scripts/plugin-startup.mjs` (`allowNewBundledPlugins`, also called from
  `dev.mjs`) allows a bundled plugin `base.json` allows that the world's
  `openclaw.json` doesn't list yet. A save is kept only if a fresh catalog then
  shows the provider serving models (`keyProblem`): otherwise the old key goes
  back, or none, and the route answers 422 with why. Decision models are in no
  catalog, so one of those is enough too on a server the player runs
  (`decidesOnly`); a provider online may show its list to anyone, so there it
  proves nothing about the key. It uses Gateway auth, since `models.list` runs
  as the caller. TypeSafe (Jev only, in no catalog) isn't checked.
- **Players' own providers** are OpenAI-compatible servers added in Settings →
  Models (`src/providers/custom.ts`): up to eight, `custom-1` to `custom-8`
  (`CUSTOM_PROVIDER_IDS` in `@kazusa/client`). Each is one auth profile like any
  key, with its name, address and models as JSON in the profile's
  `metadata.kazusa`, so adding or changing one reloads nothing (about 0.2 s).
  OpenClaw only asks a plugin for the catalogs of providers its manifest names,
  hence the fixed ids and a separate plugin, `kazusa-custom-providers`
  (`apps/kazusa/plugins/custom-providers`), which reads the profile and gives
  OpenClaw the chat models. Made-up ids are dropped, and putting them in the
  Kazusa plugin could reload it. Models have a `use`: `chat` goes through
  OpenClaw; `memory` joins the embedding choices (`<address>/embeddings`) and
  `decision` the decision routes (`<address>/systemone`), both read straight
  from the profile. A model's use is what the server's list says, else
  `customModel`'s guess from its id. `lookUp` asks `<address>/models`, trying
  `/v1` too; a save is kept only if that answers, though a server without a list
  may still have its models typed. Decision calls may go to this computer or
  network for these providers only. A saved key is only ever sent to the server
  it was saved for, and an id that a pick still names is reused last.
- **Gateway token**: required even on loopback, because without it any website
  can POST to the Gateway. `scripts/dev.mjs` makes it once, keeps it in that
  `.env`, and hands it to the frontend's proxy. Plugin routes read it from
  config or `OPENCLAW_GATEWAY_TOKEN` (`resolveAuthToken`); nobody sees it.
- **Three model slots**, all in Kazusa's `"models"` store (`ModelSelection`:
  `model`/`thinking` per agent, `decision`/`embedding` for the world), never
  `openclaw.json`, because OpenClaw reloads every plugin on a model change,
  `decisionModel` included (verified: Kazusa force-retired mid-call). The same
  model through two providers is two choices (whose key pays). Unpicked, or once
  a pick's key is gone, each role runs the first model of its list in Kazusa's
  `models` config (`models.chat`, `models.decision`, `models.embedding`;
  `src/models/config.ts`) that a provider with a working key serves, matched by
  name or last id segment (`preferred`: "GLM 5.3 Flash" finds
  `openrouter/z-ai/glm-5.3-flash` and `zai/glm-5.3-flash`), through the first
  provider in `models.providers` that has it:
  - **Chat**: a pick, else an agent's own model in `openclaw.json`, else the
    world's starting model (`src/models/starting.ts`; where none of the list is
    served, the first model of a provider the player added), else the configured
    primary. Matching needs the catalog, so the starting model is kept in the
    `"models"` store under `starting`, worked out again at `gateway_start`
    (`models.list` through `callGatewayFromCli`, re-read for ~10 s while a new
    world's catalog fills; never `refresh: true` there, which stopped the whole
    process tree) and on every world catalog read, which Settings does after
    each key change; turns only read it, waiting for the start-up one. OpenClaw
    keeps a catalog per agent and a refresh renews only one, so a character
    about to run a model theirs lacks has it renewed first
    (`src/models/own-catalog.ts`).
  - **Decisions**: `agents.defaults.decisionModel` is fixed at `kazusa/jev`, our
    one decision provider (`src/decisions/jev.ts`), which reads the pick per
    call and posts to OpenRouter's, TypeSafe's or OpenRP's System One endpoint
    (OpenRP serves only the pinned `typesafe/jev-1.14.0`) (`JEV_ROUTES`),
    unpicked by `models.decision` (`jevRoute`), else the first route. OpenRouter
    requires non-empty `instructions`. The choices also list the decision models
    of every connected provider in `SOURCES` (`src/decisions/catalog.ts`), found
    by what its own model list says of each (OpenRouter's `output_modalities`,
    Google's `createDecision`, Ollama's `capabilities`, and so on), so new
    models need no change; only OpenAI and Fireworks, whose lists don't tell,
    have theirs named. One whose `baseUrl` the owner points elsewhere is left
    out, since its key is for there. The lists are read for the choices alone,
    and those of providers online are kept five minutes. A pick becomes a route
    from its name alone, never run unpicked, and each decision sends only the
    decision: no options, no lookups. Everyone takes TypeSafe's System One but
    Google and OpenAI, whose formats `src/decisions/formats.ts` turns to and
    from it. Score levels go out as plain text to anything but `JEV_ROUTES`,
    since several open models refuse our objects. The official `typesafe` plugin
    isn't used: it can't reach OpenRouter, and switching to it would mean a
    config change.
  - **Memory search**: choices in `src/memory/embedding-models.ts`, each naming
    the `vectors` it makes. The index's `useVectors` switches sets (all kept),
    so the same model through another provider costs nothing and a new model
    re-embeds in the background. Unpicked: a hand-configured `memory.embedding`
    endpoint (`baseUrl`, `provider`, `model`, not one of the listed choices)
    while its key works, else `models.embedding`, else keywords. Picking `null`
    clears the pick. OpenClaw's embedding adapters are private to its memory
    plugin since July 2026, hence our own client.

  One OpenRouter or OpenRP key covers all three. Whether a provider has a key is
  `providerKeyConfigured` (`providers/keys.ts`): Kazusa's profile, then
  OpenClaw's `isProviderApiKeyConfigured`, which misses a profile for a provider
  outside OpenClaw's bundle such as OpenRP; a provider gains decisions or memory
  search by an entry in `JEV_ROUTES` or `EMBEDDING_MODELS` whose name the config
  lists, and worlds with its key use it unpicked. Embeddings and Jev ask
  `api.runtime.modelAuth` for the key per call (plaintext for plugins; no
  sentinel), so a key saved while running works at once.

- **A world's first moments** come from config the guide writes: `stage.cast`
  and `stage.defaultOnstage: false` for who is simulated, and `clock.startAt`
  for when its time begins. The guide's Time step opens on now by the player's
  own clock, on the template's `defaultStartDate` when it has one. A world may
  start in any year, so sim time can be negative: never use 0 for "never" or
  "not yet". The cast picker's tags are the groups its characters are in (what
  their World Wiki pages' `groups` say knows them or is close to them).

## Module contracts

`plugins/kazusa` (`@kazusa/plugin`) is a single native OpenClaw plugin whose
`src/index.ts` composes `Clock`, `Taskman`, `Desires`, `Location`,
`ContextEngine`, and `Perception` directly in process. Do not introduce
cross-plugin service boundaries or split these into separate packages. Keep
their internal responsibilities decoupled; callbacks and direct references
connect these modules in process.

- **One world per process**: since characters share the Gateway's registry (see
  OpenClaw Runtime Pitfalls), one Kazusa instance serves HTTP and every turn.
  OpenClaw can still call `register()` again: a plugin reload starts a new
  generation beside a retiring one, and a turn whose model's provider plugin did
  not start with the Gateway loads its own registry. Anything that must be one
  value per world lives in a process-wide cell on `globalThis` under a
  `Symbol.for("kazusa.*")` key: the clock cell (`clock/register.ts`), the
  realtime broadcaster and journal sequence (`realtime.ts`), Taskman's wake
  schedule and wake job (`taskman/register.ts`), the idle supervisor's tick
  (`taskman/supervisor.ts`), Messaging's conversations, active deliveries and
  queue, speech and typing (`messaging/register.ts`), and Perception's
  per-character lock (`perception/register.ts`). Each is injected, so tests get
  their own. Duplicate tool results, a second idle check-in, and huddles that
  kept a character after they left were all one instance not seeing the other's
  state. Per-instance state silently diverges: before this, a client pause
  reached only the HTTP instance, while the turn instance kept time running and
  persisted over it. Listeners on the shared clock are shared too, so register
  process-wide side effects once (`forwardClockOnce`). Durable state still
  belongs in keyed stores.
- **Timers keep their creator's async context**: a `setTimeout` armed inside a
  tool call runs later "inside" that call (OpenClaw then treats its work as the
  tool's). Use the owning instance's native
  `api.lifecycle.runInBackgroundContext` for background callbacks; compose it
  with `runDetachedWebhookWork` for Gateway work that outlives ingress
  (`src/background-work.ts`). Never capture a module-load async snapshot:
  plugins can load inside a request, preserving its expired caller authority.
- **A paused clock freezes the world.** Perception judges and hands over nothing
  while the clock is stopped (`drainState` returns early; `resume()` runs on the
  clock's restart, from a listener owned by the first registration: a per-turn
  registration has no decision runtime). `start_task`, `delay_task`,
  `send_message`, `create_group`, `speak`, `manage_chat` and `manage_friend`
  wait in `untilRunning` before acting, and the typing gap between bubbles waits
  in `sleepSim` instead of sending the rest at once. A turn already generating
  finishes its model call and then holds at its next tool call. Live, before
  this, a paused four-person meeting ran a hundred bubbles at one sim instant.
  **Stopping while paused**: `shutdownSignal()` (`src/shutdown.ts`, one per
  process) aborts on SIGINT/SIGTERM or a handoff refused with
  `GatewayDrainingError`; every frozen wait lets go, so the turn finishes at the
  paused moment (bubbles said at once) and the Gateway drains cleanly instead of
  timing out a held turn into a tombstone.
- **Every start is paused, and no model is called before the models are ready.**
  The clock starts at 0 whatever speed was kept (`clock/register.ts`); only a
  finished save puts its own speed back. The models are ready once the start
  read of the catalog is over (`models/ready.ts`: listed, or given up on after
  about 15 s of retries, a minute when it doesn't answer), and until then
  Perception judges and hands over nothing, the console included, and nothing is
  embedded and nobody looks back. What came meanwhile is taken up then. A
  restart inside the same process (a config change) keeps the clock running, and
  waits for the models again.
- **One speaker, one thing at a time.** A character's sends queue one after
  another (parallel tool calls in one turn included); `interrupt()` stops the
  one being said and any waiting. Live, a text started alongside a speech
  aborted the speech before a word was said.
- **Shared files resolve through `sharedDir(name)`** (`src/shared-dir.ts`):
  `shared/<name>` under the Gateway's cwd first, then relative to the source. A
  module-relative path alone breaks when OpenClaw loads a captured copy of the
  plugin (live, Location found no places and disabled itself).

### 3.1 `src/clock/` — Virtual Formula Clock

- Owns forward-only simulation time ($\text{sim\_time} + \Delta t \times
  \text{speed}$), lifecycle persistence in the `"clock"` keyed store, agent
  tools (`clock_now`, `clock_set_speed`, `clock_advance`), and matching
  `clock.*` Gateway RPCs.
- Every `Clock` built by `registerClock` wraps the same process-wide `ClockCell`
  (time, anchor, speed, init promise, listeners). A speed change or advance from
  any instance is seen by all, and each change notifies every listener (Taskman
  re-arming its wake timer, client SSE) exactly once.

### 3.2 `src/taskman/` — Lease State, Ledger & Wake Scheduling

- **Lease & Ledger Ownership**: Manages active leases in the `"tasks"` keyed
  store and exposes `start_task` and `delay_task`. Every task transition or
  delay appends to the native `agent:<agentId>:tasks` session transcript and
  publishes its update. Because `enqueueSystemEvent` is transient, never use it
  as a task ledger.
- **Configurable Task Categories (`taskman.categories`)**: Categories default to
  `TASK_CATEGORIES` (`sleeping`, `traveling`, `eating`, `studying`, `working`,
  `socializing`, `having fun`, `miscellaneous`) but can be customized per-world
  via `plugins.entries.kazusa.config.taskman.categories`. Taskman binds these
  directly to the `start_task` tool parameter schema
  (`enum: config.categories`), allowing different simulation genres to supply
  custom activity palettes to the LLM.
- **Special Handling Decoupling**: Subsystems that require special handling
  (location transit, a future sleep attention gate) are not hardcoded to fixed
  strings in Taskman. Each exposes its own configuration mapping
  (`location.travelCategories` designates which categories move a character).
- **Fixed Categories vs. Freeform Semantics (Hybrid Architecture)**: Pure
  freeform strings prevent deterministic TypeScript logic from branching on
  critical mechanics (attention gate suppression, transit arrivals, desire
  settlement). Pure rigid enums destroy character expressiveness. Kazusa
  standardizes on configurable category `type` + rich natural language
  `description`.
- **Task Extensions (Desires, Location)**: Taskman knows nothing about desires
  or places. Other modules pass `TaskExtension`s to `registerTaskman`; each adds
  parameters to the task tools (a tool requires only the extension properties it
  takes) and a `prepare` hook that runs with the raw tool arguments after the
  new lease is computed. `prepare` validates without writing and returns
  `{ note?, payload?, commit }`. A thrown error fails the tool call with its
  message; only when every extension accepted do the commits run, then the lease
  is written. Notes go in the tool result only ("Traveling from … to …"), never
  the ledger text; payloads merge into the row's journal payload. Desires uses
  this for `afterwards` (§3.5), Location for `where` (§3.6). `prepare` may also
  return `checkInAt`: the earliest one brings the lease's end forward (walking
  over checks in on arrival), and every `commit(task)` receives the lease as
  written. A `commit` may return `{ note?, payload? }`, reported in place of
  what it prepared: States does, because a change is worked out as it is written
  and another may have landed first. There is exactly one wake per character.
  `start_task`, `delay_task` and `send_message` are
  `catalogMode: "direct-only"`: behind Tool Search their parameter descriptions
  are invisible and models route calls through a generic `tool_call`.
- **In-Character Monologues**: Transitions and delays may include a brief
  in-character `monologue`. It goes in the entry's metadata payload (the
  timeline shows it), never in the ledger text: read back under Recent
  activities every turn, monologues were a third of the ledger and characters
  repeated them. The ledger text is the `kazusa-results` `ledger-*` sections:
  what was finished and started, without the tool result's travel notes or end
  time. An extension is logged with no text (it was most of the log, and its
  reason restated the activity); the timeline reads its payload, and every
  reader of the text skips empty rows.
- **Company**: who a character talked with during an activity
  (`Messaging.company`: the others who spoke in every chat they said something
  in, and the other one of a direct chat even unanswered) shows under Current
  activity ("Talked with since then: …", `kazusa-deliveries#with-you`), read
  when the turn is built, and goes into the log line of the activity it ends
  (`ledger-with`), read when `start_task` runs, mid-turn included. A summary of
  what they did can't be told without it, and this way it is never made up.
- **Turn Notes (`taskman/notes.ts`)**: a brain turn ends on a line to themselves
  about what just happened instead of `NO_REPLY` (whose text the brain channel
  never delivers). `agent_end` keeps the run's last assistant text, `NO_REPLY`
  stripped and cut at 400 characters, with the activity it happened in (a retry
  of the run replaces its note). A tool call typed out as text is no note; the
  brain view marks it (`closingOf`). They show under Current activity ("What you
  noted:", the first and the newest within `DIALOGUE.notesTokens`), so the
  summary of what they did can be told from them, and go into the payload of
  that activity's log row when it ends; the prompt then sees them no more.
- **Ledger Writes (`src/ledger.ts`)**: All ledger rows go through
  `appendLedgerEntry`, which uses
  `appendSessionTranscriptMessageByIdentityStrict`. Task tools run inside the
  character's `:brain` turn; the lenient
  `appendSessionTranscriptMessageByIdentity` inherits that turn's writer claim
  and OpenClaw refuses it for another session ("session writer claim changed
  before transcript persistence"). Every row carries its journal event as
  `__openclaw.kazusa = { kind, payload }`; the text is narrative only and is
  never parsed back.
- **Simulation Timestamps**: Set native ledger `message.timestamp` from the
  clock at the task mutation. Delay entries include the new due time and
  remaining simulated minutes. Keep OpenClaw bookkeeping timestamps real-time.
- **Wakes (`taskman/wakes.ts`)**: one in-process schedule holds each onstage
  character's lease end in sim time and arms a single timer for the soonest; a
  paused clock arms none. Task tools and stage changes move one character's wake
  (`synchronize`/`reschedule`); a clock edit only re-arms the timer, with no
  database write. It is rebuilt from the leases on `gateway_start`, so a lease
  that ended while the Gateway was down wakes its character at once. A wake
  calls `onDeadline` → `perception.deadline` in the background. **Design
  Decision (no cron)**: one OpenClaw cron job per character, visible in the
  dashboard, does not scale. Every lease change rewrote OpenClaw's whole job
  store, Play and Pause rebuilt every job, and each wake ran an isolated agent
  session that was created and deleted. With 145 characters waking together that
  cost 40% of the Gateway's CPU and stalls of seconds, so the schedule moved
  in-process (2026-11). Worlds from before keep a `Wake <id>` job per character
  until `cron_reconciled` removes them; one firing first is claimed silently in
  `before_agent_reply`, with no check-in.
- **Cross-Instance Wakes**: task tools may run on another plugin instance, so
  the schedule and the wake job live in the process-wide `kazusa.taskman.wakes`
  cell. The first registration to call `wakeWith` keeps the wake job until it is
  disposed.
- In the target design, Perception owns brain admission and selects cognitive
  skill markers. The existing Taskman wake marker is transitional.
- **Strict Boundary**: Taskman schedules wakes and owns task state/ledgers. It
  never injects prompts, reads skill files, or interprets interrupts.

### 3.3 `src/context-engine/` — Brain Context & `assemble()` Pipeline

- Registered through `api.registerContextEngine("kazusa", ...)`. Perception
  explicitly targets `:brain`; OpenClaw 2026.10.5 ignores `session.mainKey` and
  keeps its default session at `main`. Never run character turns in chat
  ledgers.
- Reuses native workspace injection for `MEMORY.md`, and for who a character is:
  an `agent:bootstrap` hook (`characters/card.ts`) swaps `IDENTITY.md` and
  `SOUL.md` for their World Wiki page; `memory/` remains tool-recalled archive,
  subject to OpenClaw's native new/reset note-loading behavior.
- **Strict Invariant: No `AGENTS.md` in Character Workspaces**: Never create or
  copy `AGENTS.md` into character workspaces (`workspaces/<agent_id>/`). In
  OpenClaw, any `AGENTS.md` in an agent's workspace is statically injected into
  the system prompt. In Kazusa, all behavioral logic (time conventions, task
  lifecycle, interrupt protocols) is injected dynamically by the Context Engine
  via shared skills (`shared/skills/*`). Placing `AGENTS.md` in character
  workspaces causes duplicate instructions, prompt drift across characters, and
  token bloat. Character workspaces hold qualitative memory (`MEMORY.md`),
  subjective wiki entries (`wiki/`) and pictures; who they are is their World
  Wiki page.
- Replays no past brain turns (`brainHistory`): only the turn under way, which
  the host appends itself when it passes `prompt`. Past turns live in the
  ledgers. Replaying them cost 50-80k tokens a call and taught the model to copy
  its own tool calls. Watch the `send_message` failure rate: before the dialogue
  layer, 25% failed, most for naming no chat.
- Reads the task ledger with native `readSessionTranscriptCatalogPage` in
  newest-first pages of up to 200 items, stopping at the simulation-time cutoff.
  There is no total message count cap. Skip undated/invalid timestamps; empty
  pages with a continuation cursor must still be followed. Ledger writers
  preserve simulation-time order.
- **Ledger writer contract**: Every task/chat message must contain one text
  block with all readable content and media summaries. `send_message` writes
  native `__openclaw.senderId`, `senderName`, and `senderIdentity` metadata; see
  [the messaging contract](messaging.md). The context engine uses only sender
  metadata projected from `__openclaw` for every chat record. Self requires an
  explicit ID matching the owner; missing attribution is unknown. The native
  catalog projects sender identity only for `user`-role rows, so every
  chat-ledger row, the owner's own included, is written as `user`. Task records
  need no speaker. Never infer authorship from text prefixes, display names, or
  peer keys.
- Derive ownership only from the native assembly `params.sessionKey`. The
  harness may omit `runtimeContext.sessionTarget`; it is not an alternate
  source. `register.ts` owns SDK lifecycle, configuration, and session I/O.
  `context-engine.ts` owns selection, rendering, and skill expansion.
- **Laid out for the provider's prefix cache**, which only reuses a request up
  to its first changed token. System prompt (`roleplay-conventions` and the
  card, the same every turn), then from slower to faster changing (`DIALOGUE` in
  `config.ts`): `MEMORY.md` (changes on a few turns in a hundred), recent
  activities, other chats, the active chat's tail, the situation (with the
  clock, never in the system prompt), what comes to mind, then the turn.
  Activities are the task ledger from `ledgerCutoff(now, 16, 4)` on (16 to 20
  sim hours), whole records in what the rest leaves; when outgrown they are cut
  back to 75% and keep that start (retained store `"records"`, `{ from }` per
  character; losing it costs one re-read). Other chats come from
  `Messaging.inbox`: at most 8 rows, words only for lines read. The tail is
  `Messaging.recentLines` over the chats the turn was handed
  (`Perception.runInput`) and the huddle they are in: the open chunk, the
  conversation's last 2 closed chunks and its last 10 sim minutes
  ([messaging](messaging.md#chat-search)), unread lines and the turn's own
  stimuli left out by key, the newest contiguous run within 2,000 tokens less
  the stimulus's. Tail and activities group each chat (and `tasks`) whole under
  its address, the latest last, a line per day, people by id, a time on a chat's
  first line, each new day and any line 15 minutes or more after the last
  (`DIALOGUE.recordGapMinutes`), all worded in `kazusa-deliveries`. Interleaved
  by time, a conversation lay scattered through a day of every chat and
  characters (GLM-5.3-flash, live 2026-11-13) restated what they had said there
  minutes before.
- **Maximum context and settings**: the host's `tokenBudget` is the model's
  whole window (`contextTokens` on the brain session entry: 1,048,576 for
  GLM-5.3-flash; OpenClaw's only cap is per model in `openclaw.json`, which
  reloads every plugin) less its own prompt and reply; Kazusa takes
  `window - maxContextTokens` (64k) off it, so a turn never sends more;
  `"unlimited"` leaves the host's budget as it is. The user settings
  (`ContextSettingsSchema`: `maxContextTokens`, and the turn's parts:
  `onYourMindTokens` and `peopleLimit` for memory's prefetch, `placesLimit` for
  Location's `whereabouts`; base: `contextSettingsBase` over the three module
  configs) live in the retained `"contextSettings"` store (`world`,
  `agent:<id>`, sparse; never `openclaw.json`), resolved each turn as plugin
  config < world < character (`context-engine/settings.ts`), served by
  `GET /kazusa/context/settings [?agentId=]` and
  `POST /kazusa/context/settings/save` (replaces the scope's overrides; domain
  `context`). What each setting does: [Settings](context_engine.md#settings),
  which the client links to. Accept native catalog display clipping; add no
  source quotas or further per-message clipping, incognito feature, or
  external-channel adapter.
- **Simulation settings** (`simulation/settings.ts`,
  `SimulationSettingsSchema`): when characters slow down
  ([minor characters](perception.md#123-minor-characters)) and the shortest
  activity they can start. The whole world's, in the retained
  `"simulationSettings"` store (key `world`, sparse) over the plugin config's
  `simulation` and `taskman.minDuration`. Served by
  `GET /kazusa/simulation/settings` and `POST /kazusa/simulation/settings/save`;
  a save applies at once.
- **Multi-Media Architecture**: Grounded preflight + on-demand inspection. Media
  processors receive the Context Engine's assembled background (location,
  identities, conversation thread) to produce situation-aware descriptions.
  Ledgers record only lightweight `[Image: <summary>]` text blocks with
  attachment references, excluding heavy raw image tokens from context assembly.
  Agents re-inspect images on demand via `view_image(path, prompt)`.
- The brain reads Taskman's retained `tasks` store for a pinned current-activity
  view: type, description, start, check-in, and ongoing/overdue status. Exclude
  internal task UUIDs and metadata. This survives a start outside the ledger
  window/budget. The ledger still supplies experiences; no separate `:thoughts`.
  Later successful tool results supersede the snapshot.
- **On your mind** combines world facts at the character's knowledge depth with
  their own beliefs and notes; no other character's wiki is eligible.
  Perception, ongoing activity and today's plans are concurrent retrieval
  concerns, not mutually exclusive queries. The inherited memory allowance is
  8000 tokens; whole entries are selected by relevance without summary-only
  presentation quotas. **People you know** is the separate familiarity roster.
  The maintained query, ranking, rendering and cost contract lives in
  [memory §7.2](memory.md#72-retrieval-prefetch). Reuse native workspace
  bootstrap and keep operational state out of character Markdown.
- Uses OpenClaw's native token estimator and owns context management
  (`ownsCompaction: true`). Assembly windows original records; `compact()`
  returns a benign "Nothing to compact" skip for preflight, manual and overflow
  requests. Never report a fabricated token reduction. Windowing never deletes
  ledger history. Only a console run that overflows is summarized by OpenClaw
  ([compaction](context_engine.md#a-console-run-that-outgrows-its-window)).
- Chat keys distinguish `agent:<id>:chat:direct:<peer-id>` from
  `agent:<id>:chat:group:<group-id>`. Read only the owner's streams.
- **Character skills**: A card-backed character's owned system prompt includes
  `roleplay-conventions`, the one skill the context engine loads. Perception
  writes the guidance into each delivery (`guidanceFor`), after what happened
  and last: `task-lifecycle` when the current task is absent or overdue (nothing
  while busy: told when to stay longer, two busy turns in three extended in v4),
  and nothing about company: face to face, the tools say how to talk. The skill
  body is inlined whole (`SkillText.body`: a character's own, the world's, then
  Kazusa's, frontmatter stripped), never a marker, so incoming text cannot
  select instructions. A steer adds only skills its run was not given
  (`state.guidance`).
- **How you feel**: The situation message carries Desires' one-line state
  summary (§3.5), supplied through a `feelings` provider. The context engine
  renders it verbatim.
- **Where you are**: Location's `whereabouts(agentId, at, evidence)` provider
  (§3.6) supplies the current place with its id and one-line `summary`, what is
  visible from it (**Around you**), the whole description when the character has
  no card for it yet, and the places on the character's mind (**Places you
  know**), each with usual travel times; or the trip in progress. `evidence` is
  the turn's prompt, so places it names come to mind. Rendered verbatim after
  Current activity. Never the whole map.
- **People are "Name `id`"** everywhere a character reads them (deliveries,
  Location's lines; `personLabel`): the name to read and say, the id to address.
  Background records, the chat tail and the inbox show the id alone. Names come
  from `personName` (the character's own identity, the operator's config), never
  a transcript's display label, which is not trusted.
- **Other chats**: A message lists, from Messaging's canonical store (`inbox`),
  the character's chats other than the tail's, newest first, at most 8, while
  the last message is under 16 sim hours old (1 when their own): who is in it,
  who spoke last and when, and that line's start if they read it, otherwise how
  many are unread. A row is marked awaiting a reply when someone spoke after the
  character's latest line and they read it: the "glance at the phone" for
  conversations read but never answered. Ignored stimuli never show their words.
- Keep delivery hashes in operational run/adoption/provider metadata, not
  `MessageSid`; the latter is rendered into prompts. Use the native
  `AmbientTranscriptBody` for clean room-event text while preserving the host's
  queue/adoption behavior. Native room-event social hints still exist; the skill
  explains the Kazusa interpretation and `send_message` tool.
- Messaging owns retained `"chats"` membership and the permanent canonical
  messages in its own database (`messaging/message-database.ts`). Native agent
  chat sessions are private projections; human clients read canonical history
  filtered by frozen message audience. `send_message` says something at an
  address (`sessionKey` is required); `create_group` starts a text group and
  `speak` a face-to-face conversation, each returning the address; `list_chats`
  discovers memberships; any current member can `manage_chat`, and anyone with
  its address can `join` a group the owner made joinable. **Huddles**
  (`kind: "huddle"`, `chat:huddle:<id>`, with a `placeId`) are face-to-face
  conversations, many at a place at once. `speak` turns to people at the
  sender's place (Messaging asks Location's `placeOf`) one person's move at a
  time, and huddles never merge: to people in another huddle, the speaker walks
  over to it; to some of the speaker's own, it is said there; to people in none,
  they join the speaker's, or one starts. People in two huddles: the first
  named's, and the result says who didn't hear (`kazusa-results#aloud-unheard`).
  A speaker moved mid-delivery goes on in the huddle they now stand in. Older
  merged huddles keep `mergedInto`, so replies to an old address land in the new
  one. Speaking into a huddle's address at its place walks over to it and leaves
  the speaker's other one. Walking away (`leavePlace`, called by Location)
  leaves every huddle there with a line to those still in it (moving to another
  huddle posts `*moves to another conversation*`); with fewer than two left it
  dissolves. Every `manage_chat` change is posted to the group in the actor's
  voice (`*adds Natsu to the chat*`), to those going before they go and those
  coming once in. A bubble is plain text, written exactly as it is read:
  `*sets the bag down*` is an **action** (third person, no name; only face to
  face, typed as it is in a text chat), `[face=annoyed]` before a line its face,
  `[sticker=laughing]` a sticker. The tool has no other fields
  ([messaging](messaging.md)). Stored plain with `type: "action"` for the
  client. System lines are actions. `messaging.maxBubbles` caps a send; the
  guidance never names that number (GLM fills any number it reads).
  `manage_chat` only `leave`s a huddle (`*steps back from the conversation*`,
  still at the place); speaking to one you are not at fails in-world. Humans
  have no brain or native agent session. Shared acceptance fans human messages
  out to agent members before Perception. The `apps/web` prototype and Gateway
  HTTP adapter still need contract/authentication alignment. Native WebChat
  group posting is unsupported. Raw session tools remain denied via
  `tools.deny: ["group:sessions", "message"]` (see Character Tool Surface in
  §4). See [messaging](messaging.md) for canonical storage and
  [the client reference](client.md) for UI requirements, current gaps and live
  acceptance tests.
- **What the model saw**: transcripts hold turns but not the situation message
  `assemble()` builds, and nothing keeps it. A per-character record of the last
  20 cost every first build about 250 ms of shared database writes, so there is
  none. Work from the stores it is built from (task, location, feelings, read
  receipts) and the transcript, or `trajectory_runtime_events`
  (`context.compiled`) in the agent's database, which holds each run's prompt.
  The Docker image doesn't record those (`OPENCLAW_TRAJECTORY=0`), and with them
  off `scripts/old-traces.mjs` removes a world's old ones before each Gateway
  start. When OpenClaw's agent schema version moves, check the table there and
  raise `AGENT_SCHEMA`.
- Behavioral instructions belong in skills, not TypeScript prompt constants.
- See [context-engine conventions](context_engine.md) for budgets, timestamps,
  SDK lifecycle requirements, and the messaging contract.
- Future additions extend this into the **3-Tier Retrieval Pipeline**:

1. **Tier 1 (Eager Spatial Perception & Sensory Shock)**: **Where you are**
   (implemented) gives the current place and nearby travel times. Still to come:
   diffing the current place in `shared/wiki/` against the agent's
   `workspaces/<id>/wiki/` to surface environmental changes or unfamiliar
   surroundings.
2. **Tier 2 (Eager Social Salience & Compact Contact Roster)**:
   - **Eager Compact Contact Roster (Working Cache)**: Automatically discovers
     the latest $K$ unique individuals (configurable `contactRosterLimit`,
     default 20) with whom the agent has recently exchanged messages (sent or
     received) or interacted. Pulls each peer's relationship card from the
     character's Personal Wiki (`workspaces/<id>/wiki/characters/<peer_id>.md`)
     to extract display name, handle, relationship type, short summary, and
     direct chat address
     (`- Name (@handle, relation): summary [chat:direct:<peer_id>]`). At ~150
     tokens for 20 contacts, this eliminates redundant
     `wiki_search`/`list_chats` tool round-trips, grounds spontaneous social
     agency, and prevents hallucinations.
   - **Active Peer Impressions**: Eagerly injects full `## Quick Impression`
     blocks from the Personal Wiki for the active interlocutor in direct chats
     and Top-3 salient co-present characters in groups/crowds. Deep historical
     interaction logs remain lazy (Tier 3 cognitive retrieval).
3. **Tier 3 (Session Stream Tails)**: Merges recent entries from the agent's
   `:tasks`, `:chat:direct:*`, and `:chat:group:*` streams (implemented). The
   decision model's context reads `:tasks` too, so every ledger row reaches a
   prompt. Observer-only records (attention decisions) live in their own
   database, never in a ledger.

### 3.4 `src/perception/` — Stimulus Router & Attention Gate (Jev Decision Model)

- See [Perception](perception.md) for detailed mathematical rubrics, admission
  interleavings, state compilation, and test specifications.
- **Decision Model Paradigm**: OpenClaw's decision contract
  (`evaluate({ state, questions }, { agentId, purpose })`), powered by Jev
  through `kazusa/jev` (`src/decisions/jev.ts`), run by OpenRouter or TypeSafe
  as picked in Settings → Models. Evaluates categorical choices in a single
  forward pass (~70–200ms latency, zero generated output tokens, $0.042/1M input
  tokens).
  - **Called directly** (`directDecisions` in `src/decisions/direct.ts`), not
    through `api.runtime.decisions.evaluate`: OpenClaw's decision host admits
    four calls per provider at once and refuses the rest as `overloaded`
    (hardcoded). Live, that sent 38% of decisions to the fallback. Perception's
    lock already holds one call per character, and Location's `notice` judges
    under it, so the onstage cast bounds concurrency. The direct call keeps the
    host's deadline (30 s unless the world sets less, so a model on the player's
    computer has time to load), checks every answer against its question, and
    has a process-wide breaker (3 failures, or a `Retry-After`, stop calls for
    10–60 s; a missed deadline doesn't count, nor does a call nothing waits on,
    `optional`: the voice moments). It gives up OpenClaw's decision counters.
    `kazusa/jev` is still registered as OpenClaw's configured decision model.
  - **Failures** are kept per character in memory (`src/decisions/failures.ts`)
    until one of their decisions gets through or another model is picked, and
    shown as `decisionFailure` in their status: they carry on without the
    decision, so nothing else would tell the owner. Only the kind of failure is
    kept, never the response, which can echo the request.
  - **Cost**: OpenClaw keeps decision tokens only in memory, and its usage
    report reads session transcripts, where decisions never appear. Jev reports
    every answered call (`onUsage`); the `"decisions"` store sums them per UTC
    day, agent and route, and `GET /kazusa/usage` adds them to `sessions.usage`
    (`withDecisionUsage`). A call without a price counts in
    `missingCostEntries`. Cost is best effort from the response alone, never a
    second request: `usage.cost_details.upstream_inference_cost` (what the
    provider bills a BYOK key) plus `usage.cost` (OpenRouter's own charge), or
    `usage.cost` alone. On a BYOK account systemone has only ever said
    `cost: 0`; the true charge is in OpenRouter's generation record
    (`GET /api/v1/generation?id=`, `upstream_inference_cost`), which we don't
    fetch.
- **Universal Gate (Both Idle & Busy Brains)**: All incoming stimuli are
  evaluated against the character's active task and cognitive state:
  - **Idle Brain**: Characters are never truly inactive (sleep, reading, and
    waiting are active tasks, defaulting to "resting" when unset). Jev evaluates
    `["WAKE", "DEFER", "IGNORE"]` plus a `response_latency` score in one batch.
    `WAKE` waits the scored simulated delay (zero wakes now); `DEFER` waits for
    the current task to end. Bundles where all items were already approved
    during a busy turn bypass Jev re-evaluation once ready. `IGNORE` is final:
    the stimulus stays in the subjective ledger but never reaches the brain, and
    the inbox never shows its words. Anything the character might still answer
    later is `DEFER`.
  - **Busy Brain**: Evaluates `["STEER", "QUEUE_NEXT", "DEFER", "IGNORE"]`
    semantically based on the current activity, relationship stakes, and any
    speech the character is still delivering. High-focus or delicate tasks (e.g.
    studying, deep sleep, serious conversations) naturally demand high
    situational urgency to steer, while routine stimuli are queued for the next
    turn (`QUEUE_NEXT`), set aside until the activity ends (`DEFER`), or
    ignored. `STEER` also interrupts an in-progress `send_message`.
  - **While typing or speaking (`currentSpeech`)**: both phone texts in the chat
    being typed into (`onScreen`, coalesced over 2.5 s—or 5 s while the peer is
    typing—so bursts bundle together) and huddle lines in the conversation being
    spoken in are judged by Jev with `currentSpeech`
    (`medium: "typing" | "speaking"`,
    `state: "composing" | "waiting_for_floor"`, `said`, `unsaid`). `IGNORE`
    drops empty chatter, `QUEUE_NEXT` lets `send_message` finish before
    `queuedReview` re-evaluates, and `STEER` interrupts immediately when
    `unsaid` is contradicted, made moot, or urgently superseded.
  - **The steer queue**: a busy `STEER` only marks its items `action: "STEER"`.
    While a send is under way, the queue rides back on its result
    (`SpeechSource.interrupt(agentId, handoff)`, kept in `state.carried`: read
    when the next model call starts, taken in when one completes, back in the
    queue if the run ends first; live, 3 of 4 run-limit hits ended unread):
    handed to the host after the cut-off, the steer missed the model call the
    cut-off started, and live the brain typed on blind for 1-11 minutes. A send
    that begins while a steer waits for the host takes it back
    (`Perception.speaking`). Otherwise, while the brain runs and no steer is in
    custody, everything in that queue (up to the batch limits) goes in one steer
    to the host, its text built at send time; what is steered meanwhile waits
    and merges into the next, sent when the one in custody is adopted. The brain
    combines the signals itself. A steer still in custody when its run ends was
    refused (OpenClaw parked it as a turn of its own): `ended` aborts it through
    the lifecycle `abortSignal` (`steerCustody`, process-wide) and its items
    join the next turn's batch, steer queue first. No watchdog: a custody that
    never resolves is a paused world. Live before this, 98% of steers were
    refused and each ran later as its own turn, oldest first.
  - **Unavailable judgment** falls back to `DEFER` for a group chat and
    `QUEUE_NEXT` otherwise, never `STEER`: idle, it is delivered at once; busy,
    it waits for the turn to end. Live, a `STEER` fallback ran 1,278 turns.
  - **Stale conversation**: an unread line of an in-person conversation
    (`:chat:huddle:`) older than `staleChatterMs` sim time (2 min) is let go,
    recorded as ignored, but never a huddle's newest line and never one in
    custody. Phone chats wait however long. Live, two huddles held 2,844 lines.
- **Multi-Stimulus Coalescing & Emergent Salience**: Rapid arrivals coalesce
  within a brief window (`coalesceWindowMs`, 10 s; 250 ms face to face). Jev
  evaluates the incoming bundle against recent channel context and currently
  pending items so two individually minor stimuli can combine into an urgent
  `STEER` or `WAKE` without context severance.
- **Consolidated Queue Draining (Single-Turn Batch Presentation)**: When the
  active brain turn completes, all eligible pending stimuli are drained in a
  single consolidated wake turn (not one-by-one ping-pong turns). All drained
  IDs are admitted simultaneously; the agent addresses all accumulated events in
  a single coherent response.
- **Verbatim Stimulus Preservation**: Because Jev is a non-generative
  classifier, admitted stimuli pass through to `:brain` verbatim. There is zero
  risk of prompt injection hijacking routing, and no generative hallucination or
  lossy summarization.
- **Zero Second-Character Sessions**: Completely eliminates the previous
  `agent:<id>:perception` chat session, tool stripping (`toolsAllow: []`), and
  JSON string parsing. Perception operates purely in-process.
- **Decision Recording**: Every attention decision is logged as one
  `Perception <agent>: …` Gateway line with its question (`wake_decision` /
  `attention_allocation`), action, `source` (`model`, `automatic` for deadlines
  and idle check-ins on an idle brain, or `fallback` with a `note` when the
  model was unavailable or gave an unusable answer), model `choice`,
  `latencyScore` and delay. Only the decisions the player would want to see are
  kept (`PerceptionDecisionRecord`): texts left unread (`IGNORE`) or set aside
  until an activity ends (`DEFER`; with no activity running they are taken in at
  the next turn, and not kept), the player's words unheard in person, and a
  conversation in person they stopped following. The record says what it was
  about (per line: message id, chat id, sender, a 100-character excerpt, and the
  `count` of a burst read as one), the `outcome`, and the activity the lines now
  wait for (type, description, end), looked up after the judgment. Lines others
  say in person are not kept: in the lab they were nine in ten decisions (23,264
  in one sim-day for 51 characters, 7.3 MB), almost all overheard and not
  caught; about 1.5% of decisions are kept. A kept decision goes to:
  - one row in `<stateDir>/kazusa/decisions.sqlite` (`decision-database.ts`),
    uncapped and restart-safe, a synchronous insert. The timeline reads only its
    window, by index, through `perception.decisions(window)`. The inbox has its
    own keyed namespace, `"inbox"` (`perception/stores.ts`).
  - an `attention.decided` SSE journal event (`onDecision` in
    `perception/register.ts`, which sees every decision).

  A failed write is logged and never fails routing. Decisions stay out of
  ledgers on purpose: every ledger is replayed into a prompt, and attention
  mechanics ("noticed after 94s", "queued, not steered") must never reach a
  character or the decision model. They stay out of the `"tasks"` store because
  stimuli aren't tasks. Before this existed, a delayed approval lived only on
  the pending item's `until` and vanished on delivery, so "why didn't they
  reply?" was unanswerable. `entries()` loads the whole namespace, so add
  pruning or a per-character read if history grows large.

- **Foreseen stimuli**: a stimulus whose `timestamp` is still in the future has
  not happened: it is held in the retained inbox, never judged or delivered
  early, and the readiness timer wakes at its moment (no cron, no new timer).
  One marked `foreseen` is then confirmed once by its producer through the
  `confirm` dependency, which returns the stimulus as it actually happens (new
  text) or `undefined` to drop it unseen; Location uses this for sightings
  (§3.6). Stimuli from a `:tasks` session that are neither deadlines nor
  check-ins are delivered under "Seen around you" ("Seen while thinking" when
  steering), not as chats.
- **Sim-Time Envelope on Brain Input**: At the LLM boundary OpenClaw prefixes
  every user message with its `message.timestamp` rendered in
  `agents.defaults.userTimezone` (host zone when unset), unless the text already
  opens with a `[... YYYY-MM-DD HH:mm` stamp. Envelopes cannot be disabled.
  `formatDeliveryMessage` and the situation message lead with `[<sim time>]`;
  other assembled context carries sim timestamps, and the world config sets
  `userTimezone: "UTC"` so those stamps match `formatSimTime` (sim time is UTC).
  Without it, sim 20:36 rendered as `16:36 EDT`.
- **In-Process Lifecycle & Ingress Hooks**:
  - `before_dispatch` claiming hook returns `{ handled: true }` and notifies
    Perception. Chat producers own prior ledger persistence, not this hook.
  - Brain busy/idle tracking uses native in-process agent events
    (`api.agent.events.registerAgentEventSubscription({ streams: ["lifecycle"] })`).
  - Brain handoff uses `dispatchReplyWithBufferedBlockDispatcher` through the
    internal Kazusa channel, targeting `agent:<id>:brain`. Routine input uses
    `room_event`; urgent steering uses `user_request`. Only `onAdopted` confirms
    adoption. Detached scopes cover delayed work and the full model/tool run.
  - OpenClaw checks a steer against the session's own model (tool authority
    fingerprint), not the one `before_model_resolve` swapped in. So before each
    new turn the brain channel also puts the chosen model on the session
    (`applyModelOverrideToSessionEntry`, `modelOverrideSource: "user"`); not
    before a steer, which must match the turn it joins.
  - A steer must also expect the same reply as the turn. A `room_event`
    follow-up turn expects none (`optional`: speech is `send_message`), but a
    `room_event` never steers, and a direct `user_request` expects one unless it
    is synthetic. So a steer goes as `user_request` with
    `InputProvenance: { kind: "internal_system" }`, which also skips the
    inbound-user tool-authority check. Without it, OpenClaw refused every steer
    into a follow-up turn (`reply_expectation_mismatch`).
- **Task Deadlines as Stimuli & Attention Floor**: Task deadlines enter
  Perception as first-class `Stimulus` objects from Taskman's wake timer
  (`perception.deadline`). Because characters are never taskless and the passage
  of time cannot be undone, task deadlines possess an **attention floor of
  `QUEUE_NEXT`**. Jev can allocate `STEER` (for urgent hazards) or `QUEUE_NEXT`
  (for routine completion), but task deadlines can never be dropped into
  `IGNORE`. When idle, deadlines unconditionally trigger `WAKE`. When a
  character preempts or transitions tasks early (`start_task`), Taskman moves
  that character's wake; any racing stale deadline stimulus is validated against
  `task.id` and dropped silently. A turn can end without
  `start_task`/`delay_task` (it failed, or the model chose nothing), leaving the
  activity overdue: the character is still at it, over time. The idle supervisor
  (`taskman/supervisor.ts`, every 60 real seconds, two characters a tick) gives
  an onstage character whose brain is idle and whose activity is over (or
  missing) an idle check-in, whether or not items are queued: they come along in
  the same turn. Being a new stimulus, the check-in also clears the `stopped` a
  failed run left, unless a handoff is still in custody (Restart recovery,
  below).
- **Restart recovery**: stopping the Gateway mid-turn can make OpenClaw
  tombstone the interrupted `:brain` session (`mainRestartRecovery.tombstone`),
  after which it refuses every later run there. The brain channel clears that
  recovery state (`abortedLastRun`, `restartRecoveryRuns`,
  `mainRestartRecovery`, the same fields a completed run clears) and hands the
  input over again once. On startup `recover()` reconciles each delivery still
  in custody against the brain transcript (`adoptedByBrain`): if the message is
  there the turn ran, so its stimuli are marked processed and never replayed;
  otherwise they go back to pending. Quarantine (`stopped`) is only the fallback
  when that check is unavailable. `stopped` also follows a run that ended in an
  error or was aborted (run limit, provider failure, shutdown) and a handoff
  that failed: nothing drains until a new stimulus arrives with no handoff in
  custody (the supervisor's check-in is one), or `recover()` settles the custody
  at the next start. It also drops sightings (`foreseen`) still held for an
  offstage character, and `receive` refuses new ones: nobody is there to see
  them.
- Follow-up batches drain only items whose `timestamp` has come (`<= now`); a
  foreseen sighting is never pulled into an earlier turn.
- Context assembly only reads and renders admitted context; it never reroutes
  input or drains a queue. Admission must happen before a run starts, not in
  `assemble()`, which may be retried.

### 3.5 `src/desires/` — Narrative Desires

- Full model and config in [mathematics](mathematics.md) §1.
- **State words, never numbers, at the LLM boundary**: config maps levels
  `0..100` to ordered states (default `depleted`/`low`/`fine`/`full`, each with
  a `min` and a target `level`). The brain reads one `### How you feel` line
  (`energy: fine · satiety: low · …`) and declares a required
  `afterwards: { <desire>: "<current>→<afterwards>" }` on `start_task` and
  `delay_task`, listing only desires the activity changes. Same-state pairs
  (`fine→fine`) are in the enum and silently dropped: models list them anyway,
  and refusing them cost a whole retry. Code uses only the afterwards state and
  turns it into a linear rate toward that state's `level` over the planned
  duration.
- **Catalog**: `desires.catalog: [{ name, description, drain }]`, per world,
  defaulting to `energy`, `satiety`, `social`, `stimulation`, `composure`,
  `purpose`, `expression`. `description` is the only semantic contract and is
  delivered once, as prose in the `start_task` `afterwards` description (no
  per-desire properties, which models fill like a form). An afterwards state
  equal to the current one means no change. Characters cannot add desires.
- **State**: `"desires"` keyed store, one `DesireRecord` per character (anchor,
  levels, current task effects, sparse `drain` overrides). Levels are a closed
  form of sim time: no ticks, polling, or settlement step. Desire values never
  go in Markdown or ledgers.
- **Hook**: a Taskman `TaskExtension` re-anchors on every `start_task` and
  `delay_task`: `prepare` validates `afterwards` and computes the record, and
  `commit` writes it before the lease is written.
- **RPCs**: `desires.get { agentId }` and
  `desires.configure { agentId, drain?, levels? }` (levels as numbers or state
  names), Zod-validated against the catalog.
- **Client read model (`src/desires/http.ts`)**: `GET /kazusa/desires` returns
  the catalog and every stored record in closed form; every record write (task
  `commit`, `desires.configure`) goes through one `write` that notifies
  `onChange` listeners, which broadcast SSE `desires`. Clients compute levels
  from sim time; never add a ticking push.
- **Not yet**: Jev decision-state input, threshold "pangs" as Perception
  stimuli, instant emotional jolts.

### 3.6 `src/location/` — Map, Positions, Knowledge & Judgment

- Design: [location](location.md) (§0 principles, §6 decision log, §7 review).
  Built: map, travel, mental maps, huddles, judged sightings; getting in is
  played out by characters. Deferred: recording world changes (memory module),
  overhearing.
- **Minimum controls.** Five controls make every mechanic: `where`, the graph,
  cards, one judgment ("does it happen?"), and huddles; recording world changes
  waits for the memory module. Nothing is refused by rule (only malformed calls
  and a walk longer than its activity error); what depends on circumstances is
  judged (noticing) or played out by the character (getting in), with
  descriptions as evidence. Do not add a frontmatter flag for something a
  description can say.
- **Map (`map.ts`, pure)**: World Wiki places (`shared/wiki/concepts/<id>.md`):
  `place_id`, `name`, `aliases`, `summary`, `parent`, `entry_minutes`,
  `connections` (two-way, declared once; `ways`, the first is usual), optional
  `map` (`{ plane?, x, y }`, drawn by the client, written by
  `POST /kazusa/places/positions`, never read by routing), optional `backdrop`
  (a set in `shared/backdrops/`, inherited down the tree; one naming no set is a
  problem and the place uses its area's, §3.8); the body is the full
  description. A tree through `parent`; every place is somewhere to stand.
  `sharedWorld` (`world.ts`): one watcher per process keeps the map current, so
  a new place or `home` needs no reload and SSE `places` tells clients to
  refetch. **Nothing broken stops the map loading** (`buildMap` never throws;
  `loadWorld` only when no place page parses at all, which keeps the map in
  use): a page that doesn't parse, a connection to nowhere or declared on both
  pages, a duplicate id or an unknown home is left out, an unknown parent or a
  cycle puts the place at top level, a map in separate parts loads (no route
  between parts: travel there is refused in-world, travel lists skip it), and
  each is a `problems` entry `wiki_lint` reports per page. Live, keeping the
  last good map on any problem meant one bad line hid a whole edit with only a
  log line to say why. **Nobody is left nowhere** (`repair` in `register.ts`, on
  every change that alters a page the map reads, and once at `gateway_start` for
  changes made while stopped): a renamed place carries its people, trips and
  huddles (Messaging's `renamePlace`); someone at or travelling through a place
  that's gone is `place()`d at the nearest surviving area above it on the
  previous map, else home, else the first place, while a trip whose way ahead
  still exists goes on without the places already passed (`relocation`,
  `landing` in `location.ts`). One page of two with the same `place_id` removes
  only itself. A rename is an edited `place_id` on the same file (the watcher
  compares `files`) or one announced with `expectRename`. `PlaceEdits`
  (`location.pages`, `pages.ts`) does it properly: `rename` moves the page and
  rewrites `place_id`, `parent`, `home`, `to`, `entity.place.<id>` and `[[id]]`
  links in every world page and each character's wiki, card file included;
  `remove` deletes the page for good, moves what was in it up a level, drops
  connections to it, and moves homes there up; characters' cards stay. Every
  deleted page, whatever it was, ends in `unlinkPage`: `[[id|words]]` becomes
  its words and `[[id]]` the page's name, in the World Wiki and in each
  character's wiki that has no page of its own by that id; `known` and `in` drop
  it. Exposed as `POST /kazusa/wiki/delete` (any page; a registered character's
  world card is refused, and the app calls `character/delete` instead, below),
  saving a world place page with a new `place_id` (a rename) or without one (off
  the map, the page kept), and ARONA's `map_rename_place`/`map_remove_place`. A
  world without places disables Location. `visibleFrom` = parent, children,
  siblings, connection ends.
- **Deleting a character (`character/delete` in `characters/http.ts`)**: for
  good. They leave the stage and their groups, then the cast; their page goes
  (`unlinkPage`, above), then their workspace, with everything they remembered,
  what the world kept by their id (`forgetState`: activity, place, states,
  friends, settings; list a new store there), and their sessions
  (`forgetSessions`). OpenClaw keeps a packed copy of those in
  `.state/agents/<id>/`, which nothing reads. What others remember of them
  stays, and so do their messages: `GET chats` and `observe/chats` name whoever
  is no longer in the cast in `gone`, and the client shows the chat without a
  reply box. The app says who knows them first and offers to make them inactive
  instead; it is refused only while someone plays them. Create, delete and
  taking a character to play run one at a time.
- **An id with a past**: `GET character/past?id=` gives who has a page on that
  id in their own wiki or was in a conversation with them (`knownBy`), whether
  anyone knows it or it has messages (`used`), and the name it last wrote under.
  A new character may take such an id, and with it what others remember and the
  old chats; the app warns first.
- **Knowledge (`knowledge.ts`)**: known places are exactly the character's
  cards, `workspaces/<id>/wiki/concepts/<place_id>.md`. **Visit loop**: with no
  card, **Where you are** shows the whole description; starting the next
  activity from that place writes a frontmatter-only stub (atomic, never
  overwriting), after which only the summary shows; the character adds what they
  remember. **Places you know**: home, then places named (names, aliases, card
  aliases) in the turn's prompt or `MEMORY.md`, then the cards they go to most
  (familiarity, below), capped (`location.listLimit`), never repeating the
  current place, Around you, or what On your mind shows (`exclude`, so the
  context engine runs memory's prefetch before `whereabouts`). Fuzzy recall is
  the character's own `recall` (see [memory](memory.md)), which only reaches the
  world wiki at their knowledge depth.
- **Familiarity** (`memory/familiarity.ts`, retained store `"familiarity"`, one
  record per character): what they did with someone or somewhere, never what
  they were shown (that would feed itself). Location notes the place of every
  activity started; a message makes its sender familiar to each recipient, and a
  chat of six or fewer to the sender (`usesOfMessage`, from Messaging's
  `message` events in `index.ts`). One use per episode of
  `memory.familiarity.episodeHours` (24), timed at its latest contact: ten days
  of contact count ten times, one long party once (the spacing effect;
  simulated, a 10-minute window let one evening with a stranger outrank a
  twice-weekly clubmate for a week). Scored as ACT-R base-level activation
  `ln Σ age^-d` (`decay` 0.5), keeping the `recent` (4) uses exactly and
  estimating older ones from the count (Petrov's hybrid). A page that moved
  since (seen, a note) counts as one more use, so a world with no history ranks
  like recency. It ranks **People you know** and **Places you know** (working
  knowledge) and, among what a turn's cues brought up, raises what they know
  best in On your mind; it never adds a page or changes depth. Nothing ever
  lists one id twice in a turn.
- **State**: `"location"` store, one `LocationRecord` per character or player:
  `placeId`, `since`, optional `trip` (task id, destination, depart/arrive at
  the lease's end, places passed with sim times, usual minutes, and for walking
  over a `purpose`: what they came for and the minutes planned). Closed form of
  sim time (`positionAt`); no record means the `home` on the world character
  card.
- **`where` on `start_task`**: required plain string (id, name, alias, or the
  character's words). Words that are no exact place are matched against their
  own place pages (memory's `places`, `placeMeant` in `location/register.ts`):
  moving somewhere (a trip or a walk over), a word in common is enough; for a
  spot where they are, only a name or alias. One match is that place; several
  are refused (`kazusa-results#where-which`) with each, to say which; none is a
  `spot` where they are. A travel category with words that are no place says
  "You don't know the way to …" and leaves them where they are: a trip needs a
  route. A travel category (`location.travelCategories`) is a trip scaled to the
  task's duration; any other activity elsewhere walks over at the usual pace and
  checks in on arrival (`checkInAt`); an activity too short for that walk is
  refused with the usual time before any judgment ("Getting from X to Y usually
  takes 13 minutes, which doesn't fit in this 10-minute activity…"): the walk
  counts against the duration, and a check-in after the end is a hard error the
  model must hear. Planning the route is the model's job. `where` also resolves
  a backticked id inside a label (``Library `school_library` ``), the form
  prompts show. Mid-trip starts stop at the place being passed; `delay_task`
  moves a trip's arrival. Journal payloads carry `where`, `from`, `arriveAt`,
  `usualMinutes`, `spot`.
- **Judgments (`judgment.ts`)** follow Perception's decision pattern: rubric in
  `shared/skills/location-judgment/SKILL.md` frontmatter, one `choice` question,
  the direct decision call (§3.4) owned by the acting agent,
  `purpose: "location.<question>"`, likelihood words mapped to probabilities
  (`location.likelihood`) and a seeded roll; `location.fallbackLikelihood` per
  question (`notice: unlikely`). The only question is `notice`. **Getting in is
  not judged**: arriving puts the character at the door, and whether it opens is
  theirs to play out from the place's description, which saves a decision call
  per trip. So the rules a character needs at the door (opening hours, locks)
  belong in a place's `summary`, which is all a known place shows. Judged by the
  model, entry came back `likely` for half of all public places (a fifth of
  moves failed, Airi was shut out of her own dorm twice), and the refusal
  reached the visitor before the walk.
- **Every arrival is a lease's end**: the wake at a lease's end calls
  `onDeadline` → `location.settle`, which settles the arrival (sightings both
  ways) and returns the arrival line ("You've arrived at …, with about 45 min
  planned here"), which Perception says in place of the deadline check-in.
- **The place is physical only; conversations are huddles** (Messaging). After
  every move Location's `moved` handles what changed for others: leaving takes
  the mover out of the place's huddles (`leavePlace`) and is seen, without a
  judgment, by anyone who had noticed them; arriving is a sighting both ways
  (`arrive`: the arriver notices each group there; `comes`: each occupant
  notices the arriver); and every future crossing of the new plan with others'
  (`encounters.ts`) is a `cross` sighting, or a `meet` where two walking toward
  each other on one connection meet partway (solved from both stretches; the
  pass-pass crossing near it is suppressed). Head-on walkers always meet.
- **Sightings** are `foreseen` stimuli in the observer's `:tasks` session, id
  `sighting|<kind>|<subject>|<place>|<at>`, held until their moment. Location's
  `confirm` re-checks positions, expands the subject to their whole huddle there
  (one judgment per group, its first member standing for it), judges `notice`,
  writes the sighting to the observer's ledger (`location.noticed`), and returns
  its text, naming the group and its huddle address ("You see Airi
  `airi-kurimura` and Natsu `natsu-yutori`, talking (chat:huddle:…), here."). A
  standing observer adds standing people to their record's `noticed`, which a
  move clears. Someone passing through (either side mid-trip) is still sighted,
  judged, delivered and kept in the ledger, so "I saw you zoom by" works, but
  never enters `noticed`, which means who is here now. Noticing is one-way.
- **With you** lists noticed people and your own huddle's members there, with
  their activity and huddle: its category for anyone, its description only
  within your own huddle. Noted for optimization: busy places mean many `notice`
  judgments, uncapped for now. Overhearing is a later feature.
- **RPC** operator `location.place`; **the played character moves**
  `POST /kazusa/move` `{ placeId }` (who moves is whoever the person plays,
  never the request; with no lease they go straight there through the same
  `place()`: seen arriving and leaving, out of their huddles; 409 while
  watching); taking someone over stops a trip at the place being passed
  (`halt`); a played character shows what the person says they are doing
  (§3.10), or nothing, in others' **With you**; **read models**
  `GET /kazusa/places`, `GET /kazusa/locations`; **SSE** `location` on every
  record write (place, trip start, arrival, `noticed` change) and `journal` for
  each confirmed sighting (`location.noticed`; the timeline reads it back from
  the observer's `:tasks` ledger metadata like any task row).
- **Known gap**: a lease started before Location existed has no `where`, so its
  holder is treated as at `home` until their next `start_task`.

### 3.7 `src/stage/` — Onstage and Offstage

- A character is **offstage** when they aren't simulated, to save cost with a
  large cast. One retained `"stage"` keyed store, `{ onstage, since }` per
  character; no record means `stage.defaultOnstage` (default `true`). The record
  also says who plays them (`playedBy`, `playedSince`; §3.10): `isOnstage` is
  "in the world", `isSimulated` "their own model plays them". Every registration
  reads the same store; no mirror.
- `stage.cast` lists who starts onstage when `defaultOnstage` is `false`; the
  setup guide writes the player's pick there, and `clock.startAt` for when a new
  world's time begins.
- Offstage, nothing happens to them: Perception's `drainState` holds their inbox
  unjudged (like a paused clock), Taskman projects no wake and the idle
  supervisor skips them, and Location leaves them out of `participants()`,
  `placeOf` (nobody can speak to them aloud) and sightings (`presentAt`). Texts
  still reach their ledgers and wait.
- `stageControl` (`stage/register.ts`) runs the effects. Going off: interrupt
  speech, drop the wake, `location.exit` (seen leaving, out of huddles), forget
  held sightings (`forgetForeseen`; texts still wait). Coming back: desires
  resume from where they were (`resumeAfter`), `location.enter` (record re-sent,
  seen coming in), wake re-projected (the overdue lease checks in at once),
  inbox drained. A turn already running finishes; the gates hold back what it
  sets off.
- A group brought on in one request (`together`) doesn't sight each other:
  nobody walked in, the same as a cast that starts onstage. Only those already
  there do. Paired sightings are quadratic in a place's crowd and nothing drains
  them while paused: live, four All on for 143 characters held 7,208.
- `POST /kazusa/character/stage` `{ ids, onstage }` (one group per request);
  `CharacterStatus.onstage` and `offstageSince`; capability `stage`.

### 3.8 `src/scene/` — Scene Art

- The art the client's Scene view (a huddle drawn as a visual novel) needs. No
  model or decision call, nothing characters read, and the server never picks a
  picture for the time of day: the client does, from sim time.
- **Portraits** (`portraits.ts`): `workspaces/<id>/portraits/<name>.<raster>`,
  whole figures named like the stickers (`[<outfit>-]<mood>`; a name starts with
  an outfit only when `stickers/stickers.json` declares it, the longest that
  fits, so `school-uniform-happy` is `school-uniform`), plus optional
  `portraits.json` (`size`, `eyeline`, and `placement` by outfit word, `""` for
  none, or by picture name: `centre`, `floor` and `eyes` (where the figure is
  across the picture, where it stands and where its eyes are down it, each 0–1)
  and `scale`, which draws the character as tall as they are, all written by the
  importer, and a hand-set `offset`; a bad field is ignored). The default, what
  the figure rests in, is in the usual clothes: `neutral`, else `calm`,
  `content` or `happy`, else the first; none (not drawn) when every picture is
  of an outfit. `GET /kazusa/portraits?id=`, `GET /kazusa/portrait` (served like
  stickers), `CharacterSummary.portraitUrl` (one `stat` for a character without
  portraits, up to three with them: the folder, `stickers/stickers.json` and the
  picture; the folder is listed again only when its mtime or that file's
  changes).
- **Backdrops** (`backdrops.ts`): a shared library, `shared/backdrops/<set>/`
  beside the World Wiki, pictures named `[<state>-]<time>` (a state only when
  the set's `backdrops.json` declares it). Location reads the library with the
  map (`World.backdrops`): a place's `backdrop` must name a set with a picture,
  `backdropOf` resolves it up the `parent` chain, the library's changes reload
  the map and send SSE `places` (a library made while the Gateway runs is
  watched from when it appears). `GET /kazusa/places` carries `backdrops` and
  `times`; `GET /kazusa/backdrop` serves one picture.
- A line's **face** is Messaging's (`messaging/faces.ts`): `send_message` offers
  the moods of the usual-clothes portraits ([messaging](messaging.md), Faces).
- `scene.times` (`config.ts`): the world's times of day,
  `{ name, from: "HH:MM" }` in sim time (UTC), sorted, unique; default day
  06:00, dusk 17:00, night 19:00.
- Names everywhere follow `PICTURE_NAME` (`src/pictures.ts`, shared with
  stickers): lowercase words joined by `-`. Raster only; capability `scene`.
  `splitPictureName` (`@kazusa/client`) says which outfit a name belongs to. The
  Wiki refuses a new picture that would land in another outfit than the one
  chosen, and a new outfit whose word would take pictures already there
  (`takenByOutfit`); its dialogs and the routes check with the same functions.
- Design and art layout:
  [visual novel](../../kazusa-client/references/visual-novel.md) §6 and §8. The
  art is imported by each world's own tools ([importing](importing.md)).

### 3.9 `src/stats/` — States

- Values a world defines in `shared/stats.json` (text, shipped with the world,
  edited in Settings → States), held in the `"stats"` store: on a character, on
  one character's view of another, or on the world. Full design:
  [states](status.md).
- A state records where things stand and never tells a character who to be. It
  is a **fact** they have to live with (money, the week it is: they act on it)
  or a **meter** of where things stand (how one person regards another: it
  follows what they remember and does not steer them). Measured: a meter set by
  hand changes no behaviour, the history behind it does. Anything that must
  happen at a level needs code or the system agent to read the state.
- A value changes only where the character's own model already runs, never by
  the attention decision: awake, by `changes` on `start_task` (a
  `TaskExtension`) or `change_state` mid-activity; when they look back, with
  what it taught them (`reviewed`, for values with a rubric); or by hand
  (`POST /kazusa/stats/set`, the system agent's `set_state`).
- `outfit` is built in: its values are each character's own outfits, and
  `send_message` offers the stickers and faces of what they wear
  (`stats.wearing`), or where that outfit has none, those that name no outfit.
- Characters read `### Your state` in the situation message; the client reads
  `GET /kazusa/stats` and SSE `stats`.
- There is no `on: "player"` any more: the person is nobody in the world, and
  the character they play holds ordinary character states.

### 3.10 Playing a character (`src/player.ts`, `stage/register.ts` `playControl`)

- **Two kinds of id.** Every in-world person is a character agent (Sensei
  included: a `workspaces/sensei/` makes them one). The person at the keyboard
  is the **operator**, `user:<id>` from `config.user` (`operatorOf`, with
  `isUser` and `personName`, in `identity.ts`), outside the world: they talk
  only to the console, one to one, in their **console chat** (`validateMembers`
  refuses any other chat with a `user:` id), and nobody in the world reads or
  reaches them. Everywhere else, groups included, they take part as the
  character they play, by design. A character's own chat with the one the
  console wears is an ordinary in-world chat (§3.11). Auth still knows only a
  role; the operator id becomes per-person with the collaborator PR (auth §PR
  4).
- **Who plays whom** is the Stage record (`playedBy`), one character per person
  and one person per character, never the one the console wears. `createPlayer`
  reads it (`playing()`; `playingNow()` and `owns(audience)` synchronously, from
  `stage.playingNow`, for stream filtering, warmed at `gateway_start`).
  `POST /kazusa/player { characterId | null }` (permission `play`) switches; SSE
  `player` follows; `GET /kazusa/world` and `GET /kazusa/chats` carry `operator`
  and `player` (`null` while watching).
- **Taking over** (`playControl.take`): offstage ones come on already played
  (`stageControl(..., person)`), then the running turn is stopped
  (`stopBrainRuns`: its abort signal cancels the model request in OpenClaw,
  later tool calls are refused, speech stops between bubbles; a turn handed over
  a moment before that starts after it stops as it starts, since a run checks
  the stage's index of who plays whom, `playedNow`, which also holds after a
  restart), the activity ends (`taskman.end`: a `task.stopped` row and journal
  event; `desires.settle` holds levels with no effects; `location.halt`), the
  wake goes, and the inbox drains to the person. Each step after the record is
  best-effort: a failure is logged, never half a switch.
- **While played**: Perception judges nothing and hands the model nothing
  (`toPlayer`): what arrives is marked read (read receipts; after hand-back the
  inbox marks what the person left unanswered) and dropped, their own check-ins
  included. Sightings are not confirmed: who arrived while they were played is
  in no ledger and not in `noticed` (still to do). No wake, no idle check-in
  (`simulated`). Desires hold still. HTTP sends go out as the character
  (`messaging.send(..., byPlayer)`), unpaced, into their own ledgers as if their
  model had said them. `actorFor` decides who a request acts as: the operator
  for their console chat (its session key, which has no owner; or a new chat
  naming them among its members; or one to the console's member alone while
  watching), else the character played, whose own `members: [arona]` is their
  own in-world chat with her. `byPlayer` rides on the delivery and the stimulus
  (what Perception keeps for the timeline).
- **What the person has them doing** (`StageRecord.activity`, set by
  `taskman.setPlayed` through `POST /kazusa/player/activity`): one of
  `taskman.categories` (sent as `world.activities`) and, if they like, their own
  words, for **With you** and the client. Not a lease: it has no end, wakes
  nobody and moves no desires. Rows go in their `:tasks` ledger as for any
  activity. It ends when the person changes it, goes to another place, or stops
  playing (`finishActivity`, before the hand-back turn reads that ledger).
- **Handing back** (`release`): desires resume from `playedSince`, the wake
  returns, and an idle check-in follows; with no activity, `task-lifecycle`
  picks what is next. What was said as them is in their chats like anything
  else, so it gets no turn of its own: if their stories are kept, they look back
  on it too and keep what is worth it (memory.md §7.8). An activity nobody said
  a word in stays in the ledger alone.
- **Going offstage**: a group sent off skips whoever is played (they stay on); a
  played character can't be sent off or deleted on their own.
- **No states of the player**: `on: "player"` entries in `shared/stats.json` are
  skipped with a warning (status.md §6), and a file that doesn't read refuses a
  save from the States page rather than erase it.
- **The console** knows the operator from the chats of who it wears, and who
  they play from one situation line (`kazusa-deliveries#operator-playing` /
  `#operator-watching`).

### 3.11 The console (`src/console.ts`)

- **Two brains, one member.** OpenClaw's `agents.defaults.systemAgent.agentId`
  is `console`, a hidden agent outside the cast (`castOf` leaves it out of every
  roster, wake and desire). It wears a cast character, the one the world's
  `package.json` names in `kazusa.systemAgent` (Settings → General), or nobody,
  when it is its own member. The console chat is that member and the operator;
  recall and stories read it by member id, so the worn character remembers it
  and the console recalls their memories.
- **Routing** (`brainFor`, in Messaging's `receive`): a line reaching the
  console's member in their direct chat with a person goes to
  `agent:console:brain`; every other line they hear goes to their own brain. A
  person is in no other chat, so no character's or guest's line reaches the
  console.
- **Acting as them** (`speaksAs`): the console's turns read the worn character's
  page, `MEMORY.md`, ledgers and recall, not their place, activity or inbox,
  plus `kazusa-deliveries#console-wearing` and `#console`; wearing nobody,
  `#console-nobody` is its page and no roleplay prompt is loaded. Its tools act
  as them: `send_message` and `list_chats` only in the console chat,
  `recall`/`remember` on their memory. `start_task`, `delay_task`, `speak`,
  `create_group`, `manage_chat`, `manage_friend` and `change_state` are denied
  in `base.json`, and the messaging ones refused in code too.
- **A person's chat is the console's.** Every other brain, the worn character's
  own included, never sees a direct chat with a `user:` member in its inbox,
  recent chats or `list_chats`, and can't write in one
  (`kazusa-results#persons-chat`); it reaches it through recall and stories
  only. The worn character's system prompt gets `kazusa-deliveries#console-face`
  after their page, so they know the console is theirs and send world changes
  there. The console is never offstage, and has its own model and reasoning
  (Settings → Models, System agent), so a change of face never changes them.
- **Exclusion**: the played character is never the console's face, and the other
  way round (`POST /kazusa/player` refuses, `general/save` refuses, the pickers
  leave them out). A changed face stops the console's run and drops its queue;
  the old console chat stays, read-only, in that character's memory.
- **Migration**: `scripts/system-agent.mjs` turns an old system agent's entry
  into a plain character entry and adds `console` before OpenClaw reads the
  config; `migrations/0151-arona-in-world.ts` removes her `IDENTITY.md`,
  `SOUL.md` and `USER.md`, which her in-world turns would otherwise read.

## Engineering and runtime operation

### Migrations (`src/migrations/`)

A change to a world's existing data that a release needs runs once per world
when the Gateway starts (`runMigrations`, the `"migrations"` store records each
that finished; one that fails is logged and tried again next start, and the ones
after it wait). One file per pull request, named for it: `0082-play-as.ts` is
#82. Migrate what can be moved safely; history that would mean rewriting the
message database or OpenClaw's session ledgers is left as read-only history
rather than re-keyed. `0082-play-as` moves `user:<x>` (the operator) onto the
character `<x>` whose World Wiki page was theirs: wiki `peer_id` lines and
`[[user:<x>]]` links in every workspace, states held toward them, their map
position, familiarity, and the person plays `<x>` when the world was played the
old way. Their old chats with characters stay readable among other people's
(`/kazusa/observe/chats`), not as their own.

### Browser authentication and permissions

Use [auth](auth.md) for role enforcement and the OSS/Cloud boundary. The server
access foundation adds `KAZUSA_AUTH_MODE=local|public`, a shared
method/path/permission policy, an uncached `/kazusa/access`, and guards in both
the Next proxy and plugin registrar. Local defaults to owner; public forces
visitor. Keep the Gateway credential server-side and fail closed if missing.
Messaging uses the same registrar as the other routes. Native Gateway-auth
handlers retain their caller authority. See the separate
[implementation tracker](auth.md). Visitor caching and SSE fan-out belong to a
deferred OpenRP PR.

### Runtime and code conventions

- **Character Tool Surface (`tools.profile` + `tools.alsoAllow`)**: characters
  inherit native `minimal` plus `tools.alsoAllow`: `start_task`, `delay_task`,
  `send_message`, `create_group`, `speak`, `list_chats`, `manage_chat`,
  `manage_friend`, `recall`, `remember`, `view_image`, `skills_read`. Memory
  goes through tools, not files; ARONA keeps file access. **Character skills**:
  OpenClaw shows each character the world's `shared/skills`
  (`skills.load.extraDirs`) and their own workspace's `skills/` and
  `.agents/skills`, a copy there replacing the world's for them alone. There is
  no `agents.defaults.skills` list: Kazusa's own ten skills are
  `skills.entries.<name>.enabled: false` (Kazusa reads them itself), and
  OpenClaw's bundled ones are hidden by
  `skills.allowBundled: ["kazusa:no-bundled-skills"]`, a name no skill has,
  since OpenClaw reads an empty list as "all" (set by setup from
  `apps/kazusa/base.json`). Repo skills (`kazusa`, `typescript`,
  `world-building`, …) reach only ARONA, as her own: her workspace's `.agents`
  is a copy of the repo's, rewritten by `scripts/system-agent.mjs` before every
  Gateway start (a link broke when Kazusa's folder moved, and FAT32/exFAT drives
  can't hold one), so an edit to the repo's reaches her at the next start.
  OpenClaw keeps each session's skills as a snapshot and rebuilds it whenever
  anything under `skills` in the config changes (hot config). So `src/skills/`
  gives each skill characters can read a revision in its entry
  (`config.kazusaRevision`, a hash of where its copies are and their names and
  descriptions): a new one is what makes every character's next turn see a skill
  added, removed, copied or redescribed. It does this on `gateway_start`,
  through `refresh_skills`, and within a second of an edit: one recursive
  watcher per process (`skills/watch.ts`) over the world's `shared/skills`, the
  workspaces' skill folders and Kazusa's defaults. OpenClaw's own
  `skills.load.watch` stays `false` (one watcher per workspace ran out with a
  large cast). Bodies are read when a skill is opened, so an edit to one needs
  nothing. Our loaders cache files until `clearSkillCaches()`, which the watcher
  calls. The repo's `.agents/skills` reach ARONA through her workspace's copy,
  not `extraDirs`. `tools.deny` keeps `group:sessions`, `message`, and `gateway`
  (the updater included in `minimal`). `tools.exec.applyPatch.enabled: false`
  prevents implicit patch access from `write`; ARONA explicitly enables it in
  her native exec override. `tools.toolSearch: false`: with a dozen tools, Tool
  Search's three control tools cost more than they save, and models route calls
  through its generic `tool_call`. `tools.codeMode.enabled: false` for the same
  reason: models whose catalog prefers code mode (GLM-5.3-flash) otherwise get
  every tool behind one `exec`, and live Airi looped
  `exec("return \"NO_REPLY\"")` for five minutes, holding a Gateway stop open.
  `clock_*` stay registered for operators but are not allowed for characters.
  Everything a roleplaying character must not reach is excluded by omission:
  shell, web, browser, UI, nodes/computer, Gateway/plugin management, media
  generation, goals, `ask_user`, and `session_status` (whose presence also adds
  a "use `session_status` for the exact time" line to the system prompt). A
  deployment widens the surface in its own `openclaw.json` (global profile plus
  `alsoAllow`, or a per-agent profile/allowlist); a tool from a new plugin is
  unavailable until allowed there.
- **System console**: native `agents.defaults.systemAgent.agentId` is `console`
  (§3.11). Ordinary characters, the one it wears included, inherit the common
  global policy and workspace-only file access, without per-agent tool entries.
  Only the console selects `full`. Its tools belong to the app, not the world:
  `systemAgent` in `apps/kazusa/base.json`, which a world's config `$include`s
  from `world/.state/kazusa/system-agent.json`, rewritten by
  `scripts/system-agent.mjs` before every Gateway start (`npm run dev` and
  `npm run gateway`) with its workspace (`.state/kazusa/console`), name and
  `cwd`. Its entry in `openclaw.json` is the include alone: OpenClaw refuses
  every write under `agents.entries` while an entry has keys beside an
  `$include`. Its allowlist names the `kazusa` plugin, so every Kazusa tool,
  including any added later, is hers with no config change, plus the file and
  web built-ins and `exec`. Characters stay on `minimal` with an explicit
  `alsoAllow`, so a new tool reaches none of them unless it is listed there. Her
  runs have their own limits (`perception.systemAgent`). For every character,
  near the limits only `send_message`, `speak`, `create_group` and
  `continue_work` still run, so a run can report before it ends, and
  `start_task` and `delay_task`, so it can always move on. A run's time limit
  (`maxThinkingSeconds`) counts only its model calls, summed from OpenClaw's
  `model_call_started`/`model_call_ended` hooks; waiting on a tool (typing, the
  floor, a paused world) spends none of it, so the host's wall-clock turn
  timeout is off for brain runs (`timeoutOverrideSeconds: 0`). Code execution,
  `process` and `openclaw` delegation are denied; `exec` (a shell) is allowed so
  she can fetch and crop pictures. It starts in the world's folder and nothing
  holds it there: it runs as whoever runs Kazusa; native `cwd` selects
  `apps/kazusa` for coding while identity/memory remain in her character
  workspace. File tools enforce that coding directory. Her workspace's `.agents`
  copy exposes these architecture guides without adding a workspace-root
  `AGENTS.md`. Use native `skills_read` for complete installed guides.
  Perception admits its input immediately, even paused; her messages go out at
  once, unpaced, and her message, chat-management and task tools skip the pause
  wait. Simulation time, task deadlines and ordinary characters remain frozen.
  Offstage and custody gates still apply. How it works is
  `kazusa-deliveries#console`; the common jobs (characters, wikis, places) are
  the `world-building` skill, and whole worlds are `world-project`. Both live in
  `.agents/skills/`, so coding agents working in this repo get them as well as
  every world's system agent, whose workspace `.agents` is a copy of the repo's.
  Long jobs survive the run limits, and a full context, through a project file
  and `continue_work`, which starts a fresh run once this one ends
  (`perception/continue.ts`), up to `perception.systemAgent.maxContinuations`
  runs without the user speaking. Retained consumers use the host-injected
  `api.runtime.config.current()` rather than retaining `api.config` for live
  agent/identity/workspace lookups. `GET /kazusa/world` carries `world.console`
  (`member`, `agent`) for the operator alone. Never infer administrator status
  from a name or biography.
- **Time Shown to Characters**: one format everywhere, `formatSimTime` in
  brackets. Every assembled user message (the background message, deliveries,
  the situation message) opens with `[<sim time>]`, which stops OpenClaw from
  adding its own envelope stamp; check-ins carry no extra stamp.
  `agents.defaults.userTimezone: "UTC"` covers anything the host still stamps.
  OpenClaw's retired `agents.defaults.envelopeTimestamp`/`envelopeElapsed` keys
  are rejected by 2026.10.5. The system prompt's `## Temporal Context` (the real
  date) has no config, so `src/host-prompt.ts` removes it with
  `api.registerTextTransforms`. The same file removes the host's assistant
  framing for characters (`You are a personal assistant...`, `## Tooling`
  through `## Documentation`, `## Messaging`, `## Runtime`, the machine's paths,
  missing-file entries); the system agent keeps it. Those transforms have no
  agent scope and also run over every message, so each one looks ahead for the
  Runtime line, which only a system prompt has. It also removes the note the
  host adds to room events ("Default: stay silent", "use message(action=send)"),
  which reached the model on every delivery. Its runtime-context message can't
  be dropped and comes last on every model call, after each tool result too, so
  it becomes a single space: as "…" it read as the player answering, and ARONA
  replied to "another ellipsis" after every send. An OpenClaw upgrade that
  renames any of this brings it back: check a captured prompt after upgrading
  (`llm_input` shows the system prompt after the edits, but messages only before
  them; a `RegExp` subclass registered last as a transform sees what is actually
  sent).

- **Zero-Build Jiti Execution**: OpenClaw runs `./src/index.ts` directly via its
  runtime TypeScript loader. Never add a build step (`tsc --build`, `tsup`, or
  `npm run build` artifacts); code edits take effect on the next event.
- **Zod Boundary Validation & Strict Types**: Validate all plugin configurations
  (scoped under `plugins.entries.kazusa.config.<module>.*`) and Gateway RPC
  inputs with **Zod** schemas. Never use `any`, hand-rolled `typeof` chains, or
  unverified `as unknown as T` casts.
- **Zero Legacy Tech Debt & Greenfield Purity**: Kazusa is an unreleased,
  greenfield framework. Never introduce transitional backward-compatibility
  shims, dual-type unions (`T | LegacyT`), deprecated migration fallbacks, or
  temporary adapter branches. When an architectural contract or signature
  evolves (e.g., standardizing on `DecisionBatch`), cleanly refactor all types,
  call sites, and unit tests in one atomic step. Never hedge or leave obsolete
  interfaces or runtime checks in the codebase.
- **OpenClaw Runtime Pitfalls (verified live on 2026.10.5, 2026-10-27)**:
  - The plugin may be registered several times per process (§3).
  - Each character's workspace differs from the Gateway's (`./workspaces`), so a
    character's turn borrows the Gateway's Kazusa only through a registry that
    already holds its model's provider plugin. OpenClaw starts a provider plugin
    with the Gateway only if config names one of its models or its entry has an
    explicit hook policy, and Kazusa's model pick lives in its own store. So
    `apps/kazusa/base.json` gives every provider plugin
    `hooks.allowPromptInjection: true` (the default behaviour; it only changes
    startup). A world's `openclaw.json` is written once, at setup, so
    `scripts/plugin-startup.mjs` brings it in step with a later Kazusa before
    the Gateway starts: it loads and allows, by its manifest id, any plugin path
    `base.json` gained since, and gives a provider added since that policy.
    Without it each character's first turn reloads every plugin, a whole Kazusa
    included (~3 s and ~29 MB each; with 146 characters the Gateway ran out of
    heap). The brain channel's `outbound.sendText` exists for the same reason:
    OpenClaw takes a channel from the Gateway's registry only when it can send,
    and any cron run for an agent looks up its channel. It sends nothing and
    answers `outcome: "not_sent"`: a fake success would append OpenClaw's
    restart-recovery notice to the brain transcript, and an error leaves a
    delivery intent to retry.
  - Inside an agent run, write another session's transcript only with the strict
    append (§3.2).
  - `readSessionTranscriptCatalogPage` items have no `__openclaw`/raw field.
    Read structured ledger metadata with
    `readVisibleSessionTranscriptMessageEntries` (needs the session id from the
    session entry). Catalog pages remain right for chat text and sender
    attribution.
  - User turns are stamped with host wall time at the LLM boundary (§3.4),
    including the host's own retry notes ("The previous attempt did not produce
    a user-visible answer…"); live, Natsu took that stamp for 2:42 am. The
    conventions skill tells characters such stamps are not their time.
  - A bare `catch {}` around SDK reads hides these failures. Log a warning.
  - A Gateway stopped mid-turn tombstones the brain session (§3.4). Ctrl+C
    drains running turns for up to 315 s, bounded by provider timeouts (a hung
    model call holds it to the end).
- **Live runs**: keep the sim clock at 1x or paused and `clock.advance` to just
  past the next lease end once every brain is idle; at x60 a model turn costs
  half a sim hour and check-ins land far too late. Read turns from
  `.state/agents/<id>/agent/openclaw-agent.sqlite` (`transcript_events`). The
  situation message is not kept, `openclaw proxy run` breaks model calls and the
  cache trace redacts. Operating notes and findings:
  [location live run](location.md).
- **Atomic Markdown Writes**: When mutating Markdown files, always write to a
  temporary file in the same directory and atomically `rename(tmp, target)` so
  concurrent reads never see partial writes.
- **Colocated Vitest Suite**: Place unit tests alongside their implementation in
  `src/**/*.test.ts` (keep test-only in-memory stores inside `*.test.ts`, never
  in production files). Verify changes with:
- `npm test` (`vitest run`)
- `npm run typecheck` (`tsc --noEmit`)
- Targeted `prettier --check` and `eslint` for touched files. Root `format` and
  `lint` scripts rewrite files; avoid them in a dirty worktree.
