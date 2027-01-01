---
name: kazusa-client
description:
  For developers changing Kazusa's code, not for helping a player use the app
  (that is kazusa-player). Architecture guide for the Kazusa observer/player web
  client (`apps/web`), its wire contract (`packages/client`, `@kazusa/client`),
  and the plugin read-model routes it consumes (`/kazusa/*` HTTP + SSE). Always
  use this skill when building, reviewing, or extending anything a human sees in
  Kazusa — the app shell, top bar, roster rail, stage views (World tree/map,
  Chats, Timeline, and later Social/Wiki), inspector, status bar, entity chips,
  live updates, or the Next.js `/kazusa/[...path]` proxy — and whenever a
  backend change needs to be exposed to the UI (new endpoints, SSE events,
  journal kinds, frontmatter fields), even if the user only mentions one
  component, one panel, or "show X in the frontend".
---

# Kazusa Client

The Kazusa client lets a human watch and take part in a simulated society of
100–300 characters. It is a generic client: any franchise or original world can
run on it. It is not tied to one setting.

This skill fixes the architecture so that features can be added later without
restructuring the app. When a request seems to need a structural change, look
for the extension point first (§4). Change a decision in §2 only when the user
explicitly asks, and update this skill in the same change.

Related skills and references:

- The `kazusa` skill covers the backend (plugin modules, stores, ledgers,
  Perception). Load it alongside this one for any backend work.
- `kazusa/references/client.md` is the authoritative messaging contract (send,
  typing, audience, pagination). This skill builds on it and does not restate
  it.
- Reference files in this skill are listed in §9.

## 1. Surfaces

What a human sees, and where it lives. Behaviour is specified in
`references/ux.md`; the code and its tests are the detail. Keep this list
current in the same change that adds, moves or removes a surface.

**Foundations**

- **Wire schemas**: `packages/client/src/index.ts` (read models, journal kinds,
  SSE events, `speech.ts`, `typos.ts`), route policy in `access.ts`.
- **Capabilities and live state**: `lib/source/capabilities.ts` (each domain
  live or unavailable from `GET /kazusa/world`), Zustand stores in `lib/live/*`,
  SSE through `lib/live/dispatch.ts`; SWR owns resource caches.
- **Sections and URL state**: `features/shell/sections.ts`; nuqs parsers per
  feature (`search-params.ts`), `useSelection` for the inspector.
- **Sim time**: `lib/time/sim.ts`, `hooks/use-clock.ts`.
- **Scene director**: `lib/scene/*`, `lib/live/scene-state.ts`,
  `hooks/use-scene.ts` (pure `direct(state, event)`, slots, faces, typing
  reveal, reading mode).
- **Setup**: `features/setup/`, `lib/setup/`, `app/setup/route.ts`.

