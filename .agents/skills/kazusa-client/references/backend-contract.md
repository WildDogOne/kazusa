# Kazusa Client ↔ Backend Contract

## Contents

1. Why the client doesn't use the native Gateway
2. Transport and conventions
3. Routes: existing and proposed
4. Live updates (SSE)
5. Frontmatter and structured-data rules
6. The world journal
7. Capability matrix

---

## 1. Why the client doesn't use the native Gateway

OpenClaw's Gateway exposes a typed WebSocket control plane: `sessions.list`,
`sessions.preview`, `chat.history`, `cron.*`, `agent`/`chat`/`presence`/
`tick`/`cron` events, plus plugin-registered RPCs such as our `clock.*`. It
would technically be possible to build the UI on it. We don't, for these
reasons:

| Concern      | Native Gateway WS                                                                                                                                                     | Plugin read model (`/kazusa/*`)                                                                                          |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Auth         | Device identity, signed `connect.challenge`, pairing. An authenticated client is trusted at **full Gateway scope** (agents, config, exec). Can't go to a browser.     | `registerHttpRoute({ auth: "plugin" })`, with the token held server-side by the Next proxy. Narrow, read-mostly surface. |
| Data meaning | Native transcripts are agents' **private prose projections** (OpenClaw roles, catalog clipping, prose monologues). `client.md` already forbids `chat.history` for UI. | Canonical stores and structured ledgers, with sim time, sender attribution and frozen audiences.                         |
| Events       | Not replayed. `agent` streams are raw model deltas. That's noisy at 300 agents and leaks model internals.                                                             | Curated events; reconnect refreshes snapshots and history endpoints.                                                     |
| Coupling     | Tied to OpenClaw protocol and schema versions.                                                                                                                        | Our Zod contracts in `@kazusa/client`.                                                                                   |

The plugin runs **inside** the Gateway process and has in-process SDK access:
keyed stores, `readSessionTranscriptCatalogPage`, cron, agent lifecycle event
subscriptions, and Decision Model results. So "reading OpenClaw via the Gateway"
means the plugin reads it and adapts it into our contract. If an operator signal
is ever needed in the UI (health, the next cron wake), add a plugin route that
reads it in-process. Don't open a WebSocket from the proxy.

The existing `clock.*` Gateway RPCs stay for CLI and operator use. The client
gets the same `Clock` module through HTTP (§3).

## 2. Transport and conventions

- Requests flow browser → `app/kazusa/[...path]/route.ts` (shared
  `KAZUSA_ROUTES` method/permission policy; same-origin check on POST;
  `OPENCLAW_GATEWAY_TOKEN` and server-resolved viewer role forwarded
  server-side) → plugin route.
- **Every new route needs a policy in `@kazusa/client`, including routes kept
  private from the browser proxy.** Both boundaries enforce it. See
  `kazusa/references/auth.md` for local/public modes and later cloud work.
- Plugin routes use `match: "exact"` with **query parameters, not path
  parameters** (`/kazusa/character?id=alice`). This fits the exact-match
  registration and the proxy's fixed map.
- Each plugin module that serves UI owns an `http.ts` adapter. Domain logic
  stays in the module (`messaging.ts`, `taskman.ts`, …). The adapter only
  validates input with Zod, calls the domain, and returns `satisfies`-typed wire
  objects.
- Caller identity comes from plugin config (`user`), never from request bodies.
  This follows the existing single-player rule.
- **Time:** wire timestamps are epoch-ms **simulation** time. Internal ISO
  strings (`ActiveTask.startedAt`) are converted in the adapter.
- **Actions:** a `ChatMessage` may carry `type: "action"` (absent means speech):
  something the sender does where they are, in third person without their name,
  with plain `text`. Render it as narration ("Kazusa sets the textbook on the
  desk"), not a bubble. System lines (joining, leaving, renaming) arrive the
  same way.
- **Ordering and paging:** use each endpoint's `nextCursor` + `hasMore`, never
  infer continuation from page length. Message cursors use `sequence`. Timeline
  `seq` orders events but is noncontiguous, and two can share one; `id` tells
  them apart; `before`, `after` and `nextCursor` currently use simulation
  timestamps. Both timeline query directions return newest-first. Strict
  timestamp bounds can skip events sharing a page boundary timestamp; fixing
  that requires a backend cursor change, not a client sequence-gap recovery
  loop.
- **Errors:** `{ error: string }` with an appropriate status, matching the
  existing `sendJson` behavior.
- **Greenfield rule:** when a contract changes (for example `/kazusa/agents` →
  `/kazusa/characters`), refactor the plugin, the schemas, the proxy and the web
  app in one atomic change. No aliases or dual shapes.

### Visitor reads in Next's cache

Every visitor is shown the same, so a visitor's GET (not a stream, a picture or
`world`, which carries `serverNow`) goes through `readShared` in
`apps/web/lib/proxy/visitor-read.ts`: a `use cache` function (Cache Components
is on in `next.config.mjs`) with `cacheLife({ revalidate: 1, expire: 2 })`. Next
shares the read among everyone asking and keeps the answer in memory; 100
readers at once make one Gateway read. A refusal is passed on as the Gateway
gave it; no answer at all is a 502, never a second try per reader. An owner's
reads are never kept.