**Shell**: top bar (clock, speed, advance, lens badge), section rail (a bottom
tab bar below `md`), sidebars, inspector (a sheet below `xl`), status bar
(connection, update, wiki problems, failures, who you are, who's busy),
`features/shell/*`. The ⌘K palette is `shell/command-palette.tsx`, ranked by
`lib/search/rank.ts` (exact, start, words, inside, then spacing and typo tiers,
kind breaking ties). Lists that re-sort keep their animations (`ui/steady.ts`,
`[data-steady]`).

**World**: the map (drawn by `@kazusa/pages/map`, which other sites use too to
show a world's map; `features/world/map/*` adds everyone living on it: regions
by `parent`, roads by `connections`, travellers on roads, the map editor in
`map-editor.tsx` with its draft in `lib/location/map-edit.ts` and history in
`lib/state/map-edit-store.ts`, saved by `POST /kazusa/places/edit`) and the
who's-where sidebar (`whos-where.tsx`, `place-people.tsx`). Talks show under
their place; a talk of one (thinking aloud) shows once something is said, after
the talks between people. A talk opens over the map as a scene or its transcript
(`world.talk`); **Watch** (`world.watch`, `watch-view.tsx`) follows one
character into whatever talk they are in, or shows them on their own. Only
someone playing can walk somewhere.

**Chats**: your chats and observed ones (`features/chats/`, sections in
`lib/source/chats/sections.ts`), header, composer, read receipts, stickers,
message actions and screenshots, the system agent's model calls between its
messages. With someone who isn't a friend of whoever is played,
`friend-gate.tsx` stands where the reply box would: ask, wait or answer. A
huddle draws as a **scene** (`features/world/scene/*`: backdrop by sim hour,
five slots or one, dialogue box that types each line out, reading mode advancing
on click or Space) or as its transcript.

**Characters**: the cast as a contact list (`features/characters/*`), New
character, Who's active, Play as character; a character's page tabs (Page,
Relationships, Memory, Looks, Stickers, their own wiki). Relationships
(`people-tab.tsx`) says of each person whether they are friends now, or that
play changed it, and an opened pair has the switch for the default.

**Inspector**: character header and toolbar (Message, Talk in person or Go
there, Stop while thinking, Watch, Wiki, Memory, Chats, Timeline, Brain), Now
(on your own, **Set activity** says what you're doing,
`features/characters/activity-dialog.tsx`; the status bar and More open it too),
Desires, Friends (`features/characters/friends.tsx`: friends and open requests,
live; Edit friends leads to Relationships), Recent, Model; Place (people here,
ways); Chat (rename, add, leave, open to join). The Brain sheet traces a brain
session's model calls live.

**Timeline**: the journal stream (`features/timeline/*`,
`GET /kazusa/timeline`), filters, paged 50 events at a time with the live tail
on top.

**Wiki**: pick a wiki, world page beside a character's page, depth and why,
stories, lint, Markdown editing (`features/wiki/*`).

**Settings**: Connection, Models (providers, including a player's own
OpenAI-compatible servers, and a model for each job), Access (whether the world
is public, and people by name, each with a link and a role: play or view; the
owner only), Context, Simulation (when characters nobody writes to slow down,
and the shortest activity), States, General (the world's `package.json`: name,
what characters speak, who the system agent appears as, new games), Publishing
(the world as others will find it on a registry, and putting it there; the owner
only), Chat apps (the Discord bot and linked channels; someone invited sees only
their own account), Usage, Updates (Kazusa and the world).

**Private world** (`setup/access-gate.tsx`): what anyone the owner hasn't let in
sees instead of the app: one box for an access code, which takes the owner's
Gateway token too and is filled in from a link (`setup/entry-link.tsx`). A page
that loses its access asks `/kazusa/access`, gets 401 and reloads into it.

**Visitors** (no `play`: anyone in a public world, or someone who may only
view): always observers. Those the owner didn't let in by name are told once
what this is (`shell/visitor-welcome.tsx`).

**Several players**: someone the owner lets play is asked who to play when they
arrive (`characters/play-as-dialog.tsx`). A character someone else plays says so
under their name, and the owner can end that play from their More menu.

**Not built**: the Social view, Attention and Relationships in the inspector,
entity hover cards, the Player lens, timeline histogram and replay, a status
ticker and cost meter. See `references/roadmap.md` for their slots.

## 2. Fixed decisions

Each decision includes its reason. Keep the reason in mind when a new case
doesn't quite fit.

**D1. The client stays franchise-neutral.** Chrome, copy, component names and
tokens contain no lore. World flavor comes only from data: character names and
avatars, place names, the world title and accent from world metadata, and the
operator's and played character's names from the server (`operator.name`,
`player.name`; never hardcode "Sensei"). Use neutral terms in code: `operator`
for the person, `player` / "You" for whoever they play, `character`, `place`,
`presence ring` (not "halo"). The same build has to work for any setting, and
lore baked into components would need a fork for each franchise.

**D2. The browser's only backend is the plugin read model.** Browser →
same-origin Next proxy `app/kazusa/[...path]/route.ts` (a fixed allowlist, with
the Gateway token kept server-side) → plugin `registerHttpRoute` handlers under
`/kazusa/*`. Neither the browser nor the proxy uses the native Gateway WebSocket
(`sessions.*`, `chat.history`, `cron.*`, `agent` events). Reasons:

- The native WebSocket needs device pairing and a signed challenge.
- An authenticated WebSocket client is trusted at full Gateway scope.
- Native transcripts are agents' private prose projections, not UI data.
- Native events are not replayed.
- Simulation semantics (sim time, sender attribution, frozen audiences,
  attention) live only in the plugin.

The plugin runs inside the Gateway and reads OpenClaw in-process through the
SDK. That is how the client "reads OpenClaw via the Gateway". Details are in
`references/backend-contract.md` §1. One exception: `GET /kazusa/usage` calls
`sessions.usage` over the Gateway's own RPC from inside the plugin, because
`api.runtime.gateway.request` refuses non-official plugins. The token stays in
the plugin and the browser still only sees the read model.

**D3. Contracts come first, in `@kazusa/client`.** Every request, response and
SSE payload is a Zod schema in `packages/client/src`. The plugin's HTTP adapters
`satisfies` the inferred types. The web app parses with the schemas at the fetch
boundary. A feature starts by adding or changing its schema, so that the schema
becomes the spec handed to the backend.

**D4. Use structured data only. Never regex Markdown.** The UI reads YAML
frontmatter (parsed in the plugin with a real YAML parser and validated by a Zod
schema for each document type) and keyed-store records. Markdown bodies are
rendered verbatim as `bodyMarkdown` and never mined for fields. Ledger text is
never parsed either: for example, task monologues come from structured journal
payloads, not from the italic blockquote in `:tasks` text. If the UI needs a
value that exists only in a body, the fix is a frontmatter schema change. See
`references/backend-contract.md` §5 for the current proposals. The web app never
reads files.

**D5. Design for 300 characters.** Nothing gets a fixed row, lane or column per
character.

- Every list is virtualized (`@tanstack/react-virtual`), searchable, groupable
  and filterable.
- Filtering and aggregation that could touch the full history run on the server
  (query params, histogram endpoint).
- Per-character detail is opt-in through focus sets: the watchlist, compare
  lanes (≤ 8), and the inspector.

**D6. Simulation time is the main clock.**

- The wire uses epoch-ms simulation timestamps. Ordering uses server
  `sequence`/`seq`, never timestamps, because the clock can be frozen.
- The client interpolates "now" from `{ simTime, speed, updatedAt, serverNow }`,
  so it doesn't poll the clock.
- Components select bucketed Zustand time through `useSimNow(resolution)` at
  minute (or coarser) resolution; `SourcesProvider` owns one sampling timer. 300
  rows must not re-render every second.
- Every timestamp on screen is sim time, shown in UTC like the plugin's
  `ClockSnapshot.formatted`, regardless of the viewer's timezone. That includes
  chat bubbles and list times (`lib/format.ts`). "Today"/"Yesterday" compare UTC
  days against `useSimNow()`, never `Date.now()`. A browser-local formatter once
  showed 3:40 PM on a bubble whose sim time was 19:40.
- Real time appears only in debug affordances.

**D7. Facts and thoughts look different. Free text is never treated as a fact.**

- Tool-grounded state (task, membership, clock, location) renders with `<Fact>`
  styling: solid, iconified chips.
- Subjective content (monologues, impressions, beliefs) renders with
  `<Thought by=…>` styling: italic, attributed, with confidence shown when one
  exists.
- Do not derive state from free text. Never infer "asleep" from
  `task.type === "sleep"`. If the UI needs a state, the backend exposes a
  structured field. This mirrors the backend rule "prose is never a fact".

**D8. Extend through registries, not shell edits.**

The system agent is the console, outside the cast: `world.console` in
`GET /kazusa/world` (`member`, who it is in its chat; `agent`, its brain) is how
the client finds its chat and brain trace. Names and biography text never grant
or imply the role.

- Stage views, inspector sections, status-bar items, timeline event kinds,
  entity kinds and live-event handlers are all registry entries (§4).
- Adding a feature means adding entries plus a source domain.
- Shell components iterate registries and never import feature components
  directly.

**D9. One lens layer.**

- The first draft runs in the **Observer** lens, which is omniscient.
- Planned: every read of private or subjective data goes through selectors in
  `lib/lens/` (not built yet), so a **Player** lens can redact in one place
  instead of through scattered `if`s.
- Components never check the lens themselves. They render what selectors return.

**D10. Data sources are resolved per domain, from capabilities.**

- `GET /kazusa/world` returns
  `capabilities: Record<Domain, "live" | "unavailable">`.
- Each domain resolves independently to `live` or `unavailable`.
- Unavailable panels show an honest empty state.
- Nobody should mistake a concept for backend behavior, and each panel turns
  real on its own as its backend lands.

**D11. A dependency earns its place, in writing.** Before adding a package, look
for what already does the job: the platform, React, ui-sdk, and `ui/`. A new one
must do something those can't and be used widely or centrally; copied-in
component code counts too. Read `references/dependencies.md` before adding one,
and record it there with its reason.

## 3. Shell layout

```text
┌ TopBar ─────────────────────────────────────────────────────────────────────┐
│ World title │ Day 3 · 14:32 · Afternoon  ⏸ 1× 10× 60× +1h │     Observer │
├Rail┬ Section sidebar ┬ Stage ─────────────────────────────┬ Inspector ─────┤
│ Wd │ view.sidebar    │ view.component                     │ entity-        │
│ Ch │ search  [⚙/+]   │ (owns its URL params, e.g. tl.*)   │ polymorphic    │
│ Tl │ rows / chats    │                                    │ sections       │
│ ⌘K │ / filters       │                                    │ ← registry     │
├────┴─────────────────┴────────────────────────────────────┴────────────────┤
│ ● Live │ ⊗ 2 ⚠ 5 │ You are … │ Activities 5         │
└─────────────────────────────────────────────────────────────────────────────┘
```

- **TopBar** is the world right now, centred: its clock, Saves and what else is
  true of the whole world at this moment (its own states, set there by whoever
  may manage it, as the clock is). Search and the community links sit at the
  end. Nothing about one character, place or chat, and no settings: Settings is
  a section. On a phone everything but the clock folds into More.
- **Landing.** With no `view` in the URL everyone lands on Chats
  (`useActiveSection` in `features/shell/sections.ts`): what people are saying
  is what there is to see. Links to the World view name it (`view=world`).
- **Rail** (`features/shell/section-nav.tsx`) lists `SECTIONS` as icons named by
  tooltips (a compact icon tab bar below `md`), with an optional badge per
  section. The world's sections sit at the top; `end` (Settings) becomes a
  separate button at the bottom. Opening it deselects every main tab.
- **Section sidebar** is the active view's `sidebar` component (World: who is
  where, Chats: chat list, Timeline: filters). No sidebar tabs. Each uses
  `PanelToolbar` (search + one trailing action). Below `lg` it isn't docked:
  views show it as their first screen, or call `requestSidebar()` to open it as
  a sheet.