The one thing Next can't do is learn from the Gateway that the world changed:
`revalidateTag` only works inside a request, and a stream outlives the request
that opened it. So `lib/proxy/world-changes.ts` counts the events on every
proxied stream (`connected` excepted) and on writes through the proxy, and the
count is an argument of `readShared`, part of its cache key: a browser
refetching because of an event never gets the answer from before it. Under Cache
Components the page reads who is looking inside `<Suspense>` after
`await connection()`, and no route sets `dynamic`. In unit tests `use cache` is
an ordinary call: mock `next/cache`.

## 3. Routes

### Existing (messaging; authoritative spec in `kazusa/references/client.md`)

| Route                                                                   | Notes for this client                             |
| ----------------------------------------------------------------------- | ------------------------------------------------- |
| `GET /kazusa/agents`                                                    | Use `/kazusa/characters` instead                  |
| `GET /kazusa/chats`                                                     | Player's chats ("Mine")                           |
| `GET /kazusa/messages`                                                  | Player-audience history                           |
| `POST /kazusa/send`, `POST /kazusa/chats/manage`, `POST /kazusa/typing` | Unchanged                                         |
| `GET /kazusa/events`                                                    | Shared player/observer stream; no scope parameter |

### Read-model routes (built unless marked proposed)

| Route                            | Response (schemas in `@kazusa/client`)                                                                                                                                          | Backed by                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `GET /kazusa/world`              | `{ user, serverNow, clock: { simTime, speed, updatedAt }, capabilities: Record<Domain, "live" \| "unavailable">, world: { title, accent?, summary? } }`                         | `clock` store; plugin config; `shared/wiki/world.md` frontmatter                                   |
| `POST /kazusa/clock`             | Body: `{ action: "set_speed", speed }` \| `{ action: "advance", minutes }`. Returns the new `clock`                                                                             | Same `Clock` module as the `clock.*` RPCs                                                          |
| `GET /kazusa/characters`         | `{ characters: CharacterSummary[] }`. All characters in one response at ≤ ~1000; add paging only once measured                                                                  | Roster config + World Wiki character frontmatter + `tasks` store + Perception brain state + typing |
| `GET /kazusa/character?id=`      | `CharacterDetail` = summary + profile frontmatter fields + `bodyMarkdown`                                                                                                       | IDENTITY.md + World Wiki card (frontmatter + body)                                                 |
| `GET /kazusa/timeline`           | Params: `before?` \| `after?`, `limit`, `actors?`, `kinds?`, `chats?`. Returns `{ events: JournalEvent[], nextCursor?, hasMore }` (simulation-time bounds; always newest-first) | Structured ledgers + canonical messages + perception decisions                                     |
| `GET /kazusa/timeline/histogram` | **Proposed.** Params: `from`, `to`, `bucketMinutes`, same filters. Returns `{ buckets: { start, counts: Record<JournalKind, number> }[] }`                                      | `journal` store                                                                                    |
| `GET /kazusa/observe/chats`      | Params: `query?`, `member?`. Returns all canonical chats with members and latest preview                                                                                        | `chats` + `messaging` stores, audience-agnostic                                                    |
| `GET /kazusa/observe/messages`   | Same shape as `/kazusa/messages`, any chat                                                                                                                                      | `messaging` store                                                                                  |

### Built: brain trace and usage

- `GET /kazusa/brain/trace?id=<agent>&limit=<1-100>` → `BrainTraceResponse`.
  Folds the visible `agent:<id>:brain` transcript with
  `readVisibleSessionTranscriptMessageEntries`: a turn is one
  `__openclaw.runId`, each assistant message is one LLM call with the `usage`,
  `model` and `provider` the host recorded. Only the current session; text is
  clipped at 8000 characters. A tool call with no result may still have run.
  `run` on the latest turn is what it's doing now and since when: `waiting`
  (handed over, queued in the host), `working` (gathering context, running a
  tool) or `thinking` (a model call under way). A turn without one is over. The
  host mostly drops a call that made no tool call, so `perception/closings.ts`
  keeps each character's last 40 at `agent_end` and the trace puts them back;
  `closing` says if that text was a `note` to themselves, a tool call `typed` as
  text, or `silent`.