- **Stage** renders exactly one registered view. A view owns its URL params,
  namespaced like `tl.kinds` and `world.in`.
- **Inspector** shows the selected `EntityRef` using the sections registered for
  that entity kind. It stays put when the view changes. Keep it slim: depth
  belongs in stage views, reached through filtered links like "Open in
  Timeline".
- **StatusBar** holds small, global, glanceable signals; what can be pressed is
  primary-coloured text. Anything bigger than a chip belongs elsewhere.
- **Mobile:** the stage is full-screen, the sidebar and inspector become sheets,
  and the status bar's signals move into the More sheet at the top bar's end.
  Responsive feature panels mount only in their visible layout: the shell mounts
  the docked sidebar at `lg`, and the docked inspector at `xl`; narrower layouts
  mount their sheets when opened. Do not keep a second hidden inspector or
  sidebar subscribed behind CSS.

UX details for each surface are in `references/ux.md`.

## 4. Extension points

The client uses [ui-sdk](https://ui-sdk.dev) (`apps/web/ui/`, wrapped for Kazusa
features in `apps/web/features/`). See `references/ui-sdk.md` before modifying
`ui/` or `features/`.

Navigation uses one registry, `SECTIONS` (`features/shell/sections.ts`), and
composes surfaces directly in `features/`; the shared types below define the
domain and entity contracts (`Domain`, `EntityRef`).

```ts
type Domain =
  | "clock"
  | "characters"
  | "status"
  | "chats"
  | "observe"
  | "timeline"
  | "places"
  | "location"
  | "relationships"
  | "attention"
  | "desires"
  | "stage"
  | "models"
  | "wiki"
  | "brain"
  | "usage"
  | "general"
  | "context"
  | "simulation"
  | "scene"
  | "stats";

type EntityKind = "character" | "chat" | "place";
/**
 * Serialized as `kind:id`, split on the FIRST colon (ids like `user:you`
 * contain colons).
 */
interface EntityRef {
  readonly kind: EntityKind;
  readonly id: string;
}

interface StageView {
  readonly id: string; // "world" | "chats" | "timeline" | later "social" | "wiki"
  readonly label: string;
  readonly icon: LucideIcon;
  readonly order: number;
  readonly requires: readonly Domain[];
  readonly component: ComponentType; // reads its own namespaced URL params
}

interface InspectorSection {
  readonly id: string;
  readonly entity: EntityKind;
  readonly title: string;
  readonly order: number;
  readonly requires: readonly Domain[];
  readonly component: ComponentType<{ readonly entity: EntityRef }>;
  /** Foldable, starting open or closed; the viewer's choice is remembered. */
  readonly fold?: "open" | "closed";
  /** The key fact shown beside the title while folded. */
  readonly summary?: ComponentType<{ readonly entity: EntityRef }>;
}

interface StatusItem {
  readonly id: string;
  readonly side: "start" | "end";
  readonly order: number;
  readonly requires: readonly Domain[];
  readonly component: ComponentType;
}

/** Something of the world right now, beside the clock in the top bar. */
interface TopBarItem {
  readonly id: string;
  readonly order: number;
  readonly requires: readonly Domain[];
  readonly component: ComponentType;
}

interface TimelineKind<K extends JournalKind = JournalKind> {
  readonly kind: K; // must exist in the @kazusa/client JournalEvent union
  readonly label: string;
  readonly icon: LucideIcon;
  readonly facet: "task" | "chat" | "world" | "social" | "mind";
  readonly salience: "low" | "normal" | "high";
  readonly fact: (event: JournalEventOf<K>) => ReactNode; // <Fact> line
  readonly thought?: (event: JournalEventOf<K>) => ThoughtLine | undefined;
  readonly collapseKey?: (event: JournalEventOf<K>) => string | undefined; // merge runs
  readonly target?: (
    event: JournalEventOf<K>,
  ) => EntityRef | StageLink | undefined;
}

/** Applies one SSE event type to client state. */
type LiveHandler<T extends StreamEvent["type"]> = (
  event: StreamEventOf<T>,
) => void;
```