- `GET /kazusa/usage?days=<1-3650>` → `UsageResponse`, projected from
  `sessions.usage` with `agentScope: "all"`, called through `callGatewayFromCli`
  (`openclaw/plugin-sdk/gateway-runtime`). `partial` means OpenClaw's cost cache
  isn't `fresh`. During Gateway warm-up the call can return 400 "Session stores
  changed"; SWR's retry covers it.
- Coverage: both read session transcripts. Decision-provider calls
  (`perception.*`) and `subagent.complete` (memory sleep) have no transcript of
  their own, so neither surface shows them unless the host records them.

### Built: how much of its machine the world uses

- `GET /kazusa/machine` → `MachineResponse` (owner only): how much of its
  memory, storage and processor the world uses, and whether each is low.
  `src/machine/` reads the container's own limits and use from `/sys/fs/cgroup`
  every 30 seconds, and the disk the world is on.
- Memory and processor are low at 90% on average over half an hour, never a
  peak: most worlds use all their memory for a moment as they start. Storage is
  low at 80%, unless 10 GB is still free.
- A container without a limit is measured against the whole machine. Outside a
  container there's only the disk: the rest isn't the world's use alone.
- `cpu.max` is the most a container may use, not what its host promises it, so a
  host that promises less can warn of a busy processor before Kazusa does.

### Built: desires

| Route                 | Response                                                                                                                                                                   | Backed by                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `GET /kazusa/desires` | `DesiresResponse = { config: { states, initial, catalog }, records: Record<characterId, DesireRecord> }`. Characters with no record are still in `initial` and don't drain | `"desires"` store + `desires` plugin config (`src/desires/http.ts`) |

Records are the plugin's closed form (`anchorAt`, `levels`, `effects?`,
`drain`), never precomputed levels: a level is a pure function of the record and
sim time, so the client recomputes it from `useSimNow()` and nothing polls. A
record changes only on `start_task`/`delay_task` and `desires.configure`, each
pushed as SSE `desires`.

The timeline's `kinds` are `TIMELINE_KINDS`: the journal's kinds, with
`message.sent` asked for as `message.spoken` (in a huddle) or `message.texted`.
Without either, the route doesn't read messages.

### Built: scene art

| Route                                | Response                                                                                                                                                                                                                                                                                                                                                                                                                 | Backed by                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `GET /kazusa/portraits?id=`          | `PortraitsResponse = { portraits: { name, url, outfit?, mood, placement? }[], default?, size?, eyeline? }`; `placement = { centre?, floor?, eyes?, scale?, offset? }` (where the figure is across the picture, where it stands and where its eyes are down it, each 0–1, a size factor, `[right, down]` in picture pixels). 400 without `id`, 404 off the roster; a character without portraits gets `{ portraits: [] }` | `workspaces/<id>/portraits/<name>.<raster>` + `portraits.json`; `stickers.json` outfits |
| `GET /kazusa/portrait?id=&name=&v=`  | The picture, served like `/kazusa/sticker`; 404 for anything not in a roster character's set                                                                                                                                                                                                                                                                                                                             | Same folder (`src/scene/http.ts`)                                                       |
| `GET /kazusa/backdrop?set=&name=&v=` | The picture, served like `/kazusa/sticker`; 404 for anything not in the library                                                                                                                                                                                                                                                                                                                                          | `shared/backdrops/<set>/<name>.<raster>` beside the World Wiki                          |