The renderers for an entity kind (chip, hover card, inspector header) are also
registered by kind, so `<EntityChip entity={ref} />` works everywhere: in
timeline rows, chat headers and inspector sections.

To add a feature:

1. Add or extend the schemas in `@kazusa/client`. Include a new journal kind or
   SSE event if the feature has live data.
2. Add a source domain in `lib/source/` with an `http` implementation. Declare
   it in `Domain`.
3. Add hooks in `hooks/` (SWR for resources, Zustand selectors for
   high-frequency state).
4. Add a section to `SECTIONS`, or build the piece into the feature that owns
   it; a new SSE event gets a handler in `lib/live/dispatch.ts`.
5. Route private or subjective reads through `lib/lens/` selectors.
6. Document the backend ask in `references/backend-contract.md` if one is
   needed.

## 5. Data flow

```text
@kazusa/client schemas
   │  parse at boundary
lib/source/<domain>/http.ts ── resolved per domain by capabilities (D10)
   │
   ├─ request/response resources → SWR hooks (useCharacters, useTimeline, useCharacter…)
   └─ high-frequency live state  → lib/live/ Zustand stores
                                    (per-id selectors: useCharacterStatus(id),
                                     useTyping(chatId))
   │
lib/lens/ selectors (Observer today, Player later)
   │
registered components
```

- **One SSE connection per tab.** `GET /kazusa/events` carries player events,
  observer projections such as `journal` and `status`, and other chats' events
  in an `observed` wrapper. There is no `scope` query parameter. A registry of
  `LiveHandler`s dispatches projection events; `RealtimeProvider` handles
  messaging and connection events. No component opens its own `EventSource`.
- **Bounded live journal, durable history in SWR.** Journal `seq` values are
  ordered but noncontiguous; a numeric jump does not imply a missing event. Two
  events can share one, so tell events apart by `id`. The live projection
  retains at most 500 events and reads the latest 200 on connect. Reconnect also
  invalidates history pages and revalidates mounted infinite timelines and
  recent-event resources. Do not implement catch-up by passing `seq` to `after`:
  the current backend uses simulation-time cursors. Its same-timestamp
  pagination limitation requires a backend cursor change.
- **Live status doesn't go through SWR arrays.** A status delta for one of 300
  characters must not re-render the roster. The Zustand live projection is
  seeded from `/kazusa/characters` and updated per id. Equal snapshot records
  preserve their references so roster polling does not rerender every row.
- **URL is the navigation state.** It holds `view`, `sel` (EntityRef), and each
  view's namespaced params, so deep links and back/forward work and the Timeline
  → Chats → Inspector hops stay shareable. Ephemeral UI state (hover, open
  popovers) stays in components.
- **SWR owns fetching and resource caching.** Resource hooks read their scoped
  SWR cache directly; do not mirror responses in React contexts or Zustand.
  `/kazusa/world` supplies capabilities and the player identity. Places and
  desire configuration are also derived from SWR. The SWR fetchers in
  `lib/source/provider.tsx` seed live projections after each successful read,
  preserving per-id changes since the request began and checking that the
  current scoped cache still enables the domain. The clock seed also checks that
  its request baseline is current. `SourcesProvider` keeps snapshot resources
  mounted for SSE invalidation and owns roster polling and the clock timer.
  `RealtimeProvider` owns SSE and browser online/offline handling, and uses SWR
  `mutate` for resource invalidation, journal refresh and synchronized writes to
  both message pages and their infinite aggregate.
- **Zustand owns shared client state.** `lib/live/state.ts` holds entity
  projections and the journal tail; `lib/live/clock-state.ts` isolates the clock
  anchor and sampled time so each tick does not evaluate entity selectors.
  `lib/live/realtime-state.ts` holds connection, typing, active-chat and unread
  state. `lib/state/` holds preferences (`persist`), chat drafts, and UI state
  (sheet requests, quiet selections, session error dismissals). Stores contain
  data; actions are named module exports calling `setState`/`getState`. Keep
  only current store APIs and storage keys; do not add compatibility stores or
  legacy-key fallbacks. Subscribe with scalar/per-id selectors; use `useShallow`
  for derived collections or aggregates. Update maps and sets immutably. SSE
  handlers call actions directly; there is no unused context parameter. Never
  use imperative reads plus version counters in rendering, generic store
  wrappers, listener sets, or mirrored contexts.
- **Preferences stay synchronized across tabs.** `Shell` owns one native
  `storage` listener and cleans it up on unmount. Writes from another tab
  rehydrate the Zustand persist store; key removal or `clear()` restores
  defaults, while a blocked read retains in-memory preferences. The listener
  does not echo writes. Zustand persist's storage adapter is the boundary for
  changing where preferences are saved. One-time deep-link bookkeeping stays in
  module variables because no UI subscribes to it.
- **No fetching in `useEffect`.** Use SWR. Effects own external lifecycles,
  timers and clearing projections when capabilities become unavailable. Seed
  snapshots in the SWR fetcher, where the request baseline is available.
  Component-local state remains in React; URL state remains in nuqs.
  `useSyncExternalStore` is only needed for native external sources such as
  `matchMedia`, not application data.

## 6. Directory layout (`apps/web`)