- Names are lowercase words joined by `-`: a portrait is `[<outfit>-]<mood>` (an
  outfit only when the character's `stickers/stickers.json` declares the word),
  a backdrop `[<state>-]<time>` (a state only when the set's `backdrops.json`
  declares it). URLs carry the file's mtime as `v`, so they are cached forever
  (`immutable`, `nosniff`).
- `CharacterSummary.portraitUrl`: the portrait the figure rests in (in the usual
  clothes: `neutral`, else `calm`, `content` or `happy`, else the first), found
  with up to three `stat`s per character (the folder, `stickers/stickers.json`
  for its outfits, the picture), never a listing unless one of the first two
  changed. Absent when no picture is in the usual clothes: that character isn't
  drawn.
- `GET /kazusa/places` adds `Place.backdrop` (the place's own set, else the
  nearest area's), `backdrops` (every set in the library with a picture:
  `{ files: { name, url, state?, time }[], states? }`) and `times` (the world's
  times of day from `scene.times`, sorted). The client picks the picture for the
  sim time; the server pushes nothing as time passes. SSE `places` also fires
  when the library changes, or first appears while the Gateway runs. A
  `backdrop` naming no set is a `wiki_lint` problem and the place uses its
  area's.

### Built: general, playing

- `GET /kazusa/general` returns the world's `package.json` as Settings → General
  edits it: `displayName`, `description`, `version` (read-only), `systemAgent`
  (who the console wears, `null` for nobody), `language` (what characters speak,
  a code, `null` for none picked), `defaultUserCharacter`, `defaultGroups`
  (`defaultGroup` and `defaultGroups` together, as written: a group's page id or
  name), `defaultCharacters` and `defaultStartDate` (the day a new game starts
  on: `2031-04-08`, or `2031` for the year alone; `null` for the player's own).
  `POST /kazusa/general/save` takes any of them but `version` and returns the
  same (`manage`); saving groups writes `defaultGroups` alone. It refuses the
  played character as the system agent, and the other way round. General picks
  the system agent and who new games play with the Play as chooser
  (`character-chooser.tsx`).
- `pictures` in the same answer gives the version of the world's cover and
  display picture (`kazusa.cover`, `kazusa.avatar`) when they name one inside
  the world. `GET /kazusa/general/picture?kind=cover|avatar&v=` serves it.
  `POST /kazusa/general/picture/upload?kind=` takes a picture's bytes (WebP,
  PNG, JPEG or AVIF, at most 1 MB), writes `shared/<kind>.<ext>` and points the
  field at it; `POST /kazusa/general/picture/remove?kind=` clears the field and
  deletes that file, leaving a picture the creator keeps elsewhere. All
  `manage`. General shows them with the Wiki's `PictureTile` and `DropTile`.
- `POST /kazusa/player { characterId | null }` → `{ player }`: who the person
  plays, or `null` to watch (`play`). SSE `player { player }`; the world
  response and `GET /kazusa/chats` carry `operator` and `player`.
  `CharacterStatus.playedBy` marks a played character.
- `POST /kazusa/player/activity { activity: { type, description? } | null }` →
  `{ status }`: what the character they play is doing (`play`; 409 while
  watching). Their `CharacterStatus.task` then has no `endAt`, and no
  `description` if they gave none: show the category instead.
- Acting routes (`send`, `typing`, `chats/manage`, `move`) act as the played
  character, and answer 409 while watching; the console with the system agent
  acts as the operator.

### Built: context settings

| Route                                | Request / response                                                                                                                                                        | Backed by                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `GET /kazusa/context/settings`       | `?agentId=` optional → `ContextSettingsResponse` (`inherited`, `overrides`, `effective`, and for a character `modelContextTokens` from their brain session)               | Retained `"contextSettings"` store (`world`, `agent:<id>`) over the plugin config |
| `POST /kazusa/context/settings/save` | `ContextSettingsSavePayload` (`agentId?`, `overrides`: the scope's whole set; a field left out inherits) → `ContextSettingsResponse`; 400 out of range, 404 unknown agent | Same store; the next brain turn reads it. No SSE: the writer refetches            |

### Built: simulation settings

| Route                                   | Request / response                                                                                                                       | Backed by                                                              |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `GET /kazusa/simulation/settings`       | → `SimulationSettingsResponse` (`inherited`, `overrides`, `effective`)                                                                   | Retained `"simulationSettings"` store (`world`) over the plugin config |
| `POST /kazusa/simulation/settings/save` | `SimulationSettingsSavePayload` (`overrides`: the whole set; a field left out inherits) → `SimulationSettingsResponse`; 400 out of range | Same store; applies at once. No SSE: the writer refetches              |

### Built: models

| Route                   | Request / response                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Backed by                                                                                                                             |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /kazusa/models`    | Optional `agentId` and `refresh=1` query parameters. Returns `{ agentId?, overrides?: { model?, thinking? }, current?, configured?, thinking?, models, providers }`. `current` and `thinking` are effective choices; `configured` is what runs unpicked: an agent's own native primary, else the world's starting model (`models.chat` matched against providers with keys), else the native primary. `models` omits rows with `supportsTools: false`, so a stored `current` may be absent from it. | Gateway `models.list` (`view: "default"`, requested agent or first agent for world requests), config shortlists, and `"models"` store |
| `POST /kazusa/model`    | `{ agentId?, ref: string \| null }` → `{ agentId?, current? }`. `null` clears this scope's choice. 404 for unknown agents or refs outside the target catalog; 409 for unavailable models.                                                                                                                                                                                                                                                                                                           | `"models"` store, key `world` or `agent:<id>`: `{ model?, thinking? }`                                                                |
| `POST /kazusa/thinking` | `{ agentId?, level: ThinkingLevel \| null }` → `{ agentId?, thinking? }`. `null` clears this scope's choice. 404 for unknown agents; 409 for a level the effective model lacks, or an effective model outside the target catalog.                                                                                                                                                                                                                                                                   | Same record                                                                                                                           |

All three routes register with `auth: "gateway"` (the Gateway checks the bearer
token) because they dispatch `models.list` as the caller through
`gateway-method-runtime`, which the manifest allows with
`contracts.gatewayMethodDispatch: ["authenticated-request"]`.

Each field resolves independently: **agent choice → world choice → native
OpenClaw default**. Omit `agentId` to read or change world defaults. An agent
record contains only explicit choices; clearing either field inherits the world
value again, and clearing a world field returns to native defaults. `overrides`
appears only on agent reads so a future UI can distinguish inherited values from
explicit choices. For example:

```text
GET  /kazusa/models?agentId=airi-kurimura
POST /kazusa/model     { "agentId": "airi-kurimura", "ref": "venice/qwen3-235b-a22b-thinking-2507" }
POST /kazusa/thinking  { "agentId": "airi-kurimura", "level": "high" }
POST /kazusa/model     { "agentId": "airi-kurimura", "ref": null }
```

Agent requests use that agent's catalog, credentials, and model policy, and
merge its configured shortlist with the world shortlist. Writes are serialized
per scope across plugin registrations so concurrent model/thinking updates do
not overwrite each other. The existing Next proxy already forwards these paths,
query parameters, and bodies. The frontend sets world defaults in Settings →
Models and per-agent choices in the inspector's Model section, which reads
`overrides` to tell inherited values from explicit ones.

The catalog is discovered by the provider plugins (OpenRouter and Venice list
their models themselves), so the world config only pins a shortlist in
`agents.defaults.models` (shown as "Pinned", with its `alias` as the display
name). OpenClaw only prepares the catalogs of providers that a config model ref
names, so each provider needs at least one pinned model before its other models
appear (`venice/zai-org-glm-4.7` pins Venice). `decisionModel` is not part of
this route. The picker hides without a Gateway.

#### Providers

| Route                                  | Request / response                                                                                                                                                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /kazusa/providers`                | `ProvidersResponse`: every provider with where its key comes from, and `pauseOnProblem`. A player's own come first and carry `custom` (`models`, `keyed`) and `address`                                                        |
| `POST /kazusa/providers/key`           | `ProviderKeyPayload` → `ProviderSummary`; 422 says why the provider won't serve with it                                                                                                                                        |
| `POST /kazusa/providers/custom/models` | `CustomModelsPayload` (`address`, `key?`, `provider?` to use its saved key) → `CustomModelsResponse`: the address as it worked and the models it lists (none if it has no list). Saves nothing; 422 says why it can't be asked |
| `POST /kazusa/providers/custom`        | `CustomProviderPayload` (`provider?` to change one, `label`, `address`, `key?`, `models`) → `ProviderSummary`. No `key` keeps the saved one. 404 unknown, 409 when all eight are used, 422 as above                            |
| `POST /kazusa/providers/remove`        | `{ provider }` → `ProviderSummary` with key `none`; a player's own is gone from the list                                                                                                                                       |
| `POST /kazusa/providers/pause`         | `{ enabled }` → `{ pauseOnProblem }`                                                                                                                                                                                           |

All need `manage`. The design is in `implementation.md` of the `kazusa` skill.

#### OpenClaw limitation: the pick does not live in `openclaw.json`

OpenClaw reloads every plugin when a configured model ref changes. Its reload
planner treats `agents.defaults.model.primary` (and `agents.entries.<id>.model`)
as provider-auth relevant, so a switch retires and re-registers Kazusa, the
provider plugins and the rest, each waiting out a 5 s drain, twice: about 10 s
of stalled requests and brief 401s, measured 2026-10-29. `/model -g`,
`/model -a`, `openclaw models set` and `config.patch` all write the same paths.
Per-session overrides (`/model -s`, `sessions.patch`) avoid the reload but would
have to follow every session of every character.

So Kazusa keeps the choices in its own `"models"` store and applies them to the
one session where character turns reach a model, `agent:<id>:brain` (Perception
handles cron wakes and other sessions without a model call):

- Model: the `before_model_resolve` hook resolves the brain session's agent and
  returns its effective `providerOverride` / `modelOverride`
  (`src/models/register.ts`). It needs
  `plugins.entries.kazusa.hooks.allowConversationAccess`.
- Reasoning: OpenClaw has no per-turn hook for it, so the brain channel writes
  the target agent's effective `thinkingLevel` onto its brain session before
  each dispatch (`registerBrainChannel`). Without a world or agent choice,
  clearing the session field restores OpenClaw's configured/provider default. A
  level the model lacks is remapped by OpenClaw to its nearest one.

Consequences to design around:

- OpenClaw's own surfaces (`openclaw models status`, the Control UI default)
  still show `configured`. Settings → Models names it when they differ.
- A turn already running finishes on the old model and level.
- `openclaw.json` is never written by these routes. Editing a native primary
  only affects agents without an agent or world model choice.
- Each `ModelOption` carries the model's own `thinkingLevels` (OpenClaw's
  `/think` ladder minus `ultra`, a harness mode rather than an effort; provider
  labels: Z.AI calls `low` "on") and its `thinkingDefault`. Do not set
  `agents.defaults.thinkingDefault`: `models.list` folds it into every model's
  `thinkingDefault` and caches that until a refresh.

`CharacterSummary` (draft):

```ts
{
  id: string;                         // "alice" | "user:you" | NPC character_id
  name: string;
  kind: "agent" | "player" | "npc";   // agent = has workspace + roster entry
  isSystemAgent?: boolean;             // current native system-agent selection; render as ADMIN, never infer from identity prose
  avatarUrl?: string;                 // IDENTITY.md avatarUrl, else /kazusa/avatar?id=… for <workspace>/avatar.<ext>
  occupation?: string;
  affiliation?: string;
  aliases: string[];
  status?: {                          // absent for npc
    task?: { id: string; type: string; description: string; startedAt: number; endAt: number };
    brain: "idle" | "thinking" | "unknown";
    composingIn: string[];            // chatIds
    queued: number;                   // pending admitted stimuli
  };
}
```

**Built, as:** `observe/chats` lists chats the player is not in (no params, no
`sessionKey`; a dissolved chat has `ended` and `members` = who took part);
`observe/messages` reads any chat; SSE `observed` wraps
`message`/`typing`/`chats` on the one stream (there is no `scope` param);
capability `observe`. A viewer without `play` (a visitor) always reads as an
observer: `world` and `chats` answer `player: null` and no chats, the played
character's chats come with everyone's here and as `observed` events, and no
chat a person (`user:<id>`) is in is listed, read, journalled or streamed (see
the `kazusa` skill's `references/auth.md`).

**Observer gating.** `/kazusa/observe/*` and the `observed` event are gated by
plugin config `observer.enabled`. It defaults to `true`, because this is a local
single-player client and observation is the product. Local-owner/public-visitor
route permissions are enforced separately, as in `kazusa/references/auth.md`.
The demo intentionally retains unfiltered observer reads; per-player privacy is
a later milestone. Observed reads never mutate membership and never emit typing.

## 4. Live updates (SSE)

`GET /kazusa/events` is one shared connection. Player chat events remain
audience-filtered; observer chat events use an `observed` envelope. There is no
scope query parameter.

| Event                                | Payload                                                    | Client handling                                                                                                                                                             |
| ------------------------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connected`                          | `{ typing[], statuses? }`                                  | Seed typing/status, refresh snapshots and the latest 200 journal events, invalidate SWR history pages and revalidate mounted timelines. No journal high-water mark is sent. |
| `message`, `typing`, `read`, `chats` | Existing player-audience shapes                            | Update message caches, typing and chat resources.                                                                                                                           |
| `observed`                           | `{ event: message \| typing \| chats }`                    | Update observer message caches, typing and chat resources.                                                                                                                  |
| `desires`                            | `{ characterId, record: DesireRecord }` (full replacement) | Update the per-id live projection unless its record has a later `anchorAt`; `connected` refetches `/kazusa/desires`.                                                        |
| `journal`                            | `{ event: JournalEvent }` (with noncontiguous `seq`)       | Merge into the bounded live tail, retaining at most 500 events. Numeric sequence jumps do not identify gaps.                                                                |
| `status`                             | `{ characterId, status }` (full replacement for that id)   | Update the per-id Zustand live projection.                                                                                                                                  |
| `clock`                              | `{ clock: { simTime, speed, updatedAt } }`                 | Re-anchor interpolation in the isolated clock store.                                                                                                                        |

Rules (the same as messaging):

- Subscribe before taking the snapshot, and buffer until the snapshot is sent.
- Heartbeats keep the connection open. Slow consumers are closed and recover
  through history.
- SSE is notification only. Canonical stores and structured ledgers supply
  history; the client's bounded live tail is not the durable record.
- Transient states (thinking, composing, queued) are `status` deltas and are
  **never** journaled.

## 5. Frontmatter and structured-data rules

**In the plugin:**

1. Use one shared reader for all Markdown documents, for example
   `src/markdown/frontmatter.ts`:
   `readFrontmatter<T>(text, schema: z.ZodType<T>) → { data: T; body: string }`.
   - Build it on a maintained front-matter parser rather than hand-written
     delimiter regexes.
   - Validate with a Zod schema per document type (`IdentityFrontmatter`,
     `WorldCharacterFrontmatter`, `PlaceFrontmatter`, `RelationshipFrontmatter`,
     `BeliefFrontmatter`, `WorldFrontmatter`).
   - Today the delimiter regex is duplicated in `messaging/register.ts` (×2),
     `context-engine/skill-loader.ts` and `context-engine/decision-sources.ts`.
     Consolidate these when the first read-model route lands.
2. HTTP adapters return frontmatter fields as typed JSON, and the body only as
   `bodyMarkdown` to be rendered verbatim.
3. Never extract data from bodies: no regex over `## Quick Impression`,
   `**Open Threads**`, `[HARD_BLOCK]` lines, or the `:tasks` ledger's italic
   monologue blockquote.

**In the web app:**

- The client renders `bodyMarkdown` with a Markdown renderer and never mines it.
- It never reads workspace or wiki files.

**Schema-change proposals.** The UI will need these fields. Each one moves
body-only data into frontmatter. When a proposal is implemented, update
`kazusa/references/file_schemas.md` in the same change.

| Document                     | Proposed frontmatter                                                                                                                     | Needed by                  |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `shared/wiki/world.md` (new) | `title`, `summary`, optional `accent` (hex)                                                                                              | Top bar, theming (D1)      |
| World Wiki places            | `parent` (place_id or region id) for the tree; optional `map: { x, y }` for the future map                                               | World view tree, later map |
| World Wiki characters        | Already structured (`name`, `aliases`, `affiliation`, `role`, `personality_traits`, `is_simulated_agent`). Add optional `avatar`         | Roster, profile            |
| Relationship cards           | `quick_impression: string`, `open_threads: string[]` (currently body-only)                                                               | Social view (later)        |
| `MEMORY.md`                  | Frontmatter `goals: string[]`, `plan: { kind: "hard_block" \| "soft_goal"; start?; end?; place?; text }[]` (currently tagged body lines) | Agenda section (later)     |
| Task transitions             | No file change. Monologue, summary and reason are structured fields in journal payloads (§6)                                             | Timeline thought lines     |

## 6. The world journal

The current implementation is `src/timeline/http.ts`, which projects history
from structured ledgers and canonical stores and shares event ordering with SSE
through `src/realtime.ts`. A separate retained `src/journal/` module remains a
proposal; there is no contiguous sequence or replay cursor to consume today.

**Why the read model exists.** Ledgers (`:tasks`, `:chat:*`) are per-agent
projections built for context assembly. Timeline reads their structured metadata
and canonical records to expose one ordered, filterable history across
characters; it never parses their prose.

**Current record shape:**

```ts
{
  id: string;               // the event's identity; stable live and reread
  seq: number;              // simTime * 1000 + hash of the id; orders, and two can share one
  simTime: number;          // epoch ms, from the clock at the mutation
  kind: JournalKind;        // discriminant
  actors: string[];         // character ids involved (filter key)
  chatId?: string;
  placeId?: string;
  payload: ...;             // kind-specific, Zod discriminated union on `kind`
}
```

**First-draft kinds and producers:**

| Kind                                                     | Producer (same code path that writes the ledger)                                                 | Payload                                                                                                                                              |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `task.started`                                           | Taskman `start_task`, or what a player says (no `duration` or `endAt`)                           | `{ taskId, type, description, duration, endAt, summary?, monologue?, replacedTaskId? }`                                                              |
| `task.delayed`                                           | Taskman `delay_task`                                                                             | `{ taskId, endAt, reason?, monologue? }`                                                                                                             |
| `message.sent`                                           | Messaging canonical acceptance                                                                   | `{ messageId, sequence, senderId, preview }`, with `actors` = sender + audience                                                                      |
| `chat.created` / `chat.renamed` / `chat.members_changed` | Messaging chat management                                                                        | `{ title?, added?, removed? }`                                                                                                                       |
| `clock.changed`                                          | Clock `set_speed` / `advance`                                                                    | `{ speed?, advancedMinutes? }`                                                                                                                       |
| `attention.decided`                                      | Perception, per decision worth showing (row in `decisions.sqlite`); `chatId` when about one chat | `{ outcome?: "ignored" \| "deferred", lines: [{ messageId, chatId, sender, excerpt, count? }], tunedOut?, activity?: { type, description, endAt } }` |

**Planned kinds** (registered when their backends exist): `location.moved`,
`encounter`, `relationship.changed`, `reflection.written`.

**Where history comes from:** `GET /kazusa/timeline` reads `:tasks` rows'
structured `__openclaw.kazusa = { kind, payload }` with
`readVisibleSessionTranscriptMessageEntries` (the catalog reader drops
`__openclaw`), canonical message deliveries, and the attention decisions
Perception keeps in `decisions.sqlite`, only the page's window. Ledger text is
never parsed (D4). Rows without metadata are skipped.

**Retained-journal proposal (not implemented):** An append-only retained store
would need the following guarantees. Do not assume the current timeline
projection provides them, or implement a second client storage layer for them.

- The journal is observation-only. No simulation code reads it. The current task
  still comes from `tasks`, and messages from `messaging`. This keeps it from
  becoming a second source of truth.
- Append happens in the same operation that commits the canonical change. It's
  either written with it or retried with the same idempotency key, so the
  journal never shows something the store doesn't have.
- Producers emit structured fields only. The journal never stores rendered prose
  to be parsed later.
- An index from actor to seq supports `actors=` filtering without full scans.
  Measure before adding more indexes, as with messaging history.
- Retention is permanent, like canonical messages.

## 7. Capability matrix

| Domain                       | Today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Needed for live                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `clock`                      | Built: `/kazusa/world`, `POST /kazusa/clock`, SSE `clock`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | —                                                                                                                |
| `characters`                 | Built: `/kazusa/characters`, `/kazusa/character`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | —                                                                                                                |
| `status`                     | Built: character snapshots and per-id SSE `status`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | —                                                                                                                |
| `chats`                      | Built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | —                                                                                                                |
| `observe`                    | Built: `/kazusa/observe/*` and `observed` events on the shared SSE connection                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | —                                                                                                                |
| `timeline`                   | Built: `src/timeline/http.ts` and SSE `journal`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Stable pagination cursor; retained-journal extension remains proposed (§6)                                       |
| `places`                     | Built: `GET /kazusa/places` (tree order, `PlacesResponse`); wired to the World tree and map, place inspector and palette. `Place.map` carries where a place is drawn from its frontmatter; `POST /kazusa/places/positions` edits only that line on each page. The simulation never reads it                                                                                                                                                                                                                                                       | —                                                                                                                |
| `location`                   | Built: `GET /kazusa/locations` (closed-form `LocationRecord`s, homes included); SSE `location` (`{ characterId, record }`, one per record write); `location.noticed` journal events (observer's `:tasks` ledger, plus SSE `journal`); trips in `task.started` payloads (`where`, `from`, `arriveAt`, `usualMinutes`); in-person conversations are chats of type `huddle` (`chat:huddle:<id>`), many per place; `POST /kazusa/move` (`MovePayload` → `MoveResponse`) moves the player straight to a place; `SendPayload.aloud` speaks face to face | Client wiring (in-person thread style) SSE `places` means the map changed on disk: refetch `GET /kazusa/places`. |
| `desires`                    | Built: `/kazusa/desires`, SSE `desires`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | —                                                                                                                |
| `models`                     | Built: `GET /kazusa/models`, `POST /kazusa/model`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | —                                                                                                                |
| `scene`                      | Built: art read model only (`/kazusa/portraits`, `/kazusa/portrait`, `/kazusa/backdrop`, place backdrops and times on `/kazusa/places`); always live. A line's `face` and the line being said (`speech` on the speaking event) are `chats`/`observe` fields (`kazusa/references/client.md`)                                                                                                                                                                                                                                                       | Client state and renderer                                                                                        |
| `relationships`, `attention` | Schema only / drafted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | See the roadmap                                                                                                  |

Until a domain is live, its panels show an honest unavailable state (D10).