```text
app/
  layout.tsx                       # M PLUS Rounded 1c (--ui-font-face), bg-ui-ground, NuqsAdapter
  page.tsx                         # <SetupGuide/> until a world exists, then <Shell/>
  kazusa/[...path]/route.ts        # allowlisted proxy (add new routes here)
  setup/route.ts                   # applies the setup guide's answers
ui/                                # generic ui-sdk component library (references/ui-sdk.md)
features/                          # application views built from ui/: shell/, setup/, chats/, world/, timeline/, characters/, wiki/, settings/, ...
lib/
  source/<domain>/http.ts          # plus capabilities.ts (resolution)
  live/                            # Zustand live/realtime stores + SSE lifecycle
  lens/                            # selectors
  time/                            # sim-clock interpolation, buckets, formatting (+ *.test.ts)
  state/                           # url-state helpers, EntityRef (de)serialization (+ tests)
hooks/                             # SWR + live-store hooks
```

Pure modules under `lib/` use **relative imports**. The root Vitest config also
resolves `@/` to `apps/web` for hook and component integration tests.

### 6.1 Component architecture on ui-sdk

A world's pages are drawn by `packages/pages` (`@kazusa/pages`), shared with
other sites; change a page's layout there. All other UI primitives live in `ui/`
(wrapping `@ui-sdk/react` and `@ui-sdk/core`), and application screens live in
`features/`, served at `/`. Read `references/ui-sdk.md` before working in
either: the layering rules ESLint enforces, how to style with Tailwind v4 and
`--ui-*` tokens, and how panels and overlays behave.

- **Dialog buttons (`Confirm` / `Cancel`)**: Confirming dialogs (`AlertPanel`,
  `DialogPanel`) use `Cancel` and `Confirm`, relying on the dialog's title,
  description, and body to explain what confirming does rather than bespoke
  confirm labels ("Add to the cast", "Save changes"). Only multi-choice dialogs
  with genuinely distinct actions or read-only result dialogs use custom action
  labels.
- **Loading / pending buttons**: Keep the button's label constant while loading
  and show a spinning `LoaderCircle` (`animate-ui-spin` built into `Button` and
  `IconButton` via `pending` or an `onClick` Promise) instead of changing the
  label text to `"Loading…"`, `"Stopping"`, or `"Starting…"`.

### 6.2 Text and languages

The app's own text lives in `apps/web/messages/`, read with `useTranslations`
from `use-intl` (next-intl's core, with the same API). What characters say, and
anything else from the world, is data and never goes there.

**Text you add or change is translated in the same change, by you.** It is the
last step, once the English is settled:

1. Write the text in `messages/en.json` and build with it. New text goes there
   even in a file whose older text is still in the code. A key that isn't there
   fails the type check.
2. Compare screenshots before and after, as for any change people can see.
3. `npm run translate` lists what is new, or changed in English, for each
   language. Translate those in the `<locale>.json` beside its English (the
   app's `messages/`, or `packages/pages/messages` for the shared pages).
4. `npm run translate -- --done` records it (`messages/translated.json`; don't
   edit it by hand). It fails on a translation that drops a `{value}` or
   `<tag>`, and `npm test` fails while anything is left.
5. Take the screenshot again in each other language: a label that fits in
   English may wrap or be cut.

Translate as a well-made app in that language would say it, not word for word:
short on buttons, plain in sentences, with the words the rest of its file
already uses. Keep the names Kazusa, Gateway, OpenRP, OpenRouter and Discord.
What has no translation shows in English, so nothing breaks in between.

- **Key by where the text is used** (`appearance.mode.title`), never by its
  words: the same English can need two translations. Registries such as
  `SECTIONS` keep an `id`, and whoever draws them looks the name up by it.
- **Whole sentences, with values in them** (`"{section} list"`, ICU plurals).
  Don't join translated pieces: word order differs.
- **Moving old text over:** most of the app still has its English in the code.
  Move a whole file at a time and add it to `TRANSLATED_FILES` in
  `eslint.config.mjs`, which then refuses text in the code. Dates and numbers in
  it follow the language through `useFormatter`, with sim time in UTC.
- **Tests** of components that read messages use `render` from
  `lib/i18n/testing.ts`.
- **A new language** is a line in `lib/i18n/locales.ts`, its import in
  `messages.ts`, and a file holding `{}`, which `npm run translate` then lists.

The server draws the first page in the language picked in Settings → Appearance
(a cookie), else the first the browser asks for that the app has, else English
(`localeFor`).

## 7. Visual language (summary)

- Two-hue OKLCH palettes (`ui/theme.css`) set on `<html data-palette>`:
  `--ui-ground`, `--ui-surface`, `--ui-tint`, `--ui-ink`, `--ui-soft`,
  `--ui-line`, `--ui-primary`, `--ui-accent`, `--ui-ok`, and `--ui-danger`.
- Rounded display and body typography (`M PLUS Rounded 1c` via `--ui-font-face`)
  with `tabular-nums` for sim times, IDs, and counts.
- Spend boldness in one place: the **presence ring** on avatars, a single
  encoding reused in roster, chips, chats, and inspector.
- Timeline kinds are told apart by icon and label, not by extra hues.
- **Dialogs**: `DialogPanel` and `AlertPanel` (`ui/dialog.tsx`) render centred
  modals from `sm` up and bottom sheets below `sm`. Long scrolling bodies use
  `min-h-0 flex-1 overflow-y-auto` under a capped dialog while headers and
  footers stay fixed.
- Full specifications are in `references/ux.md` and `references/ui-sdk.md`.

## 8. Validation

- `npm test` (vitest): pure logic is colocated in `lib/**/*.test.ts`. That
  covers sim-clock interpolation, time bucketing, EntityRef serialization,
  journal merging, collapse rules and capability resolution. React tests also
  verify render isolation, zero entity-selector work on clock ticks, delayed
  snapshot races, cross-tab preferences, synchronized SWR message caches and SSE
  reconnect behavior in StrictMode. If root dev dependencies aren't installed
  (as in the v0 sandbox), run vitest from an isolated temp install with
  `--root <repo> --config <temp config including apps/web/lib/**/*.test.ts>`.
- `npm run typecheck` and
  `npx tsc --noEmit --incremental false -p apps/web/tsconfig.json`. A build that
  ignores TypeScript errors doesn't count.
- Run targeted `prettier --check` / `eslint` on touched files.
- Run the real-stack Playwright suite with
  `npm run --workspace=@kazusa/web test:e2e`. It starts or reuses `npm run dev`
  and checks desktop/mobile navigation, persisted preferences across tabs, real
  chat history and offline/reconnect behavior. See `apps/web/e2e/README.md` for
  world and browser prerequisites. Manual browser checks should also scroll the
  roster and timeline, select entities, and confirm the URL updates.
- Run plugin route changes through the plugin test suite (`http.ts` handler
  tests) as the `kazusa` skill describes.

## 9. References

- `../kazusa/references/auth.md`: read for viewer permissions,
  local/public/cloud modes, read-only controls, and any HTTP/SSE auth changes.
  Permissions are separate from domain capabilities. See
  [auth implementation status](../kazusa/references/auth.md#implementation-status-and-acceptance)
  for implementation status; the demo is not ready until backend and UI checks
  pass.
- `references/ux.md`: read when designing or building any surface (top bar,
  roster, World tree, Chats, Timeline, inspector, status bar), scale patterns,
  empty and loading states, or the presence ring and fact/thought styles.
- `references/backend-contract.md`: read when wiring data. It covers the Gateway
  decision, the `/kazusa/*` routes, SSE scopes, the world journal, the
  capability matrix and frontmatter rules.
- `references/roadmap.md`: read before building any feature not built yet
  (social, beliefs, attention log, Player lens, replay). It lists which slot
  each feature plugs into and what it depends on.
- `references/ui-sdk.md`: read before working in `apps/web/ui/` or
  `apps/web/features/`. Covers `ui-sdk` primitives, import boundaries, Tailwind
  v4 styling rules, and surface patterns across the client.
- `references/visual-novel.md`: design, built except rigs and 3D (§9). The Scene
  view: a huddle drawn as a backdrop, figures and a dialogue box (`world.talk`
  with `world.as=scene`), why we build it ourselves, its Zustand state and
  renderer contract, the backend changes (art routes, the line as it is said,
  `face` on a bubble), reading mode, the asset layout and import plan, and the
  path to rigs and 3D. Read before building any of it.
